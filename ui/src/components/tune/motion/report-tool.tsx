// What chopper tuning and phase correction share as two of Motion's tools: the reports in the tool's folder of the
// config root, the screen that shows a running session or a report, and the action that asks before the toolhead moves.
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Download, Square, Trash2 } from 'lucide-react'
import { Loading, Spinner, confirm, Notice, confirmDelete } from '../../ui'
import { attempt } from '../../toast'
import { client } from '../../../state/printer'
import { send } from '../../control/common'
import { useFolder } from '../tune-dirs'
import { confirmedMove, usePrinterFlags } from '../common'
import { fmtDateTime } from '../bed-soak-format'
import { MovesBody } from './Inspector'
import { PathCache, useReads } from './results'
import { Empty } from './ResultScreen'
import { t, type MessageKey } from '../../../i18n'

const ROOT = 'config'

type Entry = { filename: string; path: string; time: number }
type Status = { present: boolean; available: boolean; reason: string | null; active: boolean; progress: { done: number; total: number } | null; message: string; lastError: string | null }

/** The tools' profile and progress files change in place, so they're always read afresh. */
export async function readJson(path: string, cache: RequestCache = 'no-store'): Promise<unknown> {
  const r = await fetch(client.fileUrl(ROOT, path), { cache })
  if (!r.ok) throw new Error(t('tune.phase.read_failed', { status: r.status }))
  return r.json()
}

/** A tool's reports. One is named by its session and never rewritten, so a read is kept by its path, and the browser may keep the file too. */
export const reportCache = <R,>(parse: (raw: unknown) => R | null, notAReport: MessageKey) =>
  new PathCache<R>(async (path) => {
    const report = parse(await readJson(path, 'default'))
    if (!report) throw new Error(t(notAReport))
    return report
  }, 4)

/** progress.json is rewritten after every run; the status's progress says when to read it, not the listing. */
const notListed = (name: string) => name === 'progress.json'

/** The folder's files and reports, and the picked report or the newest, read; none is shown while `hidden`. */
export function useReports<R, E extends Entry>(cache: PathCache<R>, folder: string, entriesOf: (files: { filename: string; modified: number }[]) => E[], picked: string | null, hidden: boolean) {
  const { files } = useFolder(ROOT, folder, notListed)
  const entries = useMemo(() => entriesOf((files ?? []).map((f) => ({ filename: f.name, modified: f.modified }))), [entriesOf, files])
  useEffect(() => {
    if (files) cache.keepOnly(folder, new Set(files.map((f) => f.path)))
  }, [cache, folder, files])
  const shown = hidden ? null : (entries.find((e) => e.path === picked) ?? entries[0] ?? null)
  const loaded = useReads(cache, shown ? [shown.path] : [])
  return { files, entries, shown, loaded, forget: (path: string) => cache.delete(path) }
}
type Reports<R, E extends Entry> = Pick<ReturnType<typeof useReports<R, E>>, 'shown' | 'loaded' | 'forget'>

/** progress.json, fetched again each time the status's progress.done changes while a session runs. */
export function useProgressFile<P>(status: Status, path: string, parse: (raw: unknown) => P | null): P | null {
  const [progress, setProgress] = useState<P | null>(null)
  const done = status.progress?.done ?? null
  useEffect(() => {
    if (!status.active) return
    let live = true
    readJson(path).then(
      (raw) => live && setProgress(parse(raw)),
      () => undefined,
    )
    return () => {
      live = false
    }
  }, [status.active, done, path, parse])
  if (!status.active && progress) setProgress(null)
  return progress
}

/** The tool's screen: `instead` when given, which a running session always is, else the report or why there is none. */
export function ReportScreen<R, E extends Entry>({ icon, title, pill, tag, status, reports, kind, deleteBody, onDeleted, instead, unavailable, notLoaded, tool, children }: {
  icon: ReactNode
  title: string
  pill?: ReactNode
  tag?: ReactNode
  status: Status
  reports: Reports<R, E>
  kind: (e: E) => string
  deleteBody: MessageKey
  onDeleted: () => void
  instead: ReactNode
  unavailable: string
  notLoaded: string
  tool: 'chopper' | 'phase'
  children: (report: R) => ReactNode
}) {
  const { shown, loaded } = reports
  const report = loaded?.results[0]
  const remove = async (entry: E) => {
    if (await confirmDelete(t('tune.phase.delete_title'), t(deleteBody, { name: entry.filename }))) {
      reports.forget(entry.path)
      if (await attempt(async () => (await client.call('server.files.delete_file', { path: `${ROOT}/${entry.path}` }), true))) onDeleted()
    }
  }
  return (
    <div className="motion-screen motion-result">
      <div className="motion-toolbar">
        <span className="motion-tag flex items-center gap-1.5">
          {icon}
          {title}
        </span>
        {pill}
        {shown && <span className="motion-stat num">{`${fmtDateTime(shown.time / 1000)} · ${kind(shown)}`}</span>}
        {tag}
        <span className="flex-1" />
        {shown && (
          <span className="flex items-center gap-1">
            <a className="iconbtn" href={client.fileUrl(ROOT, shown.path)} download={shown.filename} title={t('common.download')} aria-label={t('system.logs.download_named', { name: shown.filename })}>
              <Download size={16} />
            </a>
            <button type="button" className="iconbtn" title={t('common.delete')} aria-label={t('common.delete_named', { name: shown.filename })} onClick={() => remove(shown)}>
              <Trash2 size={16} />
            </button>
          </span>
        )}
      </div>
      {!status.active && status.lastError && <Notice tone="warn" className="mt-3">{status.lastError}</Notice>}
      {instead ? (
        instead
      ) : !status.available ? (
        <Notice tone="tip" className="mt-3">
          {status.present ? (status.reason ?? unavailable) : notLoaded}
        </Notice>
      ) : !shown ? (
        <Empty tool={tool} />
      ) : !loaded ? (
        <Loading className="py-16" />
      ) : !report ? (
        <Notice tone="warn" className="mt-3">{loaded.error}</Notice>
      ) : (
        <div className="pt-2">{children(report)}</div>
      )}
    </div>
  )
}

/** A running session: its title, Stop, how far it is, and its details with the module's message last. */
export function RunCard({ title, status, stopMethod, children }: { title: ReactNode; status: Status; stopMethod: string; children: ReactNode }) {
  const p = status.progress
  const frac = p ? Math.min(1, p.done / p.total) : 0
  const [stopping, setStopping] = useState(false)
  const stop = async () => {
    setStopping(true)
    if (!(await attempt(() => client.call(stopMethod)))) setStopping(false)
  }
  return (
    <div className="grid gap-2 rounded-xl bg-accent-tint px-4 py-3.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <Spinner size={18} />
        <span className="text-[16px] font-bold tracking-tight text-accent-ink">{title}</span>
        <span className="flex-1" />
        <button className="btn btn-sm btn-danger" disabled={stopping} onClick={stop}>
          {stopping ? <Spinner size={12} /> : <Square size={12} />} {stopping ? t('tune.phase.stopping') : t('common.stop')}
        </button>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface" role="progressbar" aria-valuemin={0} aria-valuemax={p?.total ?? 0} aria-valuenow={p?.done ?? 0}>
        <div className="h-full rounded-full bg-accent transition-[width] duration-500" style={{ width: `${frac * 100}%` }} />
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-2">
        {children}
        {status.message && <span>{status.message}</span>}
      </div>
    </div>
  )
}

/** Asks before a command that moves the toolhead, saying that it homes first where X and Y aren't, and sends it. */
export function useConfirmedRun() {
  const { homed } = usePrinterFlags()
  return async (title: string, moves: string, after: string, label: string, command: string) => {
    const script = await confirmedMove(
      confirm({
        title,
        body: (
          <MovesBody>
            <p className="m-0">{homed ? moves : t('tune.phase.homes_first', { moves })}</p>
            <p className="m-0">{after}</p>
          </MovesBody>
        ),
        confirm: label,
      }),
      command,
    )
    if (script) send(script)
  }
}
