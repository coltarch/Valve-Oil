import { useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { t } from '../../i18n'

/** What's selected in a list whose entries are `keys`, in the order shown. Shift takes everything since the last one. */
export function useSelection(keys: string[]) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const anchor = useRef<number | null>(null)
  const select = (key: string, on: boolean, shift: boolean) => {
    const i = keys.indexOf(key)
    const range = shift && anchor.current != null ? keys.slice(Math.min(anchor.current, i), Math.max(anchor.current, i) + 1) : [key]
    setSelected((s) => {
      const next = new Set(s)
      for (const k of range) on ? next.add(k) : next.delete(k)
      return next
    })
    anchor.current = i
  }
  const selectAll = () => setSelected(new Set(keys))
  const clear = () => {
    setSelected(new Set())
    anchor.current = null
  }
  return { selected, select, selectAll, clear }
}

/** The selection's toolbar, which stays at the top of the page while the list scrolls under it. */
export function SelectionBar({ count, onClear, children }: { count: number; onClear: () => void; children: ReactNode }) {
  return (
    <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-xl px-2.5 py-2 max-sm:gap-1 max-sm:px-0.5" style={{ background: 'linear-gradient(var(--accent-tint), var(--accent-tint)), var(--surface)' }}>
      <button className="iconbtn" onClick={onClear} aria-label={t('files.browser.clear_selection')}>
        <X size={16} />
      </button>
      <b className="mr-auto min-w-0 max-sm:flex-1 max-sm:text-[13px] max-sm:leading-tight">{t('files.browser.selected', { count })}</b>
      {children}
    </div>
  )
}

/** A button of the selection's toolbar, only its icon where the longest language wouldn't fit on one row. */
export function PickedAction({ icon, label, danger, className = '', onClick }: { icon: ReactNode; label: string; danger?: boolean; className?: string; onClick: () => void }) {
  return (
    <button className={`btn btn-sm max-[899px]:h-8 max-[899px]:w-8 max-[899px]:p-0 ${danger ? 'btn-danger' : ''} ${className}`} onClick={onClick} aria-label={label} title={label}>
      {icon} <span className="max-[899px]:hidden">{label}</span>
    </button>
  )
}
