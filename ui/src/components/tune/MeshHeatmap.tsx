import { memo, useState } from 'react'
import { bedCorners, gridX, gridY, meshColor, nearestCell, niceStep, type BedBounds, type MeshGrid, type MeshMarker } from './mesh'
import { useWidth } from './common'
import { signed } from './chart'
import { AxisText, PlacedTip, useChartPointer } from '../chart'
import { t } from '../../i18n'

/**
 * The mesh from above, back of the bed at the top, on the bed's outline. Each point's height shows under the
 * pointer or a tap, and in the cell when there's room. It's no taller than the bed's shape needs at its width. Marked points get an amber ring. The corners are named above and below the bed.
 */
export function MeshHeatmap({ grid, bed, zMin, zMax, markers, height: maxHeight, unit = 'mm' }: { grid: MeshGrid; bed: BedBounds; zMin: number; zMax: number; markers: MeshMarker[]; height: number; unit?: 'mm' | 'µm' }) {
  const [wrap, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<{ row: number; col: number } | null>(null)

  const padL = 34
  // Room for the X ticks and the front corners' names below, and the back corners' above.
  const padB = 42
  const padT = 22
  const padR = 6
  const bedW = bed.maxX - bed.minX || 1
  const bedH = bed.maxY - bed.minY || 1
  const height = Math.min(maxHeight, Math.ceil(((width - padL - padR) / bedW) * bedH + padT + padB))
  const scale = Math.min((width - padL - padR) / bedW, (height - padT - padB) / bedH)
  const plotW = bedW * scale
  const plotH = bedH * scale
  const ox = padL + (width - padL - padR - plotW) / 2
  const sx = (x: number) => ox + (x - bed.minX) * scale
  const sy = (y: number) => padT + plotH - (y - bed.minY) * scale

  // Cells are centred on their grid point and meet halfway to the next, so the edge cells are half cut off by the
  // mesh area; draw them whole, extending past it, to keep every point the same size.
  const dx = (grid.max[0] - grid.min[0]) / (grid.cols - 1)
  const dy = (grid.max[1] - grid.min[1]) / (grid.rows - 1)
  const cw = dx * scale
  const ch = dy * scale
  const gap = cw > 22 && ch > 22 ? 1.5 : 0
  const pointer = useChartPointer((at) => {
    if (!at) return setHover(null)
    const col = Math.floor((at.x - sx(grid.min[0]) + cw / 2) / cw)
    const row = Math.floor((sy(grid.min[1]) + ch / 2 - at.y) / ch)
    setHover((h) => (row < 0 || row >= grid.rows || col < 0 || col >= grid.cols ? null : h?.row === row && h.col === col ? h : { row, col }))
  })
  const showValues = cw >= 38 && ch >= 22
  const marked = new Map<string, string[]>()
  for (const m of markers) {
    const { row, col } = nearestCell(grid, m.x, m.y)
    const k = `${row}:${col}`
    marked.set(k, [...(marked.get(k) ?? []), m.label])
  }
  const fmt = (z: number) => (unit === 'µm' ? signed(z * 1000, 1) : `${z < 0 ? '−' : ''}${Math.abs(z).toFixed(3)}`)
  const ticks = (lo: number, hi: number) => {
    const step = niceStep((hi - lo) / 5 || 1)
    const out: number[] = []
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-6; v += step) out.push(v)
    return out
  }
  const hz = hover ? grid.z[hover.row][hover.col] : null
  const hx = hover ? gridX(grid, hover.col) : 0
  const hy = hover ? gridY(grid, hover.row) : 0

  return (
    <div ref={wrap} className="relative w-full" style={{ height }}>
      <svg width={width} height={height} role="img" aria-label={t('tune.mesh.heatmap_label')} className="touch-pan-y" {...pointer}>
        <rect x={sx(bed.minX)} y={sy(bed.maxY)} width={plotW} height={plotH} rx={6} fill="var(--inset)" stroke="var(--line-strong)" />
        {bedCorners(bed).map((k) => {
          const front = k.y === bed.minY
          return (
            <text key={k.label} x={sx(k.x)} y={front ? padT + plotH + 34 : padT - 8} textAnchor={k.x === bed.minX ? 'start' : 'end'} fontSize={11} fontWeight={600} fill={front ? 'var(--accent-ink)' : 'var(--ink-2)'}>
              {k.label}
            </text>
          )
        })}
        {ticks(bed.minX, bed.maxX).map((x) => (
          <AxisText key={`x${x}`} x={sx(x)} y={padT + plotH + 15} textAnchor="middle">
            {Math.round(x)}
          </AxisText>
        ))}
        {ticks(bed.minY, bed.maxY).map((y) => (
          <AxisText key={`y${y}`} x={ox - 6} y={sy(y) + 4} textAnchor="end">
            {Math.round(y)}
          </AxisText>
        ))}
        {grid.z.map((row, r) =>
          row.map((z, c) => {
            const k = `${r}:${c}`
            const x = sx(gridX(grid, c)) - cw / 2
            const y = sy(gridY(grid, r)) - ch / 2
            const on = hover?.row === r && hover.col === c
            return <Cell key={k} x={x} y={y} cw={cw} ch={ch} gap={gap} color={meshColor(z, zMin, zMax)} text={showValues ? fmt(z) : null} on={on} />
          }),
        )}
        <line x1={sx(bed.minX) + 6} y1={sy(bed.minY)} x2={sx(bed.maxX) - 6} y2={sy(bed.minY)} stroke="var(--accent)" strokeWidth={2} pointerEvents="none" />
        {[...marked.keys()].map((k) => {
          const [r, c] = k.split(':').map(Number)
          const x = sx(gridX(grid, c)) - cw / 2
          const y = sy(gridY(grid, r)) - ch / 2
          const b = Math.max(5, Math.min(9, cw / 4))
          return (
            <g key={`m${k}`} pointerEvents="none">
              <rect x={x + 2} y={y + 2} width={cw - 4} height={ch - 4} rx={3} fill="none" stroke="var(--accent)" strokeWidth={2.5} />
              <circle cx={x + cw - b - 1} cy={y + b + 1} r={b} fill="var(--accent)" />
              <text x={x + cw - b - 1} y={y + b + 4.5} textAnchor="middle" fontSize={10} fontWeight={800} fill="#0b0b0b">
                !
              </text>
            </g>
          )
        })}
      </svg>
      {hover && hz != null && (
        <PlacedTip from={sx(hx) - cw / 2} to={sx(hx) + cw / 2} width={width} top={Math.max(0, sy(hy) - 30)}>
          {marked.get(`${hover.row}:${hover.col}`)?.map((l) => (
            <div key={l} className="mb-0.5 font-semibold text-warn">
              {l}
            </div>
          ))}
          <div className="num text-ink-2">
            X {hx.toFixed(1)} · Y {hy.toFixed(1)}
          </div>
          <div className="num font-bold">
            Z {fmt(hz)} {unit}
          </div>
        </PlacedTip>
      )}
    </div>
  )
}

/** One point's cell. Memoised, so a hover redraws only the cells it leaves and enters. */
const Cell = memo(function Cell({ x, y, cw, ch, gap, color, text, on }: { x: number; y: number; cw: number; ch: number; gap: number; color: string; text: string | null; on: boolean }) {
  return (
    <g>
      <rect x={x + gap / 2} y={y + gap / 2} width={cw - gap} height={ch - gap} rx={gap ? 3 : 0} fill={color} stroke={on ? 'var(--ink)' : 'none'} strokeWidth={1.5} />
      {text != null && (
        <text x={x + cw / 2} y={y + ch / 2 + 4} textAnchor="middle" fontSize={Math.min(12, cw / 4.6)} fontWeight={600} fill={contrast(color)} pointerEvents="none">
          {text}
        </text>
      )}
    </g>
  )
})

/** Dark or light text over a ramp colour. */
function contrast(rgb: string) {
  const [r, g, b] = rgb.match(/\d+/g)!.map(Number)
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#14100a' : '#ffffff'
}
