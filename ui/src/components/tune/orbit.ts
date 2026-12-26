// The orbit projection the 3D charts share (the bed mesh's surface and phase correction's vibration landscape): a point
// in a box normalised to about ±0.5, turned by azimuth and tilted by elevation, with a little perspective, and the
// canvas drawing, turning, zooming, and theme redraws both use.
import { useEffect, type Dispatch, type PointerEvent, type RefObject, type SetStateAction } from 'react'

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

/** Sizes a canvas's backing store for the device pixel ratio, only when it changes: a reassignment clears and reallocates it. */
export function sizeCanvas(c: HTMLCanvasElement, width: number, height: number, dpr: number) {
  const W = Math.max(1, Math.round(width * dpr))
  const H = Math.max(1, Math.round(height * dpr))
  if (c.width !== W) c.width = W
  if (c.height !== H) c.height = H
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

/** Calls `fn`, as first given, whenever the theme's class on the page changes the colours. */
export function useThemeChange(fn: () => void) {
  useEffect(() => {
    const mo = new MutationObserver(fn)
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => mo.disconnect()
    // fn as first given, as above. Callers pass a new function each render that does the same thing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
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
