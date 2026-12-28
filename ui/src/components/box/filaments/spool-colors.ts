// The colors of the spools the printer keeps, by filament library ID, for the Filaments page. The library answers them
// all at once, so no spool is read for them.
import { useEffect } from 'react'
import { isRecord, strings } from '../../../lib/json'
import { createStore, useStore } from '../../../lib/store'
import { client, usePrinter } from '../../../state/printer'
import { useSpoolsKept } from '../../spoolman/library-store'
import { libraryProxy } from '../../spoolman/proxy'
import { spoolChange } from '../../spoolman/spoolman'

type Colors = ReadonlyMap<string, readonly string[]>
const EMPTY: Colors = new Map()
const store = createStore<Colors | null>(null)

let reading = 0
async function read() {
  const mine = ++reading
  // Without an answer the page has what it had, or no colors.
  const answer = await libraryProxy('GET', '/v1/color').catch(() => null)
  if (mine !== reading) return
  if (isRecord(answer)) store.set(new Map(Object.entries(answer).map(([id, colors]) => [id, strings(colors)])))
  else if (!store.get()) store.set(EMPTY)
}

// What each spool that changed since was last seen with.
const seen = new Map<number, string>()

/** Whether a changed spool can change the colors. A print changes its spool's weight every few seconds, which can't. */
function changes(event: unknown) {
  const change = spoolChange(event)
  if (!change) return false
  const { id, spool } = change
  if (!spool) return seen.delete(id), true
  const { external_id, color_hex, multi_color_hexes } = spool.filament
  // An untagged spool is listed once it has a weight.
  const now = [external_id, color_hex, multi_color_hexes, spool.initial_weight != null].join()
  if (seen.get(id) === now) return false
  seen.set(id, now)
  return true
}

/** The colors, null while the printer keeps no spools, and undefined until they have been read. */
export function useSpoolColors(): Colors | null | undefined {
  const kept = useSpoolsKept()
  const server = usePrinter((s) => (s.conn === 'open' ? s.server : null))
  const colors = useStore(store, (s) => s, Object.is)
  useEffect(() => {
    if (!kept || !server) return
    void read()
    const off = client.on('notify_vo_spool_library_changed', ([event]) => {
      if (changes(event)) void read()
    })
    return () => void off()
  }, [kept, server])
  return kept ? (colors ?? undefined) : null
}
