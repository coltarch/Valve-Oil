// @vitest-environment happy-dom
import { createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { act, render } from '../../test/dom'

const answer = vi.hoisted(() => ({ status: 200, body: {} as unknown }))
vi.stubGlobal('fetch', async (url: string) => {
  const timeZone = String(url).endsWith('/vo-status/api/time-zone')
  return new Response(JSON.stringify(timeZone ? answer.body : {}), { status: timeZone ? answer.status : 404 })
})
const { GeneralSettings } = await import('./General')

/** The time zone picker once the printer has answered, or null without its row. */
async function timeZone(status: number, body: unknown) {
  Object.assign(answer, { status, body })
  const { container } = render(createElement(GeneralSettings))
  await act(async () => void (await new Promise((r) => setTimeout(r, 0))))
  return container.querySelector<HTMLSelectElement>('select[aria-label="Time zone"]')
}

it("shows the printer's time zone", async () => {
  const select = await timeZone(200, { zone: 'Europe/Paris', zones: ['America/New_York', 'Europe/Paris'] })
  expect(select!.value).toBe('Europe/Paris')
  expect(select!.disabled).toBe(false)
})

it('leaves out the time zone on an older Valve Oil, which answers 404', async () => {
  expect(await timeZone(404, { error: 'Not found' })).toBeNull()
})

it("keeps the time zone waiting when the answer can't be read or the printer fails", async () => {
  for (const [status, body] of [[200, { zone: 1 }], [500, { error: 'x' }]] as const) {
    const select = await timeZone(status, body)
    expect(select!.disabled).toBe(true)
    expect(select!.textContent).toBe('…')
  }
})
