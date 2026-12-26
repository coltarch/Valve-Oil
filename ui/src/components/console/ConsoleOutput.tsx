import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { lineTone, segments, type ConsoleEntry } from './model'
import { fillCommand } from './store'
import { locale, t } from '../../i18n'

const TONE = {
  command: 'text-accent-ink',
  error: 'text-bad font-semibold',
  info: 'text-ink-2',
  plain: 'text-ink',
} as const

let clock: { locale: string; format: Intl.DateTimeFormat } | null = null
/** A line's time; the format is made once per language rather than for every line. */
function time(t: number) {
  const l = locale()
  if (clock?.locale !== l) clock = { locale: l, format: new Intl.DateTimeFormat(l, { hour: '2-digit', minute: '2-digit', second: '2-digit' }) }
  return clock.format.format(t * 1000)
}

/** One console entry: a sent command (click to send again), or a reply with the commands it names clickable. */
export const ConsoleLineView = memo(function ConsoleLineView({ entry, known, search, showTime }: { entry: ConsoleEntry; known: Set<string>; search?: string; showTime?: boolean }) {
  const error = entry.type === 'response' && entry.message.startsWith('!!')
  return (
    <div className={`console-line flex min-h-6 items-center gap-3 rounded px-1 ${error ? 'bg-bad-tint' : ''}`}>
      {showTime && entry.time > 0 && <span className="hidden flex-none text-ink-3 select-none sm:inline">{time(entry.time)}</span>}
      <div className="min-w-0 flex-1 break-words whitespace-pre-wrap">
        {entry.type === 'command' ? (
          <button type="button" className="console-cmd inline-flex min-h-6 min-w-6 cursor-pointer items-center border-0 bg-transparent text-left font-[inherit] text-accent-ink" onClick={() => fillCommand(entry.message)} title={t('console.put_in_line')}>
            <span className="select-none">$ </span>
            {segments(entry.message, EMPTY, search).map((s, i) => (s.mark ? <mark key={i}>{s.text}</mark> : s.text))}
          </button>
        ) : (
          entry.message.split('\n').map((line, i) => (
            <div key={i} className={`min-h-6 ${TONE[lineTone(entry, line)]}`}>
              {segments(line, known, search).map((s, j) => {
                const text = s.mark ? <mark>{s.text}</mark> : s.text
                return s.command ? (
                  <button key={j} type="button" className="console-cmd inline-flex min-h-6 min-w-6 cursor-pointer items-center border-0 bg-transparent px-1 font-[inherit] text-accent-ink underline decoration-dotted underline-offset-2" onClick={() => fillCommand(s.command!)} title={t('console.put_in_line')}>
                    {text}
                  </button>
                ) : (
                  <span key={j}>{text}</span>
                )
              })}
            </div>
          ))
        )}
      </div>
    </div>
  )
})
const EMPTY = new Set<string>()

/** How close to the latest line, in px, counts as being at it. */
const NEAR = 24

/**
 * Scrollback that follows new lines until you scroll away from them, then offers a way back. Flipped puts the
 * newest line at the top, as Fluidd's Flip layout does.
 */
export function ConsoleOutput({ entries, known, search, flip = false, showTime = true, empty, className = '' }: { entries: ConsoleEntry[]; known: Set<string>; search?: string; flip?: boolean; showTime?: boolean; empty?: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const lines = useRef<HTMLDivElement>(null)
  // Where the output last stood and its size then, which tell an operator's scroll from one the browser makes as the
  // output changes size, and a scroll away from the latest line from one toward it.
  const last = useRef({ top: 0, height: 0, client: 0 })
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  const ordered = flip ? [...entries].reverse() : entries

  const toLatest = useCallback(() => {
    const el = box.current
    if (!el) return
    el.scrollTop = flip ? 0 : el.scrollHeight
    last.current = { top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight }
    pausedRef.current = false
    setPaused(false)
  }, [flip])

  useLayoutEffect(() => {
    if (!pausedRef.current) toLatest()
  }, [entries, toLatest])
  // A new layout starts at the latest line.
  useEffect(() => toLatest(), [flip, toLatest])

  // Lines change height as they come into view, as the window narrows, and as fonts load, and the box does as the
  // command line grows. Each moves the latest line, so the output follows it again, unless it's paused with lines to
  // go back to.
  useEffect(() => {
    const el = box.current
    if (!el || !lines.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (!pausedRef.current || el.scrollHeight - el.clientHeight <= NEAR) toLatest()
    })
    observer.observe(el)
    observer.observe(lines.current)
    return () => observer.disconnect()
  }, [toLatest])

  // Scrolling away from the latest line pauses, and coming back to it follows again.
  const onScroll = () => {
    const el = box.current
    if (!el) return
    const { top, height, client } = last.current
    if (!pausedRef.current && (el.scrollHeight !== height || el.clientHeight !== client)) return toLatest()
    const moved = (el.scrollTop - top) * (flip ? 1 : -1)
    const gap = flip ? el.scrollTop : el.scrollHeight - el.scrollTop - el.clientHeight
    last.current = { top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight }
    const next = moved > 0 ? pausedRef.current || gap > 4 : pausedRef.current && gap > NEAR
    if (next !== pausedRef.current) {
      pausedRef.current = next
      setPaused(next)
    }
  }

  return (
    <div className={`relative min-h-0 ${className}`}>
      <div ref={box} onScroll={onScroll} className="console-out h-full overflow-auto rounded-lg well px-2 py-2 font-mono text-[12px] leading-[1.55]" role="log" aria-live="off">
        <div ref={lines}>
          {ordered.length === 0 && <div className="px-1 text-ink-3">{empty ?? t('console.empty')}</div>}
          {ordered.map((e) => (
            <ConsoleLineView key={e.id} entry={e} known={known} search={search} showTime={showTime} />
          ))}
        </div>
      </div>
      {paused && (
        <button type="button" className="btn btn-sm absolute right-3 shadow-lg" style={flip ? { top: 10 } : { bottom: 10 }} onClick={toLatest}>
          {flip ? <ArrowUp size={14} /> : <ArrowDown size={14} />} {t('console.scroll_latest')}
        </button>
      )}
    </div>
  )
}
