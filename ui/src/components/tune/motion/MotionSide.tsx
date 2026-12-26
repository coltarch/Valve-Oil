// What Motion shows beside a tool's main area, and where each part goes when the two share one column.
import type { ReactNode } from 'react'
import { useMedia } from '../../../lib/browser'
import { TuneCamera } from '../TuneCamera'
import { ResultRow } from './ResultScreen'
import { fmtDateTime } from '../bed-soak-format'

/** Whether a tool's controls have a column of their own, as motion.css's grid does. */
const useBeside = () => useMedia('(min-width: 64rem)')

/**
 * A tool's controls. In one column they come before the main area, and the camera, what the tool does (`about`) and
 * `after` come at its end.
 */
export function MotionSide({ head, about, after, children }: { head: ReactNode; about?: ReactNode; after?: ReactNode; children?: ReactNode }) {
  const beside = useBeside()
  return (
    <>
      <div className="motion-insp">
        {beside && <TuneCamera />}
        {head}
        {beside && about}
        {children}
        {beside && after}
      </div>
      {!beside && (
        <div className="motion-end">
          <TuneCamera />
          {about}
          {after}
        </div>
      )}
    </>
  )
}

export type PastRun = { key: string; time: number; note: string | null; label?: string }

/** A tool's past runs, newest first. A list where there's a column for it, and otherwise a picker over the run it shows, with no run to pick while none is shown. */
export function PastRuns({ title, empty, runs, shown, onOpen }: { title: string; empty: ReactNode; runs: PastRun[]; shown: string | null; onOpen: (key: string) => void }) {
  const beside = useBeside()
  if (!beside && runs.length && shown == null) return null
  return (
    <>
      <div className="sep" />
      <div className="section-label">{title}</div>
      {!runs.length ? (
        empty
      ) : beside ? (
        <div className="grid gap-1">
          {runs.map((r) => (
            <ResultRow key={r.key} on={shown === r.key} time={r.time} note={r.note} label={r.label} onClick={() => onOpen(r.key)} />
          ))}
        </div>
      ) : (
        <select className="field" aria-label={title} value={shown ?? ''} onChange={(e) => onOpen(e.target.value)}>
          {runs.map((r) => (
            <option key={r.key} value={r.key}>
              {[fmtDateTime(r.time / 1000), r.note].filter(Boolean).join(' · ')}
            </option>
          ))}
        </select>
      )}
    </>
  )
}
