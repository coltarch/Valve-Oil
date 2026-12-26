// Reading the JSON files Tune's tools write, where a missing or misshapen field reads as absent.

import { num, optionalText, records, text } from '../../lib/json'

export type Json = unknown
export type Obj = Record<string, unknown>

/** A session stamp (20261208-011209) as local time in ms. */
export function sessionTime(session: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})[-_](\d{2})(\d{2})(\d{2})/.exec(session)
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m
  const time = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s)).getTime()
  return Number.isFinite(time) ? time : null
}

/** A direction, 1 or -1, else null. */
export const dirOf = (v: Json): 1 | -1 | null => (v === 1 ? 1 : v === -1 ? -1 : null)

/** The speeds a report left out, with why. */
export const parseSkipped = (v: Json) =>
  records(v).flatMap((s) => {
    const speed = num(s.speed)
    return speed != null ? [{ speed, reason: text(s.reason) }] : []
  })

export type ReportEntry<K extends string> = { kind: K; filename: string; path: string; time: number; session: string }

/** The reports named <kind>-<session>.json in a tool's folder of the config root. */
export function sessionReports<K extends string>(folder: string, ...kinds: K[]) {
  const named = new RegExp(`^(${kinds.join('|')})-(.+)\\.json$`)
  return {
    /** A report path from the status, which may be the printer's absolute path, as one relative to the config root. */
    path(v: string | null): string | null {
      const name = v?.split('/').pop() ?? ''
      return named.test(name) ? `${folder}/${name}` : null
    },
    /** The folder's reports, newest first; its other files are left out. */
    entries: (files: { filename: string; modified: number }[]): ReportEntry<K>[] =>
      files
        .flatMap(({ filename, modified }) => {
          const [, kind, session] = named.exec(filename) ?? []
          return kind ? [{ kind: kind as K, filename, path: `${folder}/${filename}`, time: sessionTime(session) ?? modified * 1000, session }] : []
        })
        .sort((a, b) => b.time - a.time || b.filename.localeCompare(a.filename)),
  }
}

export type SessionStatus = {
  /** False when the object is missing, as on a Klipper without the module. */
  present: boolean
  available: boolean
  reason: string | null
  phase: 'moving' | 'analyzing' | null
  active: boolean
  message: string
  lastError: string | null
}

/** What the status of a tool that measures in sessions says whichever tool it is. */
export function sessionStatus(raw: Obj | undefined): SessionStatus {
  const phase = raw?.phase === 'moving' || raw?.phase === 'analyzing' ? raw.phase : null
  return {
    present: !!raw && Object.keys(raw).length > 0,
    available: !!raw?.available,
    reason: optionalText(raw?.reason),
    phase,
    active: phase != null || !!raw?.active,
    message: text(raw?.message),
    lastError: optionalText(raw?.last_error),
  }
}
