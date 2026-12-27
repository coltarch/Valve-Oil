import { LayerPathBuilder } from '../layer-paths'
import type { BuildLayerPathsOptions, MoveStore } from '../types'

/** All of a layer's paths and marks from `start`, taken in up to `ends`, or up to each of them in turn. */
export function buildLayerPaths(moves: MoveStore, start: number, ends: number | number[], options?: BuildLayerPathsOptions) {
  const b = new LayerPathBuilder(moves, start, options)
  const extrusions: Record<string, string> = {}
  for (const end of [ends].flat()) for (const p of b.advance(end)) if (p.key !== 'moves') extrusions[p.key] = b.text(p.key)
  return { extrusions, moves: b.text('moves'), ...b.marks() }
}
