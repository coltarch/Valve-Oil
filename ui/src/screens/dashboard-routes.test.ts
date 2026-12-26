import { beforeAll, describe, expect, it, vi } from 'vitest'
import { positionFlow } from '../dashboard/resolve'
import type { ResolvedLayout } from '../dashboard'

let controlLayout: typeof import('./Control').controlLayout
let consoleLayout: typeof import('./Console').consoleLayout

beforeAll(async () => {
  vi.stubGlobal('location', new URL('http://printer.test/valve-oil/'))
  ;({ controlLayout } = await import('./Control'))
  ;({ consoleLayout } = await import('./Console'))
})

describe('registered tool page regions', () => {
  it('keeps individual Control cards in independent lanes and a chart across both', () => {
    expect(controlLayout('move', 2).placements.map((p) => p.id)).toEqual(['toolhead', 'box-tools', 'extruder', 'z-offset', 'speed-flow'])
    const temperatures = controlLayout('temps', 2)
    expect(temperatures.placements.map((p) => [p.id, p.x, p.width])).toEqual([
      ['chart', 0, 2], ['heaters', 0, 1], ['temperature-fans', 1, 1], ['sensors', 1, 1],
    ])
    expect(positionFlow({ ...temperatures, size: 'desktop', blocks: temperatures.placements.map((p) => ({ ...p, block: { id: p.id, kind: 'region' as const, widget: p.id } })) } satisfies ResolvedLayout,
      { chart: 300, heaters: 400, 'temperature-fans': 100, sensors: 100 }).positions.map(({ id, top }) => [id, top])).toEqual([
      ['chart', 0], ['heaters', 314], ['temperature-fans', 314], ['sensors', 428],
    ])
    expect(controlLayout('limits', 1).placements.every((p) => p.x === 0)).toBe(true)
    expect(controlLayout('macros', 2).placements.map((p) => [p.id, p.x, p.width])).toEqual([['macros', 0, 2]])
  })

  it('puts Z offset and speed first on Move while a print runs, and leaves the other tabs alone', () => {
    expect(controlLayout('move', 1, true).placements.map((p) => p.id)).toEqual(['z-offset', 'speed-flow', 'extruder', 'toolhead'])
    expect(controlLayout('move', 3, true).placements.map((p) => p.x)).toEqual([0, 1, 1, 2])
    expect(controlLayout('outputs', 2, true)).toEqual(controlLayout('outputs', 2))
  })

  it('moves one Console input around output, retaining the same block IDs and full scrollback', () => {
    for (const columns of [1, 3, 4] as const) {
      const wide = columns > 1
      const normal = consoleLayout(false, columns)
      const flipped = consoleLayout(true, columns)
      expect(normal.placements.map((p) => p.id)).toEqual(wide ? ['output', 'input', 'commands'] : ['output', 'input'])
      expect(flipped.placements.map((p) => p.id)).toEqual(wide ? ['input', 'output', 'commands'] : ['input', 'output'])
      expect(flipped.placements.find((p) => p.id === 'output')?.sizing).toBe('fill')
      expect(normal.placements.find((p) => p.id === 'input')?.sizing).toBe('intrinsic')
    }
  })
})
