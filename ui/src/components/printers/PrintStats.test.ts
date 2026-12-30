// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, button, click, render } from '../../test/dom'

const peers = vi.hoisted(() => ({ rev: 'a' as string | null, read: async (): Promise<unknown> => null }))
vi.mock('../../state/peers', () => ({
  useMenu: () => ({ printers: ['Max 4', 'Plus 5', 'Shed'].map((name) => ({ id: name, name })), shown: 'Max 4' }),
  useStatsRev: () => peers.rev,
  readStats: () => peers.read(),
}))
const { PrintStats } = await import('./PrintStats')

const TODAY = Date.UTC(2026, 11, 29) / 86_400_000
const ANSWER = {
  printers: [
    { id: 'Max 4', since: TODAY - 400, days: [[TODAY - 40, 90_000, 900_000, 2_700_000, 1, 0, 90_000], [TODAY - 1, 7200, 300_000, 900_000, 2, 1, 3600]] },
    { id: 'Plus 5', since: TODAY - 20, days: [[TODAY, 18_000, 700_000, 2_100_000, 1, 0, 18_000]] },
  ],
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 29, 12) })
  localStorage.clear()
  peers.rev = 'a'
  peers.read = async () => ANSWER
})
afterEach(() => void vi.useRealTimers())
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
async function show() {
  const view = render(createElement(PrintStats))
  await settle()
  return { ...view, rows: () => [...view.container.querySelectorAll('tr')].map((row) => row.textContent), text: () => view.container.textContent ?? '' }
}

it('adds up each printer and all of them for the period picked, and keeps the choice', async () => {
  const { rows, text, container } = await show()
  expect(rows()).toEqual([
    'Max 42 h 00 m≈ 900 g · 300 m2 of 3 finished',
    'Plus 5Since Dec 9, 20265 h 00 m≈ 2.1 kg · 700 m1 of 1 finished',
    "Shed counts here once it's up to date and isn't printing.",
    'All printers7 h 00 m≈ 3 kg · 1 km3 of 4 finished',
  ])
  expect(text()).toContain('Longest print5 h 00 m · Plus 5')
  expect(text()).toContain('Busiest printerPlus 5')
  expect(text()).toContain('1 km · 3× the height of the Eiffel Tower')
  await click(button(container, '60 days')!)
  expect(text()).toContain('Busiest printerMax 4')
  expect(localStorage.getItem('vo-stats-period')).toBe('60')
})

it('says that nothing was printed in place of the chart and the totals for fun', async () => {
  peers.read = async () => ({ printers: [{ id: 'Max 4', since: TODAY - 400, days: [] }] })
  const { text, container } = await show()
  expect(text()).toContain('Nothing was printed in this time.')
  expect(container.querySelector('svg[role="img"]')).toBeNull()
  expect(text()).not.toContain('Longest print')
})

it('draws nothing until the first answer, and keeps the last good one', async () => {
  const fail = async () => Promise.reject(new Error('away'))
  peers.read = fail
  const { rows, rerender, container } = await show()
  expect(container.innerHTML).toBe('')
  peers.read = async () => ANSWER
  await settle(5000)
  expect(rows()).toHaveLength(4)
  peers.read = fail
  peers.rev = 'b'
  rerender(createElement(PrintStats))
  await settle()
  expect(rows()).toHaveLength(4)
})
