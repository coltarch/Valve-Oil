// The printers paired with this one, from vo-peers at /vo-peers/api/v1/ (peers-model.ts reads its answers).
//
// Two printers can be asked. Settings, the questions, and the alerts are the shown printer's own. The menu is always the
// first printer's, the one whose address is in the browser, whichever is shown, as only it can lead to the others. At a
// printer's own address the two are one connection.
import { createStore, useStore, type Store } from '../lib/store'
import { leaveFor, local, pageOrigin, printerBase, readLocal, saveLocal, session, throughId } from '../lib/page'
import { record, strings } from '../lib/json'
import { serviceRequest, statusLine, type ServiceRequestOptions } from '../lib/service-request'
import { socketUrl } from '../lib/socket-url'
import { t } from '../i18n'
import { client, serviceOrigin } from './printer'
import { parseAlert, parsePeers, parseQuestions, type Answer, type Named, type PairedPrinter, type Peers, type PrinterAlert, type QuestionKind, type ShareKind } from './peers-model'

const API = '/vo-peers/api/v1'
const ASK_MS = 5000
const RETRY_FIRST_MS = 1000
const RETRY_LAST_MS = 10_000
// The cookie for the way through another printer is good for a day. The computer can sleep through a longer timer.
const ENTER_AGAIN_MS = 6 * 3600_000
const ENTER_CHECK_MS = 60_000

class PeersError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

function request(base: string, path: string, options: ServiceRequestOptions = {}) {
  return serviceRequest(`${base}${API}`, path, 'peers', {
    unreachable: () => new PeersError(0, t('printers.no_answer')),
    refused: (response, answer) => new PeersError(response.status, [answer?.message, answer?.error].find((m): m is string => typeof m === 'string' && m !== '') ?? statusLine(response)),
    invalid: (response) => new PeersError(response.status, t('printers.no_answer')),
  }, options)
}

export type Link = {
  peers: Peers | null
  /** The printer asked didn't answer the last time. Null until it has been asked. */
  away: boolean | null
}

/** Follows one printer's vo-peers: reads its state, then takes each change from its WebSocket, for as long as the page is open. */
class Follower {
  readonly store: Store<Link>
  private readonly base: () => string
  private readonly token: () => Promise<string>
  private readonly onAlert?: (message: Record<string, unknown> | null) => void
  private socket: WebSocket | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  private retryMs = RETRY_FIRST_MS
  private asking = false

  constructor(base: () => string, saved: Peers | null, token: () => Promise<string>, onAlert?: (message: Record<string, unknown> | null) => void) {
    this.store = createStore<Link>({ peers: saved, away: null })
    this.base = base
    this.token = token
    this.onAlert = onAlert
  }

  /** Asks now, and keeps asking until the printer answers. */
  readonly check = async (): Promise<void> => {
    if (this.asking) return
    this.asking = true
    clearTimeout(this.timer)
    try {
      const peers = parsePeers(await request(this.base(), '/state', { signal: AbortSignal.timeout(ASK_MS) }))
      this.asking = false
      this.store.set({ peers, away: false })
      this.retryMs = RETRY_FIRST_MS
      if (peers && !this.socket) void this.listen()
    } catch (e) {
      this.asking = false
      this.drop()
      // A printer without the service has no paired printers, and gets one only by an update, which restarts Moonraker.
      if (e instanceof PeersError && e.status === 404) return this.store.set({ peers: null, away: false })
      this.store.set((s) => ({ ...s, away: true }))
      this.later()
    }
  }

  private later() {
    clearTimeout(this.timer)
    this.timer = setTimeout(this.check, this.retryMs)
    this.retryMs = Math.min(this.retryMs * 2, RETRY_LAST_MS)
  }

  private drop() {
    const socket = this.socket
    this.socket = null
    if (!socket) return
    socket.onclose = socket.onmessage = null
    socket.close()
  }

  private async listen() {
    const token = await this.token()
    if (this.socket) return
    const socket = new WebSocket(socketUrl(`${API}/events`, this.base(), token))
    this.socket = socket
    // The printer sends its state and every alert that still holds to a new connection.
    this.onAlert?.(null)
    socket.onmessage = (ev) => {
      let message: Record<string, unknown>
      try {
        message = record(JSON.parse(String(ev.data)))
      } catch {
        return
      }
      if (message.type === 'state') {
        const peers = parsePeers(message.state)
        if (peers) this.store.set({ peers, away: false })
      } else if (message.type === 'alert') this.onAlert?.(record(message.alert))
    }
    socket.onclose = () => {
      this.socket = null
      this.later()
    }
  }
}

// ---- the paired printers as the menu last showed them, so it's there from the first draw ----

const MENU_KEY = 'vo-printers'

function savedMenu(): Peers | null {
  try {
    return parsePeers(JSON.parse(readLocal(MENU_KEY) ?? 'null'))
  } catch {
    return null
  }
}

const face = ({ id, name, model, address, color }: Named & { color: string | null }) => ({ id, name, model, address, color })

function saveMenu(peers: Peers | null) {
  const text = peers?.printers.length ? JSON.stringify({ ...face({ ...peers, address: '' }), printers: peers.printers.map((p) => ({ ...face(p), online: true })) }) : null
  if (text === readLocal(MENU_KEY)) return
  if (text) saveLocal(MENU_KEY, text)
  else
    try {
      local.removeItem(MENU_KEY)
    } catch {
      // Private browsing can refuse storage, and nothing is kept there then.
    }
}

// ---- alerts from paired printers ----

const CLOSED_KEY = 'vo-alerts-closed'
const CLOSED_KEPT = 50

function savedClosed(): string[] {
  try {
    return strings(JSON.parse(session.getItem(CLOSED_KEY) ?? '[]'))
  } catch {
    return []
  }
}

const alerts = createStore<{ held: PrinterAlert[]; closed: string[] }>({ held: [], closed: savedClosed() })

/** Takes an alert from another printer, takes one that's over away, or with null starts over for a new connection. */
export function takeAlert(message: Record<string, unknown> | null) {
  const next = message && parseAlert(message)
  if (message && !next) return
  alerts.set((s) => {
    const held = next ? s.held.filter((a) => a.id !== next.alert.id) : []
    return { ...s, held: next?.active ? [...held, next.alert] : held }
  })
}

/** Closes alerts in this tab, on every printer's page. */
export function closeAlerts(which: (a: PrinterAlert) => boolean) {
  const ids = alerts.get().held.filter(which).map((a) => a.id)
  if (!ids.length) return
  alerts.set((s) => ({ ...s, closed: [...s.closed.filter((id) => !ids.includes(id)), ...ids].slice(-CLOSED_KEPT) }))
  try {
    session.setItem(CLOSED_KEY, JSON.stringify(alerts.get().closed))
  } catch {
    // Private browsing can refuse storage; this page still knows.
  }
}

export const useAlerts = () => useStore(alerts, (s) => s.held.filter((a) => !s.closed.includes(a.id)))

// ---- the two printers asked ----

const through = throughId()
// The cookie or the address the browser came with proves this session to the first printer, whose Moonraker this page
// isn't connected to when it shows another one.
const ownToken = () => client.call<string>('access.oneshot_token').then((v) => v ?? '', () => '')
const ownBase = () => (through ? printerBase() : serviceOrigin())
const own = new Follower(ownBase, through ? null : savedMenu(), ownToken, takeAlert)
const first = through ? new Follower(pageOrigin, savedMenu(), async () => '') : own

/**
 * Whether the first printer has said that the shown one isn't paired with it any more. The menu saved in this browser,
 * a first printer that is away, and an answer without a list of printers say nothing about that.
 */
const unpairedFrom = (s: Link) => through != null && s.away === false && s.peers?.listed === true && !shownPeer(s)

/**
 * Goes to the first printer's own page. The connections of this one go through the first printer, which only checks
 * them as they open, so they'd control the unpaired printer for as long as the page is there. No editor with unsaved
 * changes may keep it, as there's no way left to save them.
 */
const leaveUnpaired = () => leaveFor(`${pageOrigin()}/`)

/** Gives a browser that logged in on the first printer the cookie for the way through it. One that can't have it is let in or sent back by the way through itself. */
const enter = () => request(pageOrigin(), '/enter', { method: 'POST', signal: AbortSignal.timeout(ASK_MS) }).catch(() => {})

/**
 * Keeps that cookie good on a page that came through the first printer: each time the first printer answers after it
 * was away, when its list of printers changes, as an unpairing ends every cookie, and every few hours. What was refused
 * without it retries by itself. One that fails waits for the next of these.
 */
function cookieKeeper() {
  let list = ''
  let at = 0
  return ({ peers, away }: Link) => {
    if (away) list = ''
    if (!through || away !== false || !peers?.listed) return
    const now = peers.printers.map((p) => p.id).join()
    if (now === list && Date.now() - at < ENTER_AGAIN_MS) return
    list = now
    at = Date.now()
    void enter()
  }
}

/** Follows the first printer, on every page. The one shown for a printer that isn't answering follows it alone. */
export function followFirst() {
  let leaving = false
  const keepCookie = cookieKeeper()
  const stop = first.store.subscribe(() => {
    const state = first.store.get()
    if (state.away === false) saveMenu(state.peers)
    if (leaving) return
    if (!unpairedFrom(state)) return keepCookie(state)
    leaving = true
    leaveUnpaired()
  })
  const timer = through ? setInterval(() => keepCookie(first.store.get()), ENTER_CHECK_MS) : undefined
  void first.check()
  return () => {
    stop()
    clearInterval(timer)
  }
}

export function startPeers() {
  followFirst()
  if (own !== first) void own.check()
  // Losing the shown printer asks the first one why at once. Having it back finds a service that an update added.
  client.onState((conn) => {
    if (conn === 'connecting') return
    void first.check()
    if (conn === 'open' && own !== first) void own.check()
  })
}

/** The shown printer's own paired printers, questions, and switches, or null while they aren't known. */
export const usePeers = () => useStore(own.store, (s) => s.peers)

export type MenuPrinter = Omit<PairedPrinter, 'updateNeeded'>
/** Asks the shown printer again, after a page said that it didn't answer. */
export const checkPeers = () => own.check()
export const usePeersAway = () => useStore(own.store, (s) => s.away)

/** The printers to pick from, the first one included, or none without a paired printer. */
function menuPrinters(peers: Peers | null): MenuPrinter[] {
  if (!peers?.printers.length) return []
  const { id, name, model, state, progress, color } = peers
  return [{ id, name, model, address: '', state, progress, color, online: true }, ...peers.printers]
}
export const useMenu = () => {
  const peers = useStore(first.store, (s) => s.peers)
  return { printers: menuPrinters(peers), shown: through ?? peers?.id ?? null }
}

/** The current name of a paired printer, for what names one by its ID, such as a spool. */
export const usePrinterNames = () => {
  const names = useStore(own.store, (s) => Object.fromEntries((s.peers?.printers ?? []).map((p) => [p.id, p.name])))
  return (id: string): string | undefined => names[id]
}

/** What the first printer knows of the shown one, when that is another. */
const shownPeer = (s: Link) => s.peers?.printers.find((p) => p.id === through)

/** The shown printer's own address, for what a browser opens there directly, or null while it isn't known. */
function originOf(s: Link): string | null {
  if (!through) return client.httpBase
  const address = shownPeer(s)?.address
  return address ? `http://${address}` : null
}
export const usePrinterOrigin = () => useStore(first.store, originOf)
export const printerOrigin = () => originOf(first.store.get())
/** Its host alone, for a file's name. */
export const printerHost = () => {
  const origin = printerOrigin()
  return origin && new URL(origin).hostname
}

/**
 * Which of the two printers isn't answering while the page can't reach the one it shows, or null when it isn't known.
 * `first` is the printer in between, without which none can be reached.
 */
export function awayPrinter(s: Link): { name: string; first: boolean } | null {
  if (!through) return null
  if (s.away) return s.peers && { name: s.peers.name, first: true }
  const peer = shownPeer(s)
  return s.away === false && peer && !peer.online ? { name: peer.name, first: false } : null
}
/** Its name on the page shown in its place, where the first printer already said that it's the shown one. */
export const useMissingName = () => useStore(first.store, (s) => (s.away ? s.peers : shownPeer(s))?.name ?? null)
export const useAwayPrinter = () => useStore(first.store, awayPrinter)

/**
 * Whether cameras are held to one still a second: they come through a printer that prints, or whose state isn't known.
 */
export const useSlowStills = () => useStore(first.store, (s) => through != null && s.peers?.state !== 'idle' && s.peers?.state !== 'klipper')

// ---- going to another printer ----

/** The screen that's open, without the file or macro on it, which another printer may not have. */
export function screenHash(hash: string): string {
  const [route = '', sub] = hash.replace(/^#\/?/, '').split('/').filter(Boolean)
  return route ? `#/${route}${sub && route !== 'files' ? `/${sub}` : ''}` : ''
}

/** Shows a paired printer's Valve Oil UI at the address already open, on `hash`, the screen that's open unless given. */
export async function openPrinter(id: string, hash = screenHash(location.hash)) {
  closeAlerts((a) => a.printer === id)
  const { peers } = first.store.get()
  if (id === peers?.id) return location.assign(`${pageOrigin()}/${hash}`)
  await enter()
  location.assign(`${pageOrigin()}/printer/${encodeURIComponent(id)}/valve-oil/${hash}`)
}

// ---- pairing and sharing, on the shown printer ----

/** Sends a change, whose answer is the new state. After one that's refused, the state is read again. */
async function change(path: string, method: 'POST' | 'PATCH' | 'DELETE', body?: Record<string, unknown>) {
  try {
    const peers = parsePeers(await request(ownBase(), path, { method, body }))
    if (peers) own.store.set({ peers, away: false })
    else await own.check()
  } catch (e) {
    await own.check()
    throw e
  }
}

export const pair = (with_: { id: string } | { address: string }) => change('/pair', 'POST', with_)
/** Accepting takes the `digits` the operator compared, since another printer can be asking by the time it arrives. */
export const acceptPairing = (digits: string) => change('/pair/accept', 'POST', { digits })
export const answerPairing = (answer: 'decline' | 'cancel') => change(`/pair/${answer}`, 'POST')
export const isPairing = () => own.store.get().peers?.pairing != null
export const dismissFound = (id: string) => change(`/found/${encodeURIComponent(id)}/dismiss`, 'POST')
export const unpair = (id: string) => change(`/printers/${encodeURIComponent(id)}`, 'DELETE')
export const setShare = (kind: ShareKind, on: boolean) => change('/share', 'PATCH', { [kind]: on })
export const readQuestions = async (kind: QuestionKind) => parseQuestions(await request(ownBase(), `/questions/${kind}`))
export const answerQuestions = (kind: QuestionKind, answers: Answer[]) => change(`/questions/${kind}`, 'POST', { answers })

