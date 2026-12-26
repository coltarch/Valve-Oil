// @vitest-environment happy-dom
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { act, click, render } from '../../test/dom'
import { en } from '../../i18n/en'
import { HELP_TOPICS, HelpTip } from './HelpTip'
import { MOTION_TOOLS } from './motion/motion-tools'

describe('Tune help', () => {
  it('has a title, what it does and how to use it for every topic', () => {
    for (const topic of HELP_TOPICS) {
      const entry = (en.tune.help as Record<string, unknown>)[topic] as Record<string, string>
      expect(entry, topic).toBeDefined()
      for (const part of ['title', 'what', 'use']) expect(entry[part], `${topic}.${part}`).toMatch(/\S/)
    }
  })
  it('covers every Motion tool', () => {
    for (const tool of MOTION_TOOLS) expect(HELP_TOPICS as readonly string[]).toContain(tool)
  })
})

describe('the help panel', () => {
  const open = async () => {
    const { container } = render(createElement(HelpTip, { topic: 'endstops' }))
    await click(container.querySelector('button')!)
    return container
  }
  const panel = (el: Element) => el.querySelector('[role=dialog]')

  it('is drawn over the page beside its button', async () => {
    const el = panel(await open())
    expect(el?.classList.contains('anchored')).toBe(true)
    expect(el?.getAttribute('popover')).toBe('manual')
  })
  it('closes as the page scrolls, and stays open as it scrolls itself', async () => {
    const container = await open()
    act(() => void panel(container)!.dispatchEvent(new Event('scroll')))
    expect(panel(container)).not.toBeNull()
    act(() => void document.body.dispatchEvent(new Event('scroll')))
    expect(panel(container)).toBeNull()
  })
})
