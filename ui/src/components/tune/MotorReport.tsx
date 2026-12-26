// A phase correction or chopper tuning report: a motor picker where it has more than one, the picked motor's part, and
// the report's warnings and summary.
import { useState, type ReactNode } from 'react'
import { Notice, Segmented } from '../ui'
import { ConsoleSummary } from './ShakeTuneResults'
import { t } from '../../i18n'

export function MotorReport<M extends { name: string }>({ motors, warnings, summary, children }: { motors: M[]; warnings: string[]; summary: string[]; children: (m: M) => ReactNode }) {
  const [motor, setMotor] = useState(motors[0]?.name ?? '')
  const m = motors.find((x) => x.name === motor) ?? motors[0]
  if (!m) return <p className="m-0 text-[12.5px] text-ink-3">{t('tune.phase.no_motors')}</p>
  return (
    <div className="grid grid-cols-1 gap-3.5">
      {motors.length > 1 && (
        <div className="-mx-1 overflow-x-auto px-1">
          <Segmented value={m.name} onChange={setMotor} label={t('tune.phase.motor')} options={motors.map((x) => ({ value: x.name, label: x.name }))} />
        </div>
      )}
      {children(m)}
      {warnings.length > 0 && (
        <Notice tone="warn" icon={false} className="text-[12.5px]">
          {warnings.map((w, i) => (
            <div key={i} className="mt-1 first:mt-0">
              {w}
            </div>
          ))}
        </Notice>
      )}
      {summary.length > 0 && <ConsoleSummary lines={summary} />}
    </div>
  )
}
