// @vitest-environment happy-dom
// New macro and Organize keep showing as the printer's macro file comes and goes, as on a Klipper restart.
import { expect, it } from 'vitest'
import { createElement } from 'react'
import { act, render } from '../../test/dom'
import { printer } from '../../state/printer'
import { MacrosActions } from './Macros'
import { t } from '../../i18n'

it('shows New macro only while the macro file is there, without failing as it comes and goes', () => {
  const objects = (list: string[]) => act(() => printer.set((s) => ({ ...s, objects: list })))
  objects([])
  const { container: host } = render(createElement(MacrosActions))
  expect(host.textContent).not.toContain(t('control.macros.new'))
  objects(['vo_user_macros'])
  expect(host.textContent).toContain(t('control.macros.new'))
  objects([])
  expect(host.textContent).not.toContain(t('control.macros.new'))
  expect(host.textContent).toContain(t('control.macros.organize'))
})
