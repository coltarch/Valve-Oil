// @vitest-environment happy-dom
// QIDI's Moonraker reports an object's centre without its outline (issue #935), and Klipper can have none after a power-loss
// resume. Its dot on the map then works as an outline does.
import { createElement, Fragment } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, button, click, render } from '../../test/dom'

const sent = vi.hoisted(() => [] as string[])
vi.mock('../control/common', async (original) => ({ ...(await original<typeof import('../control/common')>()), send: (g: string) => void sent.push(g) }))

vi.stubGlobal('location', { search: '', origin: 'http://localhost', protocol: 'http:', host: 'localhost' })
const { client, printer } = await import('../../state/printer')
const { AskHost } = await import('../ui')
const { ExcludeObjectsDialog } = await import('./ExcludeObjects')

/** The dialog's map, and each object's shape on it by its name. */
function map() {
  const svg = document.querySelector('svg[role="img"]')!
  const shape = (name: string) => [...svg.querySelectorAll('g')].find((g) => g.querySelector('title')?.textContent === name)!
  return { svg, shape }
}
// QIDI's Moonraker takes the outlines out of the subscription, so they're queried (state/object-outlines.ts).
describe('the outlines the subscription lacks', () => {
  const square = (x: number, y: number) => [[x - 4, y - 4], [x + 4, y - 4], [x + 4, y + 4], [x - 4, y + 4]]
  const define = (objects: object[]) => printer.set((s) => ({ ...s, klippy: 'ready', status: { ...s.status, exclude_object: { objects, excluded_objects: [], current_object: null } } }))
  const show = () => act(async () => void render(createElement(ExcludeObjectsDialog, { onClose: () => {} })))
  const query = (answer: () => Promise<unknown>) => vi.spyOn(client, 'call').mockImplementation(answer as never)
  const answer = (objects: object[]) => async () => ({ status: { exclude_object: { objects } } })

  it('are queried once for a list of objects, and drawn', async () => {
    const call = query(answer([{ name: 'A', center: [50, 50], polygon: square(50, 50) }, { name: 'B', center: [90, 90], polygon: square(90, 90) }]))
    define([{ name: 'A', center: [50, 50] }, { name: 'B', center: [90, 90] }])
    await show()
    expect(call.mock.calls).toEqual([['printer.objects.query', { objects: { exclude_object: ['objects'] } }]])
    expect(map().svg.querySelectorAll('polygon')).toHaveLength(2)
    expect(map().svg.querySelector('circle')).toBeNull()
    await act(async () => printer.set((s) => ({ ...s, status: { ...s.status, exclude_object: { ...s.status.exclude_object, current_object: 'A' } } })))
    expect(call).toHaveBeenCalledTimes(1)
  })

  it('are queried again for the next print, and never drawn for an object somewhere else', async () => {
    query(() => new Promise(() => {}))
    define([{ name: 'A', center: [70, 70] }, { name: 'B', center: [90, 90] }])
    await show()
    expect(map().shape('A').querySelector('circle')).not.toBeNull()
    expect(map().shape('B').querySelector('polygon')).not.toBeNull()
  })

  it('stay dots when the query fails', async () => {
    query(() => Promise.reject(new Error('Klippy Host not connected')))
    define([{ name: 'C', center: [50, 50] }])
    await show()
    expect(map().svg.querySelectorAll('circle')).toHaveLength(1)
  })

  it('aren’t queried when the subscription has them', async () => {
    const call = query(answer([]))
    define([{ name: 'A', center: [50, 50], polygon: square(50, 50) }])
    await show()
    expect(call).not.toHaveBeenCalled()
  })
})

const pick = (el: Element) => act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })))

describe('an object without an outline on the exclude map', () => {
  beforeEach(() => {
    sent.splice(0)
    printer.set((s) => ({
      ...s,
      status: {
        ...s.status,
        print_stats: { filename: 'dowels.gcode', state: 'printing', total_duration: 600 },
        exclude_object: { objects: [{ name: 'DOWEL_0', center: [100, 100] }, { name: 'DOWEL_1', center: [120, 100] }], excluded_objects: ['DOWEL_1'], current_object: null },
      },
    }))
    render(createElement(Fragment, null, createElement(ExcludeObjectsDialog, { onClose: () => {} }), createElement(AskHost)))
  })

  it('is excluded by clicking its dot, once confirmed', async () => {
    await pick(map().shape('DOWEL 0').querySelector('circle')!)
    expect(sent).toEqual([])
    expect(document.body.textContent).toContain('Exclude DOWEL 0?')
    await click(button(document.body, 'Exclude')!)
    expect(sent).toEqual(['EXCLUDE_OBJECT NAME=DOWEL_0'])
  })

  it('is crossed out and not clickable once excluded', async () => {
    const out = map().shape('DOWEL 1')
    expect(out.querySelectorAll('line')).toHaveLength(2)
    await pick(out.querySelector('circle')!)
    expect(document.body.textContent).not.toContain('Exclude DOWEL 1?')
  })
})
