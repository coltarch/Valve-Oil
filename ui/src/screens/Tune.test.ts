// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'

vi.stubGlobal('location', { search: '', origin: 'http://localhost', protocol: 'http:', host: 'localhost' })
const { client, printer } = await import('../state/printer')
const listeners = vi.spyOn(client, 'on')
const { layout } = await import('./Tune')
const replies = listeners.mock.calls.filter(([method]) => method === 'notify_gcode_response').map(([, reply]) => reply)

describe('Tune', () => {
  it('hears Klipper’s replies when it is the first page opened', async () => {
    for (const reply of replies) reply(['// probe at 100.000,100.000 is z=1.001'])
    await vi.waitFor(() => expect(printer.get().console.map((l) => l.text)).toEqual(['// probe at 100.000,100.000 is z=1.001']))
  })

  it('keeps the camera in view only where no card sits under it', () => {
    const at = (id: string, x: number) => ({ id, node: null, x })
    const sticky = (regions: Parameters<typeof layout>[0], columns = 2) => layout(regions, columns).placements.filter((p) => p.sticky).map((p) => p.id)
    expect(sticky([at('camera', 1), at('accuracy', 0)])).toEqual(['camera'])
    expect(sticky([at('mesh', 0), at('camera', 1), at('profiles', 1)])).toEqual([])
    expect(sticky([at('camera', 1), at('accuracy', 0)], 1)).toEqual([])
  })
})
