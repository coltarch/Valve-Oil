// Animations for the Phase correction card: each runs once when its chart opens or on request, never loops, and is
// skipped (shown at its end) when the browser asks for reduced motion.
import { useCallback, useEffect, useRef, useState } from 'react'

export const prefersReducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)

/**
 * A value going from 0 to 1 over `ms` after `delayMs`, eased, run once on mount and again whenever `key` changes or
 * `replay()` is called. Under reduced motion it is 1 at once.
 */
export function useTween(ms: number, key: unknown = null, delayMs = 0, ease: (t: number) => number = easeInOut): [number, () => void] {
  const [t, setT] = useState(() => (prefersReducedMotion() ? 1 : 0))
  const [run, setRun] = useState(0)
  const easing = useRef(ease)
  easing.current = ease
  useEffect(() => {
    if (prefersReducedMotion()) {
      setT(1)
      return
    }
    setT(0)
    return animate(ms, delayMs, (u) => setT(easing.current(u)))
  }, [ms, delayMs, key, run])
  const replay = useCallback(() => setRun((r) => r + 1), [])
  return [t, replay]
}

/** Calls `draw` each frame with 0 to 1 over `ms`, starting after `delayMs`; returns what cancels it. */
export function animate(ms: number, delayMs: number, draw: (u: number) => void): () => void {
  let start = 0
  let frame = 0
  const step = (now: number) => {
    if (!start) start = now
    const u = Math.min(1, Math.max(0, (now - start) / ms))
    draw(u)
    if (u < 1) frame = requestAnimationFrame(step)
  }
  const begin = () => (frame = requestAnimationFrame(step))
  // Nothing moves during the delay, so no frame is asked for until it ends.
  const wait = delayMs > 0 ? setTimeout(begin, delayMs) : void begin()
  return () => {
    clearTimeout(wait)
    cancelAnimationFrame(frame)
  }
}

