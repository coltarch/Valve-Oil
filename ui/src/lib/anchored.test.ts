import { describe, expect, it } from 'vitest'
import { popupPlace } from './anchored'

const view = { width: 390, height: 800 }
const menu = { width: 180, height: 200 }

describe('popupPlace', () => {
  it('opens under the button, lined up with its side', () => {
    const button = { left: 200, right: 232, top: 100, bottom: 132 }
    expect(popupPlace(button, menu, view, 'right')).toMatchObject({ left: 52, top: 136 })
    expect(popupPlace(button, menu, view, 'left')).toMatchObject({ left: 200, top: 136 })
  })

  it('moves in from the edges of the window', () => {
    expect(popupPlace({ left: 20, right: 52, top: 100, bottom: 132 }, menu, view, 'right').left).toBe(8)
    expect(popupPlace({ left: 340, right: 372, top: 100, bottom: 132 }, menu, view, 'left').left).toBe(202)
    expect(popupPlace({ left: 340, right: 372, top: 100, bottom: 132 }, { width: 500, height: 200 }, view, 'right').left).toBe(8)
  })

  it('opens above a button near the bottom', () => {
    expect(popupPlace({ left: 200, right: 232, top: 700, bottom: 732 }, menu, view, 'right').top).toBe(496)
  })

  it('takes the side with more room and scrolls when it fits on neither', () => {
    const tall = { width: 180, height: 900 }
    expect(popupPlace({ left: 200, right: 232, top: 100, bottom: 132 }, tall, view, 'right')).toMatchObject({ top: 136, maxHeight: 656 })
    expect(popupPlace({ left: 200, right: 232, top: 600, bottom: 632 }, tall, view, 'right')).toMatchObject({ top: 8, maxHeight: 588 })
  })
})
