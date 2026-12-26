// @vitest-environment happy-dom
// What each number field sends the printer for what's typed in it: the shared Stepper and NumberInput, and the heater
// targets on Control and Home, whose G-code is checked as it goes to Klipper.
import { createElement, type ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '../../test/dom'

const sent = vi.hoisted(() => [] as unknown[])
const toasts = vi.hoisted(() => [] as string[])
vi.mock('../../state/printer', async (original) => ({ ...(await original<typeof import('../../state/printer')>()), runGcode: async (gcode: string) => void sent.push(gcode) }))
vi.mock('../toast', async (original) => ({ ...(await original<typeof import('../toast')>()), toast: (text: string) => void toasts.push(text) }))

const { printer } = await import('../../state/printer')
const { Stepper } = await import('../ui')
const { NumberInput } = await import('./common')
const { HeatersCard } = await import('./Thermals')
const { TempsCard } = await import('../home-deck/TempsCard')
const { STEP_BURST_MS } = await import('./step-burst')
const { t } = await import('../../i18n')

beforeEach(() => {
  vi.useFakeTimers()
  sent.length = 0
  toasts.length = 0
})
afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

const inputIn = (container: ParentNode, label: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
const focus = (input: HTMLInputElement) => act(() => input.focus())
const blur = (input: HTMLInputElement) => act(() => input.blur())
const press = (input: HTMLInputElement, key: string) => act(() => void input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
const type = (input: HTMLInputElement, text: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
/** Types over the field and presses Enter. */
const enter = (input: HTMLInputElement, text: string) => {
  focus(input)
  type(input, text)
  press(input, 'Enter')
}
const afterBurst = () => act(() => void vi.advanceTimersByTime(STEP_BURST_MS))

type StepperProps = ComponentProps<typeof Stepper>
type NumberProps = ComponentProps<typeof NumberInput>

function stepper(props: Partial<StepperProps> = {}) {
  const node = (more: Partial<StepperProps> = {}) => createElement(Stepper, { value: 12.34, onChange: (...args) => void sent.push(args), min: 0, max: 100, digits: 1, label: 'Speed', ...props, ...more })
  const { container, rerender } = render(node())
  return { container, input: inputIn(container, 'Speed'), report: (value: number) => rerender(node({ value })) }
}

function numberInput(props: Partial<NumberProps> = {}) {
  const node = (more: Partial<NumberProps> = {}) => createElement(NumberInput, { value: 12.345, onCommit: (...args) => void sent.push(args), label: 'X', ...props, ...more })
  const { container, rerender } = render(node())
  return { input: inputIn(container, 'X'), report: (value: number) => rerender(node({ value })) }
}

const target = (name: string) => t('control.target_stepper.target', { name })

/** Control's or Home's card with a nozzle that takes 150 to 350 °C, at `at`. */
function nozzle(card: typeof HeatersCard | typeof TempsCard, at: number) {
  const report = (value: number, power = 0) => printer.set((s) => ({ ...s, status: { ...s.status, extruder: { temperature: 25, target: value, power } } }))
  printer.set((s) => ({ ...s, conn: 'open', klippy: 'ready', objects: ['extruder'], settings: { extruder: { min_temp: 0, max_temp: 370, target_min_temp: 150, target_max_temp: 350 } }, status: {} }))
  report(at)
  const { container } = render(createElement(card as typeof HeatersCard))
  return { container, input: inputIn(container, target('Nozzle')), report: (value: number) => act(() => report(value)) }
}

const SET_NOZZLE = (v: number) => `SET_HEATER_TEMPERATURE HEATER=extruder TARGET=${v}`
const button = (container: ParentNode, label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!

describe('Stepper', () => {
  it.each([
    ['a number', '20', [[20]]],
    ['a number between steps', ' 7.25 ', [[7.25]]],
    ['more digits than a value keeps', '7.123456', [[7.1235]]],
    ['more than the highest', '250', [[100]]],
    ['less than the lowest', '-5', [[0]]],
    ['nothing', '', []],
    ['spaces', '  ', []],
    ['not a number', '12a', []],
    ['an infinite number', 'Infinity', []],
    ['the value as shown', '12.3', [[12.3]]],
  ])('sends what %s means', (_, text, expected) => {
    const { input } = stepper()
    enter(input, text)
    expect(sent).toEqual(expected)
    expect(document.activeElement).not.toBe(input)
    expect(input.value).toBe('12.3')
  })

  it('sends when it loses focus, and the value as shown when nothing was typed', () => {
    const { input } = stepper()
    focus(input)
    expect(input.value).toBe('12.3')
    type(input, '30')
    blur(input)
    expect(sent).toEqual([[30]])
    focus(input)
    blur(input)
    expect(sent).toEqual([[30], [12.3]])
  })

  it('forgets what was typed on Escape', () => {
    const { input } = stepper()
    focus(input)
    type(input, '30')
    press(input, 'Escape')
    expect(sent).toEqual([])
    expect(document.activeElement).not.toBe(input)
    expect(input.value).toBe('12.3')
  })

  it("keeps what is typed as the printer's value changes, then shows the printer's", () => {
    const { input, report } = stepper()
    focus(input)
    report(50)
    expect(input.value).toBe('12.3')
    type(input, '30')
    report(60)
    expect(input.value).toBe('30')
    expect(input.dataset.homeControlTarget).toBe('60.0')
    press(input, 'Escape')
    expect(input.value).toBe('60.0')
    expect(sent).toEqual([])
    enter(input, '30')
    expect(sent).toEqual([[30]])
  })

  it('sends only the typed value when clicks were waiting', () => {
    const { container, input } = stepper()
    act(() => button(container, t('common.raise_named', { name: 'Speed' })).click())
    expect(input.value).toBe('13.3')
    enter(input, '40')
    afterBurst()
    expect(sent).toEqual([[40]])
  })
})

describe('NumberInput', () => {
  it.each([
    ['a number', '20', [[20]]],
    ['more digits than are shown', '7.123456', [[7.123456]]],
    ['any size of number', '-2500', [[-2500]]],
    ['nothing', '', []],
    ['spaces', '  ', []],
    ['not a number', '12a', []],
    ['an infinite number', 'Infinity', []],
    ['the value as shown', '12.35', []],
    ['the value with the digits it does not show', '12.345', [[12.345]]],
  ])('sends what %s means', (_, text, expected) => {
    const { input } = numberInput()
    enter(input, text)
    expect(sent).toEqual(expected)
    expect(document.activeElement).not.toBe(input)
    expect(input.value).toBe((12.345).toFixed(2))
  })

  it('sends when it loses focus, and nothing when nothing was typed', () => {
    const { input } = numberInput()
    focus(input)
    blur(input)
    expect(sent).toEqual([])
    focus(input)
    type(input, '30')
    blur(input)
    expect(sent).toEqual([[30]])
  })

  it('forgets what was typed on Escape', () => {
    const { input } = numberInput()
    focus(input)
    type(input, '30')
    press(input, 'Escape')
    expect(sent).toEqual([])
    expect(input.value).toBe((12.345).toFixed(2))
  })

  it("compares with the printer's value as it is when the typed one is sent", () => {
    const { input, report } = numberInput({ value: 10 })
    focus(input)
    type(input, '30')
    report(30)
    expect(input.value).toBe('30')
    press(input, 'Enter')
    expect(sent).toEqual([])
    focus(input)
    report(40)
    expect(input.value).toBe('30.00')
    blur(input)
    expect(sent).toEqual([[30]])
  })

  it("follows the printer while it's focused and can't be typed in", () => {
    const { input, report } = numberInput({ value: 10, readOnly: true })
    const select = vi.spyOn(input, 'select')
    focus(input)
    report(40)
    expect(input.value).toBe('40.00')
    blur(input)
    expect(select).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })
})

const NOT_A_NUMBER = 'control.heaters.enter_number'
describe.each([
  // Home ignores what isn't a number, where Control says so.
  { place: 'Control', card: HeatersCard, off: t('common.off'), editing: '0', notANumber: [t(NOT_A_NUMBER)] },
  { place: 'Home', card: TempsCard, off: '', editing: '', notANumber: [] as string[] },
])("$place's heater target", ({ card, off, editing, notANumber }) => {
  const low = t('control.heaters.at_least', { min: 150 })
  const high = t('control.heaters.at_most', { max: 350 })

  it.each([
    ['a target', '220', [SET_NOZZLE(220)], []],
    ['a target with decimals', '219.6', [SET_NOZZLE(220)], []],
    ['off', '0', [SET_NOZZLE(0)], []],
    ['almost off', '0.4', [SET_NOZZLE(0)], []],
    ['the lowest target', '150', [SET_NOZZLE(150)], []],
    ['the highest target', '350.4', [SET_NOZZLE(350)], []],
    ['less than the lowest', '149', [], [low]],
    ['less than off', '-20', [], [low]],
    ['more than the highest', '351', [], [high]],
    ['nothing', '', [], []],
    ['spaces', '  ', [], []],
    ['not a number', '22o', [], notANumber],
    ['an infinite number', 'Infinity', [], notANumber],
    ['the target it has', '200', [], []],
  ])('sends what %s means', (_, text, gcode, said) => {
    const { input } = nozzle(card, 200)
    enter(input, text)
    expect(sent).toEqual(gcode)
    expect(toasts).toEqual(said)
    expect(document.activeElement).not.toBe(input)
    expect(input.value).toBe('200')
  })

  it('sends when it loses focus, and nothing when nothing was typed', () => {
    const { input } = nozzle(card, 200)
    focus(input)
    expect(input.value).toBe('200')
    blur(input)
    expect(sent).toEqual([])
    focus(input)
    type(input, '220')
    blur(input)
    expect(sent).toEqual([SET_NOZZLE(220)])
  })

  it('starts empty or from 0 when the heater is off, and sends nothing unless something is typed', () => {
    const { input } = nozzle(card, 0)
    expect(input.value).toBe(off)
    focus(input)
    expect(input.value).toBe(editing)
    blur(input)
    expect(input.value).toBe(off)
    enter(input, '0')
    expect(sent).toEqual([])
    enter(input, '200')
    expect(sent).toEqual([SET_NOZZLE(200)])
  })

  it('forgets what was typed on Escape', () => {
    const { input } = nozzle(card, 200)
    focus(input)
    type(input, '220')
    press(input, 'Escape')
    expect(sent).toEqual([])
    expect(document.activeElement).not.toBe(input)
    expect(input.value).toBe('200')
  })

  it("keeps what is typed as the printer's target changes, and compares with the target it has then", () => {
    const { input, report } = nozzle(card, 200)
    focus(input)
    type(input, '220')
    report(220)
    expect(input.value).toBe('220')
    press(input, 'Enter')
    expect(sent).toEqual([])
    focus(input)
    report(0)
    expect(input.value).toBe('220')
    expect(input.dataset.homeControlTarget).toBe(off)
    blur(input)
    expect(sent).toEqual([SET_NOZZLE(220)])
    expect(input.value).toBe(off)
  })

  it("shows the unit while there's a target, and Home's while one is typed", () => {
    const { input, report } = nozzle(card, 200)
    const unit = () => input.nextElementSibling?.textContent
    const shown = card === HeatersCard ? '°C' : '°'
    expect(unit()).toBe(shown)
    focus(input)
    expect(unit()).toBe(card === HeatersCard ? undefined : shown)
    blur(input)
    report(0)
    expect(unit()).toBeUndefined()
    focus(input)
    expect(unit()).toBe(card === HeatersCard ? undefined : shown)
  })
})

describe("Control's heater target with clicks waiting", () => {
  const raise = (container: ParentNode) => act(() => button(container, t('common.raise_named', { name: 'Nozzle' })).click())

  it('sends only the typed target', () => {
    const { container, input } = nozzle(HeatersCard, 200)
    raise(container)
    expect(input.value).toBe('205')
    enter(input, '230')
    afterBurst()
    expect(sent).toEqual([SET_NOZZLE(230)])
  })

  it("sends the clicks' target once when the same one is typed, or when what's typed can't be set", () => {
    const { container, input } = nozzle(HeatersCard, 200)
    raise(container)
    enter(input, '205')
    enter(input, '900')
    expect(sent).toEqual([])
    afterBurst()
    expect(sent).toEqual([SET_NOZZLE(205)])
  })
})
