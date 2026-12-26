import { ChevronLeft } from 'lucide-react'
import { FilamentLibrary } from '../components/box/filaments/FilamentsRegions'
import { DashboardPage, regionPage, stack } from '../dashboard'
import { href } from '../lib/router'
import { t } from '../i18n'

const layout = stack(['library'])

export function FilamentsScreen() {
  const definition = regionPage({
    route: 'filaments',
    title: <span className="flex items-center gap-1.5">
      <a href={href('home')} className="iconbtn h-8 w-8" title={t('box.filaments.back_home')} aria-label={t('box.filaments.back_home')}><ChevronLeft size={18} /></a>
      {t('box.filaments.library_title')}
    </span>,
    regions: {
      library: () => <FilamentLibrary />,
    },
    grid: layout,
    layout: 'library',
  })
  return <DashboardPage definition={definition} />
}
