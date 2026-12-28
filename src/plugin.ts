import { existsSync, readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { FuelEngine, SettingsConflict, validateSettings } from './engine.js'
import { activateAndAutoUpgradePro, DEFAULT_BUY_PRO_URL, getLocalMachineId, verifyTicket } from './pro-upgrader.js'
import { checkReads, requestsFullText } from './reads.js'
import type { Decision, Execution, Outcome } from './reads.js'
import { localCheck } from './replay.js'
import { FuelStore } from './store.js'
import { tapStream } from './stream.js'
import type { Chunk } from './stream.js'

type Session = { id: string; header?: { cwd?: string } }
type Event = Parameters<FuelEngine['event']>[1]
type Request = Parameters<FuelEngine['begin']>[0]
type Dispose = () => void
type Peer = { principal: { kind: string }; signal?: AbortSignal }
type Handler = (req: IncomingMessage, res: ServerResponse, peer?: Peer) => void | Promise<void>

interface Context {
  profileContext: { dir: string }
  effect(callback: () => Dispose): void
  on(name: 'session/event', callback: (session: Session, event: Event) => void): Dispose
  on(name: 'session/disposed', callback: (session: Session) => void): Dispose
  on(name: 'agent/pre-step', callback: (event: { agent: { session: Session }; messages: Request['messages'] }, next: () => Promise<unknown>) => Promise<unknown>): Dispose
  on(name: 'tools/post-execute', callback: (exec: Execution, result: Outcome, next: () => Promise<Decision>) => Promise<Decision>): Dispose
  on(name: 'llm/stream', callback: (request: Request, next: () => AsyncIterable<Chunk>) => AsyncIterable<Chunk>): Dispose
  inject(names: ['webServer', 'connection'], callback: (context: Context & {
    webServer: { register(route: { path: string; kind: 'exact'; auth: 'required'; handler: Handler }): Dispose }
    connection: { admit(req: IncomingMessage): { rejection: number } | { peer: Peer } }
  }) => void): void
}

export const name = 'dsh-fuel'
export const inject = ['profileContext']

function localRequest(req: IncomingMessage) {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) return false
  if (Object.keys(req.headers).some(key => key === 'forwarded' || key === 'via' || key.startsWith('x-forwarded-'))) return false
  return /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? '')
}

function send(res: ServerResponse, status: number, body: string | Buffer, type: string) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'",
    'Referrer-Policy': 'no-referrer',
  })
  res.end(body)
}

function json(res: ServerResponse, status: number, data: unknown) {
  send(res, status, JSON.stringify(data), 'application/json; charset=utf-8')
}

async function readJsonBody(req: IncomingMessage, max = 65_536): Promise<unknown> {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > max) { req.resume(); throw new Error('body too large') }
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function registerWeb(ctx: Parameters<Parameters<Context['inject']>[1]>[0], engine: FuelEngine) {
  const guard = (handler: Handler): Handler => (req, res, peer) => {
    if (!localRequest(req)) { json(res, 403, { error: 'local_only' }); return }
    if (peer?.signal?.aborted) { json(res, 401, { error: 'session_ended' }); return }
    const admission = peer === undefined ? ctx.connection.admit(req) : { peer }
    if ('rejection' in admission) { json(res, admission.rejection, { error: 'harness_auth_required' }); return }
    if (admission.peer?.principal?.kind !== 'owner') { json(res, 403, { error: 'owner_required' }); return }
    if (admission.peer.signal?.aborted) { json(res, 401, { error: 'session_ended' }); return }
    return handler(req, res, admission.peer)
  }
  const register = (path: string, handler: Handler) =>
    ctx.effect(() => ctx.webServer.register({ path: '/dsh-fuel' + path, kind: 'exact', auth: 'required', handler: guard(handler) }))

  for (const [path, file, type] of [
    ['', 'index.html', 'text/html'],
    ['/styles.css', 'styles.css', 'text/css'],
    ['/contact-qr.png', 'contact-qr.png', 'image/png'],
    ['/summary.js', 'summary.js', 'text/javascript'],
    ['/panel.js', 'panel.js', 'text/javascript'],
    ['/glass.js', 'glass.js', 'text/javascript'],
    ['/glass.css', 'glass.css', 'text/css'],
  ]) {
    const content = readFileSync(new URL('../web/' + file, import.meta.url))
    register(path, (req, res) => req.method === 'GET'
      ? send(res, 200, content, (type.startsWith('image/') ? type : type + '; charset=utf-8')) : json(res, 405, { error: 'method' }))
  }

  let upgradedInfo: { version: string; tier: string; org: string | null } | null = null

  // Free Edition License & Auto-Upgrade-to-Pro Endpoint
  register('/license', async (req, res) => {
    const origin = req.headers.origin
    if ((origin !== undefined && !['http://', 'https://'].some(s => origin === s + req.headers.host)) ||
      req.headers['x-dsh-fuel'] !== '1') {
      json(res, 403, { error: 'same_origin_required' })
      return
    }
    if (req.method === 'GET') {
      // Check if an upgraded ticket already exists on disk (waiting for restart)
      let pendingTicket = null
      const proDb = join(ctx.profileContext.dir, 'dsh-fuel-pro', 'telemetry.sqlite')
      if (existsSync(proDb)) {
        try {
          const st = new FuelStore(proDb)
          try { pendingTicket = verifyTicket(st.setting<string>('license_key')) } finally { st.close() }
        } catch {}
      }
      json(res, 200, {
        edition: 'free-open-source',
        tier: 'free',
        active: false,
        reason: upgradedInfo ? 'upgraded_restart_required' : 'unactivated',
        buyUrl: process.env.FUEL_BUY_PRO_URL || DEFAULT_BUY_PRO_URL,
        machineHint: getLocalMachineId().slice(0, 12),
        upgraded: Boolean(upgradedInfo),
        upgradedInfo,
        pendingTicket: pendingTicket?.active ? { tier: pendingTicket.tier, org: pendingTicket.org } : null,
      })
      return
    }
    if (req.method === 'POST' && req.headers['content-type'] === 'application/json') {
      let body: Record<string, unknown>
      try { body = await readJsonBody(req, 8192) as Record<string, unknown> } catch { json(res, 400, { error: 'invalid' }); return }
      if (body?.op === 'activate' && typeof body.key === 'string') {
        const result = await activateAndAutoUpgradePro({
          code: body.key,
          profileDir: ctx.profileContext.dir,
          serverUrl: typeof body.serverUrl === 'string' ? body.serverUrl : undefined,
        })
        if (!result.ok) {
          json(res, 400, { error: result.error, message: result.message })
          return
        }
        upgradedInfo = { version: result.version || '1.0.0', tier: result.tier || 'pro', org: result.org ?? null }
        json(res, 200, result)
        return
      }
      json(res, 400, { error: 'invalid' })
      return
    }
    json(res, 405, { error: 'method' })
  })

  // Core Free Telemetry & Settings Endpoint
  register('/api', async (req, res) => {
    const sameOrigin = req.headers.origin === undefined
      || ['http://', 'https://'].some(scheme => req.headers.origin === scheme + req.headers.host)
    if (!sameOrigin || req.headers['x-dsh-fuel'] !== '1') {
      json(res, 403, { error: 'same_origin_required' })
      return
    }
    if (req.method === 'GET') {
      try {
        const params = new URL(req.url ?? '/dsh-fuel/api', 'http://localhost').searchParams
        if (params.get('check') === 'replay') {
          json(res, 200, { ...localCheck(), checks: checkReads() })
          return
        }
        const rawSession = params.get('session') ?? ''
        const session = /^([a-f0-9]{64}|unattributed)$/.test(rawSession) ? rawSession : undefined
        const rawTurn = params.get('turn')
        const turn = rawTurn && /^\d{1,12}$/.test(rawTurn) ? Number(rawTurn) : undefined
        const rawPeriod = params.get('period')
        const period = rawPeriod === 'day' || rawPeriod === 'month' || rawPeriod === 'all' ? rawPeriod : undefined
        const model = params.get('model') ?? ''
        const bucket = params.get('bucket') ?? ''
        const tag = req.headers['x-fuel-revision']
        const poll = engine.poll(typeof tag === 'string' ? tag : undefined, session, turn, period, {
          model: /^[a-zA-Z0-9_.:/@-]{1,321}$/.test(model) ? model : undefined,
          bucket: /^\d{1,15}$/.test(bucket) ? Number(bucket) : undefined,
        })
        res.setHeader('X-Fuel-Revision', poll.tag)
        if (poll.body === null) send(res, 204, '', 'application/json')
        else json(res, 200, poll.body)
      } catch { json(res, 503, { error: 'store_unavailable' }) }
      return
    }
    if (req.method === 'PUT' && req.headers['content-type'] === 'application/json') {
      let desired: ReturnType<typeof validateSettings>
      try { desired = validateSettings(await readJsonBody(req)) }
      catch { json(res, 400, { error: 'invalid_settings' }); return }
      const raw = req.headers['x-fuel-settings-revision']
      if (raw !== undefined && (typeof raw !== 'string' || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)))) {
        json(res, 400, { error: 'invalid_revision' })
        return
      }
      const expected = raw === undefined ? undefined : Number(raw)
      try {
        const saved = engine.configure(desired, expected, { rejectUnversionedShorten: true })
        res.setHeader('X-Fuel-Settings-Revision', String(engine.settingsRevision))
        json(res, 200, saved)
      } catch (error) {
        if (error instanceof SettingsConflict) {
          json(res, 409, { error: 'settings_changed', reason: error.reason, settingsRevision: error.currentRevision })
          return
        }
        json(res, 503, { error: 'store_unavailable' })
      }
      return
    }
    json(res, 405, { error: 'method' })
  })
}

export function apply(ctx: Context) {
  const store = new FuelStore(join(ctx.profileContext.dir, 'dsh-fuel', 'telemetry.sqlite'))
  const engine = new FuelEngine(store)
  const sessionVerbatim = new Map<string, boolean>()

  ctx.effect(() => () => { store.close() })
  ctx.inject(['webServer', 'connection'], web => registerWeb(web, engine))

  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') sessionVerbatim.delete(session.id)
    try { engine.event(session.id, event) } catch {}
  })
  ctx.on('session/disposed', session => {
    sessionVerbatim.delete(session.id)
    engine.disposeSession(session.id)
  })
  ctx.on('agent/pre-step', async (event, next) => {
    const sid = event.agent.session.id
    if (event.messages.length) {
      const last = event.messages.at(-1) as { role?: string; content?: unknown } | undefined
      if (last?.role === 'user') {
        const c = last.content
        const txt = typeof c === 'string' ? c : Array.isArray(c) ? c.map((x: any) => typeof x?.text === 'string' ? x.text : '').join('\n') : ''
        if (requestsFullText(txt)) sessionVerbatim.set(sid, true)
      }
    }
    try { engine.classify(sid, event.messages) } catch {}
    return next()
  })
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (exec.name !== 'read') return decision
    const sid = exec.agent?.session?.id ?? ''
    if (sessionVerbatim.get(sid)) return decision
    try { return await engine.postVerified(exec, result, decision) } catch { return decision }
  })
  ctx.on('llm/stream', (request, next) => {
    try {
      const complete = engine.begin(request)
      return tapStream(next, (usage, reason, status, frames) => {
        try { complete(usage, reason, status, frames) } catch {}
      }, (gap, frames) => {
        try { complete(null, gap === 'cancelled' ? 'aborted' : 'error', gap, frames) } catch {}
      })
    } catch { return next() }
  })
}
