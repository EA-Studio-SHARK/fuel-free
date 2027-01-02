import { randomUUID } from 'node:crypto'
import { protectCredential, openCredential } from './credentials.js'
import { account, estimateCostDetail } from './accounting.js'
import { normalizeRoutingProfile, TIER_META, type AutoRouteTier, type RoutingProfile } from './auto-router.js'
import type { Controls } from './controls.js'
import { inspectDlp, type DlpPolicy } from './dlp.js'
import { audit } from './economy.js'
import type { FuelEngine } from './engine.js'
import type { FuelStore } from './store.js'

const label = (v: unknown): v is string =>
  typeof v === 'string' && /^[\w.-][\w./:-]{0,88}$/.test(v) && !v.includes('://')

export type Route = {
  id: string
  provider: string
  url: string
  baseUrl?: string
  model: string
  keyEnv?: string
  savedKey?: string
  name?: string
  models?: string[]
  protocol?: RelayProtocol
  source?: 'builtin' | 'env' | 'saved'
}

export type RelayProtocol = 'openai' | 'anthropic'

export interface ModelCheckResult {
  ok: boolean
  status: number
  latencyMs: number
  returnedModel?: string
  reply?: string
  error?: string
  at: number
}

export interface SavedRelay {
  id: string
  name: string
  provider: string
  baseUrl: string
  chatUrl: string
  modelsUrl: string
  apiKey: string
  defaultModel: string
  models: string[]
  enabledModels?: string[]
  modelChecks?: Record<string, ModelCheckResult>
  protocol?: RelayProtocol
  allowLocal?: boolean
  active?: boolean
  inPool?: boolean
  lastLatencyMs?: number | null
  lastPingOk?: boolean | null
  lastError?: string
  updatedAt: number
}

export interface PublicRelay {
  id: string
  name: string
  provider: string
  baseUrl: string
  origin: string
  defaultModel: string
  models: string[]
  enabledModels: string[]
  modelChecks: Record<string, ModelCheckResult>
  protocol: RelayProtocol
  allowLocal: boolean
  active: boolean
  inPool: boolean
  lastLatencyMs: number | null
  lastPingOk: boolean | null
  lastError?: string
  hasKey: boolean
  keyMask: string
  updatedAt: number
}

export interface LocalGatewayHit {
  id: string
  name: string
  baseUrl: string
  protocol: RelayProtocol
  defaultKey: string
  models: string[]
  latencyMs: number
}

export type ScenarioId = AutoRouteTier

const ALL_SCENARIOS: ScenarioId[] = ['background', 'fast', 'coding', 'reasoning', 'long', 'vision']

export interface ModelCapabilityItem {
  routeId: string
  provider: string
  model: string
  tags: ScenarioId[]
  note: string
  rateUsd: { uncached: number; output: number } | null
}

export type ScenarioOverrides = Partial<Record<ScenarioId, { routeId: string; model: string }>>

export interface ScenarioRecommendation {
  scenario: ScenarioId
  title: string
  desc: string
  recommended: ModelCapabilityItem | null
  manual: boolean
  alternatives: ModelCapabilityItem[]
}

const PRIVATE_HOST_RE = /^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1\]?$|\[?fe80:|\[?fc|\[?fd|172\.(?:1[6-9]|2\d|3[01])\.)/i
const METADATA_HOST_RE = /^(?:169\.254\.|0\.|\[?fe80:)/i

export function normalizeRelayBaseUrl(raw: string, allowLocal = false): { baseUrl: string; chatUrl: string; modelsUrl: string; origin: string } {
  if (typeof raw !== 'string') throw Error('invalid_url')
  const trimmed = raw.trim().replace(/\/+$/, '')
  if (!trimmed || !URL.canParse(trimmed)) throw Error('invalid_url')
  const parsed = new URL(trimmed)
  if (parsed.username || parsed.password || parsed.search || parsed.hash) throw Error('invalid_url')
  if (METADATA_HOST_RE.test(parsed.hostname)) throw Error('private_host_blocked')
  const isPrivate = PRIVATE_HOST_RE.test(parsed.hostname)
  if (allowLocal) {
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isPrivate)) throw Error('invalid_url')
  } else {
    if (parsed.protocol !== 'https:') throw Error('invalid_url')
    if (isPrivate) throw Error('private_host_blocked')
  }
  let path = parsed.pathname.replace(/\/+$/, '')
  if (path.endsWith('/chat/completions')) path = path.slice(0, -'/chat/completions'.length)
  else if (path.endsWith('/messages')) path = path.slice(0, -'/messages'.length)
  else if (path.endsWith('/models')) path = path.slice(0, -'/models'.length)
  if (!path || path === '/') path = '/v1'
  const baseUrl = parsed.origin + path
  return {
    baseUrl,
    chatUrl: baseUrl + '/chat/completions',
    modelsUrl: baseUrl + '/models',
    origin: parsed.origin,
  }
}

export function maskApiKey(key: string): string {
  if (!key) return ''
  if (key.length <= 8) return '••••'
  return key.slice(0, 3) + '••••' + key.slice(-4)
}

const RELAYS_KEY = 'provider.relays.v1'
const OVERRIDES_KEY = 'provider.scenario_overrides.v1'
const PROFILE_KEY = 'provider.routing_profile.v1'

export function sortModelsForDisplay(models: string[], defaultModel = ''): string[] {
  const uniq = [...new Set(models.filter(m => label(m)))]
  const rank = (id: string): number => {
    if (defaultModel && id === defaultModel) return 1000
    const s = id.toLowerCase()
    if (/^minimax-m2$/i.test(s) || /deprecated|legacy|preview-0\d|2023-/.test(s)) return -50
    let score = 0
    if (/m4|v4|gpt-5|claude-sonnet-4|claude-opus-4|gemini-2\.5|gemini-3|qwen3|kimi-k2|glm-4\.5|o4-mini|o3/i.test(s)) score += 90
    else if (/m3|v3|gpt-4\.1|gpt-4o|claude-3\.7|claude-3-7|deepseek-reasoner|deepseek-chat|glm-4/i.test(s)) score += 60
    else if (/m2\.7|m2\.5|haiku|flash|mini/i.test(s)) score += 40
    if (/highspeed|turbo|flash/i.test(s)) score += 5
    return score
  }
  return uniq.sort((a, b) => rank(b) - rank(a) || b.localeCompare(a, undefined, { numeric: true }))
}

export function effectiveRelayModels(r: Pick<SavedRelay, 'models' | 'enabledModels' | 'defaultModel'>): string[] {
  const all = Array.isArray(r.models) ? r.models.filter(m => label(m)) : []
  const enabled = Array.isArray(r.enabledModels) ? r.enabledModels.filter(m => label(m)) : null
  const base = enabled && enabled.length ? enabled : (all.length ? all : (r.defaultModel && label(r.defaultModel) ? [r.defaultModel] : []))
  return sortModelsForDisplay(base, r.defaultModel)
}

export class RelayStore {
  constructor(private store: FuelStore) {}

  all(): SavedRelay[] {
    const raw = this.store.setting<SavedRelay[]>(RELAYS_KEY)
    const rows = Array.isArray(raw) ? raw.filter(r => r && typeof r.id === 'string' && typeof r.chatUrl === 'string') : []
    const decoded = rows.map(r => ({ ...r, apiKey: openCredential(r.apiKey) }))
    const scheme = process.platform === 'darwin' ? 'keychain:v1:' : process.platform === 'win32' ? 'dpapi:v1:' : null
    if (scheme && rows.some(r => r.apiKey && !r.apiKey.startsWith(scheme))) this.persist(decoded)
    return decoded
  }

  private persist(rows: SavedRelay[]) {
    this.store.setting(RELAYS_KEY, rows.map(r => ({ ...r, apiKey: protectCredential(r.apiKey) })))
  }

  publicList(): PublicRelay[] {
    const list = this.all()
    const hasActive = list.some(r => r.active)
    return list.map((r, idx) => {
      const models = sortModelsForDisplay(Array.isArray(r.models) ? r.models : [], r.defaultModel)
      const enabledModels = Array.isArray(r.enabledModels) && r.enabledModels.length
        ? sortModelsForDisplay(r.enabledModels.filter(m => models.includes(m)), r.defaultModel)
        : models
      const safeEnabled = enabledModels.length ? enabledModels : models
      return {
        id: r.id,
        name: r.name,
        provider: r.provider,
        baseUrl: r.baseUrl,
        origin: new URL(r.chatUrl).origin,
        defaultModel: r.defaultModel,
        models,
        enabledModels: safeEnabled,
        modelChecks: r.modelChecks && typeof r.modelChecks === 'object' ? r.modelChecks : {},
        protocol: r.protocol === 'anthropic' ? 'anthropic' : 'openai',
        allowLocal: Boolean(r.allowLocal),
        active: hasActive ? Boolean(r.active) : idx === 0,
        inPool: r.inPool !== false,
        lastLatencyMs: typeof r.lastLatencyMs === 'number' ? r.lastLatencyMs : null,
        lastPingOk: typeof r.lastPingOk === 'boolean' ? r.lastPingOk : null,
        lastError: typeof r.lastError === 'string' && r.lastError ? r.lastError : undefined,
        hasKey: Boolean(r.apiKey),
        keyMask: maskApiKey(r.apiKey),
        updatedAt: r.updatedAt,
      }
    })
  }

  get(id: string): SavedRelay | undefined {
    return this.all().find(r => r.id === id)
  }

  save(input: {
    id?: string
    name: string
    provider?: string
    baseUrl: string
    apiKey?: string
    defaultModel?: string
    models?: string[]
    enabledModels?: string[]
    protocol?: RelayProtocol
    allowLocal?: boolean
    inPool?: boolean
  }): PublicRelay {
    const name = String(input.name ?? '').trim().slice(0, 48)
    if (!name) throw Error('invalid_name')
    const allowLocal = Boolean(input.allowLocal)
    const protocol: RelayProtocol = input.protocol === 'anthropic' ? 'anthropic' : 'openai'
    const norm = normalizeRelayBaseUrl(input.baseUrl, allowLocal)
    const existing = input.id ? this.get(input.id) : undefined
    const rawId = existing?.id ?? (input.id && /^[\w.-]{1,40}$/.test(input.id) ? input.id : 'relay-' + randomUUID().slice(0, 8))
    const providerRaw = String(input.provider ?? name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')).slice(0, 40)
    const provider = /^[\w.-]{1,50}$/.test(providerRaw) ? providerRaw : rawId
    const incomingKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
    const originChanged = !!existing && new URL(existing.baseUrl).origin !== norm.origin
    if (originChanged && !incomingKey) throw Error('new_endpoint_key_required')
    const apiKey = incomingKey || existing?.apiKey || ''
    if (!apiKey || !/^[!-~]{4,1024}$/.test(apiKey)) throw Error('invalid_key')
    const explicitDefault = input.defaultModel !== undefined
    const defaultModel = typeof input.defaultModel === 'string' && input.defaultModel.trim()
      ? (label(input.defaultModel.trim()) ? input.defaultModel.trim() : (() => { throw Error('invalid_model') })())
      : (explicitDefault ? '' : (existing?.defaultModel ?? ''))
    const rawModels = Array.isArray(input.models)
      ? input.models.filter(m => label(m)).slice(0, 200)
      : (existing?.models ?? [])
    const models = sortModelsForDisplay(defaultModel ? [defaultModel, ...rawModels] : rawModels, defaultModel)
    const finalDefault = defaultModel || models[0] || ''
    let enabledModels: string[] | undefined = Array.isArray(input.enabledModels)
      ? sortModelsForDisplay(input.enabledModels.filter(m => label(m) && models.includes(m)).slice(0, 200), finalDefault)
      : existing?.enabledModels?.filter(m => models.includes(m))
    if (enabledModels && enabledModels.length && finalDefault && !enabledModels.includes(finalDefault)) {
      enabledModels = sortModelsForDisplay([finalDefault, ...enabledModels], finalDefault)
    }
    if (enabledModels && !enabledModels.length) enabledModels = undefined
    const prevList: SavedRelay[] = existing
      ? this.all().filter(r => r.id !== rawId)
      : this.all().filter(r => r.id !== rawId).map(r => ({ ...r, active: false }))
    if (prevList.length >= 24) throw Error('relay_limit')
    const next: SavedRelay = {
      id: rawId,
      name,
      provider,
      baseUrl: norm.baseUrl,
      chatUrl: norm.chatUrl,
      modelsUrl: norm.modelsUrl,
      apiKey,
      defaultModel: finalDefault,
      models,
      enabledModels,
      modelChecks: originChanged ? undefined : existing?.modelChecks,
      protocol,
      allowLocal,
      active: existing ? Boolean(existing.active) : true,
      inPool: input.inPool ?? existing?.inPool ?? true,
      lastLatencyMs: originChanged ? null : existing?.lastLatencyMs ?? null,
      lastPingOk: originChanged ? null : existing?.lastPingOk ?? null,
      lastError: originChanged ? undefined : existing?.lastError,
      updatedAt: Date.now(),
    }
    if (next.active) prevList.unshift(next)
    else prevList.push(next)
    this.persist(prevList)
    audit(this.store, 'relay', `${next.name} (${norm.origin})`)
    return this.publicList().find(r => r.id === rawId)!
  }

  setInPool(id: string, inPool: boolean): PublicRelay {
    const list = this.all()
    const target = list.find(r => r.id === id)
    if (!target) throw Error('relay_not_found')
    target.inPool = Boolean(inPool)
    target.updatedAt = Date.now()
    this.persist(list)
    audit(this.store, 'relay_pool', `${target.name}=${target.inPool ? 'on' : 'off'}`)
    return this.publicList().find(r => r.id === id)!
  }

  setActive(id: string): PublicRelay {
    const list = this.all()
    const idx = list.findIndex(r => r.id === id)
    if (idx < 0) throw Error('relay_not_found')
    const chosen = { ...list[idx], active: true, updatedAt: Date.now() }
    const rest = list.filter(r => r.id !== id).map(r => ({ ...r, active: false }))
    this.persist([chosen, ...rest])
    audit(this.store, 'relay_switch', chosen.name)
    return this.publicList()[0]!
  }

  recordPing(id: string, ok: boolean, latencyMs: number, models?: string[], error?: string) {
    const list = this.all()
    const target = list.find(r => r.id === id)
    if (!target) return
    target.lastPingOk = ok
    target.lastLatencyMs = Math.max(0, Math.round(latencyMs))
    target.lastError = ok ? undefined : (error || target.lastError)
    if (Array.isArray(models) && models.length) {
      const merged = sortModelsForDisplay([...models, ...(target.models ?? [])].filter(m => label(m)).slice(0, 200), target.defaultModel)
      target.models = merged
      if ((!target.defaultModel || !models.includes(target.defaultModel)) && models.length) {
        const sortedFetched = sortModelsForDisplay(models)
        if (!target.defaultModel) target.defaultModel = sortedFetched[0]
      }
      if (Array.isArray(target.enabledModels) && target.enabledModels.length) {
        target.enabledModels = sortModelsForDisplay(target.enabledModels, target.defaultModel)
      }
    }
    target.updatedAt = Date.now()
    this.persist(list)
  }

  setEnabledModels(id: string, enabledModels: string[], defaultModel?: string): PublicRelay {
    const list = this.all()
    const target = list.find(r => r.id === id)
    if (!target) throw Error('relay_not_found')
    const cleanEnabled = [...new Set(enabledModels.filter(m => label(m)).slice(0, 200))]
    if (!cleanEnabled.length) throw Error('at_least_one_model')
    const cleanAll = sortModelsForDisplay([...(target.models ?? []), ...cleanEnabled], defaultModel ?? target.defaultModel)
    target.models = cleanAll
    if (defaultModel !== undefined) {
      const dm = defaultModel.trim()
      if (dm && !label(dm)) throw Error('invalid_model')
      target.defaultModel = dm || cleanEnabled[0] || cleanAll[0] || ''
      if (dm && !cleanAll.includes(dm)) target.models = sortModelsForDisplay([dm, ...cleanAll], dm)
      if (dm && !cleanEnabled.includes(dm)) cleanEnabled.unshift(dm)
    } else if (target.defaultModel && !cleanEnabled.includes(target.defaultModel)) {
      target.defaultModel = cleanEnabled[0]
    }
    target.enabledModels = sortModelsForDisplay(cleanEnabled, target.defaultModel)
    target.updatedAt = Date.now()
    this.persist(list)
    audit(this.store, 'relay_models', `${target.name}:enabled=${target.enabledModels.length}`)
    return this.publicList().find(r => r.id === id)!
  }

  addCustomModel(id: string, model: string, makeDefault = false): PublicRelay {
    const clean = model.trim()
    if (!label(clean)) throw Error('invalid_model')
    const list = this.all()
    const target = list.find(r => r.id === id)
    if (!target) throw Error('relay_not_found')
    const all = [...new Set([clean, ...(target.models ?? [])])].slice(0, 200)
    const enabled = Array.isArray(target.enabledModels) && target.enabledModels.length
      ? [...new Set([clean, ...target.enabledModels])].slice(0, 200)
      : undefined
    if (makeDefault || !target.defaultModel) target.defaultModel = clean
    target.models = sortModelsForDisplay(all, target.defaultModel)
    if (enabled) target.enabledModels = sortModelsForDisplay(enabled, target.defaultModel)
    target.updatedAt = Date.now()
    this.persist(list)
    audit(this.store, 'relay_add_model', `${target.name}/${clean}`)
    return this.publicList().find(r => r.id === id)!
  }

  recordModelCheck(id: string, model: string, check: ModelCheckResult) {
    const list = this.all()
    const target = list.find(r => r.id === id)
    if (!target) return
    const map = target.modelChecks && typeof target.modelChecks === 'object' ? { ...target.modelChecks } : {}
    map[model] = check
    const keys = Object.keys(map)
    if (keys.length > 60) {
      keys.sort((a, b) => (map[b]?.at ?? 0) - (map[a]?.at ?? 0)).slice(60).forEach(k => delete map[k])
    }
    target.modelChecks = map
    if (check.ok) {
      target.lastPingOk = true
      target.lastLatencyMs = check.latencyMs
      target.lastError = undefined
    } else if (check.error) {
      target.lastError = `${model}: ${check.error}`
    }
    target.updatedAt = Date.now()
    this.persist(list)
  }

  updateModels(id: string, models: string[]): PublicRelay {
    const list = this.all()
    const target = list.find(r => r.id === id)
    if (!target) throw Error('relay_not_found')
    const clean = sortModelsForDisplay(models.filter(m => label(m)).slice(0, 200), target.defaultModel)
    target.models = clean
    if (target.defaultModel && clean.length && !clean.includes(target.defaultModel)) target.defaultModel = clean[0]
    else if (!target.defaultModel && clean.length) target.defaultModel = clean[0]
    if (Array.isArray(target.enabledModels)) {
      const kept = target.enabledModels.filter(m => clean.includes(m))
      target.enabledModels = kept.length ? sortModelsForDisplay(kept, target.defaultModel) : undefined
    }
    target.updatedAt = Date.now()
    this.persist(list)
    return this.publicList().find(r => r.id === id)!
  }

  remove(id: string): boolean {
    const list = this.all()
    const target = list.find(r => r.id === id)
    if (!target) return false
    const rest = list.filter(r => r.id !== id)
    // Promote new primary if the active relay was deleted so gateway catalog never drops it
    if (rest.length && !rest.some(r => r.active)) {
      rest[0] = { ...rest[0], active: true }
    }
    this.persist(rest)
    const overrides = this.getOverrides()
    let ovDirty = false
    for (const sc of ALL_SCENARIOS) {
      if (overrides[sc]?.routeId === 'saved.' + id) { delete overrides[sc]; ovDirty = true }
    }
    if (ovDirty) this.store.setting(OVERRIDES_KEY, overrides)
    audit(this.store, 'relay_delete', target.name)
    return true
  }

  getRoutingProfile(): RoutingProfile {
    return normalizeRoutingProfile(this.store.setting<string>(PROFILE_KEY))
  }

  setRoutingProfile(profile: RoutingProfile): RoutingProfile {
    const next = normalizeRoutingProfile(profile)
    this.store.setting(PROFILE_KEY, next)
    audit(this.store, 'routing_profile', next)
    return next
  }

  getOverrides(): ScenarioOverrides {
    const raw = this.store.setting<Record<string, any>>(OVERRIDES_KEY)
    if (!raw || typeof raw !== 'object') return {}
    const out: ScenarioOverrides = {}
    for (const sc of ALL_SCENARIOS) {
      const item = raw[sc]
      if (item && typeof item.routeId === 'string' && typeof item.model === 'string' && label(item.model)) {
        out[sc] = { routeId: item.routeId, model: item.model }
      }
    }
    return out
  }

  setOverride(scenario: ScenarioId, target: { routeId: string; model: string } | null): ScenarioOverrides {
    if (!ALL_SCENARIOS.includes(scenario)) throw Error('invalid_scenario')
    const cur = this.getOverrides()
    if (!target || !target.routeId || !target.model) {
      delete cur[scenario]
    } else {
      if (!label(target.model)) throw Error('invalid_model')
      cur[scenario] = { routeId: target.routeId, model: target.model }
    }
    this.store.setting(OVERRIDES_KEY, cur)
    audit(this.store, 'scenario_route', `${scenario}=${cur[scenario]?.model ?? 'auto'}`)
    return cur
  }
}

// Upstream text may echo authorization headers. The status is sufficient for a local diagnostic.
function upstreamHttpError(status: number) { return 'http_' + status }

export async function pingRelay(
  relay: SavedRelay,
  signal?: AbortSignal,
): Promise<{ ok: boolean; status: number; latencyMs: number; models: string[]; error?: string }> {
  const start = Date.now()
  try {
    const headers: Record<string, string> = relay.protocol === 'anthropic'
      ? { 'x-api-key': relay.apiKey, 'anthropic-version': '2023-06-01', Accept: 'application/json' }
      : { Authorization: 'Bearer ' + relay.apiKey, Accept: 'application/json' }
    const res = await fetch(relay.modelsUrl, {
      method: 'GET',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(12000)]) : AbortSignal.timeout(12000),
      headers,
    })
    const latencyMs = Date.now() - start
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return { ok: false, status: res.status, latencyMs, models: [], error: upstreamHttpError(res.status) }
    }
    const data = await responseJson(res)
    const rawList: unknown[] = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : []
    if (!Array.isArray(data?.data) && !Array.isArray(data?.models)) return { ok: false, status: res.status, latencyMs, models: [], error: 'invalid_response' }
    const ids = sortModelsForDisplay(rawList.map((item: any) => typeof item === 'string' ? item : item?.id).filter((id): id is string => label(id) && (!relay.apiKey || !id.includes(relay.apiKey))))
    return { ok: true, status: res.status, latencyMs, models: ids.slice(0, 200) }
  } catch (e) {
    return { ok: false, status: 0, latencyMs: Date.now() - start, models: [], error: e instanceof Error ? e.message : 'unreachable' }
  }
}

export async function probeRelayEndpoint(
  input: { baseUrl: string; apiKey: string; protocol?: RelayProtocol; allowLocal?: boolean },
  signal?: AbortSignal,
): Promise<{ ok: boolean; status: number; latencyMs: number; models: string[]; baseUrl: string; error?: string }> {
  const norm = normalizeRelayBaseUrl(input.baseUrl, Boolean(input.allowLocal))
  const fakeRelay: SavedRelay = {
    id: 'probe', name: 'probe', provider: 'probe',
    baseUrl: norm.baseUrl, chatUrl: norm.chatUrl, modelsUrl: norm.modelsUrl,
    apiKey: input.apiKey.trim(), defaultModel: '', models: [],
    protocol: input.protocol === 'anthropic' ? 'anthropic' : 'openai',
    allowLocal: Boolean(input.allowLocal), updatedAt: Date.now(),
  }
  const ping = await pingRelay(fakeRelay, signal)
  return { ...ping, baseUrl: norm.baseUrl }
}

function probeResult(model: unknown, text: string, key: string, status: number, latencyMs: number): ModelCheckResult {
  const base = { status, latencyMs, at: Date.now() }
  if (!text) return { ...base, ok: false, error: 'invalid_response' }
  const returnedModel = label(model) && !model.includes(key) ? model : undefined
  return { ...base, ok: true, returnedModel, reply: text.replaceAll(key, '[redacted]').slice(0, 80) }
}

// Explicit user-triggered minimal 1-turn model connectivity test (OpenAI or Anthropic protocol).
export async function testRelayModel(
  relay: SavedRelay,
  model: string,
  signal?: AbortSignal,
): Promise<ModelCheckResult> {
  const start = Date.now()
  const cleanModel = model.trim()
  if (!label(cleanModel)) return { ok: false, status: 400, latencyMs: 0, error: 'invalid_model', at: Date.now() }
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(25000)]) : AbortSignal.timeout(25000)
  try {
    if (relay.protocol === 'anthropic') {
      const res = await fetch(relay.baseUrl + '/messages', {
        method: 'POST',
        redirect: 'error',
        signal: sig,
        headers: {
          'x-api-key': relay.apiKey,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: cleanModel,
          max_tokens: 16,
          messages: [{ role: 'user', content: 'Reply OK' }],
        }),
      })
      const latencyMs = Date.now() - start
      if (!res.ok) {
        await res.body?.cancel().catch(() => {})
        return { ok: false, status: res.status, latencyMs, error: cleanModel.replaceAll(relay.apiKey, '[redacted]') + ': ' + upstreamHttpError(res.status), at: Date.now() }
      }
      let parsed: any
      try { parsed = await responseJson(res) } catch { return { ok: false, status: res.status, latencyMs, error: 'invalid_response', at: Date.now() } }
      const reply = Array.isArray(parsed?.content)
        ? parsed.content.filter((b: any) => b?.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('').trim()
        : ''
      return probeResult(parsed?.model, reply, relay.apiKey, res.status, latencyMs)
    }
    const res = await fetch(relay.chatUrl, {
      method: 'POST',
      redirect: 'error',
      signal: sig,
      headers: {
        Authorization: 'Bearer ' + relay.apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: cleanModel,
        max_tokens: 16,
        messages: [{ role: 'user', content: 'Reply OK' }],
      }),
    })
    const latencyMs = Date.now() - start
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      return { ok: false, status: res.status, latencyMs, error: cleanModel.replaceAll(relay.apiKey, '[redacted]') + ': ' + upstreamHttpError(res.status), at: Date.now() }
    }
    let parsed: any
    try { parsed = await responseJson(res) } catch { return { ok: false, status: res.status, latencyMs, error: 'invalid_response', at: Date.now() } }
    if (parsed?.base_resp?.status_code && parsed.base_resp.status_code !== 0) {
      return { ok: false, status: res.status, latencyMs, error: 'upstream_api_error', at: Date.now() }
    }
    const msg = parsed?.choices?.[0]?.message
    const content = msg?.content ?? msg?.reasoning_content
    const reply = typeof content === 'string' ? content.trim() : ''
    return probeResult(parsed?.model, reply, relay.apiKey, res.status, latencyMs)
  } catch (e) {
    return { ok: false, status: 0, latencyMs: Date.now() - start, error: e instanceof Error ? e.message : 'unreachable', at: Date.now() }
  }
}

// Fast loopback-only scanner for popular MIT/Apache-2.0 open-source local gateways.
export async function detectLocalGateways(signal?: AbortSignal): Promise<LocalGatewayHit[]> {
  const candidates: Array<{ id: string; name: string; baseUrl: string; probeUrl: string; defaultKey: string; protocol: RelayProtocol }> = [
    { id: 'new-api', name: 'New API / One API', baseUrl: 'http://127.0.0.1:3000/v1', probeUrl: 'http://127.0.0.1:3000/v1/models', defaultKey: '', protocol: 'openai' },
    { id: 'ollama', name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', probeUrl: 'http://127.0.0.1:11434/v1/models', defaultKey: 'ollama', protocol: 'openai' },
    { id: 'lm-studio', name: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1', probeUrl: 'http://127.0.0.1:1234/v1/models', defaultKey: 'lm-studio', protocol: 'openai' },
    { id: 'ccr', name: 'Claude Code Router', baseUrl: 'http://127.0.0.1:3456/v1', probeUrl: 'http://127.0.0.1:3456/v1/models', defaultKey: '', protocol: 'openai' },
  ]
  const found: LocalGatewayHit[] = []
  await Promise.all(candidates.map(async c => {
    const start = Date.now()
    try {
      const res = await fetch(c.probeUrl, {
        method: 'GET',
        redirect: 'error',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(650)]) : AbortSignal.timeout(650),
        headers: c.defaultKey ? { Authorization: 'Bearer ' + c.defaultKey } : {},
      })
      if (res.status > 0 && res.status < 500) {
        let models: string[] = []
        if (res.ok) {
          const data: any = await res.json().catch(() => null)
          const arr: unknown[] = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : []
          models = sortModelsForDisplay(arr.map((x: any) => typeof x === 'string' ? x : x?.id).filter((id): id is string => label(id))).slice(0, 40)
        }
        found.push({ id: c.id, name: c.name, baseUrl: c.baseUrl, protocol: c.protocol, defaultKey: c.defaultKey, models, latencyMs: Date.now() - start })
      }
    } catch {}
  }))
  return found.sort((a, b) => a.latencyMs - b.latencyMs)
}

export async function fetchRelayModels(
  relay: SavedRelay,
  signal?: AbortSignal,
): Promise<{ models: string[]; error?: string }> {
  try {
    const headers: Record<string, string> = relay.protocol === 'anthropic'
      ? { 'x-api-key': relay.apiKey, 'anthropic-version': '2023-06-01', Accept: 'application/json' }
      : { Authorization: 'Bearer ' + relay.apiKey, Accept: 'application/json' }
    const res = await fetch(relay.modelsUrl, {
      method: 'GET',
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
      headers,
    })
    const data = await responseJson(res)
    const rawList: unknown[] = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : []
    if (!Array.isArray(data?.data) && !Array.isArray(data?.models)) return { models: [], error: 'invalid_response' }
    const ids = sortModelsForDisplay(rawList.map((item: any) => typeof item === 'string' ? item : item?.id).filter((id): id is string => label(id) && (!relay.apiKey || !id.includes(relay.apiKey))))
    return { models: ids.slice(0, 200) }
  } catch (e) {
    return { models: [], error: e instanceof Error ? e.message : 'fetch_models_failed' }
  }
}

// Classify a model ID by well-known public family capabilities across 6 routing tiers (zero paid API calls).
export function classifyModel(modelId: string): { tags: ScenarioId[]; scores: Record<ScenarioId, number>; note: string } {
  const m = modelId.toLowerCase()
  const scores: Record<ScenarioId, number> = { background: 35, fast: 30, coding: 30, reasoning: 25, long: 30, vision: 0 }
  const tags: ScenarioId[] = []
  const notes: string[] = []

  // Deep reasoning / architecture leaders
  if (/(?:o3\b|o1\b|o4[-_.]?mini|deepseek[-_.]?(?:r1|reasoner|v4[-_.]?pro)|claude[-_.]?(?:opus|3[._-]?7|4)|gpt[-_.]?5|gemini[-_.]?(?:2\.5|3)[-_.]?pro|minimax[-_.]?m4\b|qwq|glm[-_.]?4\.5)/i.test(m)) {
    scores.reasoning = /opus|o3\b|r1|reasoner|gpt[-_.]?5|v4[-_.]?pro/i.test(m) ? 98 : 88
    tags.push('reasoning')
  }
  // Coding leaders
  if (/(?:claude[-_.]?(?:3[._-]?7|4|sonnet|opus)|gpt[-_.]?(?:4\.1|5)|o3|o4[-_.]?mini|o1|deepseek[-_.]?(?:r1|reasoner|v3|v4|coder|chat)|qwen\d*[-_.]?coder|codestral|gemini[-_.]?(?:2\.5|3)[-_.]?pro|minimax[-_.]?m[34]|kimi[-_.]?k2|glm[-_.]?4\.5)/i.test(m)) {
    scores.coding = /sonnet|opus|gpt[-_.]?5|qwen.*coder|deepseek[-_.]?v[34]|minimax[-_.]?m4/i.test(m) ? 95 : 85
    tags.push('coding')
    notes.push('复杂编程与深度推理')
  }
  // Fast / low-cost & background tasks (avoid matching "mini" inside "gemini")
  if (/(?:(?:^|[-_./])(?:flash|mini|haiku|lite|nano|small|turbo|highspeed)(?:$|[-_./\d])|deepseek[-_.]?chat|deepseek[-_.]?flash|gpt[-_.]?4o[-_.]?mini|qwen[-_.]?turbo)/i.test(m)) {
    const ultraFast = /(?:^|[-_./])(?:flash|mini|haiku|lite|nano)(?:$|[-_./\d])/i.test(m)
    scores.fast = ultraFast ? 96 : 84
    scores.background = ultraFast ? 98 : 86
    tags.push('fast', 'background')
    notes.push('响应快、单价低，适合简单文本与后台辅助')
  }
  // Long context document & large-repo readers
  if (/(?:gemini|claude|kimi|moonshot|qwen[-_.]?long|glm[-_.]?4[-_.]?long|128k|200k|1m|deepseek[-_.]?v[34])/i.test(m)) {
    scores.long = /gemini|long|1m|200k|kimi/i.test(m) ? 92 : 78
    tags.push('long')
    notes.push('长上下文窗口，适合大仓库与长文档归纳')
  }
  // Vision & screenshot verification
  if (/(?:gpt[-_.]?4o|gpt[-_.]?4\.1|gpt[-_.]?5|claude[-_.]?(?:3|4)|gemini|[-_.]vl\b|vision|qwen.*vl|glm[-_.]?4v)/i.test(m)) {
    scores.vision = /gpt[-_.]?4o|gpt[-_.]?5|[-_.]vl\b|vision/i.test(m) ? 94 : /claude[-_.]?(?:3|4)|gemini/i.test(m) ? 88 : 75
    tags.push('vision')
    notes.push('支持视觉与 UI 截图理解')
  }

  if (!tags.length) {
    tags.push('coding')
    notes.push('通用文本与代码模型（可按本机实测微调）')
  }
  return { tags, scores, note: notes.slice(0, 2).join('；') }
}

export function analyzeModels(
  relays: PublicRelay[],
  rates: Record<string, { uncached: number; output: number; read?: number; write?: number }> = {},
  overrides: ScenarioOverrides = {},
): { items: ModelCapabilityItem[]; recommendations: ScenarioRecommendation[]; overrides: ScenarioOverrides } {
  const seen = new Set<string>()
  const items: ModelCapabilityItem[] = []
  const scored: { item: ModelCapabilityItem; scores: Record<ScenarioId, number> }[] = []

  const addCandidate = (routeId: string, provider: string, model: string) => {
    if (!model) return
    const key = `${provider}/${model}`
    if (seen.has(key)) return
    seen.add(key)
    const cls = classifyModel(model)
    const rate = rates[key]
    const item: ModelCapabilityItem = {
      routeId,
      provider,
      model,
      tags: cls.tags,
      note: cls.note,
      rateUsd: rate && Number.isFinite(rate.uncached) && Number.isFinite(rate.output)
        ? { uncached: rate.uncached, output: rate.output }
        : null,
    }
    items.push(item)
    scored.push({ item, scores: cls.scores })
  }

  for (const r of relays) {
    if (!r.active && r.inPool === false) continue
    const list = r.enabledModels?.length ? r.enabledModels : (r.models.length ? r.models : (r.defaultModel ? [r.defaultModel] : []))
    for (const m of list) addCandidate('saved.' + r.id, r.provider, m)
  }
  for (const fullKey of Object.keys(rates)) {
    const slash = fullKey.indexOf('/')
    if (slash > 0) addCandidate('rate', fullKey.slice(0, slash), fullKey.slice(slash + 1))
  }

  const pick = (scenario: ScenarioId, title: string, desc: string): ScenarioRecommendation => {
    const ranked = scored
      .filter(s => s.scores[scenario] > 0)
      .sort((a, b) => {
        if (b.scores[scenario] !== a.scores[scenario]) return b.scores[scenario] - a.scores[scenario]
        const pa = a.item.rateUsd ? a.item.rateUsd.uncached + a.item.rateUsd.output : Infinity
        const pb = b.item.rateUsd ? b.item.rateUsd.uncached + b.item.rateUsd.output : Infinity
        return pa - pb
      })
      .map(s => s.item)
    const ov = overrides[scenario]
    const manualItem = ov ? items.find(i => i.routeId === ov.routeId && i.model === ov.model) : undefined
    return {
      scenario,
      title,
      desc,
      recommended: manualItem ?? ranked[0] ?? null,
      manual: Boolean(manualItem),
      alternatives: ranked.filter(x => x !== manualItem).slice(0, 4),
    }
  }

  const recommendations: ScenarioRecommendation[] = ALL_SCENARIOS.map(sc =>
    pick(sc, TIER_META[sc].title, TIER_META[sc].desc),
  )
  return { items, recommendations, overrides }
}

export function modelRoutes(relayStore?: RelayStore) {
  const routes: Route[] = [
    { id: 'openai', provider: 'openai', url: 'https://api.openai.com/v1/chat/completions', baseUrl: 'https://api.openai.com/v1', model: '', source: 'builtin' },
    { id: 'deepseek', provider: 'deepseek', url: 'https://api.deepseek.com/chat/completions', baseUrl: 'https://api.deepseek.com', model: '', source: 'builtin' },
  ]
  let invalid = false
  if (relayStore) {
    for (const r of relayStore.all()) {
      routes.unshift({
        id: 'saved.' + r.id,
        name: r.name,
        provider: r.provider,
        url: r.protocol === 'anthropic' ? r.baseUrl + '/messages' : r.chatUrl,
        baseUrl: r.baseUrl,
        model: r.defaultModel,
        savedKey: r.apiKey,
        models: r.models,
        protocol: r.protocol === 'anthropic' ? 'anthropic' : 'openai',
        source: 'saved',
      })
    }
  }
  try {
    const extra = JSON.parse(process.env.DSH_FUEL_ROUTES || '{}')
    if (!extra || typeof extra !== 'object' || Array.isArray(extra)) throw Error('routes')
    if (Object.keys(extra).length > 32) invalid = true
    for (const [name, r] of Object.entries<any>(extra).slice(0, 32)) {
      if (!/^[\w.-]{1,40}$/.test(name) || !r || typeof r.provider !== 'string' || !/^[\w.-]{1,50}$/.test(r.provider) || !label(r.model) ||
        (r.keyEnv !== undefined && !/^DSH_FUEL_KEY_[A-Z0-9_]+$/.test(r.keyEnv))) { invalid = true; continue }
      if (typeof r.url !== 'string' || !URL.canParse(r.url)) { invalid = true; continue }
      const url = new URL(r.url)
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        !url.pathname.endsWith('/chat/completions')) { invalid = true; continue }
      routes.push({ id: 'custom.' + name, provider: r.provider, url: url.href, model: r.model, keyEnv: r.keyEnv, source: 'env' })
    }
  } catch { invalid = true }
  return { routes, invalid }
}

// Reduced port of okyssta/model-fingerprint tokenizer layer. MIT notice in docs.
const samples = ['a', 'We counted twelve oranges.', '山高水长，春风又绿江南岸。', 'function f(x){return x**2;}', '🍊🌊 42.001', 'a']

export function publicRoutes(relayStore?: RelayStore, rates?: Record<string, { uncached: number; output: number }>) {
  const { routes, invalid } = modelRoutes(relayStore)
  const relays = relayStore ? relayStore.publicList() : []
  const overrides = relayStore ? relayStore.getOverrides() : {}
  const analysis = analyzeModels(relays, rates, overrides)
  return {
    invalid,
    samples,
    relays,
    analysis,
    routes: routes.map(({ id, name, provider, url, model, keyEnv, savedKey, models, source }) => ({
      id,
      name: name ?? provider,
      provider,
      origin: new URL(url).origin,
      model,
      models: models ?? (model ? [model] : []),
      source: source ?? 'builtin',
      managed: Boolean(keyEnv || savedKey),
      ready: savedKey ? true : (!keyEnv || Boolean(process.env[keyEnv])),
    })),
  }
}

// Native Anthropic counts are disjoint. Absent optional buckets are not measured zeroes.
export function anthropicUsage(u: any) {
  return u ? account({ inputTokens: u.input_tokens, cacheReadTokens: u.cache_read_input_tokens,
    cacheWriteTokens: u.cache_creation_input_tokens, outputTokens: u.output_tokens }) : null
}

export function chatUsage(u: any) {
  if (!u || !Number.isSafeInteger(u.prompt_tokens) || u.prompt_tokens < 0) return null
  const cached = u.prompt_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens
  if (cached != null && (!Number.isSafeInteger(cached) || cached < 0 || cached > u.prompt_tokens)) return null
  if (u.prompt_cache_hit_tokens != null && u.prompt_cache_hit_tokens !== cached) return null
  if (u.prompt_cache_miss_tokens != null && u.prompt_cache_miss_tokens !== u.prompt_tokens - (cached ?? 0)) return null
  const written = u.prompt_cache_write_tokens
  if (written != null && (!Number.isSafeInteger(written) || written < 0 || written > u.prompt_tokens - (cached ?? 0))) return null
  return account({
    inputTokens: u.prompt_tokens - (cached ?? 0) - (written ?? 0),
    cacheWriteTokens: written,
    cacheReadTokens: cached,
    outputTokens: u.completion_tokens,
    totalTokens: u.total_tokens,
    reasoningTokens: u.completion_tokens_details?.reasoning_tokens,
  })
}

async function responseJson(res: Response) {
  if (!res.ok || !res.body) throw Error('upstream')
  const stream = res.body.getReader(), parts: Buffer[] = []
  let bytes = 0
  while (true) {
    const { done, value } = await stream.read()
    if (done) break
    bytes += value.length
    if (bytes > 1048576) { await stream.cancel(); throw Error('limit') }
    parts.push(Buffer.from(value))
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')) } catch { throw Error('invalid_response') }
}

export async function modelRequest(
  body: any,
  engine: FuelEngine,
  controls: Controls,
  signal: AbortSignal,
  authorized: () => boolean,
  relayStore?: RelayStore,
  dlp?: { policy: () => DlpPolicy; onHit?: (mode: string, rules: string[]) => void },
) {
  const route = modelRoutes(relayStore).routes.find(r => r.id === body?.id)
  if (!route || body.origin !== new URL(route.url).origin || !label(body.model)) throw Error('route')
  // For env routes with a fixed single model, keep exact match; for saved relays, allow any model ID
  if (route.source === 'env' && route.model && route.model !== body.model) throw Error('route')
  const key = route.savedKey ? route.savedKey : route.keyEnv ? process.env[route.keyEnv] : body.key
  if (typeof key !== 'string' || !/^[!-~]{4,1024}$/.test(key)) throw Error('key')
  const probe = body.op === 'sample'
  const cap = controls.economy?.plan.output || 8192
  const limit = body.maxTokens ?? 1024
  if (!Number.isInteger(limit) || limit < 1 || limit > 8192) throw Error('max_tokens')
  if (!probe && (body.op !== 'chat' || typeof body.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 16000)) throw Error('prompt')
  let outgoingPrompt = probe ? '' : String(body.prompt)
  if (!probe && dlp) {
    const pol = dlp.policy()
    const check = inspectDlp(outgoingPrompt, pol)
    if (check.matched) {
      dlp.onHit?.(pol.mode, check.rules)
      if (pol.mode === 'block') return { provider: route.provider, model: body.model, rows: [], error: 'dlp_blocked' }
      if (pol.mode === 'redact') outgoingPrompt = check.redacted
    }
  }
  const prompts = probe ? samples : [outgoingPrompt]
  if (body.confirmCalls !== prompts.length) throw Error('confirmation')
  const model: string = body.model, provider = route.provider, sessionId = 'panel:' + randomUUID()
  const rows = []
  let error = ''
  try {
    for (const prompt of prompts) {
      if (signal.aborted || !authorized()) { error = 'cancelled'; break }
      const blocked = controls.blocked(sessionId, { provider, model })
      if (blocked) { controls.note('blocked', blocked); error = 'budget_stop'; break }
      const rate = engine.settings.pricing.routes[provider + '/' + model]
      const finish = engine.begin({ provider, model, sessionId, purpose: probe ? 'model-check' : 'external-chat', messages: [] })
      let data
      try {
        if (route.protocol === 'anthropic') {
          data = await responseJson(await fetch(route.url, {
            method: 'POST', redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
            headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], max_tokens: probe ? 1 : Math.min(cap, limit) }),
          }))
        } else {
          data = await responseJson(await fetch(route.url, {
            method: 'POST', redirect: 'error',
            signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]),
            headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, messages: [{ role: 'user', content: prompt }], stream: false, max_tokens: probe ? 1 : Math.min(cap, limit) }),
          }))
        }
      } catch {
        finish(null, signal.aborted ? 'aborted' : 'error')
        error = signal.aborted ? 'cancelled' : 'upstream_error'
        break
      }
      if (route.protocol === 'anthropic') {
        const usage = anthropicUsage(data?.usage)
        const text = Array.isArray(data?.content) ? data.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('') : undefined
        const valid = Array.isArray(data?.content) && (probe || typeof text === 'string')
        finish(usage, !valid ? 'error' : data?.stop_reason === 'max_tokens' ? 'max-tokens' : 'stop')
        rows.push({
          usage, usd: usage ? estimateCostDetail(usage, rate).usd : null,
          returned: label(data?.model) && !data.model.includes(key) ? data.model : null,
          answer: !probe && typeof text === 'string' ? text.replaceAll(key, '[redacted]').slice(0, 32000) : undefined,
        })
        if (!valid || !usage) { error = valid ? 'usage_unknown' : 'invalid_response'; break }
        continue
      }
      const usage = chatUsage(data?.usage), choice = data?.choices?.[0], text = choice?.message?.content
      const valid = !!choice?.message && typeof choice.message === 'object' && (probe || typeof text === 'string')
      finish(usage, !valid ? 'error' : choice.finish_reason === 'length' ? 'max-tokens' : 'stop')
      rows.push({
        usage, usd: usage ? estimateCostDetail(usage, rate).usd : null,
        returned: label(data?.model) && !data.model.includes(key) ? data.model : null,
        answer: !probe && typeof text === 'string' ? text.replaceAll(key, '[redacted]').slice(0, 32000) : undefined,
      })
      if (!valid || !usage) { error = valid ? 'usage_unknown' : 'invalid_response'; break }
    }
  } finally { engine.disposeSession(sessionId) }
  return { provider, model, rows, error }
}
