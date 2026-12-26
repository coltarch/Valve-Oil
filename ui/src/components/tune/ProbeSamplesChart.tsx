import { useState } from 'react'
import { sampleScale } from './calibrate'
import { useWidth } from './common'
import { signed } from './chart'
import { AxisText, PlacedTip, useChartPointer } from '../chart'
import { t } from '../../i18n'

const HEIGHT = 260
const LEFT = 58
const RIGHT = 16
const TOP = 14
const BOTTOM = 30

/**
 * PROBE_ACCURACY's samples in the order they were taken, as µm above or below their median, with the spread between
 * the lowest and highest shaded and those two marked.
 */
export function ProbeSamplesChart({ points }: { points: number[] }) {
  const [wrap, width] = useWidth<HTMLDivElement>()
  const [hover, setHover] = useState<number | null>(null)
  const sorted = [...points].sort((a, b) => a - b)
  const mid = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
  const um = points.map((p) => (p - mid) * 1000)
  const lo = Math.min(...um)
  const hi = Math.max(...um)
  const { step, limit } = sampleScale(um)
  const plotW = Math.max(100, width - LEFT - RIGHT)
  const plotH = HEIGHT - TOP - BOTTOM
  const sx = (i: number) => LEFT + (points.length > 1 ? (i / (points.length - 1)) * plotW : plotW / 2)
  const sy = (v: number) => TOP + plotH * (1 - (v + limit) / (2 * limit))
  const yTicks: number[] = []
  for (let v = -limit; v <= limit + 1e-9; v += step) yTicks.push(Math.round(v * 1000) / 1000)
  // Sample numbers along the bottom, at least 36 px apart, always the first and the last.
  const every = Math.max(1, Math.ceil(36 / (plotW / Math.max(1, points.length - 1))))
  const xTicks = points.map((_, i) => i).filter((i) => i === 0 || i === points.length - 1 || (i % every === 0 && points.length - 1 - i >= every / 2))
  const sign = (v: number, digits = 0) => signed(Number(v.toFixed(digits)), digits)
  const pointer = useChartPointer((at) => {
    const i = at && points.length > 1 ? Math.round(((at.x - LEFT) / plotW) * (points.length - 1)) : 0
    setHover(at && at.x >= LEFT - 6 && i >= 0 && i < points.length ? i : null)
  })
  const shown = hover != null && hover < um.length ? hover : null
  return (
    <div ref={wrap} className="relative min-w-0 rounded-xl bg-field" style={{ height: HEIGHT, boxShadow: '0 0 0 1px var(--line)' }}>
      <svg width={width} height={HEIGHT} className="block touch-pan-y" role="img" aria-label={t('tune.calibrate.samples_chart')} {...pointer}>
        <rect x={LEFT} y={sy(hi)} width={plotW} height={Math.max(1, sy(lo) - sy(hi))} fill="var(--accent)" fillOpacity={0.1} />
        {yTicks.map((v) => (
          <g key={v}>
            {v !== 0 && <line x1={LEFT} x2={LEFT + plotW} y1={sy(v)} y2={sy(v)} stroke="var(--line)" />}
            {/* The samples are drawn against their median, so the axis names it where it would say 0. */}
            <AxisText x={LEFT - 8} y={sy(v) + 4} textAnchor="end" {...(v === 0 ? { fontWeight: 600, fill: 'var(--accent-ink)' } : {})}>
              {v === 0 ? t('tune.shared.median') : t('tune.calibrate.axis_um', { v: sign(v) })}
            </AxisText>
          </g>
        ))}
        <line x1={LEFT} x2={LEFT + plotW} y1={sy(0)} y2={sy(0)} stroke="var(--accent)" strokeWidth={1.5} strokeDasharray="6 5" />
        <polyline fill="none" stroke="var(--ink-2)" strokeOpacity={0.4} strokeWidth={1.5} points={um.map((v, i) => `${sx(i)},${sy(v)}`).join(' ')} />
        {um.map((v, i) => {
          const edge = v === lo || v === hi
          return (
            <circle key={i} cx={sx(i)} cy={sy(v)} r={(edge ? 5.5 : 4.5) + (i === shown ? 1.5 : 0)} fill={edge ? 'var(--accent)' : 'var(--ink)'} stroke="var(--field)" strokeWidth={1.5} />
          )
        })}
        {xTicks.map((i) => (
          <AxisText key={i} x={sx(i)} y={HEIGHT - 8} textAnchor="middle">
            {i + 1}
          </AxisText>
        ))}
      </svg>
      {shown != null && (
        <PlacedTip from={sx(shown)} width={width} top={TOP}>
          <span className="num font-semibold">{t('tune.calibrate.sample_tip', { n: shown + 1, off: sign(um[shown], 1) })}</span>
        </PlacedTip>
      )}
    </div>
  )
}
