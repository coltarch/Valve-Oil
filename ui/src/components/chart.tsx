// What the app's charts share: their axis labels, reading a chart under a mouse or a finger, and where the reading goes.
// The readout itself is ui.tsx's ChartTip.
import { useCallback, useEffect, useLayoutEffect, useRef, type PointerEvent, type ReactNode, type SVGProps } from 'react'
import { ChartTip } from './ui'

/** The pointer's x across the chart it moves over. */
export const pointerX = (e: { clientX: number; currentTarget: Element }) => e.clientX - e.currentTarget.getBoundingClientRect().left

/** An axis's tick or title, in the charts' small grey figures. */
export const AxisText = (props: SVGProps<SVGTextElement>) => <text fontSize={10.5} fill="var(--ink-3)" className="num" {...props} />

/** Where a readout beside `x` goes: right of it in the chart's left half, left of it in the right half. */
export const beside = (x: number, width: number) => (x > width / 2 ? { right: width - x + 12 } : { left: x + 12 })

/**
 * Keeps a reading a finger asked for until the next tap elsewhere, which calls `clear`. Returns the function that holds
 * it, given the chart. A swipe elsewhere scrolls the page and leaves the reading.
 */
export function useHeldReading(clear: () => void) {
  const chart = useRef<Element | null>(null)
  const latest = useRef(clear)
  latest.current = clear
  useEffect(() => {
    const onUp = (e: Event) => {
      if (!chart.current || (e.target instanceof Node && chart.current.contains(e.target))) return
      chart.current = null
      latest.current()
    }
    // Before the tapped chart reads its own point, since charts can share a reading.
    document.addEventListener('pointerup', onUp, true)
    return () => document.removeEventListener('pointerup', onUp, true)
  }, [])
  return useCallback((el: Element) => void (chart.current = el), [])
}

/**
 * A chart's pointer handlers. `read` gets the pointer's place in the chart, and null once there's nothing to read. A
 * mouse reads what it's over. A finger reads where it taps or drags sideways, and the reading stays until a tap
 * elsewhere. The chart needs `touch-pan-y`, so a swipe up or down scrolls the page and reads nothing.
 */
export function useChartPointer(read: (at: { x: number; y: number } | null) => void) {
  const hold = useHeldReading(() => read(null))
  const at = (e: PointerEvent<Element>) => {
    const box = e.currentTarget.getBoundingClientRect()
    if (e.pointerType === 'touch') hold(e.currentTarget)
    read({ x: e.clientX - box.left, y: e.clientY - box.top })
  }
  return {
    onPointerMove: at,
    onPointerUp: (e: PointerEvent<Element>) => e.pointerType === 'touch' && at(e),
    onPointerLeave: (e: PointerEvent<Element>) => e.pointerType !== 'touch' && read(null),
  }
}

/**
 * Where a readout `tip` wide goes in a chart `width` wide: 12 px right of what it reads (`from` to `to`) in the chart's
 * left half, left of it in the right half, and moved in from the chart's edges.
 */
export function tipLeft(from: number, to: number, tip: number, width: number) {
  const left = (from + to) / 2 > width / 2 ? from - 12 - tip : to + 12
  return Math.max(0, Math.min(left, width - tip))
}

/** A readout beside what it reads, inside the chart it's drawn over. Its text wraps where it's wider than the chart. */
export function PlacedTip({ from, to = from, width, top, children }: { from: number; to?: number; width: number; top: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const tip = box.current?.firstElementChild as HTMLElement | null
    if (tip) tip.style.left = `${tipLeft(from, to, tip.offsetWidth, width)}px`
  })
  return (
    <div ref={box} className="contents">
      <ChartTip className="w-max max-w-full" style={{ top }}>
        {children}
      </ChartTip>
    </div>
  )
}
