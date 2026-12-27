// Names and paths in Fluidd's collector expressions, e.g. printer.motion_report.live_velocity or
// printer['tmc2209 extruder'].run_current.

/** Each read of `printer` by a plain name in a collector, as the object's name. */
const plainNames = (collector: string): string[] => [
  ...[...collector.matchAll(/\bprinter\s*\.\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]),
  ...[...collector.matchAll(/\bprinter\s*\[\s*(['"`])(.+?)\1\s*\]/g)].map((m) => m[2]),
]

/** The Klipper objects a collector reads, so ones this page doesn't subscribe to can be queried. */
export const referencedObjects = (collector: string): string[] => [...new Set(plainNames(collector))]

/**
 * Every object the collectors read, or null when one reads `printer` other than by a plain name (`printer[name]`,
 * `Object.keys(printer)`), so it needs all of it.
 */
export function collectorObjects(collectors: string[]): string[] | null {
  const out = new Set<string>()
  for (const c of collectors) {
    const named = plainNames(c)
    if ((c.match(/\bprinter\b/g)?.length ?? 0) !== named.length) return null
    for (const o of named) out.add(o)
  }
  return [...out]
}

/** The collector path to a value in the state explorer: printer.toolhead.position[0], printer['mcu THR'].mcu_version. */
export function collectorPath(segments: (string | number)[]): string {
  let out = 'printer'
  for (const s of segments) {
    if (typeof s === 'number') out += `[${s}]`
    else if (/^[A-Za-z_$][\w$]*$/.test(s)) out += `.${s}`
    else out += `['${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}']`
  }
  return out
}
