import { useLayoutEffect, useRef, type RefObject } from 'react'
import { usePopup } from './browser'

const EDGE = 8
const GAP = 4

/**
 * Where a popup goes in a window of `view`'s size: under its button when it fits there or has the most room there, else
 * above it, lined up with the button's `align` side and moved in from the window's edges. `maxHeight` is the room it has,
 * and a popup taller than that scrolls. One too wide to fit keeps its left edge, where its labels start.
 */
export function popupPlace(button: { left: number; right: number; top: number; bottom: number }, popup: { width: number; height: number }, view: { width: number; height: number }, align: 'left' | 'right') {
  const below = view.height - EDGE - button.bottom - GAP
  const above = button.top - GAP - EDGE
  const up = popup.height > below && above > below
  const maxHeight = Math.max(120, Math.floor(up ? above : below))
  const left = align === 'right' ? button.right - popup.width : button.left
  return {
    left: Math.max(EDGE, Math.min(left, view.width - EDGE - popup.width)),
    top: up ? button.top - GAP - Math.min(popup.height, maxHeight) : button.bottom + GAP,
    maxHeight,
  }
}

/**
 * Draws an open popup over the whole page, beside the button it belongs to. The popup stays where it is in the document,
 * with `popover="manual"` and the `anchored` class, and the browser draws it above everything, so no card, list, or
 * dialog around the button can cut it off. It follows its button as the page scrolls or resizes.
 */
export function useAnchored(open: boolean, button: RefObject<HTMLElement | null>, popup: RefObject<HTMLElement | null>, align: 'left' | 'right' = 'right') {
  useLayoutEffect(() => {
    const anchor = button.current
    const el = popup.current
    if (!open || !anchor || !el) return
    // A browser without popovers still gets a fixed one, which most cards don't clip.
    el.showPopover?.()
    const place = () => {
      const at = popupPlace(anchor.getBoundingClientRect(), { width: el.offsetWidth, height: el.scrollHeight }, { width: document.documentElement.clientWidth, height: window.innerHeight }, align)
      el.style.left = `${at.left}px`
      el.style.top = `${at.top}px`
      el.style.maxHeight = `${at.maxHeight}px`
    }
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Node && el.contains(e.target))) place()
    }
    place()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    observer?.observe(el)
    observer?.observe(anchor)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', place)
    return () => {
      observer?.disconnect()
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', place)
    }
  }, [open, button, popup, align])
}

/** A popup of a button's own, drawn beside it and closed by a press outside `ref` or by Escape: the refs for all three. */
export function useAnchoredPopup<T extends HTMLElement = HTMLDivElement>(align?: 'left' | 'right') {
  const { open, setOpen, ref } = usePopup<T>()
  const button = useRef<HTMLButtonElement>(null)
  const popup = useRef<T>(null)
  useAnchored(open, button, popup, align)
  return { open, setOpen, ref, button, popup }
}
