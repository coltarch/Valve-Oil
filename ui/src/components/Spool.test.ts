// @vitest-environment happy-dom
import { createElement } from 'react'
import { expect, it } from 'vitest'
import { render } from '../test/dom'
import { Spool, woundRadius } from './Spool'

// The hub is 0.38 of the radius, and a full spool reaches 3 px short of it.
const area = (r: number) => r ** 2 - (19 * 0.38) ** 2
const share = (left: number | undefined) => area(woundRadius(19, left)) / area(16)

it('winds filament over the share of a full spool that is left', () => {
  expect(woundRadius(19, 1)).toBe(16)
  expect(woundRadius(19, undefined)).toBe(16)
  expect(share(0.5)).toBeCloseTo(0.5)
  expect(share(0.25)).toBeCloseTo(0.25)
})

it('still shows the color of a nearly empty spool, and none of an empty one', () => {
  expect(woundRadius(19, 0.001)).toBeCloseTo(19 * 0.46)
  expect(woundRadius(19, 0)).toBe(0)
  const drawn = (left?: number) => {
    const { container, unmount } = render(createElement(Spool, { slot: { label: '1A', present: true, color: '#2f6bff', reading: false }, size: 38, label: false, left }))
    const html = container.innerHTML
    unmount()
    return { color: html.includes('#2f6bff'), rim: html.includes('var(--line-strong)') }
  }
  expect(drawn()).toEqual({ color: true, rim: false })
  expect(drawn(1)).toEqual({ color: true, rim: false })
  expect(drawn(0.02)).toEqual({ color: true, rim: true })
  expect(drawn(0)).toEqual({ color: false, rim: true })
})
