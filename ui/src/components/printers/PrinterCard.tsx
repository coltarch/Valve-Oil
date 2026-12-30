// A paired printer's card on the Printers page. Its name, state, and progress come from the menu's list, and the rest
// from the printer itself while the card can be seen.
import { useEffect, useRef, useState } from 'react'
import { usePageVisible, useOnScreen } from '../visibility'
import { CameraView } from '../camera/CameraView'
import { streams, type Webcam } from '../camera/webcams'
import { heaterLabel } from '../control/heaters'
import { printerState } from './PrinterMenu'
import { displayName, fmtDuration, fmtEta } from '../../lib/format'
import { num, record, records } from '../../lib/json'
import { gcodesCandidates, type FileMeta } from '../../state/files'
import { isActive, jobOf, remainingSeconds } from '../../state/job'
import { baseOf, openPrinter, type MenuPrinter } from '../../state/peers'
import { metaOfPlate } from '../../state/plates'
import type { Status } from '../../state/printer'
import { t } from '../../i18n'

const EVERY_MS = 5000
const ASK_MS = 5000
/** Long enough for the browser to say which cards are on screen, so that one below them asks nothing. */
const SETTLE_MS = 100

// A printer without a chamber heater leaves that one empty.
const HEATERS = ['extruder', 'heater_bed', 'heater_generic chamber']
const QUERY = `/printer/objects/query?${['print_stats', 'virtual_sdcard', 'display_status', ...HEATERS].map(encodeURIComponent).join('&')}`

type Reading = { status: Status; cam: Webcam | undefined; meta: FileMeta | null }

/** What the printer itself says while `seen`, or null while it's away. While Klipper is stopped, or the printer doesn't let this page in, there's nothing in it but for the camera. */
function useReading({ id, online, state }: MenuPrinter, seen: boolean): Reading | null {
  const on = online && seen
  const base = baseOf(id)
  const [reading, setReading] = useState<Reading | null>(null)
  // The cameras are read once, and the metadata once for each file.
  const kept = useRef<{ cams?: Webcam[]; file?: string; meta?: FileMeta | null }>({})
  if (!online && reading) setReading(null)
  useEffect(() => {
    if (!on) return
    let stopped = false
    // Another file can have its name since it was last seen.
    kept.current.file = undefined
    // One lost answer doesn't take the camera away, but for the first, as what's shown then can be from long ago.
    let missed = true
    let timer: ReturnType<typeof setTimeout>
    let round: AbortController | undefined
    const ask = async (path: string, signal: AbortSignal) => {
      const response = await fetch(`${base}${path}`, { cache: 'no-store', credentials: 'same-origin', signal })
      return response.ok ? record(record(await response.json()).result) : null
    }
    const read = async (signal: AbortSignal): Promise<Reading> => {
      const status = record((await ask(QUERY, signal))?.status) as Status
      const k = kept.current
      const list = k.cams ? null : await ask('/server/webcams/list', signal)
      if (list) k.cams = streams(records(list.webcams) as Webcam[])
      const job = jobOf(status)
      const file = isActive(job.state) ? gcodesCandidates(job.filename, [])[0].path : ''
      if (file !== k.file) {
        k.meta = file ? ((await ask(`/server/files/metadata?filename=${encodeURIComponent(file)}`, signal)) as FileMeta | null) : null
        k.file = file
      }
      return { status, cam: k.cams?.[0], meta: k.meta ?? null }
    }
    const next = async () => {
      const asking = (round = new AbortController())
      const late = setTimeout(() => asking.abort(), ASK_MS)
      try {
        const answer = await read(asking.signal)
        missed = false
        if (!stopped) setReading(answer)
      } catch {
        if (!stopped && missed) setReading(null)
        missed = true
      }
      clearTimeout(late)
      if (!stopped) timer = setTimeout(next, EVERY_MS)
    }
    timer = setTimeout(next, SETTLE_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
      round?.abort()
    }
  }, [on, base])
  return online && reading && state === 'klipper' ? { ...reading, status: {} } : online ? reading : null
}

export function PrinterCard({ printer }: { printer: MenuPrinter }) {
  const card = useRef<HTMLElement>(null)
  const pageVisible = usePageVisible()
  const onScreen = useOnScreen(card)
  const reading = useReading(printer, pageVisible && onScreen)
  const state = printerState(printer)
  const job = reading && jobOf(reading.status)
  const left = job && isActive(job.state) ? remainingSeconds(job, metaOfPlate(reading.meta, job.plate)) : null
  const temps = HEATERS.flatMap((obj) => {
    const temp = num(reading?.status[obj]?.temperature)
    return temp == null ? [] : [{ obj, temp, target: num(reading?.status[obj]?.target) ?? 0 }]
  })
  return (
    <section ref={card} className="card relative p-3!">
      {/* The whole card is this button. What's over it lets a press through, but for the camera's own buttons and the
          camera in full screen. */}
      <button type="button" className="absolute inset-0 cursor-pointer rounded-[14px] border-0 bg-transparent hover:shadow-[0_0_0_1px_var(--line-strong)]" aria-label={t('printers.overview.open', { name: printer.name })} onClick={() => openPrinter(printer.id, '#/')} />
      <div className="pointer-events-none relative grid grid-cols-1 gap-2.5 [&_.fixed]:pointer-events-auto [&_:fullscreen]:pointer-events-auto [&_button]:pointer-events-auto">
        <div className="flex items-center gap-2 font-semibold">
          <i className="swatch" style={{ background: printer.color ?? 'var(--ink-3)' }} />
          <span className="min-w-0 flex-1 truncate">{printer.name}</span>
          {state && <span className="num flex-none text-[12.5px] font-medium text-ink-3">{state}</span>}
        </div>
        {/* The camera's place, so that opening the page asks only as many printers as fit with theirs. */}
        {printer.online && !reading && <div className="aspect-video" />}
        {reading?.cam && (
          <div className="flex justify-center">
            <CameraView cam={reading.cam} fit base={baseOf(printer.id)} />
          </div>
        )}
        {job && isActive(job.state) && <div className="line-clamp-2 font-semibold wrap-anywhere">{displayName(job.filename)}</div>}
        {printer.online && isActive(printer.state) && (
          <div className={`bar ${printer.state === 'printing' ? 'live' : ''}`}>
            <i style={{ width: `${Math.floor((printer.progress ?? 0) * 1000) / 10}%` }} />
          </div>
        )}
        {left != null && (
          <div className="num text-[12.5px] text-ink-2">
            {t('box.heater.time_left', { time: fmtDuration(left) })} · {t('queue.done_at', { time: fmtEta(left) })}
          </div>
        )}
        {temps.length > 0 && (
          <div className="flex flex-wrap gap-x-3.5 gap-y-1">
            {temps.map(({ obj, temp, target }) => (
              <span key={obj} className={`num text-[13px] font-semibold ${target > 0 ? 'text-accent-ink' : 'text-ink-2'}`}>
                <span className="lbl mr-1">{heaterLabel(obj)}</span>
                {Math.round(temp)}°{target > 0 && ` / ${Math.round(target)}°`}
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
