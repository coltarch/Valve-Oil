// @vitest-environment happy-dom
import { createElement, useRef } from 'react'
import { render } from '../../test/dom'
import { expect, it, vi } from 'vitest'
import { moveOrbit, pressOrbit, releaseOrbit, useWheelZoom, type OrbitView } from './orbit'

const START: OrbitView = { az: 0, el: 45, zoom: 1 }
const at = (pointerId: number, clientX: number, clientY = 0) => ({ pointerId, clientX, clientY })
/** The view after what a chart does to it. */
function viewer() {
  let view = START
  return { set: vi.fn((next: OrbitView | ((v: OrbitView) => OrbitView)) => void (view = typeof next === 'function' ? next(view) : next)), get: () => view }
}

it('zooms with Ctrl or ⌘ held and leaves a plain scroll to the page', () => {
  const v = viewer()
  const Chart = () => {
    const ref = useRef<HTMLCanvasElement>(null)
    useWheelZoom(ref, v.set)
    return createElement('canvas', { ref })
  }
  const canvas = render(createElement(Chart)).container.querySelector('canvas')!
  const scroll = (deltaY: number, held: object = {}) => {
    const e = new WheelEvent('wheel', { deltaY, cancelable: true })
    for (const [key, value] of Object.entries(held)) Object.defineProperty(e, key, { value })
    canvas.dispatchEvent(e)
    return e.defaultPrevented
  }
  expect(scroll(-100)).toBe(false)
  expect(v.get()).toEqual(START)
  expect(scroll(-100, { ctrlKey: true })).toBe(true)
  const zoomed = v.get().zoom
  expect(zoomed).toBeGreaterThan(1)
  expect(scroll(-100, { metaKey: true })).toBe(true)
  expect(v.get().zoom).toBeGreaterThan(zoomed)
})

it('turns with one finger, zooms with two, and turns on from the finger left', () => {
  const v = viewer()
  let drag = pressOrbit(null, at(1, 0))
  expect(moveOrbit(drag, at(1, 100), v.set)).toBe(true)
  expect(v.get()).toEqual({ az: 45, el: 45, zoom: 1 })
  drag = pressOrbit(drag, at(2, 200))
  moveOrbit(drag, at(2, 200), v.set)
  moveOrbit(drag, at(2, 300), v.set)
  expect(v.get()).toEqual({ az: 45, el: 45, zoom: 2 })
  const { drag: left, tap } = releaseOrbit(drag, at(1, 100))
  expect(tap).toBe(false)
  moveOrbit(left, at(2, 300), v.set)
  expect(v.get().az).toBe(45)
  expect(releaseOrbit(left, at(2, 0))).toEqual({ drag: null, tap: false })
})

it('takes a press that barely moves as a tap', () => {
  expect(releaseOrbit(pressOrbit(null, at(1, 10)), at(1, 12))).toEqual({ drag: null, tap: true })
  expect(releaseOrbit(pressOrbit(null, at(1, 10)), at(1, 30)).tap).toBe(false)
  expect(moveOrbit(null, at(1, 10), viewer().set)).toBe(false)
})
