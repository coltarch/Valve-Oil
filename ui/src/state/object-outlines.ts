// The outlines of the objects a print's file defines. QIDI's Moonraker takes each object's `polygon` out of every status
// update and subscribe answer (klippy_connection.py, the same on every printer), so exclude_object's objects arrive with
// only their centres. A query still has the outlines, so they're read with one whenever the list of objects changes.
import { useEffect, useMemo } from 'react'
import { createStore, deepEqual, useStore } from '../lib/store'
import { client, useKlippyReady, type Status } from './printer'

type Outlined = { name: string; center?: number[]; polygon?: number[][] }

const read = createStore<Outlined[]>([])
// The list the outlines were last asked for, so two views of it ask once.
let asked: Outlined[] | null = null

function readOutlines(objects: Outlined[]) {
  if (asked === objects) return
  asked = objects
  client
    .call<{ status: Status }>('printer.objects.query', { objects: { exclude_object: ['objects'] } })
    .then((answer) => {
      const found = answer.status.exclude_object?.objects
      if (asked === objects && Array.isArray(found)) read.set(found as Outlined[])
    })
    .catch(() => {
      if (asked === objects) asked = null
    })
}

/** `objects` with the outlines Klipper has for them. One that has none, or whose outline isn't read yet, stays as it is. */
export function useOutlines<T extends Outlined>(objects: T[]): T[] {
  const ready = useKlippyReady()
  const known = useStore(read, (r) => r)
  const missing = objects.some((o) => !o.polygon?.length)
  useEffect(() => {
    if (ready && missing) readOutlines(objects)
  }, [ready, missing, objects])
  return useMemo(() => {
    if (!missing) return objects
    const byName = new Map(known.map((o) => [o.name, o]))
    return objects.map((o) => {
      const own = byName.get(o.name)
      // The centre too: the next print can define an object of the same name somewhere else.
      return !o.polygon?.length && own?.polygon?.length && deepEqual(own.center, o.center) ? { ...o, polygon: own.polygon } : o
    })
  }, [objects, known, missing])
}
