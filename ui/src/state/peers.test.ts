// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, render } from '../test/dom'
import { fake, resetFake } from './test-moonraker'
import { M4, max4, max4With, ORIGIN, P5, plus5, plus5With, smart5, startPage, THROUGH_P5, type Page } from './test-peers'

vi.mock('./printer', async () => {
  const { printerMock } = await import('./test-moonraker')
  const { printerBase } = await import('../lib/page')
  return { ...printerMock, client: Object.assign(printerMock.client, { httpBase: 'http://max4.test' }), serviceOrigin: printerBase }
})

beforeEach(() => {
  resetFake()
  fake.answer = () => 'token'
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const setConn = (conn: string) => act(async () => fake.stateFns.forEach((fn) => fn(conn)))

/** What a hook gives now, on a page that has started. */
async function watch<T>(page: Page, hook: () => T) {
  let value: T
  render(createElement(() => ((value = hook()), null)))
  page.peers.startPeers()
  await settle()
  return () => value!
}

it('lists every printer at its own address, and nothing without a paired one', async () => {
  const page = await startPage(`${ORIGIN}/valve-oil/`, { [ORIGIN]: max4With(plus5, smart5) })
  const menu = await watch(page, page.peers.useMenu)
  expect(menu().shown).toBe(M4)
  expect(menu().printers.map((p) => p.name)).toEqual(['Max 4', 'Plus 5', 'Shed'])
  // Its WebSocket carries Moonraker's one-shot token, and says what changes.
  expect(page.sockets.map((s) => s.url)).toEqual(['ws://max4.test/vo-peers/api/v1/events?token=token'])
  act(() => page.change(ORIGIN, { printers: [] }))
  expect(menu().printers).toEqual([])
  expect(page.kept['vo-printers']).toBeUndefined()
})

it("shows the first printer's menu on another printer's page, and that printer's own settings", async () => {
  const page = await startPage(`${THROUGH_P5}/valve-oil/#/files`, { [ORIGIN]: max4With({ ...plus5 }, smart5), [THROUGH_P5]: plus5With(max4) })
  const both = await watch(page, () => ({ menu: page.peers.useMenu(), own: page.peers.usePeers() }))
  expect(both().menu.shown).toBe(P5)
  expect(both().menu.printers.map((p) => p.name)).toEqual(['Max 4', 'Plus 5', 'Shed'])
  expect(both().own?.printers.map((p) => p.name)).toEqual(['Max 4'])
  // The first printer has no token of its Moonraker here, and takes the browser's cookie or address.
  expect(page.sockets.map((s) => s.url).sort()).toEqual([`ws://max4.test/printer/${P5}/vo-peers/api/v1/events?token=token`, 'ws://max4.test/vo-peers/api/v1/events'])
  await page.peers.setShare('alerts', false)
  expect(page.sent.slice(1)).toEqual([{ method: 'PATCH', url: `${THROUGH_P5}/vo-peers/api/v1/share`, body: { alerts: false } }])
})

it('has the menu from the first draw after a reload, before the printer answers', async () => {
  const first = await startPage(`${ORIGIN}/valve-oil/`, { [ORIGIN]: max4With(plus5) })
  await watch(first, first.peers.useMenu)
  const page = await startPage(`${THROUGH_P5}/valve-oil/`, {}, first.kept)
  const menu = await watch(page, page.peers.useMenu)
  expect(menu().printers.map((p) => [p.name, p.state])).toEqual([['Max 4', null], ['Plus 5', null]])
})

it('has no menu on a printer whose release has no paired printers', async () => {
  const page = await startPage(`${ORIGIN}/valve-oil/`, { [ORIGIN]: 404 })
  const seen = await watch(page, () => ({ menu: page.peers.useMenu(), own: page.peers.usePeers() }))
  expect(seen()).toEqual({ menu: { printers: [], shown: null }, own: null })
  // An update that adds the service restarts Moonraker.
  page.states[ORIGIN] = max4With(plus5)
  await setConn('open')
  await settle()
  expect(seen().menu.printers).toHaveLength(2)
})

it('says which printer is not answering, and goes on once it is back', async () => {
  const page = await startPage(`${THROUGH_P5}/valve-oil/`, { [ORIGIN]: max4With(plus5), [THROUGH_P5]: plus5With(max4) })
  const away = await watch(page, page.peers.useAwayPrinter)
  expect(away()).toBeNull()
  // The printer in between restarts. The page loses the Plus 5 with it, which is still on.
  const states = { ...page.states }
  Object.assign(page.states, { [ORIGIN]: null, [THROUGH_P5]: null })
  await setConn('closed')
  await settle()
  expect(away()).toEqual({ name: 'Max 4', first: true })
  Object.assign(page.states, states)
  await settle(10_000)
  expect(away()).toBeNull()
  // The Plus 5 is turned off, and the first printer says so.
  act(() => page.change(ORIGIN, { printers: [{ ...plus5, online: false }] }))
  expect(away()).toEqual({ name: 'Plus 5', first: false })
})

it.each(['startPeers', 'followFirst'] as const)('leaves the page of a printer that was unpaired, once the first printer says so (%s)', async (start) => {
  const page = await startPage(`${THROUGH_P5}/valve-oil/#/tune`, { [ORIGIN]: max4With(plus5, smart5), [THROUGH_P5]: plus5With(max4) })
  page.peers[start]()
  await settle()
  const { askBeforeUnload } = await import('../lib/page')
  const stopAsking = askBeforeUnload(() => true)
  const held = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
  expect(held()).toBe(true)
  // Paired with it still, only not reached.
  act(() => page.change(ORIGIN, { printers: [{ ...plus5, online: false }] }))
  expect(page.went).toEqual([])
  act(() => page.change(ORIGIN, { printers: [smart5] }))
  act(() => page.change(ORIGIN, { printers: [] }))
  expect(page.went).toEqual([`${ORIGIN}/`])
  // An editor with unsaved changes can't hold the page.
  expect(held()).toBe(false)
  stopAsking()
})

it('stays on a page while nothing says that its printer was unpaired', async () => {
  const saved = { 'vo-printers': JSON.stringify(max4With(smart5)) }
  const { printers: _, ...unlisted } = max4With()
  // Away, without the service, unable to read its own group, and an answer that isn't one.
  for (const answer of [null, 404, 502, { ...max4With(), id: null }, unlisted]) {
    const page = await startPage(`${THROUGH_P5}/valve-oil/`, { [ORIGIN]: answer, [THROUGH_P5]: plus5With() }, saved)
    page.peers.startPeers()
    await settle()
    await settle(10_000)
    expect(page.went).toEqual([])
  }
  // It restarts, and its Plus 5 is still there.
  const page = await startPage(`${THROUGH_P5}/valve-oil/`, { [ORIGIN]: max4With(plus5), [THROUGH_P5]: plus5With(max4) })
  page.peers.startPeers()
  await settle()
  Object.assign(page.states, { [ORIGIN]: null })
  page.sockets.forEach((socket) => socket.onclose?.())
  await settle(10_000)
  Object.assign(page.states, { [ORIGIN]: max4With(plus5) })
  await settle(10_000)
  expect(page.went).toEqual([])
  // Its own address needs no other printer.
  const own = await startPage(`${ORIGIN}/valve-oil/`, { [ORIGIN]: max4With(plus5) })
  own.peers.startPeers()
  await settle()
  act(() => own.change(ORIGIN, { printers: [] }))
  expect(own.went).toEqual([])
})

it('renews the cookie for the way through another printer, and asks no more often for one that is refused', async () => {
  const page = await startPage(`${THROUGH_P5}/valve-oil/`, { [ORIGIN]: max4With(plus5, smart5), [THROUGH_P5]: plus5With(max4) })
  // Whether it's given or refused makes no difference to when the next one is asked for.
  let refused = false
  page.answer = ({ url }) => (url.endsWith('/enter') ? (refused ? [401, {}] : [200, {}]) : undefined)
  const asked = () => page.sent.splice(0).map((s) => `${s.method} ${s.url}`)
  const once = [`POST ${ORIGIN}/vo-peers/api/v1/enter`]
  page.peers.startPeers()
  await settle()
  expect(asked()).toEqual(once)
  for (const refuse of [false, true]) {
    refused = refuse
    // What a printer does says nothing about its cookies.
    act(() => page.change(ORIGIN, { printers: [{ ...plus5, progress: 0.5 }, smart5] }))
    await settle(5 * 3600_000)
    expect(asked()).toEqual([])
    await settle(3600_000 + 60_000)
    expect(asked()).toEqual(once)
    // The computer slept for two days.
    vi.setSystemTime(Date.now() + 48 * 3600_000)
    await settle(60_000)
    expect(asked()).toEqual(once)
    // Unpairing a third printer ends every cookie.
    act(() => page.change(ORIGIN, { printers: [plus5] }))
    expect(asked()).toEqual(once)
    act(() => page.change(ORIGIN, { printers: [plus5, smart5] }))
    expect(asked()).toEqual(once)
    // Nothing is asked of a first printer that's away until it's back.
    const state = page.states[ORIGIN]
    page.states[ORIGIN] = null
    page.sockets.forEach((socket) => socket.onclose?.())
    await settle(3600_000)
    expect(asked()).toEqual([])
    page.states[ORIGIN] = state
    await settle(10_000)
    expect(asked()).toEqual(once)
  }
})

it('goes on by itself once its way through is no longer refused', async () => {
  const page = await startPage(`${THROUGH_P5}/valve-oil/`, { [ORIGIN]: max4With(plus5), [THROUGH_P5]: 403 })
  const own = await watch(page, page.peers.usePeers)
  await settle(60_000)
  expect(own()).toBeNull()
  page.states[THROUGH_P5] = plus5With(max4)
  await settle(10_000)
  expect(own()?.name).toBe('Plus 5')
})

it("needs no cookie at a printer's own address", async () => {
  const page = await startPage(`${ORIGIN}/valve-oil/`, { [ORIGIN]: max4With(plus5, smart5) })
  page.peers.startPeers()
  await settle(24 * 3600_000)
  act(() => page.change(ORIGIN, { printers: [plus5] }))
  expect(page.sent).toEqual([])
})

it('opens another printer on the same screen, and the first one at the root', async () => {
  const page = await startPage(`${ORIGIN}/valve-oil/#/files/config/printer.cfg`, { [ORIGIN]: max4With(plus5) })
  await watch(page, page.peers.useMenu)
  await page.peers.openPrinter(P5)
  // A file the other printer may not have is left out. The cookie for the way through comes first.
  expect(page.sent.map((s) => s.url)).toEqual([`${ORIGIN}/vo-peers/api/v1/enter`])
  expect(page.went).toEqual([`${THROUGH_P5}/valve-oil/#/files`])
  await page.peers.openPrinter(M4, '#/settings/cameras')
  expect(page.went[1]).toBe(`${ORIGIN}/#/settings/cameras`)
})

it('holds cameras to one still a second unless the printer in between is known not to print', async () => {
  const page = await startPage(`${THROUGH_P5}/valve-oil/`, { [ORIGIN]: null, [THROUGH_P5]: plus5With(max4) })
  const slow = await watch(page, page.peers.useSlowStills)
  expect(slow()).toBe(true)
  page.states[ORIGIN] = max4With(plus5)
  await settle(10_000)
  expect(slow()).toBe(false)
  for (const state of ['printing', 'paused']) {
    act(() => page.change(ORIGIN, { state }))
    expect(slow()).toBe(true)
  }
})

it('shows alerts while they hold, and one that was closed in this tab stays closed', async () => {
  const alert = (id: string, active = true) => ({ type: 'alert', alert: { id, printer: P5, name: 'Plus 5', event: 'finished', message: 'part.gcode', active } })
  const page = await startPage(`${ORIGIN}/valve-oil/`, { [ORIGIN]: max4With(plus5) })
  const alerts = await watch(page, page.peers.useAlerts)
  act(() => ['a', 'b'].forEach((id) => page.say(ORIGIN, alert(id))))
  expect(alerts().map((a) => a.id)).toEqual(['a', 'b'])
  act(() => page.peers.closeAlerts((a) => a.id === 'a'))
  act(() => page.say(ORIGIN, alert('b', false)))
  expect(alerts()).toEqual([])
  // On a page opened later the printer says again what still holds.
  const later = await startPage(`${ORIGIN}/valve-oil/`, { [ORIGIN]: max4With(plus5) }, page.kept)
  const again = await watch(later, later.peers.useAlerts)
  act(() => ['a', 'c'].forEach((id) => later.say(ORIGIN, alert(id))))
  expect(again().map((a) => a.id)).toEqual(['c'])
})
