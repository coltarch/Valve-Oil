import { useState } from 'react'
import { BookOpen } from 'lucide-react'
import { useMedia, useWide } from '../lib/browser'
import { ConsoleOutput } from '../components/console/ConsoleOutput'
import { CommandInput } from '../components/console/CommandInput'
import { CommandList } from '../components/console/CommandList'
import { ConsoleTools } from '../components/console/ConsoleTools'
import { useConsoleEntries, useConsoleSettings, useGcodeHelp } from '../components/console/store'
import { useDebounced } from '../components/visibility'
import { DashboardPage, regionPage, type GridDefinition } from '../dashboard'
import '../components/console/console.css'
import { t } from '../i18n'

/** With more than one column, the last is the command list. */
export function consoleLayout(flip: boolean, columns: 1 | 3 | 4): GridDefinition {
  const width = Math.max(1, columns - 1)
  return { mode: 'flow', columns, gap: 14, placements: [
    { id: flip ? 'input' : 'output', x: 0, y: 0, width, sizing: flip ? 'intrinsic' : 'fill' },
    { id: flip ? 'output' : 'input', x: 0, y: 1, width, sizing: flip ? 'fill' : 'intrinsic' },
    ...(columns > 1 ? [{ id: 'commands', x: width, y: 0, width: 1, sizing: 'fill' as const }] : []),
  ] }
}

/** Full scrollback, filters and command history, with one mounted input through Flip. */
export function ConsoleScreen() {
  const [search, setSearch] = useState('')
  const settings = useConsoleSettings()
  const filter = useDebounced(search)
  const { shown, loaded } = useConsoleEntries(filter)
  const { known } = useGcodeHelp()
  const desktop = useWide()
  const wide = useMedia('(min-width: 80rem)')
  const widest = useMedia('(min-width: 100rem)')
  const definition = regionPage({
    route: 'console',
    title: t('app.nav.console'),
    actions: <ConsoleTools shown={shown} search={search} onSearch={setSearch} commands={!wide} />,
    regions: {
      input: () => <section className="card p-3!"><CommandInput autoFocus={desktop} dropUp={!settings.flip} /></section>,
      output: () => <section className="card flex min-h-0 flex-col p-3!"><ConsoleOutput className="flex-1" entries={shown} known={known} search={filter} flip={settings.flip} empty={!loaded ? t('common.loading') : filter ? t('console.no_match') : t('console.empty')} /></section>,
      commands: () => <section className="card flex min-h-0 flex-col"><h3 className="card-title"><BookOpen size={14} /> {t('console.commands')}</h3><CommandList className="flex-1" /></section>,
    },
    grid: consoleLayout(settings.flip, widest ? 4 : wide ? 3 : 1),
    phone: consoleLayout(settings.flip, 1),
  })
  return <DashboardPage definition={definition} />
}
