import { useState, type ReactNode } from 'react'
import { ChartColumn } from 'lucide-react'
import { Card, Empty, KV, Segmented } from '../ui'
import { AxisText, PlacedTip, useChartPointer } from '../chart'
import { niceStep, YTicks } from '../tune/chart'
import { fmtSpan } from '../history/logic'
import { useMenu } from '../../state/peers'
import { DAY_MS, filamentReach, localDay, PERIODS, printStats, usePrintStats, type Bar } from '../../state/print-stats'
import { useStored } from '../../lib/browser'
import { useResize } from '../../lib/resize'
import { dateTimeFormat, locale, t } from '../../i18n'

const number = (v: number, digits = 0) => v.toLocaleString(locale(), { maximumFractionDigits: digits })
const weight = (mg: number) => (mg < 999_500 ? `≈ ${number(mg / 1000)} g` : `≈ ${number(mg / 1e6, 1)} kg`)
const length = (mm: number) => (mm < 999_500 ? `${number(mm / 1000)} m` : `${number(mm / 1e6, 2)} km`)
/** A day is the same date wherever the browser is. */
const dayFormat = (options: Intl.DateTimeFormatOptions) => dateTimeFormat({ ...options, timeZone: 'UTC' })

/** What the paired printers printed in the last days or months, together and each. */
export function PrintStats() {
  const { printers } = useMenu()
  const histories = usePrintStats()
  const [saved, setPeriod] = useStored<string>('vo-stats-period', '30')
  if (!histories) return null
  const period = PERIODS.find((p) => String(p) === saved) ?? 30
  const stats = printStats(histories, printers.map((p) => p.id), period, localDay())
  const { all } = stats
  /** The name of the printer with the most of one sum. */
  const most = (sum: 'seconds' | 'longest') => printers.find((p) => stats.printers[p.id]?.[sum] === Math.max(...Object.values(stats.printers).map((s) => s[sum])))?.name
  const reach = filamentReach(all.mm)
  return (
    <Card
      title={t('printers.stats.title')}
      icon={<ChartColumn size={14} />}
      asideClassName="flex min-w-0 max-w-full"
      aside={<Segmented value={String(period)} label={t('printers.stats.period')} options={PERIODS.map((p) => ({ value: String(p), label: t('printers.stats.days', { n: p }) }))} onChange={setPeriod} />}
    >
      <div className="@container grid grid-cols-1 gap-4">
        {all.seconds > 0 ? <HoursChart key={period} bars={stats.bars} months={period === 365} /> : <Empty>{t('printers.stats.empty')}</Empty>}
        <table className="block">
          <tbody className="block">
            {printers.map((p, i) => {
              const own = stats.printers[p.id]
              if (own) return <Row key={p.id} name={p.name} since={own.since} sums={own} />
              // The first printer has statistics to give whenever this page shows, so it's only without a history.
              return <Row key={p.id} name={i ? t('printers.stats.update', { name: p.name }) : p.name} />
            })}
            <Row name={t('printers.stats.all')} sums={all} />
          </tbody>
        </table>
        {all.seconds > 0 && (
          <div>
            {all.longest > 0 && (
              <KV k={t('printers.stats.longest')}>
                {fmtSpan(all.longest, true)} · {most('longest')}
              </KV>
            )}
            <KV k={t('printers.stats.busiest')}>{most('seconds')}</KV>
            <KV k={t('printers.stats.reach')}>
              {length(all.mm)}
              {reach && ` · ${t(reach.key, { n: number(reach.times, reach.times < 10 ? 1 : 0) })}`}
            </KV>
          </div>
        )}
      </div>
    </Card>
  )
}

/** A printer's sums beside its name, below each other where the card is narrow. Without sums, the name has the row. */
function Row({ name, since, sums }: { name: ReactNode; since?: number | null; sums?: { seconds: number; mm: number; mg: number; finished: number; prints: number } }) {
  const cell = 'num min-w-0 p-0 text-right [overflow-wrap:anywhere]'
  return (
    <tr className="grid grid-cols-2 gap-x-3 gap-y-0.5 border-t border-line py-2 first:border-t-0 last:font-semibold @xl:grid-cols-4">
      <th scope="row" className={`min-w-0 p-0 text-left [overflow-wrap:anywhere] ${sums ? 'row-span-3 font-semibold @xl:row-span-1' : 'col-span-full font-normal text-ink-3'}`}>
        {name}
        {since != null && <div className="text-[12px] font-normal text-ink-3">{t('printers.stats.since', { date: dayFormat({ dateStyle: 'medium' }).format(since * DAY_MS) })}</div>}
      </th>
      {sums && (
        <>
          <td className={cell}>{fmtSpan(sums.seconds, true)}</td>
          <td className={cell}>
            {weight(sums.mg)} <span className="whitespace-nowrap text-ink-3">· {length(sums.mm)}</span>
          </td>
          <td className={cell}>{t('printers.stats.finished', { n: number(sums.finished), total: number(sums.prints) })}</td>
        </>
      )}
    </tr>
  )
}

const HEIGHT = 190
const LEFT = 52
const TOP = 8
const PLOT = HEIGHT - TOP - 22

/** The hours printed in each day, week, or month. */
function HoursChart({ bars, months }: { bars: Bar[]; months: boolean }) {
  const [width, setWidth] = useState(600)
  const wrap = useResize<HTMLDivElement>((el) => setWidth(el.clientWidth || 600), [], true)
  const [shown, setShown] = useState<number | null>(null)
  const step = (width - LEFT) / bars.length
  const x = (i: number) => LEFT + i * step
  const most = Math.max(...bars.map((b) => b.seconds)) / 3600
  const tick = niceStep(most / 3)
  const ticks = Array.from({ length: Math.ceil(most / tick) + 1 }, (_, i) => i * tick)
  const y = (hours: number) => TOP + PLOT * (1 - hours / ticks[ticks.length - 1])
  // Dates at least 64 px apart, counted from the last bar.
  const every = Math.ceil(64 / step)
  const pointer = useChartPointer((at) => {
    const i = at ? Math.floor((at.x - LEFT) / step) : -1
    setShown(i >= 0 && i < bars.length ? i : null)
  })
  const bar = shown == null ? undefined : bars[shown]
  return (
    <div>
      <div className="section-label mb-2">{t('printers.stats.time')}</div>
      <div ref={wrap} className="relative" style={{ height: HEIGHT }}>
        <svg width={width} height={HEIGHT} className="block touch-pan-y" role="img" aria-label={t('printers.stats.time')} {...pointer}>
          <YTicks ticks={ticks} at={y} x={LEFT} to={width} label={(v) => `${number(v, 2)} ${t('common.hours_unit')}`} />
          {bars.map(({ from, seconds }, i) => {
            const height = seconds > 0 ? Math.max(1.5, TOP + PLOT - y(seconds / 3600)) : 0
            return <rect key={from} x={x(i) + step * 0.14} y={TOP + PLOT - height} width={step * 0.72} height={height} rx={Math.min(3, height / 2)} fill="var(--series-1)" fillOpacity={shown == null || shown === i ? 1 : 0.45} />
          })}
          {bars.map(
            ({ from }, i) =>
              (bars.length - 1 - i) % every === 0 && (
                <AxisText key={from} x={Math.min(x(i) + step / 2, width - 24)} y={HEIGHT - 5} textAnchor="middle">
                  {dayFormat(months ? { month: 'short' } : { month: 'short', day: 'numeric' }).format(from * DAY_MS)}
                </AxisText>
              ),
          )}
        </svg>
        {bar && shown != null && (
          <PlacedTip from={x(shown)} to={x(shown + 1)} width={width} top={TOP}>
            <div className="text-ink-3">{months ? dayFormat({ month: 'long', year: 'numeric' }).format(bar.from * DAY_MS) : dayFormat({ month: 'short', day: 'numeric' }).formatRange(bar.from * DAY_MS, bar.to * DAY_MS)}</div>
            <b className="num">{fmtSpan(bar.seconds)}</b>
          </PlacedTip>
        )}
      </div>
    </div>
  )
}
