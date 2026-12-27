// A stand-in for the Moonraker client under ./printer, for tests of the printer state itself: each request waits in
// `fake.calls` for the test to answer it. Tests mock ../moonraker/client with `clientMock`.
import { vi } from 'vitest'

type Call = { method: string; params?: Record<string, unknown>; resolve: (v: unknown) => void; reject: (e: Error) => void }

const fresh = () => ({
  calls: [] as Call[],
  handlers: new Map<string, (params: unknown[]) => void>(),
  onState: null as ((s: string) => void) | null,
})
// One fake for every copy of this module, as tests that reset modules load it again.
const g = globalThis as { __voFakeClient?: ReturnType<typeof fresh> }
export const fake = (g.__voFakeClient ??= fresh())

export const clientMock = {
  resolveMoonrakerOrigin: () => 'http://printer.test',
  MoonrakerClient: class {
    call(method: string, params?: Record<string, unknown>) {
      return new Promise((resolve, reject) => fake.calls.push({ method, params, resolve, reject }))
    }
    on(method: string, fn: (params: unknown[]) => void) {
      fake.handlers.set(method, fn)
    }
    onState(fn: (s: string) => void) {
      fake.onState = fn
    }
    connect() {}
  },
}

export const tick = () => vi.advanceTimersByTimeAsync(0)

/** The oldest request for `method`, taken off the list for the test to answer. */
export function take(method: string) {
  const i = fake.calls.findIndex((c) => c.method === method)
  // i18n-ignore: for whoever runs the tests
  if (i < 0) throw new Error(`no pending ${method}; pending: ${fake.calls.map((c) => c.method).join(', ')}`)
  return fake.calls.splice(i, 1)[0]
}

export async function answer(method: string, value: unknown) {
  take(method).resolve(value)
  await tick()
}

/** A fresh ./printer, with no requests sent yet. */
export async function loadPrinter() {
  vi.resetModules()
  fake.calls.length = 0
  fake.handlers.clear()
  vi.stubGlobal('__APP_VERSION__', 'test')
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 0))
  return import('./printer')
}
