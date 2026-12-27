import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../i18n', () => ({ t: (key: string) => key }))

import { Toasts, attemptShowing, toast } from './toast'

const render = () => renderToStaticMarkup(createElement(Toasts))

describe('toasts', () => {
  afterEach(() => {
    vi.runAllTimers()
    vi.useRealTimers()
  })

  it('keeps one polite live region mounted, with errors in it read as alerts', () => {
    vi.useFakeTimers()
    // Mounted before any toast, so a screen reader is already watching it.
    expect(render()).toMatch(/^<div [^>]*aria-live="polite"[^>]*><\/div>$/)
    toast('Saved')
    toast('Failed', 'error')
    const html = render()
    expect(html.match(/aria-live=/g)).toHaveLength(1)
    expect(html).toMatch(/<div class="[^"]*" style="[^"]*" aria-atomic="true">.*Saved/)
    expect(html).toMatch(/role="alert" aria-atomic="true">.*Failed/)
    expect(html.match(/role=/g)).toHaveLength(1)
  })

  it('shows what runs until it ends, past other toasts and any time', async () => {
    vi.useFakeTimers()
    let end = () => {}
    const done = attemptShowing('Preparing', () => new Promise<void>((resolve) => (end = resolve)))
    for (const n of [1, 2, 3, 4, 5]) toast(`Other ${n}`)
    expect(render()).toContain('Preparing')
    expect(render()).not.toContain('Other 2<')
    vi.advanceTimersByTime(10 * 60_000)
    expect(render()).toContain('Preparing')
    end()
    await done
    expect(render()).not.toContain('Preparing')

    await attemptShowing('Preparing', () => Promise.reject(new Error('No space')))
    expect(render()).not.toContain('Preparing')
    expect(render()).toMatch(/role="alert".*No space/)
  })
})
