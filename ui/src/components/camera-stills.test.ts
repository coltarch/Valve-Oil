// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, render } from '../test/dom'

const slow = vi.hoisted(() => ({ on: true }))
vi.mock('../state/peers', () => ({ useSlowStills: () => slow.on }))
import type { Webcam } from './camera/webcams'

const cam: Webcam = { name: 'front', enabled: true, service: 'mjpegstreamer', stream_url: '/webcam/?action=stream', snapshot_url: '/webcam/?action=snapshot', flip_horizontal: false, flip_vertical: false, rotation: 0, aspect_ratio: '16:9', target_fps: 15 } as Webcam
let asked: string[] = []

beforeEach(() => {
  asked = []
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubGlobal('location', new URL('http://max4.test/printer/p5/valve-oil/'))
  // Each image a camera asks for, which arrives at once.
  vi.stubGlobal('Image', class {
    onload: (() => void) | null = null
    decode = async () => {}
    naturalWidth = 16
    naturalHeight = 9
    set src(url: string) {
      if (!url) return
      asked.push(url)
      setTimeout(() => this.onload?.())
    }
  })
  vi.stubGlobal('IntersectionObserver', undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function shown(ms: number, camera = cam) {
  vi.doMock('../state/printer', () => ({ client: { httpBase: 'http://max4.test/printer/p5' } }))
  const { CameraView } = await import('./camera/CameraView')
  const { container } = render(createElement(CameraView, { cam: camera }))
  await act(() => vi.advanceTimersByTimeAsync(ms))
  return [...container.querySelectorAll('img')].map((el) => el.src)
}

it("shows another printer's camera as stills through the one in between, at most one a second while that prints", async () => {
  slow.on = true
  const images = await shown(5000)
  expect(asked.length).toBeGreaterThanOrEqual(4)
  expect(asked.length).toBeLessThanOrEqual(6)
  for (const url of [...asked, ...images]) expect(url).toMatch(/^http:\/\/max4\.test\/printer\/p5\/webcam\/\?action=snapshot/)
})

it("shows them at the camera's own rate otherwise", async () => {
  slow.on = false
  await shown(2000)
  expect(asked.length).toBeGreaterThan(15)
  expect(asked.every((url) => url.includes('action=snapshot'))).toBe(true)
})

it("streams a camera with an address of its own, which doesn't come through", async () => {
  slow.on = true
  const images = await shown(2000, { ...cam, stream_url: 'http://192.168.1.9/stream' })
  expect(images).toEqual(['http://192.168.1.9/stream'])
  expect(asked).toEqual([])
})
