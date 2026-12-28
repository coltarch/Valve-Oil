// What this printer has measured of a filament, for wherever a filament or spool is shown. A measurement holds for the
// printer it was made on, so it's never shared with paired printers.
import { useMemo } from 'react'
import { usePrinter } from '../../state/printer'
import { measureStatus, type MeasuredFilament } from './filament-measure'

export type MeasuredHere = {
  /** The printer can measure, or already has. Without it nothing is said about measuring. */
  known: boolean
  measured: MeasuredFilament[]
  of: (filamentId: string | null | undefined) => MeasuredFilament | null
}

export function useMeasuredHere(): MeasuredHere {
  // Only the saved results, so a running measurement's progress redraws nothing here.
  const { supported, curves, flows } = usePrinter((s) => {
    const raw = s.status.vo_pressure_curve
    return { supported: raw?.supported === true, curves: raw?.curves, flows: raw?.flows }
  })
  return useMemo(() => {
    const { measured } = measureStatus({ curves, flows })
    return { known: supported || measured.length > 0, measured, of: (id) => (id ? (measured.find((m) => m.id === id) ?? null) : null) }
  }, [supported, curves, flows])
}
