import type { DragEvent } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, ChevronRight, House } from 'lucide-react'
import { useWide } from '../../lib/browser'
import { parentOf } from './fs'
import { t } from '../../i18n'

type DropProps = { onDragOver: (e: DragEvent) => void; onDragLeave: () => void; onDrop: (e: DragEvent) => void }

/**
 * The open folder's path, each folder a link. Phones have the folder's name, with a back arrow to the one it's in.
 * `drop` makes a folder take dragged files, and `dropping` is the one they're over.
 */
export function Crumbs({ label, path, dirHref, drop, dropping }: { label: string; path: string; dirHref: (path: string) => string; drop?: (path: string) => DropProps; dropping?: string | null }) {
  const wide = useWide()
  const parts = path ? path.split('/') : []
  if (!wide && parts.length) {
    const parent = parentOf(path)
    return (
      <nav className="flex min-w-0 flex-1 items-center gap-1" aria-label={t('files.browser.folder')}>
        <a href={dirHref(parent)} className="iconbtn -my-1" aria-label={parent ? parts[parts.length - 2] : label} title={parent ? parts[parts.length - 2] : label}>
          <ArrowLeft size={17} />
        </a>
        <b className="min-w-0 truncate text-[13px]" title={path}>
          {parts[parts.length - 1]}
        </b>
      </nav>
    )
  }
  return (
    <nav className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5" aria-label={t('files.browser.folder')}>
      {['', ...parts].map((part, i) => {
        const to = parts.slice(0, i).join('/')
        return (
          <span key={to} className="flex min-w-0 items-center gap-0.5">
            {i > 0 && <ChevronRight size={14} className="flex-none text-ink-3" />}
            <a href={dirHref(to)} {...drop?.(to)} className={`btn btn-ghost btn-sm max-w-[220px] ${i === parts.length ? 'text-ink!' : ''} ${dropping === to ? 'bg-accent-tint!' : ''}`}>
              {i === 0 && <House size={14} className="flex-none" />} <span className="truncate">{i === 0 ? label : part}</span>
            </a>
          </span>
        )
      })}
    </nav>
  )
}

/** What the list is sorted by, and which way. */
export function SortPicker<T extends string>({ options, by, desc, onBy, onDesc, className = '' }: { options: { value: T; label: string }[]; by: T; desc: boolean; onBy: (by: T) => void; onDesc: (desc: boolean) => void; className?: string }) {
  const direction = desc ? t('files.browser.descending') : t('files.browser.ascending')
  return (
    <div className={`flex items-center gap-1 ${className}`}>
      <select className="field h-[30px] w-auto min-w-0 flex-1 py-0 text-[12.5px]" value={by} onChange={(e) => onBy(e.target.value as T)} aria-label={t('files.browser.sort_by')}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <button type="button" className="iconbtn" onClick={() => onDesc(!desc)} aria-label={direction} title={direction}>
        {desc ? <ArrowDown size={16} /> : <ArrowUp size={16} />}
      </button>
    </div>
  )
}
