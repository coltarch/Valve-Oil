// Ported from the Valve Oil Fluidd fork (GPL-3.0), src/util/vo-addons.ts at
// github.com/thelegendtubaguy/fluidd qidi@6405679. Valve Oil UI is now its source.
//
// Client for Valve Oil's add-ons service (vo-addons), which the nginx serving this page on the printer
// exposes at /vo-addons/api. nginx authorizes each request through Moonraker.

import { t } from '../i18n'
import { serviceRequest, statusLine, type ServiceRequestOptions } from '../lib/service-request'
import { isRecord, oneOf, optionalText, record, records, strings, text, uniqueById } from '../lib/json'

export type VoAddonState = 'not_installed' | 'installed' | 'update_available' | 'foreign'

export type VoAddonAction = 'install' | 'update' | 'remove' | 'relink'

export type VoAddonJobState = 'running' | 'succeeded' | 'failed'

export interface VoAddonService {
  name: string;
  active: string;
}

export interface VoAddon {
  id: string;
  name: string;
  description: string;
  homepage: string;
  available_version: string | null;
  installed_version: string | null;
  state: VoAddonState;
  service: VoAddonService | null;
  status: Record<string, unknown> | null;
  /** Installed add-ons that must be removed before this one can be installed. */
  blocked_by: string[];
}

export interface VoAddonJob {
  id: string;
  addon: string;
  action: VoAddonAction;
  state: VoAddonJobState;
  message: string;
  log: string[];
}

export interface VoAddonsList {
  busy: boolean;
  printer_busy: boolean;
  addons: VoAddon[];
  job: VoAddonJob | null;
}

/** An add-on change an add-on's panel asks for, such as a relink with a new server. */
export interface VoAddonPanelAction {
  action: VoAddonAction;
  body?: Record<string, unknown>;
}

export interface VoAddonLinkCode {
  code: string;
  url: string;
  expires_in: number;
}

export type VoTailscaleState = 'needs_login' | 'needs_approval' | 'stopped' | 'starting' | 'running'

export interface VoTailscaleStatus {
  state: VoTailscaleState;
  /** Where to sign in to add the printer to a tailnet, once a login has asked Tailscale for it. */
  loginUrl: string;
  /** The printer's name on the tailnet, such as qidi-plus5.example.ts.net. */
  name: string;
  addresses: string[];
  tailnet: string;
  /** When the printer's sign-in runs out, in milliseconds, or null when it doesn't. */
  keyExpiry: number | null;
  problems: string[];
}

const ZEROTIER_NETWORK_STATES = [
  'ok',
  'requesting_configuration',
  'access_denied',
  'not_found',
  'port_error',
  'client_too_old',
  'authentication_required'
] as const
export type VoZerotierNetworkState = (typeof ZEROTIER_NETWORK_STATES)[number]

export interface VoZerotierNetwork {
  /** The 16-character network ID. */
  id: string;
  name: string;
  state: VoZerotierNetworkState;
  /** The printer's addresses on the network, without their prefix length. */
  addresses: string[];
}

export interface VoZerotierStatus {
  /** The printer's 10-character ZeroTier address, which the network's member list shows. */
  nodeId: string;
  /** Whether ZeroTier reaches its root servers. */
  online: boolean;
  networks: VoZerotierNetwork[];
}

export const VO_OBICO_CLOUD = 'https://app.obico.io'

export const VO_ADDONS_POLL_BUSY_MS = 2000
/** While an add-on waits on something done away from the printer: a sign-in, a link, or a network's approval. */
export const VO_ADDONS_POLL_WAITING_MS = 10000
export const VO_ADDONS_POLL_IDLE_MS = 30000

const ADDON_STATES: readonly VoAddonState[] = ['not_installed', 'installed', 'update_available', 'foreign']
const ADDON_ACTIONS: readonly VoAddonAction[] = ['install', 'update', 'remove', 'relink']
const JOB_STATES: readonly VoAddonJobState[] = ['running', 'succeeded', 'failed']

const parseService = (value: unknown): VoAddonService | null => {
  if (!isRecord(value)) {
    return null
  }

  return {
    name: text(value.name),
    active: text(value.active) || 'unknown'
  }
}

const parseAddon = (value: Record<string, unknown>): VoAddon | null => {
  const id = optionalText(value.id)
  const state = oneOf(ADDON_STATES, value.state)

  if (id == null || state == null) {
    return null
  }

  return {
    id,
    name: text(value.name) || id,
    description: text(value.description),
    homepage: /^https?:\/\//.test(text(value.homepage)) ? text(value.homepage) : '',
    available_version: optionalText(value.available_version),
    installed_version: optionalText(value.installed_version),
    state,
    service: parseService(value.service),
    status: isRecord(value.status) ? value.status : null,
    blocked_by: strings(value.blocked_by).filter(Boolean)
  }
}

const parseJob = (value: unknown): VoAddonJob | null => {
  const job = record(value)
  const action = oneOf(ADDON_ACTIONS, job.action)
  const state = oneOf(JOB_STATES, job.state)

  if (typeof job.id !== 'string' || typeof job.addon !== 'string' || action == null || state == null) {
    return null
  }

  return { id: job.id, addon: job.addon, action, state, message: text(job.message), log: strings(job.log) }
}

/**
 * Reads the add-ons list, or null when the response isn't one, as from a printer without the service.
 * Malformed add-ons are skipped and the rest kept.
 */
export const parseVoAddonsList = (value: unknown): VoAddonsList | null => {
  if (!isRecord(value) || !Array.isArray(value.addons)) {
    return null
  }

  const job = parseJob(value.job)

  return {
    busy: value.busy === true || job?.state === 'running',
    printer_busy: value.printer_busy === true,
    addons: uniqueById(records(value.addons).map(parseAddon)),
    job
  }
}

/** Reads the job an install, update, or remove request started. */
export const parseVoAddonsJob = (value: unknown): VoAddonJob | null => parseJob(record(value).job)

export const parseVoAddonLinkCode = (value: unknown): VoAddonLinkCode | null => {
  if (
    !isRecord(value) ||
    typeof value.code !== 'string' ||
    value.code === ''
  ) {
    return null
  }

  return {
    code: value.code,
    url: /^https?:\/\//.test(text(value.url)) ? text(value.url) : '',
    expires_in: typeof value.expires_in === 'number' && value.expires_in > 0 ? value.expires_in : 0
  }
}

const TAILSCALE_STATES: Record<string, VoTailscaleState> = {
  NeedsLogin: 'needs_login',
  NeedsMachineAuth: 'needs_approval',
  Stopped: 'stopped',
  Running: 'running'
}

/**
 * Reads the Tailscale add-on's status, or null when tailscaled didn't answer. States this doesn't know, as while
 * tailscaled starts, read as starting.
 */
export const parseVoTailscaleStatus = (value: unknown): VoTailscaleStatus | null => {
  if (!isRecord(value) || typeof value.state !== 'string') {
    return null
  }

  const state = TAILSCALE_STATES[value.state] ?? 'starting'
  const expiry = Date.parse(text(value.key_expiry))

  return {
    state,
    loginUrl: state === 'needs_login' && /^https?:\/\/\S+$/.test(text(value.login_url)) ? text(value.login_url) : '',
    name: /^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/i.test(text(value.name)) ? text(value.name) : '',
    addresses: strings(value.addresses).filter(address => /^[0-9a-f:.]+$/i.test(address)),
    tailnet: text(value.tailnet),
    keyExpiry: Number.isFinite(expiry) && expiry > 0 ? expiry : null,
    problems: strings(value.problems).filter(Boolean)
  }
}

const ZEROTIER_NETWORK_ID = /^[0-9a-f]{16}$/

/** Whether a value is a ZeroTier network ID: 16 characters, 0-9 and a-f, in either case. */
export const voZerotierNetworkIdValid = (value: unknown): boolean => (
  typeof value === 'string' &&
  ZEROTIER_NETWORK_ID.test(value.trim().toLowerCase())
)

/**
 * Reads the ZeroTier add-on's status, or null when zerotier-one didn't answer. Networks without a valid ID are
 * skipped, and states this doesn't know read as still joining.
 */
export const parseVoZerotierStatus = (value: unknown): VoZerotierStatus | null => {
  if (!isRecord(value) || typeof value.node_id !== 'string' || !Array.isArray(value.networks)) {
    return null
  }

  const networks = records(value.networks)
    .filter(network => typeof network.id === 'string' && ZEROTIER_NETWORK_ID.test(network.id))
    .map((network): VoZerotierNetwork => ({
      id: network.id as string,
      name: text(network.name),
      state: oneOf(ZEROTIER_NETWORK_STATES, network.status) ?? 'requesting_configuration',
      addresses: strings(network.addresses)
        .map(address => address.split('/')[0])
        .filter(address => /^[0-9a-f:.]+$/i.test(address))
    }))

  return {
    nodeId: /^[0-9a-f]{10}$/.test(value.node_id) ? value.node_id : '',
    online: value.online === true,
    networks
  }
}

/**
 * What an add-on offers in its state: the main action, and whether it can be removed alongside it.
 * Add-ons installed outside Valve Oil offer nothing.
 */
export const voAddonActions = (addon: Pick<VoAddon, 'state'>): { primary: VoAddonAction | null, remove: boolean } => {
  switch (addon.state) {
    case 'not_installed':
      return { primary: 'install', remove: false }
    case 'update_available':
      return { primary: 'update', remove: true }
    case 'installed':
      return { primary: 'remove', remove: false }
    default:
      return { primary: null, remove: false }
  }
}

/**
 * Whether a server address looks like one Valve Oil accepts for an add-on such as Obico: http or https, a host,
 * an optional port and path, and no query. The printer checks it again.
 */
export const voServerUrlValid = (value: unknown): boolean => (
  typeof value === 'string' &&
  value.trim().length <= 200 &&
  /^https?:\/\/(?:[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?(?:\/[\w.~%/-]*)?$/.test(value.trim())
)

const ZEROTIER_WAITING: readonly string[] = ['requesting_configuration', 'access_denied', 'authentication_required']

/**
 * Whether an installed add-on waits on something done away from the printer, which the page should see soon: a
 * service starting, Tailscale's sign-in or approval, a ZeroTier network's approval, or a link to OctoEverywhere or Obico.
 */
export const voAddonWaiting = (addon: VoAddon): boolean => {
  if (addon.state !== 'installed' && addon.state !== 'update_available') return false
  if (addon.service?.active === 'activating') return true
  const status = addon.status
  if (!status) return false
  if (addon.id === 'tailscale') {
    const tailscale = parseVoTailscaleStatus(status)
    return tailscale != null && tailscale.state !== 'running' && tailscale.state !== 'stopped'
  }
  if (addon.id === 'zerotier') {
    const zerotier = parseVoZerotierStatus(status)
    return zerotier != null && (!zerotier.online || zerotier.networks.some((n) => ZEROTIER_WAITING.includes(n.state)))
  }
  if (addon.id === 'octoeverywhere') return status.linked !== true || status.connected !== true
  if (addon.id === 'obico') return status.linked !== true || status.discovering === true
  return false
}

export const voAddonsPollInterval = (list: VoAddonsList | null): number => (
  list?.busy
    ? VO_ADDONS_POLL_BUSY_MS
    : list?.addons.some(voAddonWaiting)
      ? VO_ADDONS_POLL_WAITING_MS
      : VO_ADDONS_POLL_IDLE_MS
)

export class VoAddonsRequestError extends Error {
  readonly status: number

  constructor (status: number, message: string) {
    super(message)
    this.name = 'VoAddonsRequestError'
    this.status = status
  }
}

/**
 * Calls the add-ons API and returns its JSON body. Throws VoAddonsRequestError with the server's
 * error text on an error status, and with status 0 when the printer can't be reached or doesn't answer
 * with JSON. POSTs carry the header and body the service requires of them.
 */
export const voAddonsRequest = (base: string, path: string, options: ServiceRequestOptions = {}): Promise<unknown> => serviceRequest(base, path, 'addons', {
  unreachable: (message) => new VoAddonsRequestError(0, message),
  refused: (response, body) => new VoAddonsRequestError(response.status, text(body?.error) || statusLine(response)),
  invalid: () => new VoAddonsRequestError(0, t('settings.addons.invalid_response'))
}, options)
