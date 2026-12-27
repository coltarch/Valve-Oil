// The Tools menu leaves out the calibrations while a print is paused, and still offers parking and cleaning the nozzle then.
import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  vi.stubGlobal('location', new URL('http://printer.test/valve-oil/'))
  vi.stubGlobal('localStorage', undefined)
})

import { tools, toolsNow } from './Move'

const objects = ['gcode_macro CLEAN_NOZZLE', 'gcode_macro PARK_TOOLHEAD']
const list = tools({ probe: {}, z_tilt: {}, bed_screws: {}, stepper_z: { position_endstop: 0 } }, objects, false).filter((x) => x != null)
const offered = (printing: boolean, active: boolean) => toolsNow(list, printing, active).map((tool) => tool?.name)

describe('toolsNow', () => {
  it('offers no tool while a print runs', () => {
    expect(offered(true, true)).toEqual([])
  })

  it('offers parking and cleaning the nozzle while a print is paused, and no calibration', () => {
    expect(offered(false, true)).toEqual(['CLEAN_NOZZLE', 'PARK_TOOLHEAD'])
  })

  it('offers every tool between prints', () => {
    expect(offered(false, false)).toEqual(list.map((tool) => tool.name))
  })
})
