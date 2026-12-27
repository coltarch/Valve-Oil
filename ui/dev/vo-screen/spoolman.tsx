// Spoolman on the VO screen: Home's Loaded card and the Box tab's slot name the slot's spool and what's left on it, and
// open a page that chooses the slot's spool from Spoolman's list, as VO UI's Spoolman card and Spool selection do.
// Proposed, not approved.
import type { ReactNode } from 'react'
import { ArrowDownWideNarrow, ArrowUpFromLine, ChevronRight, Eject, Pencil, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react'
import { Frame } from './main'
import { BoxScreen, Home } from './home-box-files'
import { Dim, Toggle } from './flow'
import { Back, Row, chosen } from './system'
import { Bar, Keypad, LoadedSpool, SLOTS } from './parts'
import { SpoolIcon } from '../../src/components/spoolman/SpoolIcon'
import type { Spool as SpoolmanSpool } from '../../src/components/spoolman/spoolman'

// ---- Spoolman's spools ----------------------------------------------------------------------------------------------

type S = { id: number; name: string; mat: string; color: string; left: number; total: number; loc?: string; used?: string; slot?: string }
const SPOOLS: S[] = [
  { id: 3, name: 'QIDI PLA Matte White', mat: 'PLA', color: '#f2f2f2', left: 412, total: 1000, used: 'today', slot: '1B' },
  { id: 7, name: 'QIDI PLA Matte Charcoal', mat: 'PLA', color: '#2b2f36', left: 688, total: 1000, used: 'yesterday', slot: '1A' },
  { id: 12, name: 'Polymaker PolyLite PETG Orange', mat: 'PETG', color: '#f2803a', left: 905, total: 1000, used: '3 days ago', slot: '1C' },
  { id: 15, name: 'QIDI PETG Tough Blue', mat: 'PETG', color: '#2f6bff', left: 240, total: 1000, used: '6 days ago', slot: '2A' },
  { id: 18, name: 'Elegoo PLA+ Red', mat: 'PLA', color: '#d93a3a', left: 1000, total: 1000, loc: 'Dry box' },
  { id: 21, name: 'Sunlu ABS Black', mat: 'ABS', color: '#1d1f22', left: 130, total: 1000, loc: 'Shelf B', used: '2 months ago' },
]

const g = (n: number) => (n >= 1000 ? `${+(n / 1000).toFixed(1)} kg` : `${n} g`)

/** VO UI's SpoolIcon: the filament color in a ring that shows how much is left. */
function Ring({ s, size }: { s: S | null; size: number }) {
  const spool = s ? ({ id: s.id, progress: (s.left / s.total) * 100, filament: { colors: [s.color] } } as unknown as SpoolmanSpool) : null
  return <SpoolIcon spool={spool} size={size} />
}

// ---- Home: the Loaded card names the spool and opens its page ------------------------------------------------------

/** The spool, its name, and what's left open the slot's spool page; the chevron says so. */
function Loaded({ none }: { none?: boolean }) {
  return (
    <div className="card flex h-full flex-col gap-2 p-4!">
      <div className="flex flex-col gap-2 rounded-lg">
        <div className="flex items-center">
          <span className="section-label">Loaded</span>
          <span className="ml-auto flex items-center text-[13px] font-semibold text-accent-ink">
            {none ? 'No spool' : '#3'}
            <ChevronRight size={16} />
          </span>
        </div>
        <LoadedSpool />
        {none ? (
          <div className="mt-1 flex h-[32px] items-center justify-center rounded-lg border border-dashed border-line-strong text-[14px] font-semibold text-ink-2">
            Choose spool
          </div>
        ) : (
          <div className="mt-1 flex flex-col gap-1">
            <div className="flex justify-between text-[13px]"><span className="num font-bold">412 g left</span><span className="text-ink-3">of 1 kg</span></div>
            <Bar pct={41} h={8} />
          </div>
        )}
      </div>
      <div className="mt-auto grid grid-cols-2 gap-2">
        <button className="btn h-[44px] gap-1.5! px-0! text-[15px]!"><ArrowUpFromLine size={17} /> Unload</button>
        <button className="btn h-[44px] gap-1.5! px-0! text-[15px]!"><Eject size={17} /> Eject</button>
      </div>
    </div>
  )
}

// ---- Box: each slot's spool, and the selected slot's spool button --------------------------------------------------

const SLOT_SPOOLS = [SPOOLS[1], SPOOLS[0], SPOOLS[2]]

/** The slot's spool, what's left, and the way to choose another. A tag read with no spool yet asks for one. */
function SpoolButton({ spool, newTag }: { spool?: S; newTag?: boolean }) {
  if (newTag)
    return (
      <button className="btn tone-warn h-[56px] w-[232px] flex-none justify-start! gap-2.5! px-3! text-left">
        <Ring s={null} size={34} />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-[15px] font-bold">New spool</span>
          <span className="block text-[13px]">Choose its spool</span>
        </span>
        <ChevronRight size={18} />
      </button>
    )
  return (
    <button className="btn h-[56px] w-[232px] flex-none justify-start! gap-2.5! px-3! text-left">
      <Ring s={spool ?? null} size={34} />
      <span className="min-w-0 flex-1 leading-tight">
        <span className="block text-[15px] font-bold">{spool ? `Spool #${spool.id}` : 'No spool'}</span>
        <span className="num block text-[13px] text-ink-2">{spool ? `${g(spool.left)} of ${g(spool.total)}` : 'Choose spool'}</span>
      </span>
      <ChevronRight size={18} className="text-ink-3" />
    </button>
  )
}

/** The Box tab with what's left on each slot's spool after its brand, and the selected slot's spool button. */
function BoxSpools({ sel, newTag }: { sel: number; newTag?: boolean }) {
  const isNew = (slot: number) => newTag && slot === sel
  return (
    <BoxScreen
      sel={sel}
      slots={SLOTS.map((x, i) => (isNew(i) ? { ...x, rfid: true } : x))}
      after={(i) => (isNew(i) ? <span className="text-warn"> · New spool</span> : SLOT_SPOOLS[i] && ` · ${g(SLOT_SPOOLS[i].left)}`)}
      side={<SpoolButton spool={SLOT_SPOOLS[sel]} newTag={newTag} />}
    />
  )
}

// ---- The slot's spool page: Spoolman's spools, a tap gives the slot one ---------------------------------------------

function SpoolRow({ s, current, edit }: { s: S; current?: boolean; edit?: boolean }) {
  const meta = [`#${s.id}`, s.mat, s.loc, s.used ? `Last used ${s.used}` : 'Never used'].filter(Boolean).join(' · ')
  return (
    <div className={`flex h-[64px] flex-none items-center gap-3 rounded-xl px-3 ${current ? 'bg-accent-tint shadow-[inset_0_0_0_1.5px_var(--accent)]' : 'bg-inset'}`}>
      <Ring s={s} size={42} />
      <div className="min-w-0 flex-1 leading-tight">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[16px] font-bold">{s.name}</span>
          {s.slot && <span className={`pill flex-none px-2! py-0.5! text-[12px]! ${current ? 'tone-accent' : ''}`}>{s.slot}</span>}
        </div>
        <div className="mt-0.5 truncate text-[13px] text-ink-2">{meta}</div>
      </div>
      <div className="num flex-none text-right leading-tight">
        <div className="text-[16px] font-bold">{g(s.left)}</div>
        <div className="text-[13px] text-ink-3">of {g(s.total)}</div>
      </div>
      {edit && <button className="btn h-[44px] w-[44px] flex-none p-0!"><Pencil size={18} /></button>}
    </div>
  )
}

function RegistrationButton() {
  return <button className="btn h-[48px] w-[232px]"><SlidersHorizontal size={19} /> Spool settings</button>
}

function SpoolActions() {
  return (
    <div className="flex shrink-0 items-center justify-between border-t border-line pt-3">
      <RegistrationButton />
      <button className="btn h-[48px] w-[232px]">Unassign spool</button>
    </div>
  )
}

function TagSettings() {
  return (
    <Dim>
      <div className="card w-[480px] p-0!">
        <div className="flex h-[68px] items-center justify-between px-4">
          <span className="text-[20px] font-bold">Spools · All slots</span>
          <button className="btn h-[44px] w-[44px] p-0!"><X size={20} /></button>
        </div>
        <Row name="Auto-create spools from tags"><Toggle on /></Row>
        <Row name="Starting weight"><button className="btn h-[44px]">Catalog <ChevronRight size={18} /></button></Row>
        <Row name="Show slots as locations in Spoolman"><Toggle on /></Row>
      </div>
    </Dim>
  )
}

const MATERIALS = ['All', 'PLA', 'PETG', 'ABS']

function PickFrame({ children, overlay, empty }: { children: ReactNode; overlay?: ReactNode; empty?: boolean }) {
  return (
    <Frame
      tab="box"
      title={
        <div className="flex items-center gap-2">
          <Back>Box 1 · 1B spool</Back>
          {!empty && <button className="btn ml-auto h-[38px] w-[44px] p-0!"><Search size={19} /></button>}
        </div>
      }
    >
      {children}
      {overlay}
    </Frame>
  )
}

function Pick({ material = 'All', edit, overlay }: { material?: string; edit?: boolean; overlay?: ReactNode }) {
  const list = SPOOLS.filter((s) => material === 'All' || s.mat === material)
  return (
    <PickFrame overlay={overlay}>
      <div className="flex h-full flex-col gap-3">
        <div className="flex items-center gap-2">
          {MATERIALS.map((m) => (
            <button key={m} className={`btn h-[44px] px-4! text-[15px]! ${m === material ? chosen : ''}`}>{m === 'All' ? 'All materials' : m}</button>
          ))}
          <button className="btn ml-auto h-[44px] gap-1.5! px-3! text-[15px]!"><ArrowDownWideNarrow size={18} /> Last used</button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden">
          {list.map((s) => <SpoolRow key={s.id} s={s} current={s.slot === '1B'} edit={edit && s.slot === '1B'} />)}
        </div>
        <SpoolActions />
      </div>
    </PickFrame>
  )
}

/** After the keyboard's Done: what was typed replaces the material chips until it's cleared. */
function PickSearched() {
  return (
    <PickFrame>
      <div className="flex h-full flex-col gap-3">
        <div className="flex items-center gap-2">
          <div className="flex h-[44px] flex-1 items-center gap-2 rounded-xl bg-inset px-3 text-[16px] font-semibold">
            <Search size={18} className="text-ink-3" /> orange
          </div>
          <button className="btn h-[44px] w-[48px] p-0!"><X size={20} /></button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden">
          <SpoolRow s={SPOOLS[2]} />
        </div>
        <SpoolActions />
      </div>
    </PickFrame>
  )
}

/** During a print, VO UI's checks, each asked before the spool changes, in VO UI's words. */
function Mismatch() {
  return (
    <Dim>
      <div className="card flex w-[480px] flex-col gap-3 p-5!">
        <div className="text-[20px] font-bold">Confirm</div>
        <div className="text-[15px] leading-snug text-ink-2">The material of the selected filament does not match the selected material in the slicer. Are you sure you want to continue?</div>
        <div className="mt-2 grid grid-cols-2 gap-3">
          <button className="btn h-[56px] text-[16px]!">Cancel</button>
          <button className="btn btn-primary h-[56px] text-[16px]!">Continue</button>
        </div>
      </div>
    </Dim>
  )
}

/** Not in VO UI yet: set what's left on the spool in Spoolman, after weighing it. */
function WeightKeypad() {
  return <Dim><Keypad title="Spool #3 left" range="0 to 1000 g" value="38" unit=" g" corner="" keyH="h-[48px]" /></Dim>
}

export const SPOOLMAN: Record<string, () => ReactNode> = {
  'spoolman-home': () => <Home loaded={<Loaded />} />,
  'spoolman-home-none': () => <Home loaded={<Loaded none />} />,
  'spoolman-box': () => <BoxSpools sel={1} />,
  'spoolman-box-new-tag': () => <BoxSpools sel={2} newTag />,
  'spoolman-pick': () => <Pick />,
  'spoolman-pick-settings': () => <Pick overlay={<TagSettings />} />,
  'spoolman-pick-empty': () => (
    <PickFrame empty>
      <div className="flex h-full flex-col gap-3">
        <div className="flex flex-1 flex-col items-center justify-center gap-4">
          <Ring s={null} size={56} />
          <span className="text-[20px] font-semibold">No available spools in Spoolman</span>
          <div className="flex gap-3">
            <RegistrationButton />
            <button className="btn h-[48px] w-[232px]"><RefreshCw size={18} /> Refresh list</button>
          </div>
        </div>
      </div>
    </PickFrame>
  ),
  'spoolman-pick-petg': () => <Pick material="PETG" />,
  'spoolman-pick-search': PickSearched,
  'spoolman-pick-confirm': () => <Pick material="PETG" overlay={<Mismatch />} />,
  'spoolman-pick-edit': () => <Pick edit />,
  'spoolman-weight': () => <Pick edit overlay={<WeightKeypad />} />,
}
