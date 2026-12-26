/** The index of the value nearest x, the first of equals. */
export function nearestIndex(values: number[], x: number): number {
  let best = 0
  for (let i = 1; i < values.length; i++) if (Math.abs(values[i] - x) < Math.abs(values[best] - x)) best = i
  return best
}
