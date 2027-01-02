import { PublicPricing } from './public-pricing.js'
import { readRisk } from './net-benefit.js'
import type { UsageStatus } from './stream.js'
import { readLedger } from './ledger.js'
import { ReadTurn } from './reads.js'
import type { Execution, Outcome, Decision } from './reads.js'
import { replay } from './replay.js'
import { randomBytes, randomUUID } from 'node:crypto'
import { Buffer } from 'node:buffer'
import { estimateCostDetail, totals, usageFieldStates } from './accounting.js'
import type { CallCharges, CostStatus, FieldCapabilities, Rate, ResolvedFieldStates, Usage } from './accounting.js'
import { compare, digest, fingerprint, simulate } from './cache.js'
import type { Prefix } from './cache.js'
import { forecast, quantile } from './forecast.js'
import type { Sample } from './forecast.js'
import { FuelStore } from './store.js'
import type { RecordRow } from './store.js'
import {
  IncrementalMismatchError,
  IncrementalRollup,
  resolveIncrementalMode,
  verifyActivityEquivalence,
  verifyTotalsEquivalence,
} from './incremental.js'
import type { IncrementalDiagnostics, IncrementalMode } from './incremental.js'

import { inspectTurn } from './insights.js'
import type { ActivityFilter } from './activity.js'
import { activitySummary, localStart } from './activity.js'
import type { ActivityPeriod } from './activity.js'
export type { ActivityPeriod } from './activity.js'
export type { IncrementalDiagnostics, IncrementalMode } from './incremental.js'
export { IncrementalMismatchError } from './incremental.js'
export interface FuelEngineOptions {
  incremental?: IncrementalMode
  strictVerify?: boolean
}
type Scope = 'task' | 'session' | 'day' | 'month'
type Mode = 'observe' | 'suggest' | 'balanced'
type Route = { provider: string; model: string; reasoning?: string }
type Settings = {
  mode: Mode; retentionDays: number
  budgets: Partial<Record<Scope, { tokens?: number; usd?: number }>>
  pricing: { version: string; routes: Record<string, Rate> }
}
// Ephemeral direct endpoint metadata. Only the keyed, scoped digest reaches storage.
export type GatewayAttemptTrace = {
  relayId:string; endpoint:string; protocol:'openai'|'anthropic';
  response?: { status:number; requestId:string|null }
}
type UpstreamResponseEvidence = {
  source:'direct_gateway_response'; protocol:GatewayAttemptTrace['protocol']; scopeDigest:string;
  status:number|null; requestIdDigest:string|null
}
type Call = Route & {
  upstreamResponse?: UpstreamResponseEvidence
  usageStatus?: UsageStatus
  usageSource?: 'adapter'
  usageFrames?: number
  readProof?: string
  replay?: ReturnType<typeof replay>['summary']
  charges?: CallCharges | null
  usage: Usage | null; usd: number | null; knownUsd?: number | null
  costStatus?: CostStatus; missingCostFields?: ('read' | 'write')[]; fieldStates?: ResolvedFieldStates | null
  priceVersion: string | null
  priceReference?: Rate['reference']
  previousHit: number | null; previousPrompt: number | null; readDifferenceUsd: number | null
  cacheUsd: number | null; durationMs: number; start: number; reason: string
  contextWindow: number | null; step: number; purpose: string | null
  prefix: Prefix | null; changes: string[]; commonMessages: number | null; stable: boolean | null
  hitDrop: boolean; contextGrowth: number | null; idleMs: number | null
}
type Result = Sample & Route & { category: string; errors: Record<string, number>; durationMs: number }
type SessionState = { recovered?:boolean; lastReread?:boolean; reads?: ReadTurn; turn: number; step: number; contextWindow?: number; category: string }
type SessionEvent = { type: string; seq: number; time: number; data: Record<string, unknown> }

// Compare fractions before rounding. A 700/1000 to 550/1000 change is exactly 15 pp.
export function cacheDrop(previous: Usage | null | undefined, next: Usage | null) {
  if (previous?.read == null || next?.read == null || !previous.prompt || !next.prompt) return false
  const a = BigInt(previous.prompt), b = BigInt(next.prompt)
  return (BigInt(previous.read)*b - BigInt(next.read)*a)*20n >= 3n*a*b
}

const day = 86_400_000
const defaults: Settings = {
  mode: 'observe', retentionDays: 30, budgets: {}, pricing: { version: 'unconfigured', routes: {} },
}
const scopes = ['task', 'session', 'day', 'month'] as const

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function finite(value: unknown, max = 1e12): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max ? value : undefined
}

function label(value: unknown): string {
  // Adapter metadata may include a local model path or endpoint URL.
  if(typeof value!=='string'||!/^[a-zA-Z0-9_.:/@-]{1,160}$/.test(value)||
    /^(?:\/|[a-zA-Z]:\/)|:\/\/|(?:^|\/)\.{1,2}\//.test(value))return 'unknown'
  return value
}
const finishKinds=new Set(['stop','tool-calls','max-tokens','aborted','error'])

function values<T>(rows: RecordRow[]): T[] { return rows.map(row => row.data as T) }

function sameRoute(a: Route, b: Route): boolean {
  return a.provider === b.provider && a.model === b.model && a.reasoning === b.reasoning
}

export function validateSettings(value: unknown): Settings {
  const input = object(value)
  if (input.mode !== 'observe' && input.mode !== 'suggest' && input.mode !== 'balanced') throw new Error('mode')
  const retentionDays = finite(input.retentionDays, 365)
  if (!retentionDays || !Number.isInteger(retentionDays)) throw new Error('retentionDays')
  const budgets: Settings['budgets'] = {}
  for (const scope of scopes) {
    const budget = object(object(input.budgets)[scope])
    const tokens = finite(budget.tokens)
    const usd = finite(budget.usd)
    if (budget.tokens !== undefined && (tokens === undefined || !Number.isInteger(tokens))) throw new Error('budget tokens')
    if (budget.usd !== undefined && usd === undefined) throw new Error('budget USD')
    if (tokens !== undefined || usd !== undefined) budgets[scope] = { tokens, usd }
  }
  const price = object(input.pricing)
  if (typeof price.version !== 'string' || !/^[a-zA-Z0-9_.-]{1,80}$/.test(price.version)) throw new Error('pricing version')
  const routes: Record<string, Rate> = Object.create(null)
  const entries = Object.entries(object(price.routes))
  if (entries.length > 200) throw new Error('pricing route count')
  for (const [key, value] of entries) {
    if (label(key) === 'unknown' || !key.includes('/')) throw new Error('pricing route')
    const inputRate = object(value)
    const rate = ['uncached', 'output', 'read', 'write'].map(field => finite(inputRate[field], 1e6))
    if (rate.some(entry => entry === undefined)) throw new Error('pricing rate')
    const [uncached, output, read, write] = rate as number[]
    let capabilities: Rate['capabilities']
    if (inputRate.capabilities !== undefined) {
      if (!inputRate.capabilities || typeof inputRate.capabilities !== 'object' || Array.isArray(inputRate.capabilities)) {
        throw new Error('pricing capabilities')
      }
      const rawCaps = inputRate.capabilities as Record<string, unknown>
      for (const k of Object.keys(rawCaps)) {
        if (k !== 'cacheRead' && k !== 'cacheWrite') throw new Error('pricing capabilities')
      }
      const parsed: NonNullable<Rate['capabilities']> = {}
      if (rawCaps.cacheRead !== undefined) {
        if (typeof rawCaps.cacheRead !== 'boolean') throw new Error('pricing capabilities')
        parsed.cacheRead = rawCaps.cacheRead
      }
      if (rawCaps.cacheWrite !== undefined) {
        if (typeof rawCaps.cacheWrite !== 'boolean') throw new Error('pricing capabilities')
        parsed.cacheWrite = rawCaps.cacheWrite
      }
      if (Object.keys(parsed).length) capabilities = parsed
    }
    let reference: Rate['reference']
    if (inputRate.reference !== undefined) {
      const ref = object(inputRate.reference)
      if (typeof ref.source !== 'string' || !URL.canParse(ref.source) || new URL(ref.source).protocol !== 'https:' ||
        new URL(ref.source).username || new URL(ref.source).password || new URL(ref.source).search || new URL(ref.source).hash ||
        ref.source.length > 240 || typeof ref.verifiedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(ref.verifiedAt) ||
        (!Number.isFinite(Date.parse(ref.verifiedAt)) || new Date(ref.verifiedAt).toISOString().slice(0,10) !== ref.verifiedAt) || typeof ref.applicability !== 'string' ||
        !/^[a-zA-Z0-9_.-]{1,80}$/.test(ref.applicability)) throw Error('pricing reference')
      reference = { source: ref.source, verifiedAt: ref.verifiedAt, applicability: ref.applicability }
    }
    routes[key] = capabilities ? { uncached, output, read, write, capabilities } : { uncached, output, read, write }
    if (reference) routes[key].reference = reference
  }
  return { mode: input.mode, retentionDays, budgets, pricing: { version: price.version, routes } }
}

export type SettingsConflictReason = 'revision_mismatch' | 'retention_shorten_requires_revision'

export class SettingsConflict extends Error {
  constructor(readonly reason: SettingsConflictReason = 'revision_mismatch', readonly currentRevision = 0) {
    super(reason)
  }
}

export class FuelEngine {
  readonly publicPricing: PublicPricing
  private readonly key: Buffer
  private readonly sessions = new Map<string, SessionState>()
  private readonly forecasts = new Map<string, Map<number, number>>()
  private readonly active = new Map<string, { route: Route; started: number }>()
  private readonly incrementalMode: IncrementalMode
  private readonly strictVerify: boolean
  private readonly rollup?: IncrementalRollup
  private lastPrune = 0
  private liveRevision = 0
  private settingsCache?: { rev: string; value: Settings }
  private pollState?:{key:string;tag:string;from:number;until:number}
  // One opaque, owner-only revalidation marker. No response body is cached.
  poll(tag:string|undefined,...args:Parameters<FuelEngine['snapshot']>){
    const now=Date.now(), local=new Date(now)
    const version=this.store.revision()
    const key=JSON.stringify([args,version,this.liveRevision,localStart(now,'day'),local.getHours(),local.getTimezoneOffset(),Intl.DateTimeFormat().resolvedOptions().timeZone])
    const last=this.pollState
    if(last && tag===last.tag && key===last.key && now>=last.from && now<last.until)return {tag,body:null}
    const next=this.store.nextBoundary(now,this.settings.retentionDays*day)
    const body=this.snapshot(...args)
    const fresh=randomUUID()
    // If another connection wrote during the query, require a fresh snapshot.
    this.pollState=this.store.revision()===version ? {key,tag:fresh,from:now,until:Math.min(now+30000,next,
      body.activity?.dailyUntil??Infinity)}:undefined
    return {tag:fresh,body}
  }
  constructor(readonly store: FuelStore, readonly fixture = false, options: FuelEngineOptions = {}) {
    this.publicPricing = new PublicPricing(fetch,store)
    this.key = Buffer.from(store.initialize('salt', randomBytes(32).toString('hex')), 'hex')
    this.incrementalMode = resolveIncrementalMode(options.incremental)
    this.strictVerify = options.strictVerify === true
    if (this.incrementalMode !== 'off') {
      this.rollup = new IncrementalRollup(store.dbHandle, this.incrementalMode)
    }
    this.prune()
  }
  get incrementalDiagnostics(): IncrementalDiagnostics {
    return this.rollup ? { ...this.rollup.diagnostics } : {
      mode: 'off', syncs: 0, rebuilds: 0, caughtUpRows: 0,
      candidateHits: 0, fallbacks: 0, mismatches: 0, lastFallbackReason: null, lastMismatch: null,
    }
  }
  get settings() {
    const rev = this.store.revision()
    if (this.settingsCache && this.settingsCache.rev === rev) return this.settingsCache.value
    const saved = this.store.setting('config')
    const value = saved === undefined ? defaults : validateSettings(saved)
    this.settingsCache = { rev, value }
    return value
  }
  get settingsRevision() {
    return this.store.setting<number>('settings_revision') ?? 0
  }
  configure(input: unknown, expectedRevision?:number, options?:{rejectUnversionedShorten?:boolean}) {
    const settings = validateSettings(input)
    const now = Date.now()
    this.store.writeTransaction(()=>{
      const current=this.settingsRevision
      const previous=this.settings
      if(expectedRevision!==undefined && current!==expectedRevision)throw new SettingsConflict('revision_mismatch',current)
      if(expectedRevision===undefined && options?.rejectUnversionedShorten && settings.retentionDays<previous.retentionDays){
        throw new SettingsConflict('retention_shorten_requires_revision',current)
      }
      this.store.setting('settings_revision',current+1)
      this.store.setting('config',settings)
      this.store.prune(now-settings.retentionDays*day)
    })
    if(settings.mode !== 'balanced') for(const s of this.sessions.values()) s.reads=undefined
    this.lastPrune = now
    return settings
  }
  private prune() {
    const now = Date.now()
    if (now - this.lastPrune < 600_000) return
    this.store.writeTransaction(()=>this.store.prune(now - this.settings.retentionDays * day))
    this.lastPrune = now
  }
  sessionId(raw: string) { return digest(this.key, raw) }
  private state(session: string) {
    let state = this.sessions.get(session)
    if (!state) {
      state = { turn: 0, step: 0, category: 'short' }
      this.sessions.set(session, state)
    }
    return state
  }
  async postVerified(exec: Execution, result: Outcome, decision: Decision) {
    const raw=exec.agent?.session.id
    if(!raw || this.settings.mode!=='balanced')return decision
    const session=this.sessionId(raw), turn=this.sessions.get(session)?.reads
    if(!turn)return decision
    return turn.postVerified(exec,result,decision,()=>this.sessions.get(session)?.reads===turn && this.settings.mode==='balanced')
  }
  postRead(exec: Execution, result: Outcome, decision: Decision) {
    const raw=exec.agent?.session.id
    const turn=raw && this.sessions.get(this.sessionId(raw))?.reads
    if (!turn || this.settings.mode!=='balanced') return decision
    return turn.post(exec,result,decision)
  }
  disposeSession(raw: string) {
    this.liveRevision++
    const session = this.sessionId(raw)
    this.sessions.delete(session)
    this.forecasts.delete(session)
    this.active.delete(session)
  }
  classify(raw: string, messages: readonly { content?: unknown }[]) {
    this.liveRevision++
    const state = this.state(this.sessionId(raw))
    if (state.step) return
    const size = Buffer.byteLength(JSON.stringify(messages.map(message => message.content)))
    state.category = size < 600 ? 'short' : size < 3000 ? 'medium' : 'long'
  }
  event(raw: string, event: SessionEvent) {
    this.liveRevision++
    const { data, type, seq, time } = event
    const session = this.sessionId(raw)
    const state = this.state(session)
    const turn = finite(data.turn) ?? state.turn
    const put = (kind: string, details: unknown) => this.store.put({
      id: session + ':' + seq, session, turn, at: time, kind, data: details,
    })
    const rereadOf = type==='tool/result' ? state.reads?.reread(data) : undefined
    if(rereadOf)state.recovered=true
    const held = type==='tool/result' ? state.reads?.holdReason(data) : undefined
    const receipt = state.reads?.event(type,data)
    if (type === 'turn/start') {
      state.lastReread=state.recovered
      state.recovered=false
      state.reads=this.settings.mode==='balanced' ? new ReadTurn(this.key) : undefined
      this.prune()
      state.turn = turn
      state.step = 0
      state.category = 'short'
      put('start', {mode:this.settings.mode})
    } else if (type === 'step/start') {
      state.step = finite(data.step) ?? 0
    } else if (type === 'request/context') {
      state.contextWindow = finite(data.contextWindow)
    } else if (type === 'assistant/attempt') {
      put('attempt', { step: state.step })
    } else if (type === 'compaction/start') {
      put('compaction', {})
    } else if (type === 'tool/call') {
      const name = label(data.name)
      const hash = digest(this.key, [name, data.arguments])
      const previous = this.store.all({ session, turn, kind: 'tool', limit: 20 })
      const identical = previous.filter(row => object(row.data).hash === hash).length
      put('tool', { name, hash, callId: digest(this.key, data.callId), repeat: identical + 1 })
    } else if (type === 'tool/result') {
      const message = object(data.message)
      const encoded = JSON.stringify(message.content ?? '')
      const hash = digest(this.key, message.content)
      const callId = digest(this.key, message.toolCallId ?? message.callId)
      const repeated = this.store.all({ session, turn, kind: 'result', limit: 20 }).some(row => object(row.data).hash === hash)
      put('result', { receipt, rereadOf, held, bytes: Buffer.byteLength(encoded), hash, repeated, callId, failed: message.isError === true })
    } else if (type === 'turn/end') {
      state.reads=undefined
      const result = label(object(data.reason).kind)
      const rows = this.store.all({ session, turn })
      const start = rows.find(row => row.kind === 'start')
      const calls = this.taskCalls(rows)
      const total = totals(calls).total
      const predictions = this.forecasts.get(session)
      this.forecasts.delete(session)
      this.active.delete(session)
      const durationMs = start ? Math.max(0, time - start.at) : null
      put('end', { result, durationMs })
      if (result !== 'completed' || !start || !calls.length || calls.some(call => !call.usage || !sameRoute(call, calls[0]))) return
      const errors: Result['errors'] = {}
      for (const [step, estimate] of predictions ?? []) {
        if (step < calls.length) errors[step] = total - estimate
      }
      const { model, provider, reasoning } = calls[0]
      this.store.put({
        id: session + ':' + seq + ':training', session, turn, at: time, kind: 'sample',
        data: { provider, model, reasoning, total, category: state.category, horizon: calls.length,
          calls: calls.length, medianCall: quantile(calls.map(call => call.usage!.total), 0.5), errors, durationMs: durationMs ?? 0 } satisfies Result,
      })
    }
  }

  private taskCalls(rows: RecordRow[]): Call[] {
    return values<Call>(rows.filter(row => row.kind === 'call' && !object(row.data).purpose))
  }
  private prediction(route: Route, category: string, calls: Call[], rows: RecordRow[], limit?: number, range?: { since: number; until: number }) {
    const step = calls.length
    const samples = values<Result>(this.store.all({ ...range, kind: 'sample', limit: 1200 }))
      .filter(sample => sameRoute(sample, route) && sample.category === category)
      .map(sample => ({ ...sample, calibrationError: sample.errors?.[step] }))
    return forecast({ samples, consumed: totals(calls).total, calls: calls.map(call => call.usage ? call.usage.total : null),
      limit, growth: calls.at(-1)?.contextGrowth ?? 0,
      retries: calls.filter(call => call.reason === 'error').length,
      toolCalls: rows.filter(row => row.kind === 'tool').length })
  }

  begin(request: Parameters<typeof fingerprint>[1] & { sessionId?: string; purpose?: string; capabilities?: FieldCapabilities; compareRoute?: string }, trace?:GatewayAttemptTrace) {
    this.liveRevision++
    const id = randomUUID()
    const session = request.sessionId ? this.sessionId(request.sessionId) : 'unattributed'
    const route = { provider: label(request.provider), model: label(request.model), reasoning: request.reasoningEffort ? label(request.reasoningEffort) : undefined }
    const state = { ...this.state(session) }
    const start = Date.now()
    const overheadStart = performance.now()
    const purpose = request.purpose ? label(request.purpose) : null
    const prefix = request.sessionId && !purpose ? fingerprint(this.key, request) : null
    const previous = prefix ? this.store.all({ session, kind: 'call', limit: 20 })
      .findLast(row => (row.data as Call).prefix !== null) as RecordRow<Call> | undefined : undefined
    const comparison = previous?.data.prefix && prefix ? compare(previous.data.prefix, prefix) : null
    const stable = comparison ? !comparison.changes.length && !comparison.truncated : null
    const compaction = previous && this.store.all({ session, kind: 'compaction', since: previous.at, limit: 1 }).length > 0
    const readProof = !purpose ? state.reads?.request(request.messages, stable === true && !compaction) : undefined
    const settings = this.settings
    const configuredRate = Object.hasOwn(settings.pricing.routes, route.provider + '/' + route.model)
      ? settings.pricing.routes[route.provider + '/' + route.model] : undefined
    const rate = configuredRate?.reference?.applicability === 'public-api-auto'
      ? this.publicPricing.resolve(route.provider,route.model,start) : configuredRate
    const budget = settings.budgets.task?.tokens
    const analysis = prefix ? replay(request).summary : undefined
    if (!purpose) {
      this.active.set(session, { route, started: start })
      this.capturePrediction(session, state, route, budget)
    }
    const setupOverhead = performance.now() - overheadStart
    return (usage: Usage | null, reason: string, usageStatus:UsageStatus=usage?'reported':'no-usage', usageFrames?:number) => {
      const finish = Date.now()
      const cfg = settings.pricing
      const prior = previous?.data.usage
      const cost = usage ? estimateCostDetail(usage, rate, request.capabilities) : null
      const fieldStates = cost?.fieldStates ?? (usage ? usageFieldStates(usage, rate, request.capabilities) : null)
      const comparable = !!previous && sameRoute(previous.data, route)
      const cacheEvidenceMissing = Boolean(
        usage !== null
        && usage.read === null
        && fieldStates?.read !== 'not_applicable'
        && (prior?.read != null || fieldStates?.read === 'unreported'),
      )
      if(!purpose && state.reads && this.sessions.get(session)?.reads===state.reads && this.sessions.get(session)?.step===state.step){
        state.reads.setRisk(readRisk({missing:usage===null, cacheMissing:cacheEvidenceMissing, recovered:state.lastReread===true,
          routeChanged:!!previous && previous.turn===state.turn && !comparable,
          hitDrop:comparable && cacheDrop(prior,usage),output:usage?.output??null,
          previousOutput:comparable && previous?.turn===state.turn ? prior?.output??null : null}))
      }
      const previousHit = prior?.read == null || !prior.prompt ? null : prior.read / prior.prompt
      const usd = cost?.usd ?? null
      const compareRoute=request.compareRoute
      const configuredComparison = compareRoute && Object.hasOwn(cfg.routes,compareRoute) ? cfg.routes[compareRoute] : undefined
      const comparisonRate = configuredComparison?.reference?.applicability === 'public-api-auto'
        ? undefined : configuredComparison
      const compareUsd=usage && usd!==null && compareRoute && comparisonRate && reason!=='error' && reason!=='aborted'
        ? estimateCostDetail(usage,comparisonRate).usd : null
      const knownUsd = cost?.knownUsd ?? null
      const costStatus: CostStatus = cost?.status ?? 'unpriced'
      const missingCostFields = cost?.missingFields ?? []
      // Salt already used by local fingerprints, with independent domain labels.
      // A copied digest is not an invoice number or proof of the actual model.
      let upstreamResponse:UpstreamResponseEvidence|undefined
      if (trace && this.key.length === 32) {
        const scopeDigest=digest(this.key,['fuel-gateway-scope/v1',trace.relayId,trace.endpoint,trace.protocol,route.provider,route.model])
        const requestId=trace.response?.requestId
        upstreamResponse={source:'direct_gateway_response',protocol:trace.protocol,scopeDigest,
          status:trace.response?.status??null,
          requestIdDigest:typeof requestId==='string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(requestId)
            ? digest(this.key,['fuel-gateway-request-id/v1',scopeDigest,requestId]):null}
      }
      this.store.put({ id, session, turn: purpose ? 0 : state.turn, at: finish, kind: 'call', data: {
        ...(upstreamResponse?{upstreamResponse}:{}),
        ...route, ...(compareUsd===null?{}:{compareRoute,compareUsd}), usageStatus, usageSource:"adapter", usageFrames, usage, usd, knownUsd, costStatus, missingCostFields, fieldStates,
        readProof, replay: analysis,
        charges: cost?.charges ?? null,
        priceVersion: usage && rate ? cfg.version : null,
        ...(rate?.reference ? { priceReference: { ...rate.reference } } : {}),
        ...(configuredRate?.reference?.applicability === 'public-api-auto' && !rate ? { pricingStatus: 'auto_unavailable' } : {}),
        previousHit, previousPrompt: prior?.prompt ?? null,
        readDifferenceUsd: usage?.read != null && rate ? usage.read * (rate.uncached - rate.read) / 1e6 : null,
        cacheUsd: usage && rate && missingCostFields.length === 0 && (usage.read !== null || usage.write !== null)
          ? ((usage.read ?? 0) * rate.read + (usage.write ?? 0) * rate.write) / 1e6 : null,
        durationMs: Math.max(0, finish - start), start, reason:finishKinds.has(reason)?reason:'unknown', purpose, prefix, stable,
        changes: [...(comparison?.changes ?? []), ...(compaction ? ['compaction_observed'] : [])],
        commonMessages: comparison?.commonMessages ?? null, contextWindow: state.contextWindow ?? null,
        hitDrop: cacheDrop(prior, usage),
        contextGrowth: usage && prior?.prompt ? (usage.prompt / prior.prompt) - 1 : null,
        idleMs: previous ? Math.max(0, start - previous.at) : null,
        step: state.step, setupOverhead,
      } satisfies Call & { setupOverhead: number } })
      if (!purpose) this.capturePrediction(session, state, route, budget)
    }
  }

  private capturePrediction(session: string, state: SessionState, route: Route, limit?: number) {
    const now = Date.now()
    const range = { since: now - this.settings.retentionDays * day, until: now }
    const rows = this.store.all({ ...range, session, turn: state.turn })
    const calls = this.taskCalls(rows)
    const result = this.prediction(route, state.category, calls, rows, limit, range)
    if (result.total === null) return
    let estimates = this.forecasts.get(session)
    if (!estimates) { estimates = new Map(); this.forecasts.set(session, estimates) }
    estimates.set(calls.length, result.total)
  }

  activity(period: ActivityPeriod, now = Date.now(), filter: ActivityFilter = {}) {
    const cutoff = now - this.settings.retentionDays * day
    if (this.rollup && this.incrementalMode === 'candidate') {
      const candidate = this.rollup.queryActivity(period, now, cutoff, filter)
      if (candidate) return candidate
    }
    const baseline = activitySummary(period, now, cutoff, this.store.usageBetween(Math.max(cutoff, localStart(now, period)), now), filter)
    if (this.rollup && this.incrementalMode === 'shadow') {
      const candidate = this.rollup.queryActivity(period, now, cutoff, filter)
      if (candidate) {
        const diff = verifyActivityEquivalence(baseline, candidate)
        if (diff) {
          this.rollup.diagnostics.mismatches++
          this.rollup.diagnostics.lastMismatch = diff
          if (this.strictVerify) throw new IncrementalMismatchError(diff, { period, now, cutoff, filter })
        }
      }
    }
    return baseline
  }

  snapshot(requestedSession?: string, requestedTurn?: number, period?: ActivityPeriod, filter: ActivityFilter = {}) {
    this.prune()
    // Cleanup is throttled. Every view must still use the same inclusive
    // retention window and exclude future timestamps before applying limits.
    const settingsRevision = this.settingsRevision
    const settings = this.settings
    const now = Date.now()
    const cutoff = now - settings.retentionDays * day
    const range = { since: cutoff, until: now }
    const recent = this.store.all({ ...range, kind: 'call', limit: 250 })
    const taskStarts = this.store.all({ ...range, kind: 'start', limit: 120 })
    const session = requestedSession ?? taskStarts.at(-1)?.session ?? recent.at(-1)?.session
    const sessionRows = session === undefined ? [] : this.store.all({ ...range, session })
    const turn = requestedTurn ?? sessionRows.findLast(row => row.kind === 'start' || (row.kind === 'call' && row.turn > 0))?.turn ?? sessionRows.findLast(row => row.kind === 'call')?.turn
    const taskRows = sessionRows.filter(row => row.turn === turn)
    const task = turn === 0 ? values<Call>(taskRows.filter(row => row.kind === 'call')) : this.taskCalls(taskRows)
    const aggregate = totals(task)
    const live = session && this.sessions.get(session)?.turn === turn ? this.active.get(session) : undefined
    const route = live?.route ?? task.at(-1)
    const started = taskRows.find(row => row.kind === 'start')
    const ended = taskRows.findLast(row => row.kind === 'end')
    const running = Boolean(started && !ended && session && this.sessions.get(session)?.turn === turn)
    const prediction = route && running ? this.prediction(route, this.state(session!).category, task, taskRows, settings.budgets.task?.tokens, range) : null
    const rate = aggregate.estimatedUsd !== null && aggregate.total > 0 ? aggregate.estimatedUsd / aggregate.total : null
    const projectedUsd = rate !== null && prediction?.total != null && route && task.every(call => sameRoute(route, call))
      ? { total: rate * prediction.total, remaining: rate * (prediction.remaining ?? 0),
        interval: prediction.interval?.map(value => value * rate) ?? null,
        persistLatest: prediction.scenarios ? rate * prediction.scenarios.persistLatest.total : null } : null
    const startOfDay = localStart(now, 'day')
    const startOfMonth = localStart(now, 'month')
    let activity: ReturnType<typeof activitySummary> | undefined
    let dayTotals: ReturnType<typeof totals> | null = null
    let monthTotals: ReturnType<typeof totals> | null = null
    let usedCandidate = false
    if (this.rollup && this.incrementalMode === 'candidate' && this.rollup.sync()) {
      const candActivity = period ? this.rollup.queryActivity(period, now, cutoff, filter, true) : undefined
      const candDay = this.rollup.totalsBetween(Math.max(cutoff, startOfDay), now, true)
      const candMonth = this.rollup.totalsBetween(Math.max(cutoff, startOfMonth), now, true)
      if ((!period || candActivity) && candDay && candMonth) {
        activity = candActivity ?? undefined
        dayTotals = candDay
        monthTotals = candMonth
        usedCandidate = true
      }
    }
    if (!usedCandidate) {
      const history = this.store.snapshotUsage(period === 'all' ? cutoff : Math.max(cutoff, startOfMonth), now)
      activity = period ? activitySummary(period, now, cutoff, history, filter) : undefined
      dayTotals = totals(history.filter(row => row.at >= startOfDay))
      monthTotals = totals(history.filter(row => row.at >= startOfMonth))
      if (this.rollup && this.incrementalMode === 'shadow' && this.rollup.sync()) {
        const candActivity = period ? this.rollup.queryActivity(period, now, cutoff, filter, true) : undefined
        const candDay = this.rollup.totalsBetween(Math.max(cutoff, startOfDay), now, true)
        const candMonth = this.rollup.totalsBetween(Math.max(cutoff, startOfMonth), now, true)
        let diff: string | null = null
        if (period && candActivity && activity) diff = verifyActivityEquivalence(activity, candActivity)
        if (!diff && candDay) diff = verifyTotalsEquivalence('budget.day', dayTotals, candDay)
        if (!diff && candMonth) diff = verifyTotalsEquivalence('budget.month', monthTotals, candMonth)
        if (diff) {
          this.rollup.diagnostics.mismatches++
          this.rollup.diagnostics.lastMismatch = diff
          if (this.strictVerify) throw new IncrementalMismatchError(diff, { period, now, cutoff, filter })
        }
      }
    }
    const budget = scopes.map(scope => {
      const limit = settings.budgets[scope]
      const total = scope === 'task' ? totals(task)
        : scope === 'session' ? totals(values<Call>(sessionRows.filter(row => row.kind === 'call')))
        : scope === 'day' ? dayTotals! : monthTotals!
      const forecastTotal = prediction?.total != null ? total.total + Math.max(0, prediction.total - aggregate.total) : null
      const shiftedScenarios = prediction?.outOfDistribution && prediction.scenarios ? [
        total.total + Math.max(0, prediction.scenarios.persistLatest.total - aggregate.total),
        total.total + Math.max(0, prediction.scenarios.recentPace.total - aggregate.total),
      ] : []
      const upperProjectedTokens = [forecastTotal, ...shiftedScenarios]
        .filter((value): value is number => value !== null)
        .reduce<number | null>((max, value) => max === null ? value : Math.max(max, value), null)
      const forecastUsd = projectedUsd && aggregate.estimatedUsd !== null && total.estimatedUsd !== null
        ? total.estimatedUsd - aggregate.estimatedUsd + projectedUsd.total : null
      const shiftedPeakTaskTokens = prediction?.outOfDistribution && prediction.scenarios
        ? Math.max(aggregate.total, prediction.total ?? 0, prediction.scenarios.persistLatest.total, prediction.scenarios.recentPace.total)
        : null
      const scenarioUsd = rate !== null && shiftedPeakTaskTokens !== null && route
        && task.every(call => sameRoute(route, call))
        && aggregate.estimatedUsd !== null && total.estimatedUsd !== null
        ? total.estimatedUsd - aggregate.estimatedUsd + rate * shiftedPeakTaskTokens : null
      const actual = (limit?.tokens !== undefined && total.total > limit.tokens) || (limit?.usd !== undefined && total.knownUsd > limit.usd)
      const projected = (limit?.tokens !== undefined && upperProjectedTokens !== null && upperProjectedTokens > limit.tokens)
        || (limit?.usd !== undefined && ((forecastUsd !== null && forecastUsd > limit.usd) || (scenarioUsd !== null && scenarioUsd > limit.usd)))
      const historyIncomplete = (scope === 'month' && cutoff > startOfMonth) || (scope === 'day' && cutoff > startOfDay)
      const incomplete = (limit?.usd != null && (total.unpricedCalls > 0 || total.legacyPricedCalls > 0))
        || (limit?.tokens != null && (total.missingUsage > 0 || total.partialPricedCalls > 0))
        || historyIncomplete
      const forecastUncertain = Boolean(running && prediction && (prediction.incomplete || prediction.outOfDistribution)
        && (limit?.tokens !== undefined || limit?.usd !== undefined))
      const risk = actual ? 'exceeded'
        : projected ? 'at_risk'
        : (limit && (incomplete || forecastUncertain)) ? 'unknown'
        : 'none'
      const hasKnownUsd = total.unpricedCalls < total.callCount || total.partialPricedCalls > 0
      return {
        scope, limit, incomplete, historyIncomplete, forecastUncertain,
        missingUsage: total.missingUsage, unpricedCalls: total.unpricedCalls, partialPricedCalls: total.partialPricedCalls,
        legacyPricedCalls: total.legacyPricedCalls,
        tokens: total.total, usd: total.estimatedUsd, knownUsd: total.knownUsd, hasKnownUsd,
        risk,
      }
    })
    const displayRows = session ? taskRows : []
    const calls = displayRows.filter(row => row.kind === 'call').slice(-160).map(row => {
      const { prefix, readProof, ...data } = row.data as Call
      return { ...data, id: row.id, at: row.at }
    })
    const tools = displayRows.filter(row => row.kind === 'tool' || row.kind === 'result').slice(-160).map(row => {
      const { hash, rereadOf, ...data } = object(row.data)
      return { ...data, kind: row.kind, at: row.at }
    })
    const scopedCalls = values<Call>(sessionRows.filter(row => row.kind === 'call'))
    const grouped = new Map<string, Call[]>()
    for (const call of scopedCalls) {
      const key = call.provider + '/' + call.model
      const group = grouped.get(key) ?? []
      group.push(call)
      grouped.set(key, group)
    }
    const measured = route ? scopedCalls.filter(call => sameRoute(call, route) && !call.purpose) : []
    const samples = measured.flatMap(call => call.usage && call.stable !== null ? [{ read: call.usage.read, prompt: call.usage.prompt, stable: call.stable }] : [])
    const sample = taskRows.findLast(row => row.kind === 'sample')?.data as Result | undefined
    const category = sample?.category ?? (running ? this.state(session!).category : undefined)
    const historySamples = this.store.all({ ...range, kind: 'sample', limit: 1200 })
    const peers = route && category && started ? historySamples.filter(row => row.at < started.at)
      .map(row => row.data as Result).filter(s => s.category === category && sameRoute(s, route))
      .slice(-60).map(s => s.total) : []
    const insights = inspectTurn(taskRows, sample, peers)
    const calibration = values<Result>(historySamples.slice(-40))
      .filter(sample => !route || sameRoute(route, sample)).flatMap(sample => Object.entries(sample.errors ?? {}).map(([step, error]) => ({ step, error })))
    const receipts=readLedger(displayRows)
    return {
      heldReads:taskRows.filter(r=>r.kind==='result' && object(r.data).held).map(r=>({at:r.at,reason:object(r.data).held})),
      receipts, turnMode: object(started?.data).mode ?? null,
      fixture: this.fixture, session, turn, running, settings, settingsRevision, aggregate,
      activity, insights,
      started: started?.at ?? null, ended: ended?.at ?? null, outcome: object(ended?.data).result ?? null,
      sessions: [...new Set([...(session ? [session] : []), ...taskStarts.map(row => row.session), ...recent.map(row => row.session)])].reverse(),
      turns: [...new Set(sessionRows.filter(row => row.turn > 0 || row.kind === 'call').map(row => row.turn))].reverse(),
      sessionTotals: totals(scopedCalls), models: [...grouped].map(([model, calls]) => ({ model, ...totals(calls) })),
      calls, tools, budget, prediction, projectedUsd, calibration,
      cacheSimulation: simulate(samples.slice(-80), measured.at(-1)?.usage?.prompt ?? 0),
      context: task.at(-1)?.usage?.prompt ?? null,
      contextWindow: task.at(-1)?.contextWindow ?? null,
      toolCount: taskRows.filter(row => row.kind === 'tool').length,
      compactions: taskRows.filter(row => row.kind === 'compaction').length,
      failedAttempts: taskRows.filter(row => row.kind === 'attempt').length,
      retries: task.filter(call => call.step > 0).length - new Set(task.filter(call => call.step > 0).map(call => call.step)).size,
    }
  }
}
