import { useEffect } from 'react'
import { readLocal, saveLocal } from '../lib/browser'
import { createStore, useStore } from '../lib/store'
import { usePrinter } from './printer'
import voPrinterWarnings, { type VoPrinterWarning } from '../qidi/vo-printer-warnings'

// The release whose "needs to be installed again" warning was dismissed in this browser, or '' for none. Updates still
// says it.
const DISMISSED_REINSTALL_KEY = 'vo-warnings.dismissed-reinstall'
const dismissedReinstall = createStore(readLocal(DISMISSED_REINSTALL_KEY) ?? '')

export function dismissReinstall(release: string) {
  dismissedReinstall.set(release)
  saveLocal(DISMISSED_REINSTALL_KEY, release)
}

/**
 * Setup problems Valve Oil reports, shown until the printer stops reporting them. While a page opens, the ones the
 * last page saw show until Klipper's own arrive, so the banner doesn't push the screen down once it's ready.
 */
export function useWarnings(): VoPrinterWarning[] {
  const ready = usePrinter((s) => s.conn === 'open' && s.klippy === 'ready')
  const raw = usePrinter((s) => {
    const opening = s.klippy === 'unknown' && s.objects.length > 0 && !s.connLost && s.conn !== 'closed'
    return ready || opening ? s.status.vo_printer_warnings : undefined
  })
  const dismissed = useStore(dismissedReinstall, (release) => release)
  const warnings = voPrinterWarnings(raw)
  // Once the printer no longer reports it, a later one is new.
  const over = ready && raw != null && dismissed !== '' && !warnings.some((w) => w.reinstall)
  useEffect(() => {
    if (over) dismissReinstall('')
  }, [over])
  return warnings.filter((w) => !w.reinstall || w.reinstall !== dismissed)
}
