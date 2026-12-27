// @vitest-environment happy-dom
import { createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { render } from '../../test/dom'
import type { Webcam } from './webcams'

const stills = vi.hoisted(() => ({ src: 'http://printer.test/snap?t=1' }))
vi.mock('../camera-stills', () => ({ useSnapshots: (url: string | null) => ({ src: url ? stills.src : null, failed: false }), stillEveryMs: () => 66 }))
vi.mock('../../state/printer', () => ({ client: { httpBase: 'http://printer.test' } }))
vi.mock('../../lib/browser', () => ({ readLocal: () => null, saveLocal: () => {} }))
vi.mock('../../i18n', () => ({ t: (key: string) => key }))

import { CameraView } from './CameraView'

const cam: Webcam = { name: 'side', enabled: true, service: 'mjpegstreamer-adaptive', stream_url: '/webcam2/?action=stream', snapshot_url: '/webcam2/?action=snapshot', flip_horizontal: false, flip_vertical: false, rotation: 0, target_fps: 15, target_fps_idle: 5 }

// With the picture cleared between stills, the camera strobed in Firefox.
it("shows an adaptive camera's next still in place of the last, without clearing it", () => {
  const { container, rerender } = render(createElement(CameraView, { cam }))
  const img = container.querySelector('img')!
  expect(img.getAttribute('src')).toBe('http://printer.test/snap?t=1')
  const cleared = vi.spyOn(img, 'removeAttribute')
  stills.src = 'http://printer.test/snap?t=2'
  rerender(createElement(CameraView, { cam: { ...cam } }))
  expect(container.querySelector('img')).toBe(img)
  expect(img.getAttribute('src')).toBe('http://printer.test/snap?t=2')
  expect(cleared).not.toHaveBeenCalled()
})
