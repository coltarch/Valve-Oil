// @vitest-environment happy-dom
// The screens of chopper tuning and phase correction: the report shown, a running session, deleting a report, the
// switch to a session's new report, and the commands that move the toolhead.
import { readFileSync } from 'node:fs'
import { createElement, Fragment } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, button, click, render } from '../../../test/dom'
import type { PrinterState } from '../../../state/printer'

vi.hoisted(() => {
  // Controls beside the screen, past runs as a list, and charts drawn at their end.
  window.matchMedia = ((query: string) => ({
    matches: !query.includes('color-scheme'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
  })) as unknown as typeof window.matchMedia
})
type Listed = { name: string; path: string; modified: number; size: number }
const data = vi.hoisted(() => ({
  printer: null as unknown as PrinterState,
  listeners: new Set<() => void>(),
  files: null as Listed[] | null,
  homed: 'xyz',
  sent: [] as string[],
  calls: [] as { method: string; params?: Record<string, unknown> }[],
  answer: (_method: string): Promise<unknown> => Promise.resolve({}),
}))
vi.mock('../../../state/printer', async () => {
  const { useSyncExternalStore } = await vi.importActual<typeof import('react')>('react')
  const subscribe = (listener: () => void) => (data.listeners.add(listener), () => data.listeners.delete(listener))
  const usePrinter = <T,>(select: (s: PrinterState) => T) => select(useSyncExternalStore(subscribe, () => data.printer))
  return {
    usePrinter,
    useObject: (name: string) => usePrinter((s) => s.status[name] ?? {}),
    printer: { get: () => data.printer },
    client: {
      fileUrl: (root: string, path: string) => `http://printer.test/${root}/${path}`,
      call: (method: string, params?: Record<string, unknown>) => (data.calls.push({ method, params }), data.answer(method)),
    },
  }
})
vi.mock('../../../state/job', () => ({ useJobActive: () => ['printing', 'paused'].includes(data.printer.status.print_stats?.state as string) }))
vi.mock('../../control/common', () => ({ send: (gcode: string) => data.sent.push(gcode), useHomedAxes: () => data.homed }))
vi.mock('../tune-dirs', () => ({ useFolder: () => ({ files: data.files, loading: data.files == null }) }))
vi.mock('../TuneCamera', () => ({ TuneCamera: () => null }))

const { AskHost } = await import('../../ui')
const { default: ChopperTool } = await import('./ChopperTool')
const { default: PhaseTool } = await import('./PhaseTool')

const fixture = (path: string) => readFileSync(`${process.cwd()}/src/components/tune/fixtures/${path}`, 'utf8')

/** What each path under the config root answers: a body, or an HTTP status. */
const served = new Map<string, string | number>()
const fetched: { path: string; cache?: RequestCache }[] = []

function printerWith(object: string, status: Record<string, unknown> | undefined, rest: Record<string, unknown> = {}) {
  data.printer = {
    conn: 'open',
    klippy: 'ready',
    settings: { vo_phase_correction: { calibration_center: '195, 200', calibration_area: '100, 110, 290, 300' } },
    status: { print_stats: { state: 'standby' }, idle_timeout: { state: 'Ready' }, toolhead: { homed_axes: data.homed }, ...(status && { [object]: status }), ...rest },
  } as unknown as PrinterState
}
/** The printer reports something new, and what that starts settles. */
const report = (object: string, status: Record<string, unknown> | undefined, rest?: Record<string, unknown>) =>
  act(async () => {
    printerWith(object, status, rest)
    data.listeners.forEach((listener) => listener())
  })
const list = (...paths: string[]) => (data.files = paths.map((path, i) => ({ name: path.split('/').pop()!, path, modified: 1_700_000_000 + i, size: 1 })))

const CHOPPER = {
  name: 'chopper tuning',
  tool: ChopperTool,
  object: 'vo_chopper_tuning',
  title: 'Chopper tuning',
  status: { available: true, last_report: null as string | null, motors: { stepper_x: { state: 'tuned', registers: { tbl: 1, toff: 5, hstrt: 3, hend: 3 } } } },
  older: 'vo_chopper_tuning/tune-20261218-141500.json',
  newer: 'vo_chopper_tuning/verify-20261218-160000.json',
  body: () => fixture('chopper_tuning/simulated-tune-20261218-141500.json'),
  kinds: ['Tune', 'Verification'],
  drawn: 'svg[aria-label="Candidates"]',
  progressPath: 'vo_chopper_tuning/progress.json',
  progress: () => fixture('chopper_tuning/simulated-progress-tune.json'),
  running: { stage: 'search', progress: { done: 48, total: 260, eta_s: 1250 } },
  runningText: ['Tuning · stepper_x · ', '48 / 260', 'About 21 min left', '64 mm/s, direction + · TBL 1'],
  stopMethod: 'printer.vo_chopper_tuning.stop',
  deleteBody: 'The saved settings stay as they are.',
  notAReport: "This file isn't a chopper tuning report.",
  notLoaded: "Chopper tuning isn't loaded in this Klipper.",
  unavailable: "Chopper tuning isn't available on this printer.",
  empty: "Tune to find each motor's quietest chopper settings",
  actions: [
    { label: 'Tune', title: 'Tune the motor chopper', body: 'first across a range of speeds', command: 'VO_CHOPPER_TUNING_CALIBRATE' },
    { label: 'Verify', title: 'Verify chopper tuning', body: 'with the saved and previous settings in turn', command: 'VO_CHOPPER_TUNING_VERIFY' },
  ],
}
const PHASE: typeof CHOPPER = {
  name: 'phase correction',
  tool: PhaseTool,
  object: 'vo_phase_correction',
  title: 'Phase correction',
  status: { available: true, enabled: true, last_report: null, motors: { stepper_x: { corrected: true, why: null } } } as unknown as typeof CHOPPER.status,
  older: 'vo_phase_correction/calibration-20261208-120000.json',
  newer: 'vo_phase_correction/verify-20261208-121500.json',
  body: () => fixture('phase_correction/simulated-calibration-20261208-120000.json'),
  kinds: ['Calibration', 'Verification'],
  drawn: 'svg[role="img"]',
  progressPath: 'vo_phase_correction/progress.json',
  progress: () => fixture('phase_correction/simulated-progress-calibrate.json'),
  running: { phase: 'moving', progress: { done: 12, total: 40 } } as unknown as typeof CHOPPER.running,
  runningText: ['Calibrating · Measuring', '12 of 40 points', 'mm/s, direction '],
  stopMethod: 'printer.vo_phase_correction.stop',
  deleteBody: 'The profile stays as it is.',
  notAReport: "This file isn't a phase correction report.",
  notLoaded: "Phase correction isn't loaded in this Klipper.",
  unavailable: "Phase correction isn't available on this printer.",
  empty: "Calibrate to measure each motor's ripple",
  actions: [
    { label: 'Calibrate', title: 'Calibrate phase correction', body: "along each motor's direction at a series of speeds", command: 'VO_PHASE_CORRECTION_CALIBRATE' },
    { label: 'Verify', title: 'Verify phase correction', body: 'with the correction off and on in random order', command: 'VO_PHASE_CORRECTION_VERIFY' },
  ],
}
const PROFILE = 'vo_phase_correction/profile.json'

async function open(tool: typeof CHOPPER, status: Record<string, unknown> | undefined = tool.status, rest?: Record<string, unknown>) {
  printerWith(tool.object, status, rest)
  const { container } = render(createElement(Fragment, null, createElement(tool.tool), createElement(AskHost)))
  // The reports, the profile, and what they draw.
  await act(async () => {})
  await act(async () => {})
  return container
}
const shownReport = (el: Element) => el.querySelector('.motion-stat')?.textContent ?? null
const screen = (el: Element) => el.querySelector('.motion-screen')!
const past = (el: Element, path: string) => el.querySelector<HTMLButtonElement>(`button[aria-label="Open ${path.split('/').pop()}"]`)!
const isOpen = (el: Element, path: string) => past(el, path).classList.contains('on')
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]')
const answerDialog = async (label: string) => {
  await click(button(dialog()!, label)!)
  await act(async () => {})
}

beforeEach(() => {
  data.files = []
  data.homed = 'xyz'
  data.sent.length = 0
  data.calls.length = 0
  data.answer = () => Promise.resolve({})
  fetched.length = 0
  served.clear()
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    const path = url.replace('http://printer.test/config/', '')
    fetched.push({ path, cache: init?.cache })
    const answer = served.get(path) ?? 404
    return Promise.resolve(typeof answer === 'number' ? new Response('', { status: answer }) : new Response(answer))
  })
})

describe.each([CHOPPER, PHASE])('the $name tool', (tool) => {
  /** Paths no other test read, since the page keeps the reports it has read. */
  const fresh = (() => {
    let second = 0
    return () => {
      const stamp = String(++second).padStart(2, '0')
      return [tool.older, tool.newer].map((path) => path.replace(/\d{2}\.json$/, `${stamp}.json`))
    }
  })()

  it('says what to do first without a report, and why it is unavailable', async () => {
    const el = await open(tool)
    expect(screen(el).textContent).toContain(tool.empty)
    expect(screen(el).textContent).toContain(tool.title)
    expect(shownReport(el)).toBeNull()
    expect(el.querySelector('a[download]')).toBeNull()
    expect(el.textContent).toContain('No reports yet.')

    await report(tool.object, { ...tool.status, available: false, reason: 'No accelerometer.' })
    expect(screen(el).textContent).toContain('No accelerometer.')
    expect(screen(el).textContent).not.toContain(tool.empty)
    await report(tool.object, { ...tool.status, available: false, reason: null })
    expect(screen(el).textContent).toContain(tool.unavailable)
    await report(tool.object, undefined)
    expect(screen(el).textContent).toContain(tool.notLoaded)
  })

  it('shows the newest report, the one opened from the list, and the last error over it', async () => {
    const [older, newer] = fresh()
    list(older, newer, tool.progressPath)
    served.set(older, tool.body()).set(newer, tool.body())
    const el = await open(tool, { ...tool.status, last_error: 'The last run was stopped.' })
    expect(shownReport(el)).toContain(` · ${tool.kinds[1]}`)
    expect(screen(el).querySelector(tool.drawn)).not.toBeNull()
    expect(screen(el).textContent).toContain('The last run was stopped.')
    // The browser may keep a report, and only the one shown is read.
    expect(fetched.filter((f) => /-\d{8}-/.test(f.path))).toEqual([{ path: newer, cache: 'default' }])

    await click(past(el, older))
    await act(async () => {})
    expect(shownReport(el)).toContain(` · ${tool.kinds[0]}`)
    expect(isOpen(el, older)).toBe(true)
    const link = el.querySelector<HTMLAnchorElement>('a[download]')!
    expect(link.getAttribute('href')).toBe(`http://printer.test/config/${older}`)
    expect(link.getAttribute('download')).toBe(older.split('/').pop())
    // Back to one already read, without reading it again.
    await click(past(el, newer))
    expect(fetched.filter((f) => f.path === newer)).toHaveLength(1)
  })

  it('says when a report cannot be read or is another file', async () => {
    const [older, newer] = fresh()
    list(older, newer)
    served.set(older, 500).set(newer, '{"format":"something else"}')
    const el = await open(tool)
    expect(screen(el).textContent).toContain(tool.notAReport)
    await click(past(el, older))
    await act(async () => {})
    expect(screen(el).textContent).toContain("Couldn't read the file (500)")
  })

  it('shows a running session in place of the report, and stops it', async () => {
    const [older] = fresh()
    list(older, tool.progressPath)
    served.set(older, tool.body()).set(tool.progressPath, tool.progress())
    const running = { ...tool.status, active: true, message: 'Moving the X motor.', last_error: 'An old error.', ...tool.running }
    const el = await open(tool, running)
    for (const text of [...tool.runningText, 'Moving the X motor.']) expect(screen(el).textContent).toContain(text)
    expect(screen(el).textContent).not.toContain('An old error.')
    expect(shownReport(el)).toBeNull()
    const bar = el.querySelector('[role="progressbar"]')!
    const { done, total } = tool.running.progress
    expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual([String(done), String(total)])
    expect((bar.firstElementChild as HTMLElement).style.width).toBe(`${(done / total) * 100}%`)
    for (const { label } of tool.actions) expect(button(el, label)!.disabled).toBe(true)

    // progress.json is read again after each run, and never from the browser's copy.
    const reads = () => fetched.filter((f) => f.path === tool.progressPath)
    expect(reads()).toEqual([{ path: tool.progressPath, cache: 'no-store' }])
    await report(tool.object, { ...running, message: 'Next.' })
    expect(reads()).toHaveLength(1)
    await report(tool.object, { ...running, progress: { ...tool.running.progress, done: done + 1 } })
    expect(reads()).toHaveLength(2)

    data.answer = () => Promise.reject(new Error('Lost the connection'))
    await click(button(el, 'Stop')!)
    expect(data.calls).toEqual([{ method: tool.stopMethod, params: undefined }])
    expect(button(el, 'Stop')!.disabled).toBe(false)
    data.answer = () => Promise.resolve({})
    await click(button(el, 'Stop')!)
    expect(button(el, 'Stopping')!.disabled).toBe(true)
    expect(data.sent).toEqual([])
  })

  it('opens the report a session ends with, and not the one there when the page opened', async () => {
    const [older, newer] = fresh()
    const [, made] = fresh()
    for (const path of [older, newer, made]) served.set(path, tool.body())
    list(older, newer)
    const el = await open(tool, { ...tool.status, last_report: older })
    expect(isOpen(el, newer)).toBe(true)
    await click(past(el, older))
    await report(tool.object, { ...tool.status, active: true, ...tool.running, last_report: older })
    list(older, newer, made)
    // The status names it by its path on the printer.
    await report(tool.object, { ...tool.status, last_report: `/home/qidi/printer_data/config/${made}` })
    expect(isOpen(el, made)).toBe(true)
    expect(isOpen(el, older)).toBe(false)
    // One that comes with no session seen here opens too, and a later update leaves the operator's pick alone.
    await report(tool.object, { ...tool.status, last_report: newer })
    expect(isOpen(el, newer)).toBe(true)
    await click(past(el, older))
    await report(tool.object, { ...tool.status, last_report: newer, message: 'Done.' })
    expect(isOpen(el, older)).toBe(true)
  })

  it('deletes a report after asking, and shows the newest one left', async () => {
    const [older, newer] = fresh()
    list(older, newer)
    served.set(older, tool.body()).set(newer, tool.body())
    const el = await open(tool)
    await click(past(el, older))
    const name = older.split('/').pop()!
    const remove = () => el.querySelector<HTMLButtonElement>(`button[aria-label="Delete ${name}"]`)!
    await click(remove())
    expect(dialog()!.textContent).toContain('Delete report')
    expect(dialog()!.textContent).toContain(`Delete ${name}? ${tool.deleteBody}`)
    await answerDialog('Cancel')
    expect(data.calls).toEqual([])

    // One that fails keeps the report open.
    data.answer = () => Promise.reject(new Error('Permission denied'))
    await click(remove())
    await answerDialog('Delete')
    expect(isOpen(el, older)).toBe(true)
    data.answer = () => Promise.resolve({})
    await click(remove())
    await answerDialog('Delete')
    expect(data.calls).toEqual(Array(2).fill({ method: 'server.files.delete_file', params: { path: `config/${older}` } }))
    expect(isOpen(el, newer)).toBe(true)
  })

  it.each(tool.actions)('asks before $label, and homes first where it has to', async ({ label, title, body, command }) => {
    list(PROFILE)
    served.set(PROFILE, fixture('phase_correction/simulated-profile.json'))
    const el = await open(tool)
    await click(button(el, label)!)
    for (const text of [title, body, '195, 200', 'inside X 100–290 mm and Y 110–300 mm']) expect(dialog()!.textContent).toContain(text)
    expect(dialog()!.textContent).not.toContain('The printer homes first.')
    await answerDialog('Cancel')
    expect(data.sent).toEqual([])
    await click(button(el, label)!)
    await answerDialog(label)
    expect(data.sent).toEqual([command])

    data.homed = 'x'
    await report(tool.object, tool.status)
    await click(button(el, label)!)
    expect(dialog()!.textContent).toContain('The printer homes first. The toolhead moves to')
    await answerDialog(label)
    expect(data.sent).toEqual([command, `G28\n${command}`])

    // A print that starts while the dialog is open.
    await click(button(el, label)!)
    await report(tool.object, tool.status, { print_stats: { state: 'printing' } })
    await answerDialog(label)
    expect(data.sent).toHaveLength(2)
    expect(button(el, label)!.disabled).toBe(true)
  })
})

describe('the phase correction tool', () => {
  it('says whether it is on and where a report came from, and opens How it works', async () => {
    list(PROFILE, PHASE.older.replace('120000', '110000'))
    served.set(PROFILE, fixture('phase_correction/simulated-profile.json')).set(PHASE.older.replace('120000', '110000'), fixture('phase_correction/plus5-upstream-calibration-20261208-011209.json'))
    const el = await open(PHASE)
    const pills = () => [...el.querySelectorAll('.motion-toolbar .pill')].map((pill) => pill.textContent)
    expect(pills()).toEqual(['On', 'From klipper-phase-correction'])
    await click(button(el, 'How it works')!)
    expect(button(el, 'Back')).toBeDefined()
    expect(shownReport(el)).toBeNull()
    expect(pills()).toEqual(['On'])
    // A report from the list closes it, and so does Back.
    await click(el.querySelector<HTMLButtonElement>('button[aria-label^="Open calibration-"]')!)
    expect(button(el, 'Back')).toBeUndefined()
    expect(shownReport(el)).toContain('Calibration')
    await click(button(el, 'How it works')!)
    await click(button(el, 'Back')!)
    expect(shownReport(el)).toContain('Calibration')
  })
})
