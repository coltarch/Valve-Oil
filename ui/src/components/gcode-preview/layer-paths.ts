// A layer's paths as SVG path data, built whole for the grey layers, or a piece at a time while following a print.
// Building the whole layer again on every status update would cost more the larger the layer, so the builder keeps its
// state between calls, and each update adds only the moves printed since. Each group's Path2D is extended with the new
// piece rather than parsed again.
import { formatCoordinate, groupPrefixes, moveToSVGPath, rangeBucket } from './gcode-preview'
import { MoveFlags, type BuildLayerPathsOptions, type LayerMarks, type MoveStore, type Point } from './types'

const TRAVELING = -1

const roundedPoint = (x: number, y: number): Point => ({ x: formatCoordinate(x), y: formatCoordinate(y) })

/** The new path text of one group since the last call. `from` is where it carries on from, null when it starts with M. */
export type PathPiece = { key: string; text: string; from: string | null }

/** One group's path, or the travel moves', and how many of its parts were handed out. */
type PathText = { key: string; path: string[]; given: number }

export class LayerPathBuilder {
  /** The last move taken in. */
  end: number
  private readonly prefix: string
  private x: number
  private y: number
  private activeGroup = TRAVELING
  private currentTool = 0
  private readonly moves: PathText = { key: 'moves', path: [], given: 0 }
  private readonly groups = new Map<number, PathText>()
  private active: PathText | undefined
  private readonly retractions: Point[] = []
  private readonly unretractions: Point[] = []

  constructor(
    private readonly store: MoveStore,
    start: number,
    private readonly options: BuildLayerPathsOptions = {},
  ) {
    const startIndex = Math.min(start, store.length - 1)
    this.x = startIndex >= 0 ? store.x[startIndex] : 0
    this.y = startIndex >= 0 ? store.y[startIndex] : 0
    this.prefix = groupPrefixes[options.colorBy ?? 'tool']
    if (options.includeMoves) this.moves.given = this.moves.path.push(`M${formatCoordinate(this.x)},${formatCoordinate(this.y)}`)
    this.end = Math.max(0, start) - 1
  }

  /** Takes in moves up to `endMove` (from where the last call stopped), returning each group's new text. */
  advance(endMove: number): PathPiece[] {
    const { includeExtrusions = true, includeMoves = false, includeRetractions = false, includeTools = false, colorBy = 'tool', speedRange, fanRange } = this.options
    const { store, groups, retractions, unretractions } = this
    const { x, y, tool, role, speed, fan, flags: moveFlags, length } = store
    const moves = this.moves.path
    // Kept in locals through the loop, which is faster than reading the fields on every move.
    let { x: toolheadX, y: toolheadY, activeGroup, active, currentTool } = this
    // Text that carries on from the last call does so from where the toolhead is now, as any later break starts with M.
    const from = { x: toolheadX, y: toolheadY }
    // The groups with new text, in the order drawn. The one still being drawn when the last call ended comes first.
    const drawn: PathText[] = []
    const carried = active
    const last = Math.min(endMove, length - 1)
    for (let index = this.end + 1; index <= last; index++) {
      if (includeTools) currentTool = tool[index]
      const flags = moveFlags[index]
      if ((flags & MoveFlags.Extruding) !== 0) {
        if (includeRetractions && activeGroup === TRAVELING) unretractions.push(roundedPoint(toolheadX, toolheadY))
        let group: number
        switch (colorBy) {
          case 'role':
            group = role[index]
            break
          case 'speed':
            group = rangeBucket(speed[index], speedRange)
            break
          case 'fan':
            group = rangeBucket(fan[index], fanRange)
            break
          default:
            group = currentTool
        }
        if (includeExtrusions) {
          if (activeGroup !== group || !active) {
            active = groups.get(group)
            if (!active) groups.set(group, (active = { key: `${this.prefix}${group}`, path: [], given: 0 }))
            if (active.path.length === active.given) drawn.push(active)
            active.path.push(`M${formatCoordinate(toolheadX)},${formatCoordinate(toolheadY)}`)
          }
          active.path.push(moveToSVGPath(store, index, toolheadX, toolheadY))
        }
        activeGroup = group
      } else {
        if (includeMoves) {
          if (activeGroup !== TRAVELING) moves.push(`M${formatCoordinate(toolheadX)},${formatCoordinate(toolheadY)}`)
          moves.push(moveToSVGPath(store, index, toolheadX, toolheadY))
        }
        activeGroup = TRAVELING
        if (includeRetractions && (flags & MoveFlags.Retracting) !== 0) retractions.push(roundedPoint(toolheadX, toolheadY))
      }
      toolheadX = x[index]
      toolheadY = y[index]
    }
    this.x = toolheadX
    this.y = toolheadY
    this.activeGroup = activeGroup
    this.active = active
    this.currentTool = currentTool
    this.end = Math.max(this.end, endMove)
    if (carried && carried.path.length > carried.given && !drawn.includes(carried)) drawn.unshift(carried)
    if (moves.length > this.moves.given) drawn.unshift(this.moves)
    return drawn.map((group) => {
      const { key, path, given } = group
      group.given = path.length
      return { key, text: (given ? path.slice(given) : path).join(''), from: path[given].startsWith('M') ? null : `${formatCoordinate(from.x)},${formatCoordinate(from.y)}` }
    })
  }

  /** A group's whole text so far ('moves' for travel). */
  text(key: string): string {
    return (key === 'moves' ? this.moves : this.groups.get(Number(key.slice(this.prefix.length))))?.path.join('') ?? ''
  }

  /** The marks and toolhead of the moves taken in so far, without joining the path text. */
  marks(): LayerMarks {
    return { retractions: [...this.retractions], unretractions: [...this.unretractions], toolhead: roundedPoint(this.x, this.y), tool: `T${this.currentTool}` }
  }
}

/** A piece's text as a path of its own, which starts at its group's end when it carries on from there. */
export const pieceText = (p: PathPiece) => (p.from != null ? `M${p.from}${p.text}` : p.text)
