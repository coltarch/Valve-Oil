// The fork's bed-soak-format.ts, with its wording (src/locales/en.yaml, app.bed_soak) in the tune area's messages.
import type { BedSoakEndState } from '../../qidi/vo-bed-soak'
import { locale, t } from '../../i18n'

/** The bed soak card's place on Tune → Bed, which the page scrolls to when a soak starts. */
export const SOAK_CARD_ID = 'tune-soak'

/** 9 min 30 s */
export const bedSoakDuration = (seconds: number): string => {
  const total = Math.max(0, Math.round(seconds))
  return t('tune.soak.duration', { m: Math.floor(total / 60), s: String(total % 60).padStart(2, '0') })
}

export const bedSoakMeshName = (index: number): string => (index === 0 ? t('tune.soak.cold_mesh') : t('tune.soak.mesh_n', { n: index }))

export const bedSoakPointName = (point: { x: number; y: number }): string => `X${Math.round(point.x)} Y${Math.round(point.y)}`

export const bedSoakMeshList = (indices: number[]): string => indices.join(', ')

export const bedSoakTargets = (bed: number, chamber: number | null | undefined) => (chamber ? t('tune.soak.targets', { bed, chamber }) : t('tune.soak.targets_no_chamber', { bed }))

export const bedSoakTargetsShort = (bed: number, chamber: number | null | undefined) => (chamber ? `${bed} °C · ${chamber} °C` : t('tune.soak.targets_short_no_chamber', { bed }))

export const bedSoakStateLabel = (state: BedSoakEndState | 'running' | 'incomplete') => t(`tune.soak.state.${state}`)

export const fmtDateTime = (epoch: number) => new Date(epoch * 1000).toLocaleString(locale(), { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
export const fmtDate = (epoch: number) => new Date(epoch * 1000).toLocaleDateString(locale(), { year: 'numeric', month: 'short', day: 'numeric' })

/** +1.2 µm, −0.4 µm */
export const formatChange = (um: number) => `${um >= 0 ? '+' : '−'}${Math.abs(um).toFixed(1)} µm`
