import { MIN_ROWS, MIN_WIDTH, defaultRows, templateRects } from './templates'
import { MAX_PANEL_HEIGHT, MAX_ROWS, HOME_GRID, GRID_GAP, ROW_PITCH, SIZES, type Grid, type HomeMeasurements, type HomeView, type LiveCard, type Panel, type Rect, type ResolvedHome, type ResolvedPanel, type Size, type SizeLayout, type ViewName } from './types'

export const DEFAULT_WIDTH: Record<Size, number> = { desktop: 1600, laptop: 1240, tablet: 900, phone: 320 }
const shares = (a: Pick<Rect, 'x' | 'width'>, b: Pick<Rect, 'x' | 'width'>) => a.x < b.x + b.width && b.x < a.x + a.width
export const overlaps = (a: Rect, b: Rect) => shares(a, b) && a.y < b.y + b.height && b.y < a.y + a.height
export const readingOrder = (a: { id: string; rect: Rect }, b: { id: string; rect: Rect }) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || a.id.localeCompare(b.id)
export const copy = <T>(value: T): T => structuredClone(value)

export function minSpan(panel: Panel, grid: Grid, availableWidth: number): number {
  if (grid.tracks === 1) return 1 // Phone controls wrap rather than causing horizontal scrolling.
  const cell = (availableWidth - (grid.tracks - 1) * grid.gap) / grid.tracks
  const minimum = Math.max(...panel.tabs.map((id) => MIN_WIDTH[id]))
  return Math.max(1, Math.ceil((minimum + grid.gap) / (cell + grid.gap)))
}
export function minHeight(panel: Panel): number {
  return Math.max(...panel.tabs.map((id) => MIN_ROWS[id])) + (panel.tabs.length > 1 ? 1 : 0)
}
// A folded card takes one row, so only a height the operator set has to leave room for the card's content.
export function validRect(rect: Rect, panel: Panel, grid: Grid, availableWidth: number): boolean {
  return [rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) && rect.x >= 0 && rect.y >= 0 &&
    rect.width >= minSpan(panel, grid, availableWidth) && rect.height >= (rect.autoHeight === false ? minHeight(panel) : 1) &&
    rect.height <= MAX_PANEL_HEIGHT && rect.x + rect.width <= grid.tracks && rect.y + rect.height <= MAX_ROWS
}
function free(rect: Rect, placed: Rect[]) { return placed.every((other) => !overlaps(rect, other)) }

export function settle(panels: Panel[], grid: Grid, rects: Record<string, Rect>, reserved: string[] = [], width = DEFAULT_WIDTH.desktop, strictGroup = true): Record<string, Rect> | null {
  const fixed = panels.filter((p) => reserved.includes(p.id)).sort((a, b) => readingOrder({ id: a.id, rect: rects[a.id] }, { id: b.id, rect: rects[b.id] }))
  if (strictGroup && fixed.some((panel, index) => fixed.slice(index + 1).some((other) => overlaps(rects[panel.id], rects[other.id])))) return null
  const rest = panels.filter((p) => !reserved.includes(p.id)).sort((a, b) => readingOrder({ id: a.id, rect: rects[a.id] }, { id: b.id, rect: rects[b.id] }))
  const result: Record<string, Rect> = {}
  for (const panel of [...fixed, ...rest]) {
    const rect = { ...rects[panel.id] }
    if (!validRect(rect, panel, grid, width)) return null
    while (!free(rect, Object.values(result)) && rect.y + rect.height < MAX_ROWS) rect.y++
    if (!free(rect, Object.values(result)) || rect.y + rect.height > MAX_ROWS) return null
    result[panel.id] = rect
  }
  return result
}

export function firstFree(panel: Panel, grid: Grid, placed: Record<string, Rect>, width: number, height?: number): Rect | null {
  const span = minSpan(panel, grid, width)
  if (span > grid.tracks) return null
  const h = height ?? defaultRows(panel.tabs)
  for (let y = 0; y + h <= MAX_ROWS; y++) {
    for (let x = 0; x + span <= grid.tracks; x++) {
      const rect = { x, y, width: span, height: h }
      if (free(rect, Object.values(placed))) return rect
    }
  }
  return null
}

export function scaleLayout(panels: Panel[], source: SizeLayout, grid: Grid, availableWidth: number): SizeLayout | null {
  const { tracks } = grid
  const rects: Record<string, Rect> = {}
  for (const panel of panels) {
    const old = source.rects[panel.id]
    if (!old) return null
    const x = Math.round(old.x * tracks / source.grid.tracks)
    const right = Math.round((old.x + old.width) * tracks / source.grid.tracks)
    const span = Math.max(right - x, minSpan(panel, grid, availableWidth))
    if (span > tracks) return null
    rects[panel.id] = { ...old, x: Math.min(x, tracks - span), width: span }
  }
  const placed = settle(panels, grid, rects, [], availableWidth)
  return placed ? { grid, rects: placed } : null
}

export function layout(view: HomeView, name: ViewName, size: Size, width = DEFAULT_WIDTH[size]): SizeLayout {
  if (view.sizes[size]) {
    const saved = copy(view.sizes[size])
    if (view.panels.every((panel) => validRect(saved.rects[panel.id], panel, saved.grid, width))) return saved
    return scaleLayout(view.panels, saved, HOME_GRID[size], width) ?? saved
  }
  const wider = SIZES.slice(0, SIZES.indexOf(size)).reverse().find((name) => view.sizes[name])
  if (wider) {
    const derived = scaleLayout(view.panels, view.sizes[wider]!, HOME_GRID[size], width)
    if (derived) return derived
  }
  const grid = HOME_GRID[size]
  const defaults = templateRects(name, size)
  const rects: Record<string, Rect> = {}
  const missing: Panel[] = []
  for (const panel of view.panels) {
    if (defaults[panel.id]) rects[panel.id] = defaults[panel.id]
    else missing.push(panel)
  }
  for (const panel of missing) {
    const next = firstFree(panel, grid, rects, width)
    if (next) rects[panel.id] = next
  }
  return scaleLayout(view.panels, { grid, rects }, grid, width) ?? { grid, rects }
}

const RECENT_MIN = 344 // its heading and five and a half files
const liveHeight = (rows: number) => rows * ROW_PITCH - GRID_GAP

/**
 * Stacks the panels, in reading order, at the heights they take now. With `row` 1 and `gap` 0 that's in edit rows, and
 * with ROW_PITCH and GRID_GAP in pixels. A panel without a height isn't shown and takes no room. `gaps` keeps the empty
 * rows the operator left above a panel, counted from the cards before it.
 */
function stack(panels: { id: string; rect: Rect }[], tracks: number, heights: Record<string, number>, gaps: boolean, row: number, gap: number): LiveCard[] {
  const before = Array<number>(tracks).fill(0)
  const after = [...before]
  return panels.map(({ id, rect }) => {
    const end = rect.x + rect.width
    const empty = gaps ? rect.y - Math.max(...before.slice(rect.x, end)) : 0
    const y = Math.max(...after.slice(rect.x, end)) + empty * row
    const height = heights[id] ?? 0
    before.fill(rect.y + rect.height, rect.x, end)
    if (height) after.fill(y + height + gap, rect.x, end)
    else if (gaps) after.fill(y, rect.x, end)
    return { id, y, height }
  })
}

/**
 * How tall each shown card is, in pixels. A card is as tall as its content, or as the operator made it. In Home's own
 * arrangements, Recent files and an open Console, which scroll, take what's left of their column down to the longest one.
 */
function cardHeights(panels: ResolvedPanel[], tracks: number, measured: HomeMeasurements, saved: boolean, size: Size): Record<string, number> {
  const heights: Record<string, number> = {}
  const open = (id: string) => measured[id] && !measured[id].folded
  for (const { id, rect, heightMode } of panels) {
    if (!measured[id]) continue
    const content = measured[id].height
    if (heightMode === 'cells') heights[id] = liveHeight(rect.height)
    else if (id !== 'recent' || size === 'phone' || !open(id)) heights[id] = content
    else heights[id] = Math.min(content, saved ? liveHeight(rect.height) : RECENT_MIN)
  }
  if (saved) return heights
  const fill = (id: string, most: number) => {
    const own = panels.find((panel) => panel.id === id)
    if (!own || !open(id)) return
    const cards = stack(panels, tracks, heights, false, ROW_PITCH, GRID_GAP)
    const ends = (list: LiveCard[]) => Math.max(0, ...list.map(({ y, height }) => y + height))
    const room = ends(cards) - ends(cards.filter((_, i) => shares(panels[i].rect, own.rect)))
    heights[id] = Math.min(most, heights[id] + room)
  }
  fill('recent', measured.recent?.height ?? 0)
  fill('console', liveHeight(MAX_PANEL_HEIGHT))
  return heights
}

export function resolveHome(view: HomeView, name: ViewName, size: Size, width = DEFAULT_WIDTH[size], measured?: HomeMeasurements): ResolvedHome {
  const current = layout(view, name, size, width)
  const { tracks } = current.grid
  const saved = SIZES.slice(0, SIZES.indexOf(size) + 1).some((wider) => view.sizes[wider])
  const panels = view.panels.filter((panel) => current.rects[panel.id]).map((panel) => {
    const rect = { ...current.rects[panel.id] }
    // Only a manual height change or an explicit fit fixes a panel's rows.
    return { ...panel, tabs: [...panel.tabs], rect, heightMode: rect.autoHeight === false ? 'cells' as const : 'intrinsic' as const }
  }).sort(readingOrder)
  if (!measured) return { grid: current.grid, panels, live: panels.map(({ id, rect }) => ({ id, y: rect.y * ROW_PITCH, height: liveHeight(rect.height) })) }
  const heights = cardHeights(panels, tracks, measured, saved, size)
  const live = stack(panels, tracks, heights, saved, ROW_PITCH, GRID_GAP)
  const rows: Record<string, number> = {}
  for (const panel of panels) {
    const { id, rect, heightMode, tabs } = panel
    if (!measured[id]) continue
    const fitted = measured[id].folded ? 1 : fitRows(heights[id], panel) ?? rect.height
    // A wider first frame fits the camera's reserved rows, so a late one doesn't move the other cards' rows.
    rows[id] = heightMode === 'cells' ? rect.height : saved && tabs.length === 1 && tabs[0] === 'camera' ? Math.max(rect.height, fitted) : fitted
  }
  const placed = stack(panels, tracks, rows, saved, 1, 0)
  for (const [i, { id, y }] of placed.entries()) {
    panels[i].rect.y = y
    if (rows[id]) panels[i].rect.height = rows[id]
  }
  place(panels, current.grid, measured, width)
  return { grid: current.grid, panels, live }
}
// A disconnected camera or Spoolman still owns a slot, never a visible card's slot.
function place(panels: ResolvedPanel[], grid: Grid, measured: HomeMeasurements, width: number) {
  const rects = Object.fromEntries(panels.map(({ id, rect }) => [id, rect]))
  const placed = settle(panels, grid, rects, panels.filter((panel) => measured[panel.id]).map((panel) => panel.id), width)
  if (placed) for (const panel of panels) panel.rect = placed[panel.id]
  panels.sort(readingOrder)
}
export function fitRows(height: number, panel: Panel): number | null {
  if (!Number.isFinite(height) || height <= 0) return null
  return Math.max(minHeight(panel), Math.min(MAX_PANEL_HEIGHT, Math.ceil((height + GRID_GAP) / ROW_PITCH)))
}
