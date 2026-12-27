import { useId } from 'react'
import { qidiColorNearBackground } from '../qidi/qidi-box'
import type { QidiBoxSlot } from '../state/box'
import { t } from '../i18n'

const isDark = () => document.documentElement.classList.contains('dark')

type Slot = Pick<QidiBoxSlot, 'label' | 'present' | 'color' | 'reading'>

/**
 * How far out the filament reaches on a spool drawn with radius `r`: what's `left` covers its share of a full spool's
 * area. The least left still shows its color, and an empty spool has none. One whose use isn't known is full. The VO
 * screen draws spools by the same rule (draw_spool).
 */
export function woundRadius(r: number, left: number | null | undefined): number {
  const hub = r * 0.38
  const rim = r - 3
  if (left == null) return rim
  if (left <= 0) return 0
  return Math.min(rim, Math.max(hub + r * 0.08, Math.sqrt(hub ** 2 + left * (rim ** 2 - hub ** 2))))
}

/** A spool drawn at (cx, cy) inside an SVG: the filament `left` on it (0 to 1) in its color, winding rings, and the slot label on the hub. */
export function SpoolGlyph({ slot, cx, cy, r, loaded, label = true, left }: { slot: Slot; cx: number; cy: number; r: number; loaded?: boolean; label?: boolean; left?: number | null }) {
  const gid = useId()
  const fs = Math.max(8, Math.round(r * 0.42))
  const text = (weight: number, fill: string) =>
    label && (
      <text x={cx} y={cy + fs * 0.36} textAnchor="middle" fontSize={fs} fontWeight={weight} fill={fill}>
        {slot.label}
      </text>
    )
  if (!slot.present || !slot.color) {
    return (
      <g>
        <circle cx={cx} cy={cy} r={r - 2} fill="none" stroke={slot.present ? 'var(--ink-3)' : 'var(--line-strong)'} strokeWidth={1.5} strokeDasharray={slot.present ? undefined : '4 4'} />
        {text(650, 'var(--ink-3)')}
        {slot.reading && <ReadingRing cx={cx} cy={cy} r={r + 1} />}
      </g>
    )
  }
  const light = parseInt(slot.color.slice(1), 16) > 0x999999
  const outline = qidiColorNearBackground(slot.color, isDark())
  const wound = woundRadius(r, left)
  return (
    <g>
      <defs>
        <radialGradient id={gid} cx=".35" cy=".3" r=".8">
          <stop offset="0" stopColor="#fff" stopOpacity=".5" />
          <stop offset=".6" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
      </defs>
      {left != null && left < 1 && <circle cx={cx} cy={cy} r={r - 3} fill="var(--surface)" stroke="var(--line-strong)" strokeWidth={1.5} />}
      {wound > 0 && (
        <>
          <circle cx={cx} cy={cy} r={wound} fill={slot.color} stroke={outline ? 'var(--ink-3)' : 'none'} strokeWidth={outline ? 1.2 : 0} />
          <circle cx={cx} cy={cy} r={wound} fill={`url(#${gid})`} opacity={0.5} />
        </>
      )}
      {[0, 1, 2, 3].map((i) => r * (0.44 + i * 0.11)).filter((at) => at < wound).map((at) => (
        <circle key={at} cx={cx} cy={cy} r={at} fill="none" stroke={light ? '#0002' : '#fff2'} />
      ))}
      {/* An empty spool has only its rim and hub, which its outline shows. */}
      <circle cx={cx} cy={cy} r={r * 0.38} fill="var(--surface)" stroke={wound ? 'none' : 'var(--line-strong)'} strokeWidth={1.5} />
      {text(700, 'var(--ink)')}
      {loaded && <circle cx={cx} cy={cy} r={r + 1} fill="none" stroke="var(--accent)" strokeWidth={1.5} strokeDasharray="3 3" />}
      {slot.reading && <ReadingRing cx={cx} cy={cy} r={r + 1} />}
    </g>
  )
}

function ReadingRing({ cx, cy, r }: { cx: number; cy: number; r: number }) {
  return (
    <circle cx={cx} cy={cy} r={r} fill="none" stroke="var(--orange)" strokeWidth={2} strokeDasharray="9 6" className="spin" style={{ transformOrigin: `${cx}px ${cy}px` }}>
      <title>{t('box.spool.reading')}</title>
    </circle>
  )
}

export function Spool({ slot, size = 44, loaded, label, left }: { slot: Slot; size?: number; loaded?: boolean; label?: boolean; left?: number | null }) {
  const pad = 3
  return (
    <svg width={size + pad * 2} height={size + pad * 2} viewBox={`${-pad} ${-pad} ${size + pad * 2} ${size + pad * 2}`} aria-hidden className="flex-none overflow-visible">
      <SpoolGlyph slot={slot} cx={size / 2} cy={size / 2} r={size / 2} loaded={loaded} label={label} left={left} />
    </svg>
  )
}
