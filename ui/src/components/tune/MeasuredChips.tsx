import { Spline, Waves } from 'lucide-react'
import { t } from '../../i18n'
import type { MeasuredFlow } from './filament-measure'
import type { MeasuredHere } from './use-measured'

export const flowText = (m: MeasuredFlow) => `${m.least ? '≥ ' : ''}${m.flow} mm³/s`

/**
 * What this printer has measured of a filament, as chips beside its name. One that wasn't measured says so where
 * `missing` asks, such as for a filament in one of the printer's slots.
 */
export function MeasuredChips({ here, filament, missing }: { here: MeasuredHere; filament: string | null | undefined; missing: boolean }) {
  const own = here.of(filament)
  if (!here.known || !filament) return null
  return (
    <>
      {own?.advance ? (
        <span className="chip tone-accent" title={t('tune.filament.measured_here')}>
          <Spline size={12} /> {t('tune.filament.has_curve')}
        </span>
      ) : (
        missing && <span className="chip text-ink-3" title={t('tune.filament.not_here')}><Spline size={12} /> {t('tune.filament.no_curve')}</span>
      )}
      {own?.flow && (
        <span className="chip num" title={t('tune.help.max_flow.title')}>
          <Waves size={12} /> {flowText(own.flow)}
        </span>
      )}
    </>
  )
}
