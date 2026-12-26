// @vitest-environment happy-dom
import { createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, click, render } from '../../../test/dom'

const media = vi.hoisted(() => ({ wide: false }))
vi.hoisted(() => {
  window.matchMedia = ((query: string) => ({ matches: media.wide, media: query, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
})
vi.mock('../TuneCamera', () => ({ TuneCamera: () => 'camera' }))

const { MotionSide, PastRuns } = await import('./MotionSide')

const runs = [
  { key: 'new', time: 2000, note: 'Tune', label: 'Open new' },
  { key: 'old', time: 1000, note: 'Verification', label: 'Open old' },
]
const past = (shown: string | null, onOpen = (_: string) => {}) => createElement(PastRuns, { title: 'Reports', empty: 'None yet', runs, shown, onOpen })

beforeEach(() => void (media.wide = false))

describe("a tool's controls", () => {
  it('come first in one column, with the camera and what the tool does at its end', () => {
    const { container } = render(createElement(MotionSide, { head: 'head ', about: 'about', children: 'controls' }))
    expect(container.querySelector('.motion-insp')?.textContent).toBe('head controls')
    expect(container.querySelector('.motion-end')?.textContent).toBe('cameraabout')
  })

  it('keep everything together in a column of their own', () => {
    media.wide = true
    const { container } = render(createElement(MotionSide, { head: 'head ', about: 'about ', children: 'controls' }))
    expect(container.querySelector('.motion-insp')?.textContent).toBe('camerahead about controls')
    expect(container.querySelector('.motion-end')).toBeNull()
  })
})

describe('past runs', () => {
  it('are a picker in one column, which opens the run picked', () => {
    const opened: string[] = []
    const { container } = render(past('new', (key) => opened.push(key)))
    const select = container.querySelector('select')!
    expect([...select.options].map((o) => o.value)).toEqual(['new', 'old'])
    act(() => {
      select.value = 'old'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(opened).toEqual(['old'])
  })

  it('have no picker while no run is shown, as while one is measured', () => {
    expect(render(past(null)).container.textContent).toBe('')
  })

  it('are a list where they have room', async () => {
    media.wide = true
    const opened: string[] = []
    const { container } = render(past(null, (key) => opened.push(key)))
    await click(container.querySelector<HTMLElement>('[aria-label="Open old"]')!)
    expect(opened).toEqual(['old'])
  })
})
