// @vitest-environment happy-dom
// The G-code a light's row sends: a swatch keeps the brightness, and the brightness keeps the color.
import { createElement } from 'react'
import { beforeEach, expect, it, vi } from 'vitest'
import { act, render } from '../../test/dom'

const sent = vi.hoisted(() => [] as string[])
vi.mock('../../state/printer', async (original) => ({ ...(await original<typeof import('../../state/printer')>()), runGcode: async (gcode: string) => void sent.push(gcode) }))

const { printer } = await import('../../state/printer')
const { LedRow } = await import('./Outputs')
const { t } = await import('../../i18n')

beforeEach(() => void (sent.length = 0))

function light(color: number[]) {
  printer.set((s) => ({ ...s, conn: 'open', klippy: 'ready', objects: ['neopixel bar'], settings: { 'neopixel bar': { color_order: ['GRBW'] } }, status: { 'neopixel bar': { color_data: [color] } } }))
  const { container } = render(createElement(LedRow, { obj: 'neopixel bar' }))
  return {
    container,
    pick: (color: string) => act(() => container.querySelector<HTMLButtonElement>(`button[title="${color}"]`)!.click()),
    brighten: (percent: number) => {
      const slider = container.querySelector<HTMLInputElement>(`input[aria-label="${t('control.outputs.brightness_named', { name: 'Bar' })}"]`)!
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, String(percent))
        slider.dispatchEvent(new Event('input', { bubbles: true }))
      })
      act(() => slider.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
    },
    custom: () => container.querySelector<HTMLInputElement>('input[type="color"]')!.value,
  }
}

it('sets a dimmed light', () => {
  const { container, pick, brighten, custom } = light([0.25, 0.5, 0.1, 0.3])
  expect(custom()).toBe('#80ff33')
  pick('#f2b05a')
  pick('#ffffff')
  brighten(80)
  brighten(0)
  act(() => container.querySelector('button')!.click())
  expect(sent).toEqual([
    'SET_LED LED=bar GREEN=0.364 RED=0.5 BLUE=0.186 WHITE=0.3',
    'SET_LED LED=bar GREEN=0.5 RED=0.5 BLUE=0.5 WHITE=0.3',
    'SET_LED LED=bar GREEN=0.8 RED=0.4 BLUE=0.16 WHITE=0.3',
    'SET_LED LED=bar GREEN=0 RED=0 BLUE=0 WHITE=0.3',
    'SET_LED LED=bar GREEN=0 RED=0 BLUE=0 WHITE=0',
  ])
})

it('sets a light that is off, at full brightness for a color and white for a brightness', () => {
  const { pick, brighten, custom } = light([0, 0, 0, 0])
  expect(custom()).toBe('#ffffff')
  pick('#ff3b30')
  brighten(35)
  expect(sent).toEqual(['SET_LED LED=bar GREEN=0.231 RED=1 BLUE=0.188 WHITE=0', 'SET_LED LED=bar GREEN=0.35 RED=0.35 BLUE=0.35 WHITE=0'])
})
