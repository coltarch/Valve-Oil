// A paired printer's card on the Printers page. Its name, state, and progress come from the menu's list, and the rest
// from the printer itself while the card can be seen.
import { useEffect, useRef, useState } from 'react'
import { usePageVisible, useOnScreen } from '../visibility'
import { CameraView } from '../camera/CameraView'
import { streams, type Webcam } from '../camera/webcams'
import { heaterLabel } from '../control/heaters'
import { PrinterLine } from './PrinterMenu'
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
  const base = baseOf(id)
  const [reading, setReading] = useState<Reading | null>(null)
  if (!online && reading) setReading(null)
  useEffect(() => {
    if (!online || !seen) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout>
    // One lost answer doesn't take the camera away, but for the first, as what's shown then can be from long ago.
    let missed = true
    // The cameras are read once each time the card is seen, and the metadata once for each file.
    let cams: Webcam[] | undefined
    let file = ''
    let meta: FileMeta | null = null
    const ask = async (path: string) => {
      if (stopped) return null
      const response = await fetch(`${base}${path}`, { cache: 'no-store', signal: AbortSignal.timeout(ASK_MS) })
      return response.ok ? record(record(await response.json()).result) : null
    }
    const next = async () => {
      try {
        const status = record((await ask(QUERY))?.status) as Status
        const list = cams ? null : await ask('/server/webcams/list')
        if (list) cams = streams(records(list.webcams) as Webcam[])
        const job = jobOf(status)
        const now = isActive(job.state) ? gcodesCandidates(job.filename, [])[0].path : ''
        if (now !== file) {
          meta = now ? ((await ask(`/server/files/metadata?filename=${encodeURIComponent(now)}`)) as FileMeta | null) : null
          file = now
        }
        missed = false
        if (!stopped) setReading({ status, cam: cams?.[0], meta })
      } catch {
        if (!stopped && missed) setReading(null)
        missed = true
      }
      if (!stopped) timer = setTimeout(next, EVERY_MS)
    }
    timer = setTimeout(next, SETTLE_MS)
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [online, seen, base])
  return reading && state === 'klipper' ? { ...reading, status: {} } : reading
}

export function PrinterCard({ printer, printers }: { printer: MenuPrinter; printers: MenuPrinter[] }) {
  const card = useRef<HTMLElement>(null)
  const pageVisible = usePageVisible()
  const onScreen = useOnScreen(card)
  const reading = useReading(printer, pageVisible && onScreen)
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
      <button type="button" className="absolute inset-0 cursor-pointer rounded-[14px] border-0 bg-transparent hover:shadow-[0_0_0_1px_var(--line-strong)]" aria-label={t('tune.phase.open_named', { name: printer.name })} onClick={() => openPrinter(printer.id, '#/')} />
      <div className="pointer-events-none relative grid grid-cols-1 gap-2.5 [&_.fixed]:pointer-events-auto [&_:fullscreen]:pointer-events-auto [&_button]:pointer-events-auto">
        <div className="flex items-center gap-2 font-semibold">
          <PrinterLine printer={printer} printers={printers} />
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
