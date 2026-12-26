import { describe, expect, it } from 'vitest'
import { MoveFlags, type BuildLayerPathsOptions, type MoveStore } from '../types'
import { LayerPathBuilder, pieceText } from '../layer-paths'
import { buildLayerPaths } from './build-layer-paths'

// A made-up layer: travel, extrusion in two tools, arcs both ways, retractions, and speed and fan changes.
function layer(n: number, seed = 7): MoveStore {
  let s = seed
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const flags = Uint8Array.from({ length: n }, () => {
    const r = rnd()
    if (r < 0.15) return MoveFlags.Retracting
    if (r < 0.3) return 0
    if (r < 0.4) return MoveFlags.Extruding | MoveFlags.Arc | (rnd() < 0.5 ? MoveFlags.Clockwise : 0)
    return MoveFlags.Extruding
  })
  return {
    x: Float32Array.from({ length: n }, () => 50 + rnd() * 150),
    y: Float32Array.from({ length: n }, () => 50 + rnd() * 150),
    z: new Float32Array(n),
    i: Float32Array.from({ length: n }, () => rnd() * 4 - 2),
    j: Float32Array.from({ length: n }, () => rnd() * 4 - 2),
    tool: Uint8Array.from({ length: n }, (_, k) => (k % 97 < 60 ? 0 : 1)),
    flags,
    role: Uint8Array.from({ length: n }, (_, k) => (k >> 5) % 4),
    speed: Uint16Array.from({ length: n }, () => Math.round(rnd() * 300)),
    fan: Uint8Array.from({ length: n }, () => Math.round(rnd() * 255)),
    filePosition: Uint32Array.from({ length: n }, (_, k) => k * 30),
    length: n,
  }
}

const OPTIONS: BuildLayerPathsOptions[] = [
  { includeTools: true },
  { colorBy: 'role', includeMoves: true, includeRetractions: true, includeTools: true },
  { colorBy: 'speed', speedRange: { min: 0, max: 300 }, includeMoves: true },
  { colorBy: 'fan', fanRange: { min: 0, max: 255 }, includeExtrusions: false, includeMoves: true, includeRetractions: true },
]

// A short layer with everything `layer` has, small enough to write its paths out: extrusion, an arc each way, a
// retraction in place, travel, a second tool, and one back to the first tool with another retraction in the middle.
const { Extruding, Retracting, Arc, Clockwise } = MoveFlags
const SHORT = [
  { x: 0, y: 0 },
  { x: 10, y: 0, flags: Extruding, role: 2 },
  { x: 20, y: 10, flags: Extruding | Arc | Clockwise, role: 2, i: 10 },
  { x: 30.1234, y: 0, flags: Extruding | Arc, role: 4, speed: 150, i: 10 },
  { x: 30.1234, y: 0, flags: Retracting, role: 4, speed: 150 },
  { x: 40, y: 5, role: 4, speed: 150 },
  { x: 50, y: 5, tool: 1, role: 4, speed: 150, fan: 255 },
  { x: 60, y: 5, flags: Extruding, tool: 1, role: 4, speed: 300, fan: 255 },
  { x: 60, y: 15, flags: Extruding, tool: 1, role: 2, speed: 300, fan: 255 },
  { x: 50, y: 15, flags: Extruding, role: 2 },
  { x: 50, y: 15, flags: Retracting, role: 2 },
  { x: 40, y: 15, flags: Extruding, role: 2 },
]
const column = (key: 'x' | 'y' | 'i' | 'tool' | 'flags' | 'role' | 'speed' | 'fan') => SHORT.map((move: Partial<Record<typeof key, number>>) => move[key] ?? 0)
const short: MoveStore = {
  x: Float32Array.from(column('x')),
  y: Float32Array.from(column('y')),
  z: new Float32Array(SHORT.length),
  i: Float32Array.from(column('i')),
  j: new Float32Array(SHORT.length),
  tool: Uint8Array.from(column('tool')),
  flags: Uint8Array.from(column('flags')),
  role: Uint8Array.from(column('role')),
  speed: Uint16Array.from(column('speed')),
  fan: Uint8Array.from(column('fan')),
  filePosition: new Uint32Array(SHORT.length),
  length: SHORT.length,
}

// SHORT's paths by the options above, from its first move and from the counterclockwise arc.
const TRAVEL = 'M0,0L0,0M30.123,0L30.123,0L40,5L50,5M50,15L50,15'
const TRAVEL_FROM_ARC = 'M30.123,0M30.123,0L30.123,0L40,5L50,5M50,15L50,15'
const RETRACTIONS = [{ x: 30.123, y: 0 }, { x: 50, y: 15 }]
const PATHS = [
  [0, 0, { T0: 'M0,0L10,0A10,10,0,0,0,20,10M30.123,0A10,10,0,0,0,20,10M30.123,0M60,15L50,15M50,15L40,15', T1: 'M50,5L60,5L60,15' }, '', [], []],
  [0, 3, { T0: 'M30.123,0M30.123,0A10,10,0,0,0,30.123,0M30.123,0M60,15L50,15M50,15L40,15', T1: 'M50,5L60,5L60,15' }, '', [], []],
  [1, 0, { R2: 'M0,0L10,0A10,10,0,0,0,20,10M60,5L60,15L50,15M50,15L40,15', R4: 'M20,10M30.123,0A10,10,0,0,0,20,10M30.123,0M50,5L60,5' }, TRAVEL, RETRACTIONS, [{ x: 0, y: 0 }, { x: 50, y: 5 }, { x: 50, y: 15 }]],
  [1, 3, { R4: 'M30.123,0M30.123,0A10,10,0,0,0,30.123,0M30.123,0M50,5L60,5', R2: 'M60,5L60,15L50,15M50,15L40,15' }, TRAVEL_FROM_ARC, RETRACTIONS, [{ x: 30.123, y: 0 }, { x: 50, y: 5 }, { x: 50, y: 15 }]],
  [2, 0, { S0: 'M0,0L10,0A10,10,0,0,0,20,10M60,15L50,15M50,15L40,15', S5: 'M20,10M30.123,0A10,10,0,0,0,20,10M30.123,0', S10: 'M50,5L60,5L60,15' }, TRAVEL, [], []],
  [2, 3, { S5: 'M30.123,0M30.123,0A10,10,0,0,0,30.123,0M30.123,0', S10: 'M50,5L60,5L60,15', S0: 'M60,15L50,15M50,15L40,15' }, TRAVEL_FROM_ARC, [], []],
  [3, 0, {}, TRAVEL, RETRACTIONS, [{ x: 0, y: 0 }, { x: 50, y: 5 }, { x: 50, y: 15 }]],
  [3, 3, {}, TRAVEL_FROM_ARC, RETRACTIONS, [{ x: 30.123, y: 0 }, { x: 50, y: 5 }, { x: 50, y: 15 }]],
] as const

describe('LayerPathBuilder, following a print a few moves at a time', () => {
  it.each(PATHS)('gives the paths written out for options %i from move %i, at once or in steps', (options, start, extrusions, moves, retractions, unretractions) => {
    const expected = { extrusions, moves, retractions, unretractions, toolhead: { x: 40, y: 15 }, tool: 'T0' }
    const each = SHORT.map((_, end) => end)
    for (const ends of [11, each, each.filter((end) => end % 3 === 2), [2, 7, 7, 11]]) {
      const paths = buildLayerPaths(short, start, ends, OPTIONS[options])
      expect(paths).toEqual(expected)
      expect(Object.keys(paths.extrusions)).toEqual(Object.keys(extrusions))
    }
  })

  it('draws each new move from where the last one ended', () => {
    const b = new LayerPathBuilder(short, 0, OPTIONS[1])
    expect(SHORT.map((_, end) => b.advance(end).map((p) => [p.key, pieceText(p)]))).toEqual([
      [['moves', 'M0,0L0,0']],
      [['R2', 'M0,0L10,0']],
      [['R2', 'M10,0A10,10,0,0,0,20,10']],
      [['R4', 'M20,10M30.123,0A10,10,0,0,0,20,10M30.123,0']],
      [['moves', 'M30.123,0L30.123,0']],
      [['moves', 'M30.123,0L40,5']],
      [['moves', 'M40,5L50,5']],
      [['R4', 'M50,5L60,5']],
      [['R2', 'M60,5L60,15']],
      [['R2', 'M60,15L50,15']],
      [['moves', 'M50,15L50,15']],
      [['R2', 'M50,15L40,15']],
    ])
  })

  it('hands the groups out in the order they are drawn, the one carried on first', () => {
    const b = new LayerPathBuilder(short, 0, OPTIONS[1])
    const keys = (end: number) => b.advance(end).map((p) => p.key)
    expect(keys(1)).toEqual(['moves', 'R2'])
    expect(keys(3)).toEqual(['R2', 'R4'])
    expect(keys(11)).toEqual(['moves', 'R4', 'R2'])
  })

  it("gives the same paths for the moves taken in, however the updates fall", () => {
    const moves = layer(3000)
    for (const options of OPTIONS)
      for (const start of [0, 17]) {
        const ends = [start, start + 1, start + 40, 900, 901, 1500, 2999, 3500]
        ends.forEach((end, i) => expect(buildLayerPaths(moves, start, ends.slice(0, i + 1), options)).toEqual(buildLayerPaths(moves, start, end, options)))
      }
  })

  it('hands out each group a piece at a time that joins into the whole text, each later piece starting where the text ended', () => {
    const moves = layer(2000, 3)
    for (const options of OPTIONS) {
      const b = new LayerPathBuilder(moves, 5, options)
      const joined = new Map<string, string>([['moves', b.text('moves')]])
      for (const end of [5, 6, 30, 31, 500, 1200, 1999]) {
        for (const p of b.advance(end)) {
          const before = joined.get(p.key) ?? ''
          // The piece is drawn as a path of its own, starting at the point the group's text ended unless it starts elsewhere.
          if (p.text.startsWith('M')) expect(pieceText(p)).toBe(p.text)
          else {
            expect(before.endsWith(p.from!)).toBe(true)
            expect(pieceText(p)).toBe(`M${p.from}${p.text}`)
          }
          joined.set(p.key, before + p.text)
        }
      }
      const whole = buildLayerPaths(moves, 5, 1999, options)
      expect(Object.fromEntries(joined)).toEqual({ ...whole.extrusions, moves: whole.moves })
    }
  })
})
