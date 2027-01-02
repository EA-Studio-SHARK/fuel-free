// Local loopback-only (127.0.0.1) OpenAI-compatible Smart Router Gateway (Path B2).
// Off by default until explicitly enabled by the user. Supports streaming SSE, tool calls,
// automatic scenario routing (`fuel/auto`), FUEL budget/allowlist controls, and live metering.

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { NativeLink } from './bridge.js'
import { scoreRequestComplexity, type ComplexityResult, type RouteTraceEntry, type RoutingProfile } from './auto-router.js'
import type { Controls } from './controls.js'
import { inspectDlp, type DlpPolicy } from './dlp.js'
import type { FuelEngine, GatewayAttemptTrace } from './engine.js'
import { analyzeModels, anthropicUsage, chatUsage, effectiveRelayModels, RelayStore } from './provider.js'
import type { SavedRelay, ScenarioId } from './provider.js'
import type { FuelStore } from './store.js'

export interface RouterGatewayConfig {
  enabled: boolean
  port: number
  token: string
}

export interface RouterGatewayStatus {
  enabled: boolean
  running: boolean
  port: number
  baseUrl: string
  tokenMask: string
  hasToken: boolean
  models: string[]
  error?: string
}

const GATEWAY_KEY = 'router.gateway.v1'
const DEFAULT_PORT = 18421

function readBody(req: IncomingMessage, maxBytes = 4 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    req.on('data', (c: Buffer) => {
      bytes += c.length
      if (bytes > maxBytes) { req.destroy(); reject(Error('payload_too_large')); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function constantEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, 'utf8'), bb = Buffer.from(b, 'utf8')
  return ba.length === bb.length && timingSafeEqual(ba, bb)
}

export function detectRequestScenario(messages: any[], tools?: any[], maxTokens?: number, profile?: RoutingProfile): ScenarioId {
  return scoreRequestComplexity({ messages, tools, maxTokens, profile }).tier
}

// Convert OpenAI Chat Completions payload -> Anthropic Messages payload (for OpenAI clients calling Anthropic-protocol relays).
function openAiToAnthropicPayload(payload: any, model: string, cap: number): Record<string, unknown> {
  const sysParts: string[] = []
  const outMsgs: any[] = []
  for (const m of Array.isArray(payload?.messages) ? payload.messages : []) {
    if (!m) continue
    if (m.role === 'system' || m.role === 'developer') {
      const txt = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p: any) => p?.text || '').join('\n') : ''
      if (txt) sysParts.push(txt)
      continue
    }
    if (m.role === 'tool') {
      const blk = { type: 'tool_result', tool_use_id: String(m.tool_call_id || 'toolu_0'), content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '') }
      const prev = outMsgs.at(-1)
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) prev.content.push(blk)
      else outMsgs.push({ role: 'user', content: [blk] })
      continue
    }
    if (m.role === 'assistant') {
      const blocks: any[] = []
      if (typeof m.content === 'string' && m.content) blocks.push({ type: 'text', text: m.content })
      else if (Array.isArray(m.content)) {
        for (const p of m.content) if (p?.type === 'text' && p.text) blocks.push({ type: 'text', text: p.text })
      }
      if (Array.isArray(m.tool_calls)) {
        for (const tc of m.tool_calls) {
          let inp: any = {}
          try { inp = JSON.parse(tc.function?.arguments || '{}') } catch {}
          blocks.push({ type: 'tool_use', id: String(tc.id || 'toolu_' + randomUUID().slice(0, 8)), name: String(tc.function?.name || 'tool'), input: inp })
        }
      }
      outMsgs.push({ role: 'assistant', content: blocks.length ? blocks : [{ type: 'text', text: '' }] })
      continue
    }
    // user message
    if (typeof m.content === 'string') {
      outMsgs.push({ role: 'user', content: m.content })
    } else if (Array.isArray(m.content)) {
      const blocks: any[] = []
      for (const p of m.content) {
        if (p?.type === 'text' && typeof p.text === 'string') blocks.push({ type: 'text', text: p.text })
        else if (p?.type === 'image_url' && typeof p.image_url?.url === 'string') {
          const dm = /^data:([^;]+);base64,(.+)$/.exec(p.image_url.url)
          if (dm) blocks.push({ type: 'image', source: { type: 'base64', media_type: dm[1], data: dm[2] } })
        }
      }
      outMsgs.push({ role: 'user', content: blocks.length ? blocks : [{ type: 'text', text: '' }] })
    }
  }
  const reqMax = typeof payload?.max_completion_tokens === 'number' ? payload.max_completion_tokens
    : typeof payload?.max_tokens === 'number' ? payload.max_tokens : 4096
  const max_tokens = cap > 0 ? Math.min(reqMax, cap) : reqMax
  const body: Record<string, unknown> = {
    model,
    max_tokens,
    messages: outMsgs.length ? outMsgs : [{ role: 'user', content: '' }],
    stream: payload?.stream === true,
  }
  if (sysParts.length) body.system = sysParts.join('\n\n')
  if (typeof payload?.temperature === 'number') body.temperature = payload.temperature
  if (typeof payload?.top_p === 'number') body.top_p = payload.top_p
  if (Array.isArray(payload?.tools) && payload.tools.length) {
    body.tools = payload.tools.filter((t: any) => t?.function?.name).map((t: any) => ({
      name: String(t.function.name),
      description: typeof t.function.description === 'string' ? t.function.description : undefined,
      input_schema: t.function.parameters ?? { type: 'object', properties: {} },
    }))
    if (payload.tool_choice === 'required') body.tool_choice = { type: 'any' }
    else if (payload.tool_choice === 'auto') body.tool_choice = { type: 'auto' }
    else if (typeof payload.tool_choice === 'object' && payload.tool_choice?.function?.name) {
      body.tool_choice = { type: 'tool', name: String(payload.tool_choice.function.name) }
    }
  }
  return body
}

// A direct relay may be a proxy. A header is endpoint-reported evidence, not
// authenticated upstream identity. Ignore ambiguous, oversized, arbitrary or
// credential-echo values; never persist raw headers, URLs or IDs.
function attemptTrace(relay:SavedRelay,endpoint:string):GatewayAttemptTrace{
  return {relayId:relay.id,endpoint,protocol:relay.protocol==='anthropic'?'anthropic':'openai'}
}
function observeResponse(trace:GatewayAttemptTrace,response:Response,relay:SavedRelay){
  const names=['request-id','x-request-id','x-deepseek-request-id','x-amzn-requestid']
  const values=names.map(name=>response.headers.get(name)).filter((x):x is string=>x!==null)
  const distinct=new Set(values)
  const one=distinct.size===1?values[0]:undefined
  trace.response={status:response.status,requestId:one && /^[A-Za-z0-9_.:-]{1,128}$/.test(one)
    && (!relay.apiKey||!one.includes(relay.apiKey)) ? one:null}
}

type Metered = ReturnType<typeof anthropicUsage>

// Do not manufacture a full prompt total from partially reported disjoint counters.
function chatWireUsage(u: Metered) {
  if (!u) return undefined
  const full = u.read !== null && u.write !== null
  return { prompt_tokens: full ? u.prompt : undefined, completion_tokens: u.output,
    total_tokens: full ? u.total : undefined, prompt_cache_hit_tokens: u.read ?? undefined,
    prompt_cache_write_tokens: u.write ?? undefined, prompt_cache_miss_tokens: u.write === null ? undefined : u.uncached + u.write }
}
function anthropicWireUsage(u: Metered) {
  if (!u) return undefined
  // With an OpenAI aggregate but no split, "uncached" is not independently known.
  return { input_tokens: u.read === null ? undefined : u.uncached, output_tokens: u.output,
    cache_read_input_tokens: u.read ?? undefined, cache_creation_input_tokens: u.write ?? undefined }
}
class AnthropicFrameMeter {
  private start: any = null
  private last: any = {}
  stopped = false
  failed = false
  push(evt: any) {
    if (evt?.type === 'error') { this.failed = true; return }
    if (evt?.type === 'message_start') this.start = evt.message?.usage ?? null
    if (evt?.type === 'message_delta' && evt.usage) Object.assign(this.last, evt.usage)
    if (evt?.type === 'message_stop') this.stopped = true
  }
  usage() {
    if (!this.stopped || this.failed) return null
    // message_start.output_tokens is provisional; only a final delta is billable evidence.
    return anthropicUsage({ ...this.start, ...this.last, output_tokens: this.last.output_tokens })
  }
}

// Include an unterminated final line, and preserve raw bytes on pass-through routes.
async function* eventData(body: ReadableStream<Uint8Array>, pass?: (chunk: Uint8Array) => void) {
  const reader = body.getReader(), dec = new TextDecoder()
  let buf = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      pass?.(value)
      buf += dec.decode(value, { stream: true })
      const lines = buf.split('\n'); buf = lines.pop() ?? ''
      for (const line of lines) if (line.startsWith('data:')) yield line.slice(5).trim()
    }
    buf += dec.decode()
    if (buf.startsWith('data:')) yield buf.slice(5).trim()
  } finally { reader.releaseLock() }
}

export interface RouterGatewayStats {
  requests: number
  routedAuto: number
  anthropicBridged: number
  failovers: number
  dlpBlocked: number
  dlpRedacted: number
}

export class LocalRouterGateway {
  private server: Server | null = null
  private activePort = 0
  private readonly link=new NativeLink(()=>this.activePort)
  private lastError = ''
  readonly stats: RouterGatewayStats = { requests: 0, routedAuto: 0, anthropicBridged: 0, failovers: 0, dlpBlocked: 0, dlpRedacted: 0 }
  readonly recentRoutes: RouteTraceEntry[] = []

  constructor(
    private configStore: FuelStore,
    private relayStore: RelayStore,
    private engine: FuelEngine,
    private controls: Controls,
    private isAvailable: () => boolean,
    private dlp?: { policy: () => DlpPolicy; onHit?: (mode: string, rules: string[]) => void },
  ) {}

  config(): RouterGatewayConfig {
    const raw = this.configStore.setting<Partial<RouterGatewayConfig>>(GATEWAY_KEY)
    const token = typeof raw?.token === 'string' && raw.token.length >= 16 ? raw.token : randomBytes(18).toString('hex')
    const port = typeof raw?.port === 'number' && Number.isInteger(raw.port) && raw.port >= 1024 && raw.port <= 65535 ? raw.port : DEFAULT_PORT
    return { enabled: raw?.enabled === true, port, token }
  }

  saveConfig(next: { enabled?: boolean; port?: number; rotateToken?: boolean }): RouterGatewayConfig {
    const cur = this.config()
    const port = next.port !== undefined
      ? (Number.isInteger(next.port) && (next.port === 0 || (next.port >= 1024 && next.port <= 65535)) ? next.port : cur.port)
      : cur.port
    const cfg: RouterGatewayConfig = {
      enabled: next.enabled ?? cur.enabled,
      port: port === 0 ? DEFAULT_PORT : port,
      token: next.rotateToken ? randomBytes(18).toString('hex') : cur.token,
    }
    this.configStore.setting(GATEWAY_KEY, cfg)
    return cfg
  }

  catalog(): { id: string; relay?: SavedRelay; model: string }[] {
    const relays = this.relayStore.all().filter(r => r.active || r.inPool !== false)
    const out: { id: string; relay?: SavedRelay; model: string }[] = []
    if (relays.length) out.push({ id: 'fuel/auto', model: 'fuel/auto' })
    for (const r of relays) {
      const models = effectiveRelayModels(r)
      for (const m of models) out.push({ id: `${r.id}/${m}`, relay: r, model: m })
    }
    return out
  }

  status(includeToken = false): RouterGatewayStatus & { token?: string } {
    const cfg = this.config()
    const port = this.server ? this.activePort : cfg.port
    const base: RouterGatewayStatus & { token?: string } = {
      enabled: cfg.enabled,
      running: Boolean(this.server),
      port,
      baseUrl: `http://127.0.0.1:${port}/v1`,
      tokenMask: cfg.token.slice(0, 4) + '••••' + cfg.token.slice(-4),
      hasToken: Boolean(cfg.token),
      models: this.catalog().map(x => x.id).slice(0, 80),
      error: this.lastError || undefined,
    }
    if (includeToken) base.token = cfg.token
    return base
  }

  private recordRouteTrace(entry: RouteTraceEntry) {
    this.recentRoutes.unshift(entry)
    if (this.recentRoutes.length > 25) this.recentRoutes.length = 25
  }

  simulateRoute(input: { prompt: string; hasImage?: boolean; toolCount?: number; maxTokens?: number; profile?: RoutingProfile }) {
    const content = input.hasImage
      ? [{ type: 'text', text: input.prompt || '' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }]
      : (input.prompt || '')
    const messages = [{ role: 'user', content }]
    const tools = Array.from({ length: Math.max(0, Math.min(20, Number(input.toolCount) || 0)) }, (_, i) => ({ type: 'function', function: { name: 'tool_' + i } }))
    const profile = input.profile ?? this.relayStore.getRoutingProfile()
    const target = this.resolveTarget('fuel/auto', messages, tools, input.maxTokens, profile)
    const cx = target?.complexity ?? scoreRequestComplexity({ messages, tools, maxTokens: input.maxTokens, profile })
    return {
      ...cx,
      chosen: target ? { relayId: target.relay.id, relayName: target.relay.name, provider: target.relay.provider, model: target.model } : null,
    }
  }

  private readonly health=new Map<string,{failures:number;until:number;ms:number;recent:boolean[];at:number}>()

  private skipBackup(session:string,c:{relay:SavedRelay;model:string}){
    const reason=this.controls.blocked(session,{provider:c.relay.provider,model:c.model})
    if(reason || (this.controls.policy?.adaptive && (this.health.get(c.relay.id)?.until??0)>Date.now())){
      this.controls.note('skip',reason||'channel_cooldown')
      return true
    }
    return false
  }

  private async sendUpstream(relay:SavedRelay,url:string,init:RequestInit){
    const started=Date.now()
    let status=0
    try{
      const response=await fetch(url,init)
      status=response.status
      return response
    }finally{
      if(!init.signal?.aborted || init.signal.reason?.name==='TimeoutError'){
        const ms=Math.max(0,Date.now()-started)
        const old=this.health.get(relay.id)
        const prev=old&&Date.now()-old.at<600000?old:undefined
        const bad=status===0||status===429||status>=500
        const failures=bad?(prev?.failures??0)+1:0
        const recent=(prev?.recent??[]).slice(-7)
        if(bad||status>=200&&status<300)recent.push(!bad)
        if(this.health.size>=256&&!this.health.has(relay.id))this.health.clear()
        this.health.set(relay.id,{failures,until:failures>=2?Date.now()+60000:0,ms,recent,at:Date.now()})
        this.controls.channel?.(relay.name,status,ms)
      }
    }
  }

  // Inspect the original JSON before protocol conversion, including system, tools and count_tokens.
  private guardPayload(payload:any,res:ServerResponse){
    if(!payload||typeof payload!=='object'||Array.isArray(payload)){
      res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({error:'invalid_payload'}))
      return false
    }
    const policy=this.dlp?.policy()
    if(!policy||policy.mode==='off')return true
    const rules=new Set<string>()
    const pending=[payload]
    while(pending.length){
      const node=pending.pop()
      for(const key of Object.keys(node)){
        const value=node[key]
        if(value&&typeof value==='object')pending.push(value)
        if(typeof value!=='string'||(node===payload&&key==='model'))continue
        const check=inspectDlp(value,policy)
        if(!check.matched)continue
        for(const rule of check.rules)rules.add(rule)
        if(policy.mode==='redact')node[key]=check.redacted
      }
    }
    if(!rules.size)return true
    this.dlp?.onHit?.(policy.mode,[...rules])
    if(policy.mode==='redact')this.stats.dlpRedacted++
    if(policy.mode!=='block')return true
    this.stats.dlpBlocked++
    this.controls.note('blocked','dlp:'+Array.from(rules).join(','))
    res.writeHead(403,{'Content-Type':'application/json'}).end(JSON.stringify({error:{type:'fuel_dlp',message:'FUEL DLP blocked sensitive data'}}))
    return false
  }

  private resolveTarget(
    requestedModel: string,
    messages: any[],
    tools?: any[],
    maxTokens?: number,
    explicitProfile?: RoutingProfile,
    session?:string,
  ): { relay: SavedRelay; model: string; scenario?: ScenarioId; complexity?: ComplexityResult } | null {
    const allRelays = this.relayStore.all()
    if (!allRelays.length) return null
    const poolRelays = allRelays.filter(r => r.active || r.inPool !== false)
    const activeList = poolRelays
    if (!requestedModel || requestedModel === 'fuel/auto' || requestedModel === 'auto') {
      if(!activeList.length)return null
      const profile = explicitProfile ?? this.relayStore.getRoutingProfile()
      const complexity = scoreRequestComplexity({ messages, tools, maxTokens, profile })
      const scenario = complexity.tier
      // Only consider real saved relays (never 'rate'-only entries without a relay!)
      const { recommendations } = analyzeModels(this.relayStore.publicList(), {}, this.relayStore.getOverrides())
      const recEntry = recommendations.find(r => r.scenario === scenario)
      const candidates = [recEntry?.recommended, ...(recEntry?.alternatives ?? [])].filter(
        (x): x is NonNullable<typeof x> => Boolean(x && x.routeId.startsWith('saved.')),
      )
      const choices=candidates.flatMap(rec=>{
        const relay=activeList.find(r=>r.id===rec.routeId.slice(6))
        return relay&&effectiveRelayModels(relay).includes(rec.model)?[{relay,model:rec.model}]:[]
      })
      if(choices.length){
        let pick=choices[0]
        if(this.controls.policy?.adaptive){
          const healthy=choices.filter(c=>(this.health.get(c.relay.id)?.until??0)<=Date.now())
          if(!healthy.length)return null
          if(recEntry?.manual&&healthy.includes(pick))return {...pick,scenario,complexity}
          const reliable=healthy.filter(c=>{
            const h=this.health.get(c.relay.id)
            return !h||Date.now()-h.at>=600000||h.recent.length<4||h.recent.filter(Boolean).length*4>=h.recent.length*3
          })
          const pool=reliable.length?reliable:healthy
          pick=pool[0]
          if(profile==='eco'){
            const prices=this.engine.settings.pricing.routes
            const rate=(c:typeof pick)=>prices[c.relay.provider+'/'+c.model]
            const keys=['uncached','read','write','output'] as const
            for(const c of pool){
              const a=rate(pick), b=rate(c)
              if(a&&b&&keys.every(k=>b[k]<=a[k])&&keys.some(k=>b[k]<a[k]))pick=c
            }
          }
          const prior=this.controls.warmRoute?.(session)
          const warm=prior&&pool.find(c=>c.relay.provider+'/'+c.model===prior.key)
          if(warm&&warm!==pick&&profile!=='quality'&&messages.length>1&&
            candidates.some(r=>r.routeId==='saved.'+warm.relay.id&&r.model===warm.model&&r.tags.includes(scenario))&&
            prior.preferOver(pick.relay.provider+'/'+pick.model)){
            pick=warm
            complexity.reason+=' · 上次缓存命中较多，按相同用量估算保留当前模型更省'
          }
        }
        return {...pick,scenario,complexity}
      }
      const first = activeList.find(r=>!this.controls.policy?.adaptive||(this.health.get(r.id)?.until??0)<=Date.now())
      if(!first)return null
      const firstModels = effectiveRelayModels(first)
      return { relay: first, model: first.defaultModel || firstModels[0] || '', scenario, complexity }
    }
    const slash = requestedModel.indexOf('/')
    if (slash > 0) {
      const rid = requestedModel.slice(0, slash)
      const mod = requestedModel.slice(slash + 1)
      // Match exact relay ID first so OpenRouter models like "anthropic/claude-sonnet-4" don't collide with another relay's provider name
      const byExactId = allRelays.find(r => r.id === rid)
      if (byExactId && mod) return { relay: byExactId, model: mod }
      const byFullModel = activeList.find(r => r.models.includes(requestedModel) || r.defaultModel === requestedModel)
      if (byFullModel) return { relay: byFullModel, model: requestedModel }
      const byProv = allRelays.find(r => r.provider === rid && (r.models.includes(mod) || r.defaultModel === mod))
      if (byProv && mod) return { relay: byProv, model: mod }
    }
    const byModel = activeList.find(r => r.models.includes(requestedModel) || r.defaultModel === requestedModel)
    if (byModel) return { relay: byModel, model: requestedModel }
    const fallback = activeList[0]
    return fallback ? { relay: fallback, model: requestedModel } : null
  }

  async sync(explicitPort?: number): Promise<RouterGatewayStatus> {
    const cfg = this.config()
    if (!cfg.enabled || !this.isAvailable()) {
      await this.stop()
      return this.status()
    }
    const targetPort = explicitPort ?? cfg.port
    if (this.server && (explicitPort === undefined || this.activePort === targetPort)) {
      return this.status()
    }
    await this.stop()
    this.lastError = ''
    const srv = createServer((req, res) => {
      void this.handle(req,res).catch(()=>{
        if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'}).end(JSON.stringify({error:'gateway_error'}))
        else if(!res.writableEnded)res.end()
      })
    })
    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject)
      srv.listen(targetPort, '127.0.0.1', () => resolve())
    }).then(() => {
      const addr = srv.address()
      this.activePort = typeof addr === 'object' && addr ? addr.port : targetPort
      this.server = srv
      this.link.start()
    }).catch((err: any) => {
      this.lastError = err?.code === 'EADDRINUSE' ? 'port_in_use' : 'listen_failed'
      srv.close()
    })
    return this.status()
  }

  async stop(): Promise<void> {
    if (!this.server) return
    const srv = this.server
    this.link.stop()
    this.server = null
    this.activePort = 0
    await new Promise<void>(resolve => srv.close(() => resolve()))
  }

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const remote = req.socket.remoteAddress ?? ''
    if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') {
      res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'loopback_only' }))
      return
    }
    if (!this.isAvailable()) {
      res.writeHead(403, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'gateway_unavailable' }))
      return
    }
    const cfg = this.config()
    const auth = String(req.headers.authorization ?? '')
    const xKey = String(req.headers['x-api-key'] ?? '').trim()
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : xKey
    if (!token || !constantEqual(token, cfg.token)) {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'unauthorized' }))
      return
    }

    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/v1/models') {
      const data = this.catalog().map(m => ({ id: m.id, object: 'model', created: Math.floor(Date.now() / 1000), owned_by: m.relay?.provider ?? 'fuel' }))
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ object: 'list', data }))
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/messages/count_tokens') {
      await this.handleAnthropicCountTokens(req, res)
      return
    }
    if (req.method === 'POST' && url.pathname === '/v1/messages') {
      await this.handleAnthropicMessages(req, res)
      return
    }
    if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'not_found' }))
      return
    }

    let payload: any
    try { payload = JSON.parse(await readBody(req)) } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'invalid_json' }))
      return
    }
    if(!this.guardPayload(payload,res))return
    const originRequest=this.link.take(req)
    if(!originRequest?.sessionId&&req.headers['x-fuel-from-harness']==='1'&&this.controls.policy?.stop){
      const budgets=this.engine.settings.budgets
      if(budgets.task||budgets.session){
        this.controls.note('blocked','session_unavailable')
        res.writeHead(429,{'Content-Type':'application/json'}).end(JSON.stringify({error:{type:'fuel_policy',message:'FUEL: session budget cannot be verified'}}))
        return
      }
    }
    const target = this.resolveTarget(String(payload?.model ?? 'fuel/auto'), payload?.messages, payload?.tools, payload?.max_completion_tokens ?? payload?.max_tokens,undefined,originRequest?.sessionId)
    if (!target || !target.model) {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'no_relay_configured' }))
      return
    }

    const native=originRequest
    const sessionId = native?.sessionId || 'router:' + randomUUID()
    const blocked = this.controls.blocked(sessionId, { provider: target.relay.provider, model: target.model })
    if (blocked) {
      this.controls.note('blocked', blocked)
      res.writeHead(429, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'FUEL budget/policy stop: ' + blocked, type: 'fuel_policy' } }))
      return
    }
    this.stats.requests++


    const cap = this.controls.economy?.plan.output || 0
    const upstreamBody: Record<string, unknown> = { ...payload, model: target.model }
    if (cap > 0) {
      if (typeof payload.max_completion_tokens === 'number') {
        upstreamBody.max_completion_tokens = Math.min(payload.max_completion_tokens, cap)
      } else {
        const reqMax = typeof payload.max_tokens === 'number' ? payload.max_tokens : cap
        upstreamBody.max_tokens = Math.min(reqMax, cap)
      }
    }
    if (upstreamBody.stream === true) {
      upstreamBody.stream_options = { ...(typeof payload.stream_options === 'object' && payload.stream_options ? payload.stream_options : {}), include_usage: true }
    }

    const ac = new AbortController()
    res.once('close', () => ac.abort())
    const backupRelays = this.relayStore.all().filter(r => r.id !== target.relay.id && r.inPool !== false)
    const candidates: { relay: SavedRelay; model: string }[] = [
      { relay: target.relay, model: target.model },
      ...backupRelays.slice(0, 3).map(r => {
        const ms = effectiveRelayModels(r)
        return { relay: r, model: ms.includes(target.model) ? target.model : (r.defaultModel || ms[0] || target.model) }
      }),
    ]
    let finish: ReturnType<FuelEngine['begin']> = () => {}
    let used = candidates[0]
    let up: Response | null = null
    for (let idx = 0; idx < candidates.length; idx++) {
      const cand = candidates[idx]
      if(idx>0 && this.skipBackup(sessionId,cand))continue
      used = cand
      const isAnt = cand.relay.protocol === 'anthropic'
      const reqUrl = isAnt ? cand.relay.baseUrl + '/messages' : cand.relay.chatUrl
      const trace=attemptTrace(cand.relay,reqUrl)
      finish = this.engine.begin({ ...native, provider:cand.relay.provider, model:cand.model, sessionId,
        purpose:native?.sessionId?native.purpose:'router-gateway',messages:native?.messages??[], compareRoute:target.scenario?this.controls.policy?.compareRoute:undefined },trace)
      const reqHeaders: Record<string, string> = isAnt
        ? { 'x-api-key': cand.relay.apiKey, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' }
        : { Authorization: 'Bearer ' + cand.relay.apiKey, 'Content-Type': 'application/json' }
      const bodyToSend = isAnt
        ? openAiToAnthropicPayload(payload, cand.model, cap)
        : (idx === 0 ? upstreamBody : { ...upstreamBody, model: cand.model })
      try {
        const resp = await this.sendUpstream(cand.relay,reqUrl, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.any([ac.signal, AbortSignal.timeout(120_000)]),
          headers: reqHeaders,
          body: JSON.stringify(bodyToSend),
        })
        observeResponse(trace,resp,cand.relay)
        if ((resp.status === 429 || resp.status >= 500) && idx + 1 < candidates.length && !ac.signal.aborted) {
          void resp.body?.cancel().catch(() => {})
          // The attempt reached the transport. A failure does not establish zero upstream cost.
          finish(null, 'error'); finish = () => {}
          this.stats.failovers++
          this.controls.note('failover', `${cand.relay.name}(${resp.status}) → ${candidates[idx + 1].relay.name}`)
          continue
        }
        used = cand
        up = resp
        break
      } catch {
        if (idx + 1 < candidates.length && !ac.signal.aborted) {
          // The attempt reached the transport. A failure does not establish zero upstream cost.
          finish(null, 'error'); finish = () => {}
          this.stats.failovers++
          this.controls.note('failover', `${cand.relay.name}(error) → ${candidates[idx + 1].relay.name}`)
          continue
        }
      }
    }
    if (target.scenario) {
      this.stats.routedAuto++
      this.controls.note('route', `fuel/auto(${target.scenario}${target.complexity ? ':' + target.complexity.score : ''}) → ${used.relay.name}/${used.model}`)
      this.recordRouteTrace({
        at: Date.now(),
        score: target.complexity?.score ?? 50,
        tier: target.scenario,
        profile: target.complexity?.profile ?? 'balanced',
        model: used.model,
        relayName: used.relay.name,
        reason: target.complexity?.reason ?? target.scenario,
      })
    }
    try {
      if (!up) {
        finish(null, ac.signal.aborted ? 'aborted' : 'error')
        res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'upstream_unreachable' }))
        return
      }
      if (!up.ok || !up.body) {
        await up.body?.cancel().catch(() => {})
        finish(null, 'error')
        res.writeHead(up.status || 502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'upstream_http_' + up.status }))
        return
      }
      // Translate Anthropic response back to OpenAI Chat Completions when calling an Anthropic-protocol relay
      if (used.relay.protocol === 'anthropic') {
        const chatId = 'chatcmpl-' + randomUUID().replace(/-/g, '').slice(0, 20)
        const created = Math.floor(Date.now() / 1000)
        if (payload?.stream === true) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' })
          const meter = new AnthropicFrameMeter()
          let stopReason = 'stop', toolIdx = -1
          const sendChunk = (delta: Record<string, unknown>, finish_reason: string | null = null, usage?: unknown) => {
            const obj: any = { id: chatId, object: 'chat.completion.chunk', created, model: used.model, choices: [{ index: 0, delta, finish_reason }] }
            if (usage) obj.usage = usage
            res.write(`data: ${JSON.stringify(obj)}\n\n`)
          }
          for await (const raw of eventData(up.body)) {
              let evt: any
              try { evt = JSON.parse(raw) } catch { meter.failed = true; continue }
              meter.push(evt)
              if (evt?.type === 'content_block_start' && evt.content_block?.type === 'tool_use') {
                toolIdx++
                sendChunk({ tool_calls: [{ index: toolIdx, id: evt.content_block.id, type: 'function', function: { name: evt.content_block.name, arguments: '' } }] })
              } else if (evt?.type === 'content_block_delta') {
                if (evt.delta?.type === 'text_delta' && typeof evt.delta.text === 'string') sendChunk({ content: evt.delta.text })
                else if (evt.delta?.type === 'thinking_delta' && typeof evt.delta.thinking === 'string') sendChunk({ reasoning_content: evt.delta.thinking })
                else if (evt.delta?.type === 'input_json_delta' && typeof evt.delta.partial_json === 'string' && toolIdx >= 0) {
                  sendChunk({ tool_calls: [{ index: toolIdx, function: { arguments: evt.delta.partial_json } }] })
                }
              } else if (evt?.type === 'message_delta') {
                if (evt.delta?.stop_reason) stopReason = evt.delta.stop_reason === 'tool_use' ? 'tool_calls' : evt.delta.stop_reason === 'max_tokens' ? 'length' : 'stop'
              }
          }
          const usage = meter.usage()
          if (!meter.stopped || meter.failed) {
            res.end('data: {"error":{"message":"incomplete_upstream_stream"}}\n\n')
            finish(null, 'error')
          } else {
            sendChunk({}, stopReason, chatWireUsage(usage))
            res.end('data: [DONE]\n\n')
            finish(usage, stopReason === 'length' ? 'max-tokens' : stopReason === 'tool_calls' ? 'tool-calls' : 'stop')
          }
        } else {
          const parsed: any = await up.json()
          if (parsed?.error || !Array.isArray(parsed?.content)) throw Error('invalid_response')
          const usage = anthropicUsage(parsed?.usage)
          const blocks = Array.isArray(parsed?.content) ? parsed.content : []
          const text = blocks.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('')
          const reasoning = blocks.filter((b: any) => b?.type === 'thinking').map((b: any) => b.thinking).join('')
          const toolCalls = blocks.filter((b: any) => b?.type === 'tool_use').map((b: any) => ({
            id: b.id, type: 'function', function: { name: b.name, arguments: typeof b.input === 'string' ? b.input : JSON.stringify(b.input ?? {}) },
          }))
          const finishReason = parsed?.stop_reason === 'tool_use' ? 'tool_calls' : parsed?.stop_reason === 'max_tokens' ? 'length' : 'stop'
          const msg: any = { role: 'assistant', content: text || (toolCalls.length ? null : '') }
          if (reasoning) msg.reasoning_content = reasoning
          if (toolCalls.length) msg.tool_calls = toolCalls
          finish(usage, finishReason === 'length' ? 'max-tokens' : finishReason === 'tool_calls' ? 'tool-calls' : 'stop')
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
            id: chatId, object: 'chat.completion', created, model: parsed?.model || used.model,
            choices: [{ index: 0, message: msg, finish_reason: finishReason }],
            usage: chatWireUsage(usage),
          }))
        }
        return
      }
      if (upstreamBody.stream === true) {
        res.writeHead(200, { 'Content-Type': up.headers.get('content-type') || 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' })
        const reader = up.body.getReader()
        const dec = new TextDecoder()
        let lastUsage: ReturnType<typeof chatUsage> = null
        let streamError=false, terminal=false
        const readUsage=(line:string)=>{
          if(!line.startsWith('data:'))return
          const data=line.slice(5).trim()
          if(data==='[DONE]'){terminal=true;return}
          if(!data)return
          try{
            const evt=JSON.parse(data)
            if(evt?.error)streamError=true
            if(evt?.choices?.some((c:any)=>c?.finish_reason))terminal=true
            if(evt?.usage)lastUsage=chatUsage(evt.usage)
          }catch{streamError=true}
        }
        let buf = ''
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          res.write(value)
          buf += dec.decode(value, { stream: true })
          const lines = buf.split('\n')
          buf = lines.pop() ?? ''
          for(const line of lines)readUsage(line)
        }
        readUsage(buf+dec.decode())
        res.end()
        finish(!streamError && terminal ? lastUsage : null, streamError || !terminal ? 'error' : 'stop')
      } else {
        const raw = await up.text()
        let parsed: any = null
        try { parsed = JSON.parse(raw) } catch {}
        if (parsed?.error || !parsed?.choices?.[0]?.message || typeof parsed.choices[0].message !== 'object') throw Error('invalid_response')
        const usage = chatUsage(parsed?.usage)
        finish(usage, parsed?.choices?.[0]?.finish_reason === 'length' ? 'max-tokens' : 'stop')
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(raw)
      }
    } catch {
      finish(null, ac.signal.aborted ? 'aborted' : 'error')
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'upstream_unreachable' }))
      else res.end()
    } finally {
      if (!native?.sessionId) this.engine.disposeSession(sessionId)
    }
  }

  private async handleAnthropicCountTokens(req: IncomingMessage, res: ServerResponse) {
    let payload: any
    try { payload = JSON.parse(await readBody(req)) } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'invalid_json' } }))
      return
    }
    if(!this.guardPayload(payload,res))return
    const target = this.resolveTarget(String(payload?.model ?? 'fuel/auto'), [])
    if (target?.relay.protocol === 'anthropic' && !this.controls.blocked(undefined,{provider:target.relay.provider,model:target.model})) {
      try {
        const up = await fetch(target.relay.baseUrl + '/messages/count_tokens', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(15_000),
          headers: {
            'x-api-key': target.relay.apiKey,
            'anthropic-version': String(req.headers['anthropic-version'] || '2023-06-01'),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ...payload, model: target.model }),
        })
        if (up.ok) {
            const count: any = await up.json()
            if (Number.isSafeInteger(count?.input_tokens) && count.input_tokens >= 0) {
              res.writeHead(200, { 'Content-Type': 'application/json', 'X-Fuel-Count-Source': 'upstream' }).end(JSON.stringify({ input_tokens:count.input_tokens }))
              return
            }
        }
      } catch {}
    }
    const est = Math.max(1, Math.ceil(Buffer.byteLength(JSON.stringify(payload ?? {}), 'utf8') / 3.6))
    res.writeHead(200, { 'Content-Type': 'application/json', 'X-Fuel-Count-Source': 'local-estimate' }).end(JSON.stringify({ input_tokens: est, fuel_count_source: 'local_estimate' }))
  }

  // Dual-path Anthropic Messages API bridge (`POST /v1/messages`):
  // Path A: Native Anthropic / New API passthrough (preserves tools, thinking, caching, SSE verbatim).
  // Path B: Full bidirectional OpenAI <-> Anthropic translator (tools, tool_use/tool_result, images, real SSE streaming + failover).
  private async handleAnthropicMessages(req: IncomingMessage, res: ServerResponse) {
    let payload: any
    try { payload = JSON.parse(await readBody(req)) } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'invalid_json' } }))
      return
    }
    if(!this.guardPayload(payload,res))return
    // Convert Anthropic messages -> OpenAI messages (preserving text, images, tool_use, tool_result)
    const openAiMessages: any[] = []
    if (typeof payload?.system === 'string' && payload.system) {
      openAiMessages.push({ role: 'system', content: payload.system })
    } else if (Array.isArray(payload?.system)) {
      const sysTxt = payload.system.map((p: any) => typeof p?.text === 'string' ? p.text : '').filter(Boolean).join('\n')
      if (sysTxt) openAiMessages.push({ role: 'system', content: sysTxt })
    }
    for (const m of Array.isArray(payload?.messages) ? payload.messages : []) {
      const role = m?.role === 'assistant' ? 'assistant' : 'user'
      if (typeof m?.content === 'string') {
        openAiMessages.push({ role, content: m.content })
        continue
      }
      if (!Array.isArray(m?.content)) continue
      if (role === 'assistant') {
        const textParts: string[] = []
        const toolCalls: any[] = []
        for (const b of m.content) {
          if (b?.type === 'text' && typeof b.text === 'string') textParts.push(b.text)
          else if (b?.type === 'tool_use' && b.id && b.name) {
            toolCalls.push({
              id: String(b.id),
              type: 'function',
              function: { name: String(b.name), arguments: typeof b.input === 'string' ? b.input : JSON.stringify(b.input ?? {}) },
            })
          }
        }
        const msg: any = { role: 'assistant', content: textParts.join('\n') || (toolCalls.length ? null : '') }
        if (toolCalls.length) msg.tool_calls = toolCalls
        openAiMessages.push(msg)
      } else {
        const parts: any[] = []
        for (const b of m.content) {
          if (b?.type === 'tool_result' && b.tool_use_id) {
            const contentStr = typeof b.content === 'string'
              ? b.content
              : Array.isArray(b.content)
                ? b.content.map((x: any) => typeof x?.text === 'string' ? x.text : JSON.stringify(x)).join('\n')
                : JSON.stringify(b.content ?? '')
            openAiMessages.push({ role: 'tool', tool_call_id: String(b.tool_use_id), content: contentStr })
          } else if (b?.type === 'text' && typeof b.text === 'string') {
            parts.push({ type: 'text', text: b.text })
          } else if (b?.type === 'image' && b.source?.type === 'base64' && b.source.data) {
            parts.push({ type: 'image_url', image_url: { url: `data:${b.source.media_type || 'image/png'};base64,${b.source.data}` } })
          }
        }
        if (parts.length) {
          openAiMessages.push({ role: 'user', content: parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('\n') : parts })
        }
      }
    }

    const target = this.resolveTarget(String(payload?.model ?? 'fuel/auto'), openAiMessages, payload.tools, payload.max_tokens)
    if (!target || !target.model) {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'no_relay_configured' } }))
      return
    }
    const sessionId = 'claude:' + randomUUID()
    const blocked = this.controls.blocked(sessionId, { provider: target.relay.provider, model: target.model })
    if (blocked) {
      this.controls.note('blocked', blocked)
      res.writeHead(429, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'FUEL budget/policy stop: ' + blocked } }))
      return
    }
    let cleanMessages = openAiMessages
    this.stats.requests++
    this.stats.anthropicBridged++
    if (target.scenario) {
      this.stats.routedAuto++
      this.controls.note('route', `claude(${target.scenario}) → ${target.relay.provider}/${target.model}`)
    }

    const cap = this.controls.economy?.plan.output || 0
    const reqMax = typeof payload?.max_tokens === 'number' ? payload.max_tokens : 4096
    const max_tokens = cap > 0 ? Math.min(reqMax, cap) : reqMax
    const ac = new AbortController()
    res.once('close', () => ac.abort())

    // Path A: Native Anthropic / New API passthrough when relay.protocol === 'anthropic'
    if (target.relay.protocol === 'anthropic') {
      const trace=attemptTrace(target.relay,target.relay.baseUrl+'/messages')
      const finish = this.engine.begin({ provider: target.relay.provider, model: target.model, sessionId, purpose: 'claude-native', messages: [], compareRoute:target.scenario?this.controls.policy?.compareRoute:undefined },trace)
      try {
        const headers: Record<string, string> = {
          'x-api-key': target.relay.apiKey,
          Authorization: 'Bearer ' + target.relay.apiKey,
          'anthropic-version': String(req.headers['anthropic-version'] || '2023-06-01'),
          'Content-Type': 'application/json',
        }
        if (typeof req.headers['anthropic-beta'] === 'string') headers['anthropic-beta'] = req.headers['anthropic-beta']
        const up = await this.sendUpstream(target.relay,target.relay.baseUrl + '/messages', {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.any([ac.signal, AbortSignal.timeout(120_000)]),
          headers,
          body: JSON.stringify({ ...payload, model: target.model, max_tokens }),
        })
        observeResponse(trace,up,target.relay)
        if (!up.ok || !up.body) {
          finish(null, 'error')
          res.writeHead(up.status || 502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'upstream_http_' + up.status } }))
          await up.body?.cancel().catch(() => {})
          return
        }
        if (payload?.stream === true) {
          res.writeHead(200, { 'Content-Type': up.headers.get('content-type') || 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' })
          const meter = new AnthropicFrameMeter()
          let stopReason = 'end_turn'
          for await (const raw of eventData(up.body, chunk => res.write(chunk))) {
            try {
              const evt = JSON.parse(raw)
              meter.push(evt)
              if (evt?.type === 'message_delta' && evt.delta?.stop_reason) stopReason = String(evt.delta.stop_reason)
            } catch { meter.failed = true }
          }
          res.end()
          finish(meter.usage(), meter.failed || !meter.stopped ? 'error' : stopReason === 'max_tokens' ? 'max-tokens' : stopReason === 'tool_use' ? 'tool-calls' : 'stop')
        } else {
          const raw = await up.text()
          let parsed: any = null
          try { parsed = JSON.parse(raw) } catch {}
          if (parsed?.error || !Array.isArray(parsed?.content)) throw Error('invalid_response')
          const usage = anthropicUsage(parsed?.usage)
          finish(usage, parsed?.stop_reason === 'max_tokens' ? 'max-tokens' : parsed?.stop_reason === 'tool_use' ? 'tool-calls' : 'stop')
          res.writeHead(200, { 'Content-Type': 'application/json' }).end(raw)
        }
      } catch {
        finish(null, ac.signal.aborted ? 'aborted' : 'error')
        if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'upstream_unreachable' } }))
        else res.end()
      } finally {
        this.engine.disposeSession(sessionId)
      }
      return
    }

    // Path B: Full bidirectional OpenAI <-> Anthropic translation (with tools, tool_calls, real SSE & failover)
    const openAiTools = Array.isArray(payload?.tools)
      ? payload.tools.filter((t: any) => t?.name).map((t: any) => ({
          type: 'function',
          function: { name: String(t.name), description: typeof t.description === 'string' ? t.description : undefined, parameters: t.input_schema ?? { type: 'object', properties: {} } },
        }))
      : undefined
    const openAiBody: Record<string, unknown> = {
      model: target.model,
      messages: cleanMessages,
      max_tokens,
      stream: payload?.stream === true,
    }
    if (payload?.stream === true) openAiBody.stream_options = { include_usage: true }
    if (typeof payload?.temperature === 'number') openAiBody.temperature = payload.temperature
    if (typeof payload?.top_p === 'number') openAiBody.top_p = payload.top_p
    if (Array.isArray(payload?.stop_sequences) && payload.stop_sequences.length) openAiBody.stop = payload.stop_sequences
    if (openAiTools?.length) {
      openAiBody.tools = openAiTools
      const tc = payload?.tool_choice
      if (tc?.type === 'any') openAiBody.tool_choice = 'required'
      else if (tc?.type === 'auto') openAiBody.tool_choice = 'auto'
      else if (tc?.type === 'tool' && tc.name) openAiBody.tool_choice = { type: 'function', function: { name: String(tc.name) } }
    }

    const backups = this.relayStore.all().filter(r => r.id !== target.relay.id && r.inPool !== false && r.protocol !== 'anthropic')
    const candidates = [
      { relay: target.relay, model: target.model },
      ...backups.slice(0, 3).map(r => {
        const ms = effectiveRelayModels(r)
        return { relay: r, model: ms.includes(target.model) ? target.model : (r.defaultModel || ms[0] || target.model) }
      }),
    ]
    let finish: ReturnType<FuelEngine['begin']> = () => {}
    let used = candidates[0], up: Response | null = null
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]
      if(i>0 && this.skipBackup(sessionId,c))continue
      used = c
      const trace=attemptTrace(c.relay,c.relay.chatUrl)
      finish = this.engine.begin({ provider:c.relay.provider, model:c.model, sessionId, purpose:'claude-bridge', messages:[], compareRoute:target.scenario?this.controls.policy?.compareRoute:undefined },trace)
      try {
        const resp = await this.sendUpstream(c.relay,c.relay.chatUrl, {
          method: 'POST', redirect: 'error',
          signal: AbortSignal.any([ac.signal, AbortSignal.timeout(120_000)]),
          headers: { Authorization: 'Bearer ' + c.relay.apiKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...openAiBody, model: c.model }),
        })
        observeResponse(trace,resp,c.relay)
        if ((resp.status === 429 || resp.status >= 500) && i + 1 < candidates.length && !ac.signal.aborted) {
          void resp.body?.cancel().catch(() => {})
          // The attempt reached the transport. A failure does not establish zero upstream cost.
          finish(null, 'error'); finish = () => {}
          this.stats.failovers++
          this.controls.note('failover', `${c.relay.name}(${resp.status}) → ${candidates[i + 1].relay.name}`)
          continue
        }
        used = c; up = resp; break
      } catch {
        if (i + 1 < candidates.length && !ac.signal.aborted) {
          // The attempt reached the transport. A failure does not establish zero upstream cost.
          finish(null, 'error'); finish = () => {}
          this.stats.failovers++
          this.controls.note('failover', `${c.relay.name}(error) → ${candidates[i + 1].relay.name}`)
          continue
        }
      }
    }

    const msgId = 'msg_' + randomUUID().replace(/-/g, '').slice(0, 20)
    try {
      if (!up || !up.ok || !up.body) {
        await up?.body?.cancel().catch(() => {})
        finish(null, ac.signal.aborted ? 'aborted' : 'error')
        res.writeHead(up?.status || 502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: up ? 'upstream_http_' + up.status : 'upstream_unreachable' } }))
        return
      }
      if (payload?.stream === true) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' })
        const writeEvt = (name: string, data: unknown) => res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
        writeEvt('message_start', { type: 'message_start', message: { id: msgId, type: 'message', role: 'assistant', model: used.model, content: [], stop_reason: null, stop_sequence: null } })
        let lastUsage: Metered = null, finishReason = 'stop', terminal = false, streamError = false
        let nextBlockIdx = 0, textBlockIdx: number | null = null, thinkBlockIdx: number | null = null
        const toolBlocks = new Map<number, number>()
        for await (const raw of eventData(up.body)) {
            if (!raw) continue
            if (raw === '[DONE]') { terminal = true; continue }
            let chunk: any
            try { chunk = JSON.parse(raw) } catch { streamError = true; continue }
            if (chunk?.error) {
              streamError = true
              writeEvt('error', { type: 'error', error: { type: 'api_error', message: 'upstream_stream_error' } })
              continue
            }
            if (chunk?.usage) lastUsage = chatUsage(chunk.usage)
            const choice = chunk?.choices?.[0]
            if (!choice) continue
            if (choice.finish_reason) { finishReason = choice.finish_reason; terminal = true }
            const delta = choice.delta ?? {}
            if (typeof delta.reasoning_content === 'string' && delta.reasoning_content.length) {
              if (thinkBlockIdx === null) {
                thinkBlockIdx = nextBlockIdx++
                writeEvt('content_block_start', { type: 'content_block_start', index: thinkBlockIdx, content_block: { type: 'thinking', thinking: '' } })
              }
              writeEvt('content_block_delta', { type: 'content_block_delta', index: thinkBlockIdx, delta: { type: 'thinking_delta', thinking: delta.reasoning_content } })
            }
            if (typeof delta.content === 'string' && delta.content.length) {
              if (thinkBlockIdx !== null) {
                writeEvt('content_block_stop', { type: 'content_block_stop', index: thinkBlockIdx })
                thinkBlockIdx = null
              }
              if (textBlockIdx === null) {
                textBlockIdx = nextBlockIdx++
                writeEvt('content_block_start', { type: 'content_block_start', index: textBlockIdx, content_block: { type: 'text', text: '' } })
              }
              writeEvt('content_block_delta', { type: 'content_block_delta', index: textBlockIdx, delta: { type: 'text_delta', text: delta.content } })
            }
            if (Array.isArray(delta.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const tIdx = Number(tc.index ?? 0)
                let blk = toolBlocks.get(tIdx)
                if (blk === undefined) {
                  if (thinkBlockIdx !== null) { writeEvt('content_block_stop', { type: 'content_block_stop', index: thinkBlockIdx }); thinkBlockIdx = null }
                  if (textBlockIdx !== null) { writeEvt('content_block_stop', { type: 'content_block_stop', index: textBlockIdx }); textBlockIdx = null }
                  blk = nextBlockIdx++
                  toolBlocks.set(tIdx, blk)
                  writeEvt('content_block_start', { type: 'content_block_start', index: blk, content_block: { type: 'tool_use', id: tc.id || `toolu_${blk}`, name: tc.function?.name || 'tool', input: {} } })
                }
                if (typeof tc.function?.arguments === 'string' && tc.function.arguments.length) {
                  writeEvt('content_block_delta', { type: 'content_block_delta', index: blk, delta: { type: 'input_json_delta', partial_json: tc.function.arguments } })
                }
              }
            }
        }
        if (streamError || !terminal) {
          if (!streamError) writeEvt('error', { type: 'error', error: { type: 'api_error', message: 'incomplete_upstream_stream' } })
          res.end(); finish(null, 'error'); return
        }
        if (thinkBlockIdx !== null) writeEvt('content_block_stop', { type: 'content_block_stop', index: thinkBlockIdx })
        if (textBlockIdx !== null) writeEvt('content_block_stop', { type: 'content_block_stop', index: textBlockIdx })
        for (const blk of toolBlocks.values()) writeEvt('content_block_stop', { type: 'content_block_stop', index: blk })
        const stopReason = finishReason === 'tool_calls' ? 'tool_use' : finishReason === 'length' ? 'max_tokens' : 'end_turn'
        writeEvt('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: anthropicWireUsage(lastUsage) })
        writeEvt('message_stop', { type: 'message_stop' })
        res.end()
        finish(lastUsage, stopReason === 'max_tokens' ? 'max-tokens' : stopReason === 'tool_use' ? 'tool-calls' : 'stop')
      } else {
        const parsed: any = await up.json()
        if (parsed?.error || !parsed?.choices?.[0]?.message || typeof parsed.choices[0].message !== 'object') throw Error('invalid_response')
        const usage = chatUsage(parsed?.usage)
        const choice = parsed?.choices?.[0]
        const msg = choice?.message ?? {}
        const contentBlocks: any[] = []
        if (typeof msg.reasoning_content === 'string' && msg.reasoning_content) {
          contentBlocks.push({ type: 'thinking', thinking: msg.reasoning_content })
        }
        if (typeof msg.content === 'string' && msg.content) {
          contentBlocks.push({ type: 'text', text: msg.content })
        }
        if (Array.isArray(msg.tool_calls)) {
          for (const tc of msg.tool_calls) {
            let inputObj: Record<string, unknown> = {}
            try { inputObj = JSON.parse(tc.function?.arguments || '{}') } catch {}
            contentBlocks.push({ type: 'tool_use', id: tc.id || 'toolu_' + randomUUID().slice(0, 8), name: tc.function?.name || 'tool', input: inputObj })
          }
        }
        if (!contentBlocks.length) contentBlocks.push({ type: 'text', text: '' })
        const stopReason = choice?.finish_reason === 'tool_calls' || contentBlocks.some(b => b.type === 'tool_use')
          ? 'tool_use' : choice?.finish_reason === 'length' ? 'max_tokens' : 'end_turn'
        finish(usage, stopReason === 'max_tokens' ? 'max-tokens' : stopReason === 'tool_use' ? 'tool-calls' : 'stop')
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          id: msgId, type: 'message', role: 'assistant', model: used.model,
          content: contentBlocks, stop_reason: stopReason, stop_sequence: null,
          usage: anthropicWireUsage(usage),
        }))
      }
    } catch {
      finish(null, ac.signal.aborted ? 'aborted' : 'error')
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'upstream_unreachable' } }))
      else res.end()
    } finally {
      this.engine.disposeSession(sessionId)
    }
  }
}
