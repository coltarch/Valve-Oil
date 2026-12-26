import { HOME_GRID, type HomeView, type Panel, type Rect, type Size, type ViewName, type WidgetId } from './types'

// Initial spans before the mounted cards can be measured.
const WIDGET_ROWS: Record<WidgetId, number> = {
  print: 5, temperatures: 5, camera: 4, filament: 5, toolhead: 7,
  outputs: 4, spoolman: 4, recent: 5, macros: 4, console: 5,
}
export const MIN_ROWS: Record<WidgetId, number> = {
  print: 3, temperatures: 3, camera: 2, filament: 3, toolhead: 3,
  outputs: 2, spoolman: 2, recent: 2, macros: 1, console: 1,
}
export const MIN_WIDTH: Record<WidgetId, number> = {
  print: 230, temperatures: 230, camera: 260, filament: 230, toolhead: 263,
  outputs: 230, spoolman: 220, recent: 220, macros: 220, console: 240,
}
const normal = ['camera', 'print', 'filament', 'spoolman', 'outputs', 'toolhead', 'temperatures', 'recent', 'macros', 'console'] as const
const compact = ['print', 'temperatures', 'camera', 'filament', 'toolhead', 'outputs', 'spoolman', 'recent', 'tools'] as const

function templatePanels(name: ViewName): Panel[] {
  return (name === 'normal' ? normal : compact).map((id) => id === 'tools'
    ? { id, tabs: ['macros', 'console'] }
    : { id, tabs: [id] })
}

export function defaultRows(tabs: readonly WidgetId[]) {
  return Math.max(...tabs.map((tab) => WIDGET_ROWS[tab])) + (tabs.length > 1 ? 1 : 0)
}

// Each view's columns, left to right, under the camera where it spans several. A phone stacks the view's own order.
const COLUMNS: Record<ViewName, Record<Exclude<Size, 'phone'>, { camera?: { at: number; span: number }; columns: string[][] }>> = {
  normal: {
    desktop: { camera: { at: 0, span: 2 }, columns: [['filament', 'spoolman'], ['outputs'], ['toolhead', 'temperatures'], ['print', 'recent', 'macros', 'console']] },
    laptop: { camera: { at: 0, span: 2 }, columns: [['filament', 'spoolman'], ['outputs', 'recent'], ['print', 'toolhead', 'temperatures', 'macros', 'console']] },
    tablet: { camera: { at: 0, span: 2 }, columns: [['print', 'filament', 'spoolman', 'outputs'], ['toolhead', 'temperatures', 'recent', 'macros', 'console']] },
  },
  compact: {
    desktop: { camera: { at: 2, span: 2 }, columns: [['print', 'filament', 'spoolman'], ['temperatures', 'toolhead', 'tools'], ['outputs'], ['recent']] },
    laptop: { columns: [['print', 'filament', 'spoolman'], ['temperatures', 'toolhead', 'tools'], ['camera', 'outputs', 'recent']] },
    tablet: { columns: [['print', 'camera', 'filament', 'spoolman', 'recent'], ['temperatures', 'toolhead', 'outputs', 'tools']] },
  },
}

export function templateRects(name: ViewName, size: Size): Record<string, Rect> {
  const rects: Record<string, Rect> = {}
  const put = (id: string, x: number, y: number, width: number) => {
    const tabs = id === 'tools' ? ['macros', 'console'] as const : [id as WidgetId]
    rects[id] = { x, y, width, height: defaultRows(tabs) }
    return rects[id].y + rects[id].height
  }
  if (size === 'phone') {
    let y = 0
    for (const id of name === 'normal' ? normal : compact) y = put(id, 0, y, 1)
    return rects
  }
  const { camera, columns } = COLUMNS[name][size]
  const span = HOME_GRID[size].tracks / columns.length
  const under = camera ? put('camera', camera.at * span, 0, camera.span * span) : 0
  columns.forEach((ids, column) => {
    let y = camera && column >= camera.at && column < camera.at + camera.span ? under : 0
    for (const id of ids) y = put(id, column * span, y, span)
  })
  return rects
}

export function builtIn(name: ViewName): HomeView {
  return {
    panels: templatePanels(name),
    settings: { recent: { rows: name === 'compact' ? 5 : 20 }, console: { timestamps: false, lines: 150 } },
    sizes: {},
  }
}
