// Chopper tuning as one of Tune → Motion's tools: each motor's state and registers, Tune, Verify, Stop, Restore and
// Stock, the live progress of a running session, and the reports in config/vo_chopper_tuning/.
import { useMemo, useState } from 'react'
import { Play, RotateCcw, ScanLine, SlidersHorizontal, Undo2 } from 'lucide-react'
import { confirm, Notice } from '../../ui'
import { useObject } from '../../../state/printer'
import { send } from '../../control/common'
import { usePrinterFlags } from '../common'
import { useFinished } from './results'
import { reportCache, ReportScreen, RunCard, useConfirmedRun, useProgressFile, useReports } from './report-tool'
import { areaWords, useCalibrationArea } from './area'
import { ChopperReportView } from '../ChopperReport'
import { CandidatesPanelBody, ScanChart } from '../ChopperCharts'
import { Panel, fmtSpeed } from '../PhaseCharts'
import { MotionSide, PastRuns } from './MotionSide'
import {
  CHOPPER_COMMANDS,
  CHOPPER_FOLDER,
  CHOPPER_PROGRESS_PATH,
  CHOPPER_STOP_METHOD,
  canRestore,
  canStock,
  canVerify,
  chopperReportEntries,
  chopperStatus,
  parseChopperProgress,
  parseChopperReport,
  registersText,
  tuneMinutes,
  verifyMinutes,
  winnerIndex,
  type ChopperProgress,
  type ChopperReportEntry,
  type ChopperStatus,
} from '../chopper-tuning'
import { etaText, progressLine, stateText } from './chopper-text'
import { t } from '../../../i18n'

const reports = reportCache(parseChopperReport, 'tune.chopper.not_a_report')

const kind = (e: ChopperReportEntry) => (e.kind === 'tune' ? t('tune.chopper.kind_tune') : t('tune.chopper.kind_verify'))

export default function ChopperTool() {
  const status = chopperStatus(useObject('vo_chopper_tuning'))
  const { busy, printing } = usePrinterFlags()
  const [picked, setPicked] = useState<string | null>(null)
  const found = useReports(reports, CHOPPER_FOLDER, chopperReportEntries, picked, status.active)
  const progress = useProgressFile(status, CHOPPER_PROGRESS_PATH, parseChopperProgress)
  useFinished(status.lastReport, status.active, setPicked)
  const block = printing ? t('motion.block.printing') : status.active ? t('motion.block.running') : busy ? t('motion.block.busy') : null

  return (
    <>
      <ReportScreen
        icon={<SlidersHorizontal size={15} />}
        title={t('tune.chopper.title')}
        status={status}
        reports={found}
        kind={kind}
        deleteBody="tune.chopper.delete_body"
        onDeleted={() => setPicked(null)}
        instead={status.active && <Running status={status} progress={progress} />}
        unavailable={t('tune.chopper.unavailable')}
        notLoaded={t('tune.chopper.not_loaded')}
        tool="chopper"
      >
        {(report) => <ChopperReportView report={report} />}
      </ReportScreen>
      <MotionSide
        head={<h3 className="motion-head">{t('tune.chopper.title')}</h3>}
        about={
          <>
            <p className="m-0 text-[12.5px] text-ink-3">{t('tune.chopper.about')}</p>
            <p className="m-0 text-[12.5px] text-ink-3">{t('tune.chopper.use')}</p>
          </>
        }
      >
        {status.available && <ChopperControls status={status} block={block} />}
        <PastRuns
          title={t('tune.phase.reports')}
          empty={<div className="text-[12.5px] text-ink-3">{t('tune.phase.no_reports')}</div>}
          runs={found.entries.map((e) => ({ key: e.path, time: e.time, note: kind(e), label: t('tune.phase.open_named', { name: e.filename }) }))}
          shown={found.shown?.path ?? null}
          onOpen={setPicked}
        />
      </MotionSide>
    </>
  )
}

const STATE_TONE = { tuned: 'tone-good', kept: 'tone-muted', stock: 'tone-muted', changed: 'tone-warn' } as const

/** Each motor's state and registers, Tune, and the actions that apply now. `block` disables them while it says why. */
export function ChopperControls({ status, block }: { status: ChopperStatus; block: string | null }) {
  const { center, where } = areaWords(useCalibrationArea())
  const disabled = !!block
  const run = useConfirmedRun()
  const tune = () => run(t('tune.chopper.tune_title'), t('tune.chopper.tune_moves', { center, where, minutes: tuneMinutes(status) }), t('tune.chopper.tune_after'), t('tune.chopper.tune'), CHOPPER_COMMANDS.calibrate)
  const verify = () => run(t('tune.chopper.verify_title'), t('tune.chopper.verify_moves', { center, where, minutes: verifyMinutes(status) }), t('tune.chopper.verify_after'), t('tune.chopper.verify'), CHOPPER_COMMANDS.verify)
  const restore = async (stock: boolean) => {
    const ok = await confirm({
      title: stock ? t('tune.chopper.stock_title') : t('tune.chopper.restore_title'),
      body: stock ? t('tune.chopper.stock_body') : t('tune.chopper.restore_body'),
      confirm: stock ? t('tune.chopper.stock') : t('tune.chopper.restore'),
    })
    if (ok) send(stock ? CHOPPER_COMMANDS.stock : CHOPPER_COMMANDS.restore)
  }
  return (
    <div className="grid gap-3">
      <div className="grid gap-2">
        {status.motors.map((m) => (
          <div key={m.name} className="tile flex! flex-row! items-center gap-3">
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{m.name}</span>
              <span className="num block text-[12px] text-ink-3">{registersText(m.registers)}</span>
            </span>
            {m.state && <span className={`pill ${STATE_TONE[m.state]}`}>{stateText(m.state)}</span>}
          </div>
        ))}
      </div>
      {status.motors.some((m) => m.state === 'changed') && (
        <Notice tone="warn" className="text-[12.5px]">
          {t('tune.chopper.changed_hint')}
        </Notice>
      )}
      <button type="button" className="btn btn-primary btn-lg" disabled={disabled} onClick={tune}>
        <Play size={16} /> {t('tune.chopper.tune')}
      </button>
      <div className="text-[12.5px] text-ink-3">{block ?? t('tune.phase.empty_bed')}</div>
      {(canVerify(status) || canRestore(status) || canStock(status)) && (
        <div className="motion-pair flex flex-wrap gap-2">
          {canVerify(status) && (
            <button type="button" className="btn" disabled={disabled} onClick={verify}>
              <ScanLine size={15} /> {t('tune.chopper.verify')}
            </button>
          )}
          {canRestore(status) && (
            <button type="button" className="btn" disabled={disabled} onClick={() => restore(false)}>
              <RotateCcw size={15} /> {t('tune.chopper.restore')}
            </button>
          )}
          {canStock(status) && (
            <button type="button" className="btn" disabled={disabled} onClick={() => restore(true)}>
              <Undo2 size={15} /> {t('tune.chopper.stock')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function Running({ status, progress }: { status: ChopperStatus; progress: ChopperProgress | null }) {
  const cur = progress?.current
  const verifying = (progress?.mode ?? (status.stage === 'verify' ? 'verify' : 'tune')) === 'verify'
  // The motor measured now first, then the others measured so far.
  const motors = useMemo(() => {
    const list = progress?.motors ?? []
    return [...list].sort((a, b) => (a.name === cur?.motor ? -1 : b.name === cur?.motor ? 1 : a.name.localeCompare(b.name)))
  }, [progress, cur?.motor])
  return (
    <div className="grid grid-cols-1 gap-3 pt-2">
      <RunCard title={<>{verifying ? t('tune.chopper.verifying') : t('tune.chopper.tuning')} · {progressLine(status, cur?.motor ?? status.motor)}</>} status={status} stopMethod={CHOPPER_STOP_METHOD}>
        {status.progress?.etaS != null && <span className="num">{etaText(status.progress.etaS)}</span>}
        {cur && cur.speed != null && (
          <span className="num">
            {t('tune.chopper.current_run', { speed: fmtSpeed(cur.speed), dir: cur.dir === -1 ? '−' : '+' })}
            {cur.registers ? ` · ${registersText(cur.registers)}` : ''}
          </span>
        )}
      </RunCard>
      {motors.map((m) => (
        <div key={m.name} className="grid gap-3.5 @2xl:grid-cols-2">
          {m.scan && (
            <Panel>
              <div className="mb-1 text-[12px] font-semibold text-ink-3">{m.name}</div>
              <ScanChart scan={m.scan} height={200} />
            </Panel>
          )}
          {m.candidates.length > 0 && (
            <Panel>
              <div className="mb-1 text-[12px] font-semibold text-ink-3">{m.name}</div>
              <CandidatesPanelBody candidates={m.candidates} best={winnerIndex(m.candidates)} />
            </Panel>
          )}
        </div>
      ))}
    </div>
  )
}
