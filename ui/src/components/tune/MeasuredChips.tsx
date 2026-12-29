import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Pencil, Spline, Waves } from 'lucide-react'
import { t } from '../../i18n'
import type { MeasuredFlow } from './filament-measure'
import type { MeasuredHere } from './use-measured'

const MeasuredDialog = lazy(() => import('./MeasuredDialog').then((m) => ({ default: m.MeasuredDialog })))

export const flowText = (m: MeasuredFlow) => `${m.least ? '≥ ' : ''}${m.flow} mm³/s`

/**
 * What this printer has measured of a filament, as chips beside its name. One that wasn't measured says so where
 * `missing` asks, such as for a filament in one of the printer's slots. With `edit` they open its editor.
 */
export function MeasuredChips({ here, filament, missing, edit = false }: { here: MeasuredHere; filament: string | null | undefined; missing: boolean; edit?: boolean }) {
  const own = here.of(filament)
  const [editing, setEditing] = useState(false)
  if (!here.known || !filament) return null
  const chips = (
    <>
      {own?.advance ? (
        <Chip accent title={t('tune.filament.measured_here')}>
          <Spline size={12} /> {t('tune.filament.has_curve')}
        </Chip>
      ) : (
        missing && <span className="chip text-ink-3" title={t('tune.filament.not_here')}><Spline size={12} /> {t('tune.filament.no_curve')}</span>
      )}
      {own?.flow && (
        <Chip title={t('tune.help.max_flow.title')}>
          <Waves size={12} /> {flowText(own.flow)}
        </Chip>
      )}
    </>
  )
  if (!edit || !own) return chips
  return (
    <>
      <button type="button" className="group -my-1 inline-flex min-h-7 flex-wrap items-center gap-1.5 rounded-lg border-0 bg-transparent p-0 text-left text-ink-3 hover:text-ink" title={t('tune.filament.edit')} onClick={() => setEditing(true)}>
        {chips}
        <Pencil size={13} className="flex-none" />
      </button>
      {editing && (
        <Suspense fallback={null}>
          <MeasuredDialog filament={own} onClose={() => setEditing(false)} />
        </Suspense>
      )}
    </>
  )
}

const Chip = ({ accent = false, title, children }: { accent?: boolean; title: string; children: ReactNode }) => (
  <span className={`chip ${accent ? 'tone-accent' : 'num'}`} title={title}>
    {children}
  </span>
)
