import { describe, expect, it } from 'vitest'
import { measureCommand, measureShown, measureStatus } from './filament-measure'

const curve = (key: string, name: string, id: string | null = key) => ({ key, id, name, temp: 245, at: 1798000000, flow: [1, 2], extra: [0.1, 0.2], highest: 2, points: [[1, 0.11], [2, null]] })
const advance = { temp: 245, at: 1798000000, curve: { flow: [1, 2], extra: [0.1, 0.2], highest: 2, points: [[1, 0.11]] } }
const flow = (key: string, name: string, id: string | null = key) => ({ key, id, name, temp: 220, at: 1798000100, flow: 22, least: true, steps: [[20, 0.5, 0.52], [22, 0.6, 0.66]] })

describe('measureStatus', () => {
  it('reads a running measurement', () => {
    expect(measureStatus({ supported: true, running: true, kind: 'flow', stage: 'measuring', progress: 0.4, steps: [[4, null, 0.2]], result: null, filament: { id: 'QFA00', name: 'QIDI PLA Basic', temp: 210 }, curves: [], flows: [] })).toEqual({
      supported: true, running: true, kind: 'flow', stage: 'measuring', progress: 0.4, filament: { id: 'QFA00', name: 'QIDI PLA Basic', temp: 210 }, steps: [{ flow: 4, early: null, force: 0.2 }], problem: null, measured: [],
    })
  })
  it("shows a failed measurement's reason only while its filament is loaded", () => {
    const failed = (id: string) => measureStatus({ supported: true, result: { filament: 'QFA00', kind: 'advance', problem: 'The measurement was stopped' }, filament: { id, name: id, temp: null } }).problem
    expect(failed('QFA00')).toBe('The measurement was stopped')
    expect(failed('QFL20')).toBeNull()
  })
  it("lists filaments by name with both measurements, and keeps one that's gone from the library so it can be removed", () => {
    const { measured } = measureStatus({ curves: [curve('QFX14', 'Elegoo PETG PRO'), curve('QFX02', 'Bambu ABS', null)], flows: [flow('QFX14', 'Elegoo PETG PRO')] })
    expect(measured).toEqual([
      { key: 'QFX02', id: null, name: 'Bambu ABS', advance, flow: null },
      { key: 'QFX14', id: 'QFX14', name: 'Elegoo PETG PRO', advance, flow: { temp: 220, at: 1798000100, flow: 22, least: true, steps: [{ flow: 20, early: 0.5, force: 0.52 }, { flow: 22, early: 0.6, force: 0.66 }] } },
    ])
  })
  it('reads nothing from a printer without the module', () => {
    expect(measureStatus(undefined)).toMatchObject({ supported: false, running: false, filament: null, measured: [] })
  })
})

it('shows the tab where the printer can measure or has a measurement to remove', () => {
  expect(measureShown(undefined)).toBe(false)
  expect(measureShown({ supported: false, curves: [], flows: [] })).toBe(false)
  expect(measureShown({ supported: true, curves: [], flows: [] })).toBe(true)
  expect(measureShown({ supported: false, curves: [], flows: [flow('QFA00', 'QIDI PLA Basic')] })).toBe(true)
})

it('measures each at the chosen temperature', () => {
  expect(measureCommand('advance', 245)).toBe('VO_PRESSURE_CURVE_CALIBRATE TEMP=245')
  expect(measureCommand('flow', 220)).toBe('VO_MAX_FLOW_CALIBRATE TEMP=220')
})
