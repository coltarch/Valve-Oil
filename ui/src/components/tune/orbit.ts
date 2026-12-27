// The orbit projection the 3D charts share (the bed mesh's surface and phase correction's vibration landscape): a point
// in a box normalised to about ±0.5, turned by azimuth and tilted by elevation, with a little perspective, and the
// canvas drawing, turning, zooming, and theme redraws both use.
import { useEffect, useRef, type Dispatch, type PointerEvent, type RefObject, type SetStateAction } from 'react'
import { useHeldReading } from '../chart'

export type OrbitView = { az: number; el: number; zoom: number }
export type Projected = { sx: number; sy: number; depth: number }

/** A normalised point (xn, yn across, zn up) on a canvas of the given size. */
export function orbitProject(xn: number, yn: number, zn: number, view: OrbitView, width: number, height: number): Projected {
  const a = (view.az * Math.PI) / 180
  const e = (view.el * Math.PI) / 180
  const x1 = xn * Math.cos(a) - yn * Math.sin(a)
  const y1 = xn * Math.sin(a) + yn * Math.cos(a)
  const up = zn * Math.cos(e) + y1 * Math.sin(e)
  const depth = zn * Math.sin(e) - y1 * Math.cos(e)
  // A little perspective, so the box doesn't look inside out.
  const p = 3.2 / (3.2 - depth)
  // Fits the box's bounding sphere, so it stays the same size as it turns, with room for the axis labels.
  const scale = ((Math.min(width, height * 1.3) - 56) / 2 / 0.86) * view.zoom * p
  return { sx: width / 2 + x1 * scale, sy: height / 2 + 6 - up * scale, depth }
}

type Point = { sx: number; sy: number }

/** A line from a to b in the current stroke style. */
export function seg(ctx: CanvasRenderingContext2D, a: Point, b: Point) {
  ctx.beginPath()
  ctx.moveTo(a.sx, a.sy)
  ctx.lineTo(b.sx, b.sy)
  ctx.stroke()
}

/** A closed path through the points, to fill or stroke. */
export function shape(ctx: CanvasRenderingContext2D, pts: Point[]) {
  ctx.beginPath()
  pts.forEach((p, i) => (i ? ctx.lineTo(p.sx, p.sy) : ctx.moveTo(p.sx, p.sy)))
  ctx.closePath()
}

/** A canvas sized to its box and cleared, with a context drawing in CSS pixels; null without a canvas. */
export function startCanvas(c: HTMLCanvasElement | null, width: number, height: number) {
  const ctx = c?.getContext('2d')
  if (!c || !ctx) return null
  const dpr = window.devicePixelRatio || 1
  // The backing store is sized only when it changes, since a reassignment clears and reallocates it.
  const W = Math.max(1, Math.round(width * dpr))
  const H = Math.max(1, Math.round(height * dpr))
  if (c.width !== W) c.width = W
  if (c.height !== H) c.height = H
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)
  return { ctx, dpr }
}

type XY = { x: number; y: number }
/** The fingers or the mouse button down on a 3D chart. `pinch` is how far apart two fingers were last. */
export type OrbitDrag = { downX: number; downY: number; pointers: Map<number, XY>; pinch: number | null; pinched: boolean }
type Press = Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>
type SetView = Dispatch<SetStateAction<OrbitView>>

const zoomBy = (setView: SetView, factor: number) => setView((v) => ({ ...v, zoom: Math.min(3, Math.max(0.5, v.zoom * factor)) }))

/** A pointer pressed on the chart: the drag it starts or joins. */
export function pressOrbit(d: OrbitDrag | null, e: Press): OrbitDrag {
  const drag = d ?? { downX: e.clientX, downY: e.clientY, pointers: new Map<number, XY>(), pinch: null, pinched: false }
  drag.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  drag.pinch = null
  return drag
}

/** Turns the view with one pointer and zooms it with two. False when the pointer isn't pressed on the chart. */
export function moveOrbit(d: OrbitDrag | null, e: Press, setView: SetView): boolean {
  const last = d?.pointers.get(e.pointerId)
  if (!d || !last) return false
  d.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  if (d.pointers.size === 2) {
    const [p, q] = [...d.pointers.values()]
    const apart = Math.hypot(p.x - q.x, p.y - q.y)
    if (d.pinch) zoomBy(setView, apart / d.pinch)
    d.pinch = apart
    d.pinched = true
  } else if (d.pointers.size === 1) {
    const dx = e.clientX - last.x
    const dy = e.clientY - last.y
    setView((v) => ({ ...v, az: v.az + dx * 0.45, el: Math.min(89, Math.max(5, v.el + dy * 0.35)) }))
  }
  return true
}

/** A pointer let go: what's left of the drag, and whether it was a tap rather than a turn or a pinch. */
export function releaseOrbit(d: OrbitDrag | null, e: Press): { drag: OrbitDrag | null; tap: boolean } {
  if (!d) return { drag: null, tap: false }
  const tap = !d.pinched && d.pointers.size === 1 && Math.hypot(e.clientX - d.downX, e.clientY - d.downY) < 6
  d.pointers.delete(e.pointerId)
  d.pinch = null
  return { drag: d.pointers.size ? d : null, tap }
}

/**
 * Zoom with Ctrl or ⌘ and the wheel, or a trackpad's pinch, which browsers send as Ctrl and small steps. The wheel alone
 * scrolls the page. React's onWheel is passive, so it can't keep the browser from zooming the page instead.
 */
export function useWheelZoom(canvas: RefObject<HTMLCanvasElement | null>, setView: SetView) {
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      zoomBy(setView, Math.exp(-e.deltaY * (Math.abs(e.deltaY) < 40 ? 0.01 : 0.0015)))
    }
    c.addEventListener('wheel', onWheel, { passive: false })
    return () => c.removeEventListener('wheel', onWheel)
  }, [canvas, setView])
}

/**
 * The canvas's pointer handlers: turning, pinching, and `setHover` with the point `pick` finds under a mouse or a
 * finger's tap, which reads it until a tap elsewhere. A double click calls `reset`. `dragging` is the drag under way.
 */
export function useOrbitPointer<H>(setView: SetView, pick: (x: number, y: number) => H | null, setHover: (h: H | null) => void, reset: () => void) {
  const dragging = useRef<OrbitDrag | null>(null)
  const hold = useHeldReading(() => setHover(null))
  const read = (e: PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    setHover(pick(e.clientX - r.left, e.clientY - r.top))
  }
  const pointer = {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      e.currentTarget.setPointerCapture(e.pointerId)
      dragging.current = pressOrbit(dragging.current, e)
      setHover(null)
    },
    onPointerMove: (e: PointerEvent<HTMLElement>) => {
      if (!moveOrbit(dragging.current, e, setView) && e.pointerType === 'mouse') read(e)
    },
    onPointerUp: (e: PointerEvent<HTMLElement>) => {
      const { drag, tap } = releaseOrbit(dragging.current, e)
      dragging.current = drag
      if (e.pointerType !== 'touch' || !tap) return
      hold(e.currentTarget)
      read(e)
    },
    onPointerCancel: () => void (dragging.current = null),
    onPointerLeave: (e: PointerEvent<HTMLElement>) => e.pointerType !== 'touch' && setHover(null),
    onDoubleClick: reset,
  }
  return { dragging, pointer }
}
