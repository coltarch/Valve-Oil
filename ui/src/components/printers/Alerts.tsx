// What happened on a paired printer, on every page for as long as it holds. Pressing one opens that printer.
import { CircleCheck, CircleX, PauseCircle, TriangleAlert, X } from 'lucide-react'
import { attempt } from '../toast'
import { closeAlerts, openPrinter, useAlerts } from '../../state/peers'
import type { PrinterAlert } from '../../state/peers-model'
import { t, type MessageKey } from '../../i18n'

const LOOK: Record<PrinterAlert['event'], { titleKey: MessageKey; Icon: typeof X; tone: string }> = {
  finished: { titleKey: 'printers.alert.finished', Icon: CircleCheck, tone: 'text-good' },
  failed: { titleKey: 'printers.alert.failed', Icon: CircleX, tone: 'text-bad' },
  paused: { titleKey: 'printers.alert.paused', Icon: PauseCircle, tone: 'text-warn' },
  klipper: { titleKey: 'printers.alert.klipper', Icon: TriangleAlert, tone: 'text-bad' },
}

export function PrinterAlerts() {
  const alerts = useAlerts()
  // The region stays mounted, so a screen reader is already watching it when an alert arrives.
  return (
    <div className="pointer-events-none z-50 flex w-full flex-col items-end gap-2" aria-live="polite">
      {alerts.map((a) => {
        const { titleKey, Icon, tone } = LOOK[a.event]
        return (
          <div key={a.id} className="pointer-events-auto flex w-full max-w-[380px] items-start gap-1 rounded-xl bg-surface p-1.5" style={{ boxShadow: 'var(--shadow-overlay)' }} aria-atomic="true">
            <button type="button" className="flex min-w-0 flex-1 items-start gap-2.5 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left text-ink hover:bg-hover" onClick={() => void attempt(() => openPrinter(a.printer, ''))}>
              <Icon size={17} className={`mt-px flex-none ${tone}`} />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="block font-semibold">{t(titleKey, { name: a.name })}</span>
                {a.message && <span className="line-clamp-3 text-[12.5px] whitespace-pre-line text-ink-2">{a.message}</span>}
              </span>
            </button>
            <button className="iconbtn" onClick={() => closeAlerts((x) => x.id === a.id)} aria-label={t('common.dismiss')}>
              <X size={15} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
