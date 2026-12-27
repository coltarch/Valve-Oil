// A slot's spool in the printer's library: its weights, starting a new one, giving the slot an earlier one, and
// deleting it. Nothing here asks for a weight. The starting weight is offered, and saved only with Save.
import { useState } from 'react'
import { History, Plus, Trash2 } from 'lucide-react'
import { CancelButton, Dialog, Field, Loading, Notice, confirmDelete } from '../ui'
import { attempt } from '../toast'
import { Spool as SlotIcon } from '../Spool'
import { useBusy } from '../../lib/browser'
import { usePrinterNames } from '../../state/peers'
import { useKlippyReady } from '../../state/printer'
import type { QidiBoxSlot } from '../../state/box'
import { brandedName, slotTitle } from '../box/filament-choices'
import { t } from '../../i18n'
import { EarlierSpools } from './EarlierSpools'
import { SpoolIcon } from './SpoolIcon'
import { newSpoolCommand, spoolCounts, spoolName, weightFields, type WeightEntry } from './library'
import { changeSlotSpool, deleteSpool, saveWeights, useSlotSpool } from './library-store'
import { spoolNumber, type Spool } from './spoolman'

export function SpoolPage({ slot, onClose }: { slot: QidiBoxSlot; onClose: () => void }) {
  const held = useSlotSpool(slot.index)
  // The new and earlier spools go through Klipper, and the rest only through Moonraker.
  const ready = useKlippyReady()
  // What's typed, and the spool it's for, which stays on the page until it's saved even if the slot loses the spool.
  const [entry, setEntry] = useState<({ spool: Spool } & WeightEntry) | null>(null)
  const [choosing, setChoosing] = useState(false)
  const [busy, whileBusy] = useBusy()
  const nameOf = usePrinterNames()
  const spool = !entry || held?.spool?.id === entry.spool.id ? held?.spool : entry.spool
  const fields = spool && weightFields(spool, entry ?? {})

  const type = (typed: WeightEntry) => spool && setEntry((e) => ({ ...e, spool, ...typed }))
  const run = (action: () => Promise<void>) => whileBusy(() => attempt(() => action().then(() => true)))
  const save = async () => {
    const body = fields?.body
    if (!spool || !body || busy) return
    if (await run(() => saveWeights(spool.id, body))) onClose()
  }
  const startNew = async () => {
    if (await run(() => changeSlotSpool(slot.index, newSpoolCommand(slot.index)))) setEntry(null)
  }
  const remove = async () => {
    if (!spool || !(await confirmDelete(t('spoolman.library.delete_title', { number: spoolNumber(spool, nameOf) }), spoolName(spool)))) return
    if (await run(() => deleteSpool(spool.id))) onClose()
  }

  const name = slot.name ?? slot.type
  return (
    <Dialog
      open
      onClose={onClose}
      title={slotTitle(slot)}
      footer={
        spool && (
          <>
            <button className="btn btn-danger mr-auto" disabled={busy} onClick={remove}>
              <Trash2 size={15} /> {t('common.delete')}
            </button>
            <CancelButton onClick={onClose} />
            <button className="btn btn-primary" disabled={busy || !fields?.body} onClick={save}>
              {t('common.save')}
            </button>
          </>
        )
      }
    >
      {!held && !spool ? (
        <Notice tone="warn">{t('spoolman.library.unavailable')}</Notice>
      ) : spool === undefined ? (
        <Loading />
      ) : (
        <div className="grid gap-4">
          <div className="flex min-w-0 items-center gap-3">
            {spool ? <SpoolIcon spool={spool} size={56} /> : <SlotIcon slot={slot} size={56} label={false} />}
            <div className="min-w-0">
              <div className="text-[17px] font-bold [overflow-wrap:anywhere]">{spool ? spoolName(spool) : name ? brandedName(slot.vendor, name) : t('box.unknown_filament')}</div>
              {spool && <div className="text-ink-3">{[spoolNumber(spool, nameOf), spool.filament.material].filter(Boolean).join(' · ')}</div>}
              <div className="num text-ink-2">{spool ? spoolCounts(spool).join(' · ') : t('spoolman.library.nothing')}</div>
            </div>
          </div>
          {spool && fields && (
            <form className="grid grid-cols-2 items-start gap-3" onSubmit={(e) => (e.preventDefault(), void save())}>
              <Grams label={t('spoolman.library.starting_weight')} value={fields.start} range={{ min: 1, max: fields.mostStart }} bad={fields.startBad} onChange={(start) => type({ start })} />
              <Grams label={t('spoolman.library.left_label')} value={fields.left} range={{ min: 0, max: fields.most }} bad={fields.leftBad} onChange={(left) => type({ left })} />
              {/* Enter saves from either field. */}
              <button type="submit" hidden />
            </form>
          )}
          {ready && held && (
            <div className="flex flex-wrap gap-2">
              <button className="btn" disabled={busy} onClick={startNew}>
                <Plus size={15} /> {t('spoolman.new_spool')}
              </button>
              <button className="btn" disabled={busy} onClick={() => setChoosing(true)}>
                <History size={15} /> {t('spoolman.library.earlier')}
              </button>
            </div>
          )}
        </div>
      )}
      {choosing && (
        <EarlierSpools
          slot={slot.index}
          onClose={() => setChoosing(false)}
          onGiven={() => {
            setEntry(null)
            setChoosing(false)
          }}
        />
      )}
    </Dialog>
  )
}

function Grams({ label, value, range, bad, onChange }: { label: string; value: string; range: { min: number; max: number }; bad: boolean; onChange: (text: string) => void }) {
  return (
    <Field label={label}>
      <span className="relative">
        <input className="field num pr-8!" inputMode="numeric" maxLength={6} autoComplete="off" aria-invalid={bad} value={value} onChange={(e) => onChange(e.target.value)} onFocus={(e) => e.target.select()} />
        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-ink-3">g</span>
      </span>
      {bad && <span className="text-[12px] text-bad">{t('spoolman.weight.range', range)}</span>}
    </Field>
  )
}
