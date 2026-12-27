import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// Zips of several files, as Files and History → Timelapse download them.
vi.mock('./printer', async () => (await import('./test-moonraker')).printerMock)
vi.mock('../lib/browser', async (original) => ({ ...(await original<typeof import('../lib/browser')>()), saveBlob: vi.fn(), saveUrl: vi.fn() }))

import { saveBlob } from '../lib/browser'
import { createZip, downloadZip } from './files'
import { fake, resetFake, sent } from './test-moonraker'

const GB = 1e9
const video = (name: string, size: number) => ({ kind: 'file' as const, name, path: name, size })
let free: number

beforeEach(() => {
  resetFake()
  free = 10 * GB
  fake.answer = (method) => (method === 'server.files.get_directory' ? { dirs: [], files: [], disk_usage: { total: 29 * GB, used: 29 * GB - free, free } } : {})
  vi.stubGlobal('fetch', vi.fn(async () => new Response('zip')))
  vi.mocked(saveBlob).mockClear()
})
afterEach(() => vi.unstubAllGlobals())

it('stores timelapses in the zip, saves it, and deletes it from the printer', async () => {
  await downloadZip('timelapse', '', [video('a.mp4', GB), video('b.mp4', GB)])
  const [zip] = sent('server.files.zip')
  expect(zip.params).toMatchObject({ items: ['timelapse/a.mp4', 'timelapse/b.mp4'], store_only: true })
  expect(saveBlob).toHaveBeenCalledOnce()
  expect(sent('server.files.delete_file').map((c) => c.params.path)).toEqual([zip.params.dest])
})

it('deletes the zip when its download fails', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 502 })))
  await expect(downloadZip('timelapse', '', [video('a.mp4', GB), video('b.mp4', GB)])).rejects.toThrow('502')
  expect(saveBlob).not.toHaveBeenCalled()
  expect(sent('server.files.delete_file')).toHaveLength(1)
})

it('makes no stored zip that would fill the disk', async () => {
  free = 2.2 * GB
  await expect(createZip('timelapse', 'x.zip', [video('a.mp4', GB), video('b.mp4', GB)])).rejects.toThrow('Not enough space')
  expect(sent('server.files.zip')).toHaveLength(0)
  await createZip('timelapse', 'x.zip', [video('a.mp4', GB)])
  expect(sent('server.files.zip')).toHaveLength(1)
})

it('compresses G-code while no print runs, and stores it during one', async () => {
  await createZip('gcodes', 'x.zip', [video('a.gcode', GB)])
  expect(sent('server.files.zip')[0].params.store_only).toBe(false)
  fake.printer.status = { print_stats: { state: 'printing' } }
  await createZip('gcodes', 'y.zip', [video('a.gcode', GB)])
  expect(sent('server.files.zip')[1].params.store_only).toBe(true)
  free = GB
  await expect(createZip('gcodes', 'z.zip', [video('a.gcode', GB)])).rejects.toThrow('Not enough space')
})
