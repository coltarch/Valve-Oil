// Paired printers (vo-services peers) at /vo-peers/api/v1/, with their pages at /printer/<ID>/ as the printer's nginx
// passes them on. The second printer is this fake again, on the next port, printing. It answers there at its own address
// too, with the first one paired.
//
// Pick the state with `--peers <state>`, or switch at runtime with `VO_PEERS NAME=<state>`:
//   none       no other printer (the default)
//   absent     a release without the service
//   found      a Plus 5 on the network, not paired
//   asking     this printer asked it to pair; it accepts after 20 seconds, and `VO_PEERS NAME=declined` declines
//   asked      it asked this one
//   joining    the same, with a group of three to join
//   paired     paired with it
//   group      also with a Smart 5 that's off and a Q2 on an earlier release, which can't share spools yet
//   questions  paired, with items that look the same: 20 identical filaments, and others with different values
//   alerts     paired, with an alert of every kind from it
//   over       takes the alerts back
//   off        the paired printer stops answering
//   restart    this printer's web server, Moonraker, and services stop answering for 15 seconds
import { spawn } from 'node:child_process'
import { request } from 'node:http'
import { connect } from 'node:net'
import { fileURLToPath } from 'node:url'

const ID = { max4: '11111111-1111-4111-8111-111111111111', plus5: '22222222-2222-4222-8222-222222222222', smart5: '33333333-3333-4333-8333-333333333333', q2: '44444444-4444-4444-8444-444444444444' }
const PRINTERS = {
  max4: { id: ID.max4, name: 'Max 4', model: 'max4', address: '192.168.1.40', version: '26.12.27.1', color: '#f0b158' },
  plus5: { id: ID.plus5, name: 'Plus 5', model: 'plus5', address: '192.168.1.51', version: '26.12.27.1', color: '#3aa0ff' },
  smart5: { id: ID.smart5, name: 'Smart 5 in the shed', model: 'smart5', address: '192.168.1.52', version: '26.12.27.1', color: '#5bb974' },
  q2: { id: ID.q2, name: 'Q2', model: 'q2', address: '192.168.1.53', version: '26.12.20.2', color: null },
}
const KINDS = ['filaments', 'spools', 'presets', 'notifications', 'alerts', 'downloads']

const filament = (name, vendor, max, more = {}) => ({ name: `${vendor} ${name}`, origin: 'own', entry: { filament_vendor: vendor, type: 'PETG', nozzle_temperature: [230, max], box_temperature_range_high: ['60'], chamber_temperatures: '0', filament_is_support: '0', ...more } })
const preset = (name, nozzle, bed, gcode) => ({ name, values: { extruder: { value: nozzle, type: 'heater', active: true }, heater_bed: { value: bed, type: 'heater', active: true } }, ...(gcode ? { gcode } : {}) })

function questions() {
  const q = (id, mine, theirs, same = false) => ({ id, mine, theirs, same, printer: ID.plus5 })
  return {
    filaments: [
      ...Array.from({ length: 20 }, (_, i) => q(`same-${i}`, filament(`PETG ${i + 1}`, 'Fennec', 260), filament(`PETG ${i + 1}`, 'Fennec', 260), true)),
      q('shop', filament('PETG', 'Shop', 250), filament('PETG', 'Shop', 265, { box_temperature_range_high: ['55'] })),
      q('shipped:QFB99', filament('PETG', 'Generic', 260), filament('PETG', 'Generic', 270)),
      // An own filament with the name of an edited one, which can't be one.
      { ...q('shipped:QFB98:e', filament('PETG', 'Elegoo', 250), filament('PETG', 'Elegoo', 260)), join: false },
      q('profile', filament('ASA', 'Shop', 270), filament('ASA', 'Shop', 270, { filament_flow_ratio: ['0.97'] })),
    ],
    presets: [q('petg', preset('PETG', 245, 75), preset('PETG', 250, 80, 'M106 P3 S0'))],
    notifications: [
      q('phone', { name: 'My phone', service: 'ntfy', address: 'ntfys://g...x/', events: ['attention', 'finished', 'failed'], photo: true }, { name: 'My phone', service: 'ntfy', address: 'ntfys://g...x/', events: ['finished'], photo: false }),
    ],
  }
}

export function install(fake) {
  const { args } = fake
  const port = Number(args.port ?? 7125)
  // The second printer's own fake knows the first one's port.
  const second = args['peers-of'] != null
  const self = second ? PRINTERS.plus5 : PRINTERS.max4
  const share = Object.fromEntries(KINDS.map((kind) => [kind, true]))
  let sc = {}
  let child = null
  let down = false
  let timer
  const pages = new Set()
  const passing = new Set()

  if (second) ((((fake.state.database ??= {}).fluidd ??= {}).uiSettings ??= {}).general ??= {}).instanceName = self.name

  const doing = () => {
    const print = fake.state.status.print_stats?.state
    const printing = print === 'printing' || print === 'paused'
    return { state: printing ? print : 'idle', progress: printing ? (fake.state.status.virtual_sdcard?.progress ?? 0) : null }
  }
  const peer = (p, more = {}) => ({ ...p, online: true, state: 'idle', progress: null, last_seen: Math.floor(Date.now() / 1000), update_needed: null, ...more })
  const state = () => ({
    id: self.id, name: self.name, model: self.model, color: self.color, ...doing(),
    share, printers: sc.printers, found: sc.found, ended: sc.ended,
    // What both printers have on, from when the digits are there. The other one has everything on.
    pairing: sc.pairing && { ...sc.pairing, share: sc.pairing.digits ? KINDS.filter((kind) => share[kind]) : [] },
    questions: Object.fromEntries(Object.entries(sc.questions).map(([kind, list]) => [kind, list.length]).filter(([, n]) => n)),
    not_shared: sc.notShared,
  })
  const tell = (message) => { for (const ws of pages) ws.send(JSON.stringify(message)) }
  const changed = () => tell({ type: 'state', state: state() })

  const other = () => peer(second ? PRINTERS.max4 : PRINTERS.plus5, second ? {} : { state: 'printing', progress: 0.42 })
  function pairUp() {
    sc.printers = [...sc.printers, other(), ...(sc.pairing?.group.length ? [peer(PRINTERS.smart5)] : [])]
    Object.assign(sc, { pairing: null, found: [], ended: null })
    startSecond()
  }
  function startSecond() {
    if (second || child) return
    child = spawn(process.execPath, [fileURLToPath(new URL('../fake-moonraker.mjs', import.meta.url)), '--port', String(port + 1), '--peers-of', String(port), '--scenario', 'printing'], { stdio: ['ignore', 'ignore', 'inherit'] })
  }
  const stopSecond = () => void (child?.kill(), (child = null))
  process.on('exit', stopSecond)
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit())

  const alert = (event, message, active = true) => ({ type: 'alert', alert: { id: `alert-${event}`, printer: ID.plus5, name: PRINTERS.plus5.name, event, message, active } })
  const ALERTS = [
    ['finished', 'enclosure_lid.gcode.3mf'],
    ['paused', 'The filament ran out in slot 1B.'],
    ['failed', 'QDE_004_008\nThe filament broke in the Box.'],
    ['klipper', "Heater extruder not heating at expected rate\nSee the 'verify_heater' section in docs/Config_Reference.md"],
  ]

  function apply(name) {
    clearTimeout(timer)
    if (name === 'restart') {
      down = true
      fake.closeMoonrakerSockets()
      for (const ws of pages) ws.terminate()
      for (const socket of passing) socket.destroy()
      setTimeout(() => (down = false), 15_000)
      return 'Paired printers: this printer restarts'
    }
    if (name === 'declined') {
      Object.assign(sc, { pairing: null, ended: { reason: 'declined', printer: PRINTERS.plus5.name } })
      changed()
      return 'Paired printers: declined'
    }
    if (name === 'off') {
      stopSecond()
      sc.printers = sc.printers.map((p) => (p.id === ID.plus5 ? { ...p, online: false, state: null, progress: null } : p))
      changed()
      return 'Paired printers: the Plus 5 is off'
    }
    if (name === 'over') {
      for (const [event, message] of ALERTS) tell(alert(event, message, false))
      sc.alerts = []
      return 'Paired printers: the alerts are over'
    }
    sc = { name, printers: [], found: [], pairing: null, ended: null, questions: {}, notShared: [], alerts: [] }
    const plus5 = { ...PRINTERS.plus5, offer: name === 'found' }
    if (['found', 'asking', 'asked', 'joining'].includes(name)) sc.found = [plus5]
    if (['paired', 'group', 'questions', 'alerts'].includes(name)) pairUp()
    else stopSecond()
    if (name === 'asking') ask()
    if (name === 'asked' || name === 'joining') sc.pairing = { side: 'asked', printer: plus5, group: name === 'joining' ? [PRINTERS.smart5.name] : [], digits: '604218', expires: Math.floor(Date.now() / 1000) + 300 }
    if (name === 'group') {
      sc.printers.push(
        peer(PRINTERS.smart5, { online: false, state: null }),
        peer(PRINTERS.q2, { state: 'klipper', update_needed: { kinds: ['spools', 'presets'], printer: ID.q2 } }),
      )
      sc.notShared = [{ kind: 'notifications', name: 'Workshop chat', reason: 'full' }]
    }
    if (name === 'questions') sc.questions = questions()
    if (name === 'alerts') sc.alerts = ALERTS
    changed()
    for (const [event, message] of sc.alerts) tell(alert(event, message))
    return `Paired printers: ${name}`
  }
  function ask() {
    const plus5 = { ...PRINTERS.plus5, offer: false }
    sc.ended = null
    // The digits come once both printers have exchanged what they're worked out from.
    sc.pairing = { side: 'asking', printer: plus5, group: [], digits: null, expires: Math.floor(Date.now() / 1000) + 300 }
    timer = setTimeout(() => {
      sc.pairing.digits = '604218'
      changed()
      timer = setTimeout(() => (pairUp(), changed()), 20_000)
    }, 1500)
  }

  fake.http(async (req, res, path) => {
    if (down) return (req.socket.destroy(), true)
    const passed = /^\/printer\/([0-9a-f-]{36})(\/.*)$/.exec(req.url)
    if (passed) return (pass(req, res, passed[1], passed[2]), true)
    if (!path.startsWith('/vo-peers/api/v1/') || sc.name === 'absent') return false
    const route = path.slice('/vo-peers/api/v1/'.length)
    const send = (status, body) => (fake.json(res, status, body), true)
    const [head, id, last] = route.split('/')
    if (req.method === 'GET') {
      if (route === 'state') return send(200, state())
      if (head === 'questions') return send(200, { questions: sc.questions[id] ?? [] })
      return send(404, { message: 'Not found.' })
    }
    if (req.headers['x-valve-oil'] !== 'peers') return send(403, { message: 'Missing X-Valve-Oil header.' })
    const body = await fake.jsonBody(req, res)
    if (body === undefined) return true
    await fake.sleep(250)
    if (route === 'enter') return (res.writeHead(204).end(), true)
    if (route === 'pair') {
      if (body.address && body.address !== PRINTERS.plus5.address) return send(502, { message: `No Valve Oil printer answered at ${body.address}.` })
      ask()
    } else if (route === 'pair/accept') {
      if (typeof body.digits !== 'string') return send(400, { message: 'Send the digits that were shown.' })
      if (sc.pairing?.side !== 'asked') return send(409, { message: 'No printer is asking to pair any more.' })
      if (sc.pairing.digits !== body.digits) return send(409, { message: `${sc.pairing.printer.name} is asking to pair now. Compare the digits again.` })
      pairUp()
    } else if (route === 'pair/decline' || route === 'pair/cancel') {
      clearTimeout(timer)
      Object.assign(sc, { pairing: null, ended: null })
    } else if (head === 'found' && last === 'dismiss') sc.found = sc.found.map((p) => (p.id === id ? { ...p, offer: false } : p))
    else if (head === 'printers' && req.method === 'DELETE') {
      sc.printers = id === self.id ? [] : sc.printers.filter((p) => p.id !== id)
      if (!sc.printers.some((p) => p.id === ID.plus5)) sc.found = [{ ...PRINTERS.plus5, offer: false }]
    } else if (route === 'share') Object.assign(share, body)
    else if (head === 'questions') {
      if (body.answers.some((a) => a.join && sc.questions[id]?.find((q) => q.id === a.id)?.join === false)) return send(400, { message: 'These two can only be kept apart.' })
      const answered = body.answers.map((a) => a.id)
      sc.questions[id] = (sc.questions[id] ?? []).filter((q) => !answered.includes(q.id))
    } else return send(404, { message: 'Not found.' })
    changed()
    return send(200, state())
  })

  fake.websocket('/vo-peers/api/v1/events', (ws) => {
    pages.add(ws)
    ws.on('close', () => pages.delete(ws))
    ws.send(JSON.stringify({ type: 'state', state: state() }))
    for (const [event, message] of sc.alerts) ws.send(JSON.stringify(alert(event, message)))
  })

  // ---- /printer/<ID>/, as the printer's nginx has it ----
  const target = (id) => (id === ID.plus5 && child ? port + 1 : null)
  const reaches = (id) => sc.printers?.some((p) => p.id === id)

  function pass(req, res, id, url) {
    if (!reaches(id)) return /text\/html/.test(req.headers.accept ?? '') ? res.writeHead(302, { Location: '/' }).end() : res.writeHead(403).end()
    const away = () => {
      if (res.headersSent) return res.destroy()
      // The address in the browser stays, as with nginx's error_page.
      const page = request({ port, path: '/valve-oil/away.html' }, (r) => (res.writeHead(502, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }), r.pipe(res)))
      page.on('error', () => res.writeHead(502).end()).end()
    }
    const to = target(id)
    if (!to) return away()
    const on = request({ port: to, path: url, method: req.method, headers: req.headers }, (r) => {
      const { location } = r.headers
      res.writeHead(r.statusCode, { ...r.headers, ...(location?.startsWith('/') ? { location: `/printer/${id}${location}` } : {}) })
      r.pipe(res)
    })
    on.on('error', away)
    req.pipe(on)
  }

  fake.upgrade((req, socket, head) => {
    if (down) return (socket.destroy(), true)
    const passed = /^\/printer\/([0-9a-f-]{36})(\/.*)$/.exec(req.url)
    if (!passed) return false
    const to = reaches(passed[1]) && target(passed[1])
    if (!to) return (socket.destroy(), true)
    const on = connect(to, '127.0.0.1', () => {
      const headers = Object.entries(req.headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')
      on.write(`GET ${passed[2]} HTTP/1.1\r\n${headers}\r\n`)
      on.write(head)
      on.pipe(socket).pipe(on)
    })
    on.on('error', () => socket.destroy())
    socket.on('error', () => on.destroy())
    passing.add(socket)
    socket.on('close', () => (passing.delete(socket), on.destroy()))
    return true
  })

  apply(second ? 'paired' : typeof args.peers === 'string' ? args.peers : 'none')
  // The printers' progress in the menu.
  setInterval(() => {
    const plus5 = sc.printers?.find((p) => p.id === ID.plus5)
    if (!plus5?.online || !pages.size || plus5.progress == null) return
    plus5.progress = Math.min(1, plus5.progress + 0.01)
    changed()
  }, 5000).unref()
  fake.scenarioCommand('VO_PEERS', 'Switch the paired printers', 'paired', apply)
}
