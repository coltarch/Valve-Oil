// @vitest-environment happy-dom
// TextField keeps what's typed until the saved value changes, and a new saved value replaces it at once.
import { expect, it } from 'vitest'
import { createElement } from 'react'
import { render, typeInto } from '../../test/dom'
import { TextField } from './common'

function mount() {
  const { container, rerender } = render(null)
  const saved: string[] = []
  const input = () => container.querySelector('input')!
  return {
    render: (value: string) => rerender(createElement(TextField, { value, onSave: (v: string) => saved.push(v) })),
    input,
    type: (text: string) => typeInto(input(), text),
    saved,
  }
}

it('keeps what is typed while the saved value stays the same', () => {
  const f = mount()
  f.render('printer')
  f.type('printer-2')
  f.render('printer')
  expect(f.input().value).toBe('printer-2')
  expect(f.saved).toEqual([])
})

it('replaces what is typed when the saved value changes', () => {
  const f = mount()
  f.render('printer')
  f.type('printer-2')
  f.render('workshop')
  expect(f.input().value).toBe('workshop')
  // And typing goes on from there.
  f.type('workshop-1')
  f.render('workshop')
  expect(f.input().value).toBe('workshop-1')
})
