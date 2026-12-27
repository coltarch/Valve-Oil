import { FLUIDD, KEY_NOT_FOUND, postItem, useDbItem } from './database'
import { client, printer, runGcode } from './printer'
import { RpcError } from '../moonraker/client'
import { presetGcode, type TemperaturePreset } from './preset-gcode'

// The preset shape and the G-code a preset sends are in preset-gcode.ts, which has no import-time side effects.
export { AUX_FAN } from './preset-gcode'
export type { PresetValue, TemperaturePreset } from './preset-gcode'

export const PRESETS_KEY = 'uiSettings.dashboard.tempPresets'

export function usePresets() {
  return useDbItem<TemperaturePreset[]>(FLUIDD, PRESETS_KEY, [])
}

/**
 * Changes the list Moonraker holds now. Moonraker doesn't say when a paired printer's change arrives, and saving the
 * list this page read before would undo it on every printer.
 */
export async function changePresets(change: (presets: TemperaturePreset[]) => TemperaturePreset[]): Promise<void> {
  const held = await client.call<{ value: unknown }>('server.database.get_item', { namespace: FLUIDD, key: PRESETS_KEY }).then(
    (r) => r.value,
    (e) => {
      if (e instanceof RpcError && e.code === KEY_NOT_FOUND) return []
      throw e
    },
  )
  await postItem(FLUIDD, PRESETS_KEY, change(Array.isArray(held) ? (held as TemperaturePreset[]) : []))
}

export function applyPreset(p: TemperaturePreset) {
  return runGcode(presetGcode(p, printer.get().settings))
}
