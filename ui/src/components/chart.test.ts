// @vitest-environment happy-dom
import { createElement, useState } from 'react'
import { describe, expect, it } from 'vitest'
import { act, render } from '../test/dom'
import { tipLeft, useChartPointer } from './chart'

function Chart() {
  const [x, setX] = useState<number | null>(null)
  return createElement('div', null, createElement('svg', useChartPointer((at) => setX(at && at.x))), createElement('output', null, x ?? 'none'))
}

const point = (el: Element, type: string, pointerType: string, clientX = 0) => act(() => void el.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType, clientX })))

describe('reading a chart', () => {
  it('keeps what a tap reads after the finger lifts, until a tap elsewhere', () => {
    const { container } = render(createElement(Chart))
    const [svg, out] = [container.querySelector('svg')!, container.querySelector('output')!]
    point(svg, 'pointerup', 'touch', 40)
    point(svg, 'pointerout', 'touch')
    expect(out.textContent).toBe('40')
    point(svg, 'pointerup', 'touch', 60)
    expect(out.textContent).toBe('60')
    point(document.body, 'pointerup', 'touch')
    expect(out.textContent).toBe('none')
  })

  it('follows a mouse and clears when it leaves', () => {
    const { container } = render(createElement(Chart))
    const [svg, out] = [container.querySelector('svg')!, container.querySelector('output')!]
    point(svg, 'pointermove', 'mouse', 25)
    expect(out.textContent).toBe('25')
    // React's onPointerLeave comes from pointerout.
    point(svg, 'pointerout', 'mouse')
    expect(out.textContent).toBe('none')
  })
})

describe('tipLeft', () => {
  it('goes beside what it reads, on the side with more room', () => {
    expect(tipLeft(50, 50, 80, 300)).toBe(62)
    expect(tipLeft(200, 220, 80, 300)).toBe(108)
  })

  it('stays inside a chart too narrow for that', () => {
    expect(tipLeft(120, 120, 180, 252)).toBe(72)
    expect(tipLeft(130, 130, 240, 252)).toBe(0)
  })
})
