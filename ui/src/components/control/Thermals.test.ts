// @vitest-environment happy-dom
// A Box heater's target on Control and Home stays within the lowest limit among the filaments loaded in its Box.
import { createElement } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { act, render } from '../../test/dom'

vi.mock('../../state/filament-library', async (original) => ({ ...(await original<typeof import('../../state/filament-library')>()), ensureFilamentLists: () => {} }))

const { printer } = await import('../../state/printer')
const { HeatersCard } = await import('./Thermals')
const { TempsCard } = await import('../home-deck/TempsCard')
const { t } = await import('../../i18n')

const BOXES = ['heater_generic heater_box1', 'heater_generic heater_box2']
/** Two Boxes with a filament in the first slot of each, whose Box limits are `limits`, both heaters at `target`. */
const report = (limits: (number | null)[], target = 0) =>
  printer.set((s) => ({
    ...s,
    conn: 'open',
    klippy: 'ready',
    objects: [BOXES[1], 'extruder', BOXES[0]],
    settings: Object.fromEntries(BOXES.map((obj) => [obj, { min_temp: 0, max_temp: 90, target_max_temp: 65 }])),
    status: {
      multi_color_controller: {},
      save_variables: { variables: { box_count: 2, enable_box: 1 } },
      box_extras: { boxes: limits.map((box_max_temp) => ({ filament_info: [{ index: 0, box_max_temp }] })) },
      'box_stepper slot0': { runout_button: 0 },
      'box_stepper slot4': { runout_button: 0 },
      extruder: { temperature: 25, target: 0 },
      ...Object.fromEntries(BOXES.map((obj) => [obj, { temperature: 30, target }])),
    },
  }))

const targets = (el: HTMLElement) => [...el.querySelectorAll('input')].map((input) => ({ label: input.getAttribute('aria-label'), disabled: input.disabled }))
const named = (name: string, disabled = false) => ({ label: t('control.target_stepper.target', { name }), disabled })

describe('Box heaters', () => {
  it('come after the others on Control, each up to its own limit', () => {
    report([55, null])
    const { container } = render(createElement(HeatersCard))
    const names = [1, 2].map((n) => t('control.temps.box_heater', { n }))
    expect(targets(container)).toEqual([named(t('app.heaters.nozzle')), named(names[1]), named(names[0])])
    // + from off goes to 45 °C, and to the limit where that's lower.
    const raise = (name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${t('common.raise_named', { name })}"]`)!
    const shown = (name: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${named(name).label}"]`)!.value
    vi.useFakeTimers()
    const click = (name: string) => act(() => raise(name).click())
    act(() => report([40, null]))
    click(names[0])
    click(names[1])
    expect(names.map(shown)).toEqual(['40', '45'])
    expect(raise(names[0]).disabled).toBe(true)
    expect(raise(names[1]).disabled).toBe(false)
    vi.clearAllTimers()
    vi.useRealTimers()
  })

  it("can't be set on either page with a filament that takes no heat, unless already heating", () => {
    for (const [card, label] of [[HeatersCard, (n: number) => t('control.temps.box_heater', { n })], [TempsCard, (n: number) => t('app.heaters.box', { n })]] as const) {
      report([0, 60])
      const { container, unmount } = render(createElement(card as typeof HeatersCard))
      const box = (n: number) => targets(container).find((x) => x.label === named(label(n)).label)
      expect([box(1)?.disabled, box(2)?.disabled]).toEqual([true, false])
      act(() => report([0, 0], 50))
      expect([box(1)?.disabled, box(2)?.disabled]).toEqual([false, false])
      act(() => report([60, 0]))
      expect([box(1)?.disabled, box(2)?.disabled]).toEqual([false, true])
      unmount()
    }
  })
})
