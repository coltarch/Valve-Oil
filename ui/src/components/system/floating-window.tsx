// What the windows over any page share, the SSH console's pop-out and the Printer screen: their buttons,
// and dragging them by the title bar or a grip, which a phone, where each is a sheet, doesn't.
import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { createStore, useStore } from '../../lib/store'
import './floating-window.css'

/** A button with an icon, its label shown beside it with `text` where the SSH console's toolbar has room. */
export function WindowButton({ label, icon, onClick, on, pressed, disabled, danger, text }: { label: string; icon: ReactNode; onClick: () => void; on?: boolean; pressed?: boolean; disabled?: boolean; danger?: boolean; text?: boolean }) {
  return (
    <button className={`btn btn-sm ${on ? 'tool-on' : danger ? 'btn-danger' : 'btn-ghost'}`} title={label} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}>
      {icon}
      {text && <span className="ssh-tool-text">{label}</span>}
    </button>
  )
}

/**
 * The pointer handlers for each `kind` of drag of the window `selector` finds. `start` gets the window's place when a drag
 * starts and returns what the drag starts from, `move` gets that and how far the pointer has moved, and `end` stores
 * the place once, where the drag ends. The window renders again when the page resizes, to keep itself on the page.
 */
export function useWindowDrag<K extends string, G>(selector: string, phone: boolean, { start, move, end }: { start: (kind: K, rect: DOMRect, e: PointerEvent) => G; move: (kind: K, start: G, dx: number, dy: number) => void; end: () => void }) {
  const drag = useRef<{ kind: K; x: number; y: number; start: G } | null>(null)
  const [, setViewport] = useState(0)
  useEffect(() => {
    const onResize = () => setViewport((n) => n + 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  const begin = (kind: K) => (e: PointerEvent) => {
    if (phone || (kind === 'move' && (e.target as HTMLElement).closest('button'))) return
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    const rect = (e.currentTarget as HTMLElement).closest(selector)!.getBoundingClientRect()
    drag.current = { kind, x: e.clientX, y: e.clientY, start: start(kind, rect, e) }
  }
  const onMove = (e: PointerEvent) => {
    const d = drag.current
    if (d) move(d.kind, d.start, e.clientX - d.x, e.clientY - d.y)
  }
  const stop = () => {
    if (drag.current) end()
    drag.current = null
  }
  return (kind: K) => ({ onPointerDown: begin(kind), onPointerMove: onMove, onPointerUp: stop, onPointerCancel: stop })
}

const edge = (selector: string, side: 'bottom' | 'right') => Math.ceil(document.querySelector(selector)?.getBoundingClientRect()[side] ?? 0)

/** Where the top bar ends and the rail ends, which these windows keep clear of, so the emergency stop stays in reach. */
export function usePageEdges() {
  const [bar, setBar] = useState(() => edge('.topbar', 'bottom'))
  const [rail, setRail] = useState(() => edge('.rail', 'right'))
  useEffect(() => {
    const observer = new ResizeObserver(() => {
      setBar(edge('.topbar', 'bottom'))
      setRail(edge('.rail', 'right'))
    })
    for (const el of document.querySelectorAll('.topbar, .rail')) observer.observe(el, { box: 'border-box' })
    return () => observer.disconnect()
  }, [])
  return { bar, rail }
}

const front = createStore('')

/** Whether this window is over the other, as the last one opened or pressed is. */
export function useFront(name: string) {
  const isFront = useStore(front, (f) => f === name)
  useEffect(() => front.set(name), [name])
  return { isFront, raise: () => front.set(name) }
}
