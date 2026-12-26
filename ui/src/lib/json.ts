// Guards for JSON from the printer and its services, which this page can't trust to have the shape it expects.

/** A plain object: not null, not an array. */
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The value when it's a plain object, else an empty one. */
export const record = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {})

/** The value when it's a finite number, else null. */
export const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null)

/** Numbers, NaN where an entry isn't one (null in a JSON file). */
export const nums = (value: unknown): number[] => (Array.isArray(value) ? value.map((x) => (typeof x === 'number' && Number.isFinite(x) ? x : NaN)) : [])

/** Two finite numbers, or null. */
export const pair = (value: unknown): [number, number] | null => {
  const p = nums(value)
  return p.length === 2 && p.every(Number.isFinite) ? [p[0], p[1]] : null
}

/** The strings of a list; empty when it isn't one. */
export const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : [])

/** The plain objects of a list; empty when it isn't one. */
export const records = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : [])

/** The value when it's a string, else ''. */
export const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The value when it's a string with something in it, else null. */
export const optionalText = (value: unknown): string | null => text(value) || null

/** The value when it's one of `values`, else null. */
export const oneOf = <T extends string>(values: readonly T[], value: unknown): T | null => values.find((v) => v === value) ?? null

/** The entries whose id no earlier one has, leaving out null ones. */
export const uniqueById = <T extends { id: string }>(list: (T | null)[]): T[] => {
  const seen = new Set<string>()
  return list.filter((x): x is T => x != null && !seen.has(x.id) && !!seen.add(x.id))
}

/** The entry at `index` when the value is a list, else undefined. */
export const at = (value: unknown, index: number): unknown => (Array.isArray(value) ? value[index] : undefined)
