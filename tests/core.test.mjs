import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { account, estimateCost, totals } from '../dist/accounting.js'
import { fingerprint, compare, simulate } from '../dist/cache.js'
import { forecast } from '../dist/forecast.js'
import { FuelStore } from '../dist/store.js'
import { tapStream } from '../dist/stream.js'

test('cache counters are disjoint and reasoning is included in output', () => {
  const usage = account({ inputTokens: 100, outputTokens: 50, cacheReadTokens: 400, cacheWriteTokens: 20, reasoningTokens: 12 })
  assert.deepEqual(usage, { uncached: 100, output: 50, read: 400, write: 20, reasoning: 12, prompt: 520, total: 570 })
  assert.equal(estimateCost(usage, { uncached: 1, output: 2, read: 0.5, write: 3 }), 0.00046)
  assert.equal(account({ inputTokens: 0, outputTokens: 0 }).read, null)
  assert.equal(account({ inputTokens: -1, outputTokens: 0 }), null)
  assert.equal(totals([{ usage, usd: 0.01 }, { usage: null, usd: null }]).estimatedUsd, null)
})

test('stream yields identical objects and accounts only the last usage snapshot once', async () => {
  const chunks = [
    { type: 'usage', usage: { inputTokens: 2, outputTokens: 1 } },
    { type: 'usage', usage: { inputTokens: 2, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  const saved = []
  async function* source() { yield* chunks }
  const output = await Array.fromAsync(tapStream(source, (usage, reason) => saved.push([usage.total, reason])))
  assert.deepEqual(saved, [[7, 'stop']])
  output.forEach((chunk, i) => assert.equal(chunk, chunks[i]))
})

test('stream cancellation records no unsettled usage and observer exceptions do not change output', async () => {
  let observed = 0
  async function* source() {
    yield { type: 'usage', usage: { inputTokens: 8, outputTokens: 1 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  for await (const chunk of tapStream(source, () => observed++)) { void chunk; break }
  assert.equal(observed, 0)
  assert.equal((await Array.fromAsync(tapStream(source, () => { throw new Error('disk') }))).length, 2)
})

test('prefix diagnostics distinguish structural changes from cache-cause hypotheses', () => {
  const hmac = Buffer.alloc(32)
  const common = { provider: 'deepseek', model: 'flash', tools: [{ name: 'a' }, { name: 'b' }] }
  const first = fingerprint(hmac, { ...common, messages: [{ role: 'system', content: 'sensitive text' }, { role: 'user', content: 'private prompt' }] })
  const appended = fingerprint(hmac, { ...common, messages: [{ role: 'system', content: 'sensitive text' }, { role: 'user', content: 'private prompt' }, { role: 'assistant', content: 'new' }] })
  const reordered = fingerprint(hmac, { ...common, tools: [...common.tools].reverse(), messages: [{ role: 'system', content: 'edited' }] })
  assert.equal(compare(first, appended).commonMessages, 2)
  assert.deepEqual(compare(first, reordered).changes, ['system_changed', 'tools_reordered', 'history_rewritten'])
  assert.equal(JSON.stringify(first).includes('sensitive'), false)
  assert.equal(simulate([], 100), null)
})

test('forecast uses cold start honestly and offers a calibrated range only with sufficient comparable outcomes', () => {
  const cold = forecast({ samples: [], consumed: 120, calls: [], limit: 500 })
  assert.equal(cold.total, null)
  assert.equal(cold.overBudgetProbability, null)
  const samples = Array.from({ length: 12 }, (_, i) => ({ horizon: 2, total: 180 + i * 10, calls: 2, medianCall: 90 + i * 5, calibrationError: i - 8 }))
  const prediction = forecast({ samples, consumed: 130, calls: [130], limit: 170 })
  assert.ok(prediction.total >= 130)
  assert.ok(prediction.interval[0] >= 130 && prediction.interval[0] <= prediction.total)
  assert.ok(prediction.interval[1] >= prediction.total)
  assert.ok(prediction.overBudgetProbability > 0.5)
})

test('SQLite reopens, deduplicates identities and persists settings', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-fuel-'))
  try {
    const file = join(dir, 'fuel.sqlite')
    let db = new FuelStore(file)
    const record = { id: 'key', session: 'local', turn: 1, at: 10, kind: 'tool', data: { code: 'test' } }
    assert.equal(db.put(record), true)
    assert.equal(db.put(record), false)
    db.setting('mode', 'suggest')
    db.close()
    db = new FuelStore(file)
    assert.deepEqual(db.all(), [record])
    assert.equal(db.setting('mode'), 'suggest')
    db.prune(11)
    assert.deepEqual(db.all(), [])
    db.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('real-time engine learns completed turns, tracks retries and evaluates persisted budgets', async () => {
  const { FuelEngine } = await import('../dist/engine.js')
  const db = new FuelStore(':memory:')
  try {
    const engine = new FuelEngine(db)
    const route = { provider: 'deepseek', model: 'flash' }
    const call = (id, n, reason = 'stop') => {
      engine.begin({ ...route, sessionId: id, messages: [] })(account({ inputTokens: n, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }), reason)
    }
    engine.configure({ mode: 'observe', retentionDays: 30, budgets: { task: { tokens: 500 } },
      pricing: { version: 'test-1', routes: { 'deepseek/flash': { uncached: 1, output: 2, read: 1, write: 1 } } } })
    let seq = 0
    const event = (id, type, data = {}) => engine.event(id, { type, seq: ++seq, time: Date.now(), data: { ...data, turn: 1 } })
    for (let index = 0; index < 12; index++) {
      const session = 'train-' + index
      event(session, 'turn/start')
      event(session, 'step/start', { step: 1 })
      call(session, 200)
      event(session, 'step/start', { step: 2 })
      call(session, 450)
      event(session, 'turn/end', { reason: { kind: 'completed' } })
    }
    event('active', 'turn/start')
    event('active', 'step/start', { step: 1 })
    const pending = engine.begin({ ...route, sessionId: 'active', messages: [] })
    const initial = engine.snapshot(engine.sessionId('active'), 1)
    assert.equal(initial.running, true)
    assert.equal(initial.prediction.total, 670)
    assert.equal(initial.budget[0].risk, 'at_risk')
    pending(account({ inputTokens: 240, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }), 'error')
    event('active', 'assistant/attempt')
    call('active', 290)
    const updated = engine.snapshot(engine.sessionId('active'), 1)
    assert.equal(updated.aggregate.total, 550)
    assert.equal(updated.budget[0].risk, 'exceeded')
    assert.equal(updated.retries, 1)
    assert.equal(updated.failedAttempts, 1)
    assert.equal(updated.calls[0].priceVersion, 'test-1')
    assert.ok(updated.aggregate.estimatedUsd > 0)
    const auxiliary = engine.begin({ ...route, sessionId: 'active', purpose: 'session-title', messages: [] })
    auxiliary(account({ inputTokens: 22, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 }), 'stop')
    const after = engine.snapshot(engine.sessionId('active'), 1)
    assert.equal(after.aggregate.total, 550)
    assert.equal(after.sessionTotals.total, 574)
    assert.equal(after.models[0].total, 574)
  } finally { db.close() }
})

test('cache scenarios require samples for each condition and weight by measured prompt size', () => {
  const rows = [
    { stable: true, read: 20, prompt: 20 },
    { stable: true, read: 30, prompt: 30 },
    { stable: true, read: 0, prompt: 50 },
    { stable: false, read: null, prompt: 200 },
  ]
  assert.deepEqual(simulate(rows, 200), { stable: { count: 3, hitRate: 0.5, estimatedRead: 100 }, changed: null })
})

test('activity periods in a UTC host use UTC cutoffs and sum settled historical calls without decoding fingerprints', async t => {
  const previous = process.env.TZ
  process.env.TZ = 'UTC'
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous })
  const { FuelEngine } = await import('../dist/engine.js')
  const db = new FuelStore(':memory:')
  try {
    const engine = new FuelEngine(db)
    const now = Date.parse('2026-12-11T14:37:00Z')
    const recorded = [
      ['2026-12-11T00:00:00Z', 40, 0.008],
      ['2026-12-11T14:23:15Z', 25, null],
      ['2026-12-10T22:00:00Z', 60, 0.01],
      ['2026-12-01T23:59:00Z', 35, 0.02],
      ['2026-11-30T23:59:00Z', 50, 0.03],
    ]
    for (const [time, total, usd] of recorded) {
      db.put({ id: time, at: Date.parse(time), session: 'fixture', turn: 1, kind: 'call',
        data: { usage: account({ inputTokens: total - 5, outputTokens: 5 }), usd, prefix: { raw: 'excluded' } } })
    }
    db.put({ id: 'tool', session: 'fixture', turn: 1, at: now - 1000, kind: 'tool', data: {} })
    const today = engine.activity('day', now)
    assert.equal(today.totals.total, 65)
    assert.equal(today.totals.callCount, 2)
    assert.equal(today.totals.estimatedUsd, null)
    assert.equal(today.buckets.length, 15)
    assert.deepEqual(today.buckets.filter(bucket => bucket.total).map(bucket => [bucket.at, bucket.total]), [
      [Date.parse('2026-12-11T00:00:00Z'), 40],
      [Date.parse('2026-12-11T14:00:00Z'), 25],
    ])
    assert.equal(engine.activity('month', now).totals.total, 160)
    assert.equal(engine.activity('all', now).totals.total, 210)
    assert.equal(JSON.stringify(today).includes('excluded'), false)
    assert.ok(today.since <= today.buckets[0].at)
  } finally { db.close() }
})
