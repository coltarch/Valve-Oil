// How much is left on a slot's spool, wherever spools are kept, for the spool its card draws.
import { useEffect } from 'react'
import { record } from '../../lib/json'
import { usePrinter } from '../../state/printer'
import { useSlotSpool } from './library-store'
import { isSpoolId, spoolLeft, toSpool } from './spoolman'
import { getSpoolman, refreshAssignments, startSlotSpools, useSpoolman } from './store'

/** 0 to 1, or undefined while it isn't known. */
export function useSlotLeft(slot: number): number | undefined {
  const held = useSlotSpool(slot)?.spool
  const server = usePrinter(({ status: { vo_spool_library: spools } }) => {
    const id = spools?.place === 'spoolman' ? record(spools.spools)[`slot${slot}`] : null
    return isSpoolId(id) ? id : null
  })
  const onServer = server != null
  useEffect(() => (onServer ? startSlotSpools() : undefined), [onServer])
  useEffect(() => {
    if (server != null && !getSpoolman().spools.some((x) => x.id === server)) refreshAssignments()
  }, [server])
  const row = useSpoolman((s) => (onServer ? s.spools.find((x) => x.id === server) : undefined))
  return spoolLeft(held ?? (row && toSpool(row)))
}
