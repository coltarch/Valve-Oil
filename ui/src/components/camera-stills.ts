// An adaptive camera's stills (mjpegstreamer-adaptive), as Fluidd shows one: snapshots at the camera's FPS target
// rather than its stream. Home, Tune, and Settings → Cameras show them. A camera of another printer is always shown so,
// as its stream would pass through the printer in between.
import { useEffect, useState } from 'react'
import { startSnapshots } from './settings/snapshots'
import { usePageVisible } from './visibility'
import { printerBase, throughId } from '../lib/page'
import { useSlowStills } from '../state/peers'

/** Long enough that the preview shows one still: a day. */
const ONE_STILL_MS = 86_400_000

/** How often stills are asked for at an FPS target, at most 30 a second. Without a target, one still. */
export const stillEveryMs = (fps: number | undefined) => (fps != null && fps > 0 ? Math.max(1000 / Math.min(fps, 30), 33) : ONE_STILL_MS)

/** Whether what's at this address comes through the printer in between. */
export const passesThrough = (url: string) => throughId() != null && url.startsWith(`${printerBase()}/`)
/** Between stills that come through a printer that prints. */
const SLOW_STILL_MS = 1000

/** Stills from a snapshot address (startSnapshots), none while the tab is hidden. A still that doesn't load says so
 * until one does. */
export function useSnapshots(url: string | null, everyMs: number): { src: string | null; image: HTMLImageElement | null; failed: boolean } {
  const shown = usePageVisible()
  const slow = useSlowStills()
  const ms = slow && url && passesThrough(url) ? Math.max(everyMs, SLOW_STILL_MS) : everyMs
  const [frame, setFrame] = useState<{ url: string | null; src: string | null; image: HTMLImageElement | null; failed: boolean }>({ url, src: null, image: null, failed: false })
  useEffect(() => {
    if (!url || !shown) return
    return startSnapshots(
      url,
      ms,
      (src, image) => setFrame({ url, src, image, failed: false }),
      () => setFrame((f) => ({ url, src: f.url === url ? f.src : null, image: f.url === url ? f.image : null, failed: true })),
    )
  }, [url, ms, shown])
  return frame.url === url ? { src: frame.src, image: frame.image, failed: frame.failed } : { src: null, image: null, failed: false }
}
