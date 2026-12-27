import { CircleAlert, CircleCheck, X } from 'lucide-react'
import { createStore, useStore } from '../lib/store'
import { t } from '../i18n'
import { errorText } from '../lib/browser'
import { Spinner } from './ui'

type Toast = { id: number; text: string; tone: 'error' | 'ok' | 'busy' }
const toasts = createStore<Toast[]>([])
let nextId = 0

/** Shows a toast. More than four drop the oldest, but not one whose work still runs. */
function show(text: string, tone: Toast['tone']) {
  const id = ++nextId
  toasts.set((t) => {
    const oldest = t.length > 3 ? t.find((x) => x.tone !== 'busy') : undefined
    return [...t.filter((x) => x !== oldest), { id, text, tone }]
  })
  return id
}
export function toast(text: string, tone: 'error' | 'ok' = 'ok') {
  const id = show(text, tone)
  setTimeout(() => dismiss(id), tone === 'error' ? 8000 : 3500)
}
function dismiss(id: number) {
  toasts.set((t) => t.filter((x) => x.id !== id))
}

/** Runs an async action and reports a failure as a toast, which `message` words around the error. */
export async function attempt<T>(fn: () => Promise<T>, message = (error: string) => error): Promise<T | undefined> {
  try {
    return await fn()
  } catch (e) {
    toast(message(errorText(e)), 'error')
    return undefined
  }
}

/** `attempt`, with `text` as a toast for as long as the action runs. */
export async function attemptShowing<T>(text: string, fn: () => Promise<T>): Promise<T | undefined> {
  const id = show(text, 'busy')
  try {
    return await attempt(fn)
  } finally {
    dismiss(id)
  }
}

export function Toasts() {
  const list = useStore(toasts, (t) => t)
  // The region stays mounted with no toasts in it, so a screen reader is already watching it when one arrives. A toast
  // added to it is read politely, and an error, as an alert, at once.
  return (
    <div className="pointer-events-none z-70 flex w-full flex-col items-center gap-2 px-1" aria-live="polite">
      {list.map((item) => (
        <div
          key={item.id}
          className="pointer-events-auto flex max-w-[min(520px,100%)] items-start gap-2.5 rounded-xl bg-surface px-3.5 py-2.5"
          style={{ boxShadow: 'var(--shadow-overlay)' }}
          role={item.tone === 'error' ? 'alert' : undefined}
          aria-atomic="true"
        >
          {item.tone === 'busy' ? (
            <Spinner size={17} className="mt-px" />
          ) : item.tone === 'error' ? (
            <CircleAlert size={17} className="mt-px flex-none text-bad" />
          ) : (
            <CircleCheck size={17} className="mt-px flex-none text-good" />
          )}
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{item.text}</span>
          <button className="iconbtn -my-1 -mr-2 h-7 w-7" onClick={() => dismiss(item.id)} aria-label={t('common.dismiss')}>
            <X size={15} />
          </button>
        </div>
      ))}
    </div>
  )
}
