import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { FuelStore } from '../dist/store.js'
import { FuelEngine, IncrementalMismatchError } from '../dist/engine.js'
import { account } from '../dist/accounting.js'
import { verifyActivityEquivalence, verifyTotalsEquivalence } from '../dist/incremental.js'

const DAY = 86_400_000
const HOUR = 3_600_000

function makeCall(id, at, opts = {}) {
  const {
    session = 's1', turn = 1, provider = 'deepseek', model = 'flash',
    usage = account({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 50, cacheWriteTokens: 10 }),
    usd = 0.01, hitDrop = false, contextGrowth = null,
  } = opts
  return { id, session, turn, at, kind: 'call', data: { provider, model, usage, usd, hitDrop, contextGrowth, changes: [] } }
}

function assertExactMatch(store, now, periods = ['day', 'month', 'all'], filters = [{}]) {
  const base = new FuelEngine(store, false, { incremental: 'off' })
  const cand = new FuelEngine(store, false, { incremental: 'candidate' })
  const shadow = new FuelEngine(store, false, { incremental: 'shadow', strictVerify: true })
  const origNow = Date.now
  Date.now = () => now
  try {
    for (const period of periods) {
      for (const filter of filters) {
        const aBase = base.activity(period, now, filter)
        const aCand = cand.activity(period, now, filter)
        const aShadow = shadow.activity(period, now, filter)
        const diff1 = verifyActivityEquivalence(aBase, aCand)
        assert.equal(diff1, null, `activity candidate mismatch (${period}, ${JSON.stringify(filter)}): ${diff1}`)
        const diff2 = verifyActivityEquivalence(aBase, aShadow)
        assert.equal(diff2, null, `activity shadow mismatch (${period}, ${JSON.stringify(filter)}): ${diff2}`)

        const sBase = base.snapshot(undefined, undefined, period, filter)
        const sCand = cand.snapshot(undefined, undefined, period, filter)
        const sShadow = shadow.snapshot(undefined, undefined, period, filter)
        const snapDiff = verifyActivityEquivalence(sBase.activity, sCand.activity)
        assert.equal(snapDiff, null, `snapshot activity mismatch (${period}): ${snapDiff}`)
        assert.equal(verifyActivityEquivalence(sBase.activity, sShadow.activity), null)
        for (let i = 0; i < sBase.budget.length; i++) {
          assert.equal(sCand.budget[i].scope, sBase.budget[i].scope)
          assert.equal(sCand.budget[i].tokens, sBase.budget[i].tokens, `budget[${i}].tokens`)
          assert.equal(sCand.budget[i].missingUsage, sBase.budget[i].missingUsage, `budget[${i}].missingUsage`)
          assert.equal(sCand.budget[i].incomplete, sBase.budget[i].incomplete, `budget[${i}].incomplete`)
          assert.equal(sCand.budget[i].risk, sBase.budget[i].risk, `budget[${i}].risk`)
          if (sBase.budget[i].usd === null) assert.equal(sCand.budget[i].usd, null)
          else assert.ok(Math.abs(sCand.budget[i].usd - sBase.budget[i].usd) <= 1e-12)
        }
      }
    }
    return cand.incrementalDiagnostics
  } finally {
    Date.now = origNow
  }
}

test('default mode off creates no rollup tables or triggers', t => {
  const store = new FuelStore(':memory:')
  t.after(() => store.close())
  const engine = new FuelEngine(store)
  store.put(makeCall('c1', Date.now() - 1000))
  engine.snapshot(undefined, undefined, 'all')
  const objs = store.dbHandle.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'fuel_rollup%'").all()
  assert.equal(objs.length, 0)
  assert.equal(engine.incrementalDiagnostics.mode, 'off')
})

test('duplicate id, same-ms append, late backfill, missing usage, legal zero, missing price, cache denominator', t => {
  const store = new FuelStore(':memory:')
  t.after(() => store.close())
  const now = Date.UTC(2026, 11, 15, 10, 30, 0)
  const h0 = Math.floor(now / HOUR) * HOUR

  // Duplicate ID must be ignored
  assert.equal(store.put(makeCall('dup', h0 - 2 * HOUR + 500, { session: 'sa', turn: 1, usd: 0.05 })), true)
  assert.equal(store.put(makeCall('dup', h0 - 2 * HOUR + 500, { session: 'sa', turn: 1, usd: 0.05 })), false)

  // Same-ms append with tie-breaking on rowid (turn=2 overrides turn=1; dropTurn/growthTurn preserve latest)
  store.put(makeCall('sm1', h0 - HOUR + 100, { session: 'sa', turn: 1, model: 'alpha', hitDrop: true, contextGrowth: 0.40, usd: 0.02 }))
  store.put(makeCall('sm2', h0 - HOUR + 100, { session: 'sa', turn: 2, model: 'beta', hitDrop: false, contextGrowth: null, usd: 0.03 }))
  // Auxiliary call turn=0 after turn=2 should NOT overwrite task turn/model
  store.put(makeCall('aux', h0 - HOUR + 200, { session: 'sa', turn: 0, model: 'aux-model', usd: 0 }))

  // Missing usage (null) and missing price (null) must NEVER become zero
  store.put(makeCall('miss', h0 - 3 * HOUR + 10, { session: 'sb', turn: 1, usage: null, usd: null, model: 'gamma' }))
  // Legal zero usage and legal zero cost ($0.00) must stay reported & priced!
  store.put(makeCall('zero', h0 - 3 * HOUR + 20, {
    session: 'sc', turn: 1, model: 'zero-m',
    usage: account({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 }),
    usd: 0,
  }))
  // Mixed cacheReadTokens null vs non-null tests cachePrompt denominator exactness
  store.put(makeCall('nocache', h0 - 2 * HOUR + 1000, {
    session: 'sd', turn: 1, model: 'alpha',
    usage: account({ inputTokens: 200, outputTokens: 50 }), // read is null -> must NOT add to cachePrompt
    usd: 0.04,
  }))
  store.put(makeCall('withcache', h0 - 2 * HOUR + 2000, {
    session: 'sd', turn: 2, model: 'alpha',
    usage: account({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 300 }), // prompt=400 -> cacheHitRate = 300/400 = 0.75
    usd: null,
  }))

  // First check before backfill
  let diag = assertExactMatch(store, now, ['day', 'month', 'all'], [{}, { model: 'deepseek/alpha' }, { model: 'deepseek/zero-m' }, { model: 'deepseek/gamma' }])
  assert.ok(diag.candidateHits > 0)

  // Late backfill arriving into an already-rolled-up older hour (including same-ms earlier row)
  store.put(makeCall('backfill-old', h0 - 5 * HOUR + 123, { session: 'sa', turn: 9, model: 'old-model', usd: 0.11, contextGrowth: 0.5 }))
  store.put(makeCall('backfill-edge-right', now - 10, { session: 'se', turn: 1, model: 'alpha', usd: 0.01 }))

  // Check bucket drilldown and route filters
  const ref = new FuelEngine(store, false, { incremental: 'off' }).activity('day', now)
  const nonEmptyBucket = ref.buckets.find(b => b.calls > 0)
  assert.ok(nonEmptyBucket)
  assertExactMatch(store, now, ['day', 'month', 'all'], [{}, { model: 'deepseek/alpha' }, { bucket: nonEmptyBucket.at }, { model: 'deepseek/alpha', bucket: nonEmptyBucket.at }])

  // Explicit semantic checks on zero vs missing
  const candEngine = new FuelEngine(store, false, { incremental: 'candidate' })
  const zeroAct = candEngine.activity('all', now, { model: 'deepseek/zero-m' })
  assert.equal(zeroAct.totals.callCount, 1)
  assert.equal(zeroAct.totals.reportedCalls, 1)
  assert.equal(zeroAct.totals.missingUsage, 0)
  assert.equal(zeroAct.totals.unpricedCalls, 0)
  assert.equal(zeroAct.totals.estimatedUsd, 0)
  assert.equal(zeroAct.totals.cacheHitRate, null)

  const missAct = candEngine.activity('all', now, { model: 'deepseek/gamma' })
  assert.equal(missAct.totals.callCount, 1)
  assert.equal(missAct.totals.reportedCalls, 0)
  assert.equal(missAct.totals.missingUsage, 1)
  assert.equal(missAct.totals.unpricedCalls, 1)
  assert.equal(missAct.totals.estimatedUsd, null)

  const sdAct = candEngine.activity('all', now, { model: 'deepseek/alpha' })
  const sdSess = sdAct.sessions.find(s => s.session === 'sd')
  assert.ok(sdSess)
  assert.equal(sdSess.cachePrompt, 400)
  assert.equal(sdSess.read, 300)
  assert.equal(sdSess.cacheHitRate, 0.75)
  assert.equal(sdSess.estimatedUsd, null)
  assert.equal(sdSess.knownUsd, 0.04)
})

test('retention ms edges, future timestamps, cross-day/month, DST, and >45-day 7-day buckets', t => {
  const prevTz = process.env.TZ
  process.env.TZ = 'America/New_York'
  t.after(() => { if (prevTz === undefined) delete process.env.TZ; else process.env.TZ = prevTz })

  const store = new FuelStore(':memory:')
  t.after(() => store.close())
  // Across US DST spring-forward (2026-03-08 has 23 hours)
  const dstNow = new Date(2026, 2, 9, 0, 50).getTime()
  store.put(makeCall('d1', dstNow - 2 * DAY, { usd: 0.02 }))
  store.put(makeCall('d2', dstNow - HOUR, { usd: 0.04 }))
  store.put(makeCall('d3', dstNow, { usd: 0.01 }))
  store.put(makeCall('d4-future', dstNow + 1, { usd: 0.99 }))
  assertExactMatch(store, dstNow, ['day', 'month', 'all'])
  assertExactMatch(store, dstNow - HOUR, ['day', 'month', 'all'])

  // Advance clock by 1ms -> future row becomes visible automatically
  assertExactMatch(store, dstNow + 1, ['day', 'month', 'all'])

  // > 45 days span triggers 7-day buckets on period='all'
  const engineCfg = new FuelEngine(store, false, { incremental: 'off' })
  engineCfg.configure({ ...engineCfg.settings, retentionDays: 90, budgets: { day: { tokens: 500 }, month: { usd: 1 } } })
  store.put(makeCall('old60', dstNow - 60 * DAY + 1234, { usd: 0.05 }))
  assertExactMatch(store, dstNow, ['day', 'month', 'all'])

  // Exact retention millisecond boundary (cutoff = now - 1 day)
  let edgeNow = Date.UTC(2026, 11, 12, 10, 5, 0, 500)
  const s2 = new FuelStore(':memory:')
  t.after(() => s2.close())
  const cfg2 = new FuelEngine(s2, false, { incremental: 'off' })
  const orig = Date.now
  Date.now = () => edgeNow
  try {
    cfg2.configure({ ...cfg2.settings, retentionDays: 1 })
  } finally { Date.now = orig }
  s2.put(makeCall('edge-in', edgeNow - DAY, { usd: 0.01 }))
  s2.put(makeCall('edge-cur', edgeNow, { usd: 0.02 }))
  s2.put(makeCall('edge-fut', edgeNow + 1, { usd: 0.03 }))
  assertExactMatch(s2, edgeNow, ['day', 'month', 'all'])
  assertExactMatch(s2, edgeNow + 1, ['day', 'month', 'all'])
})

test('external SQLite connection INSERT/UPDATE/DELETE, active transaction, rollback, and restart reuse', t => {
  const dir = mkdtempSync(join(tmpdir(), 'fuel-inc-ext-'))
  const file = join(dir, 'telemetry.sqlite')
  const now = Date.UTC(2026, 11, 18, 12, 0, 0)

  const store1 = new FuelStore(file)
  const store2 = new FuelStore(file)
  let reopened
  t.after(() => {
    try { reopened?.close() } catch {}
    try { store2.close() } catch {}
    try { store1.close() } catch {}
    rmSync(dir, { recursive: true, force: true })
  })

  store1.put(makeCall('a1', now - 3 * HOUR, { usd: 0.1 }))
  store1.put(makeCall('a2', now - 2 * HOUR, { usd: 0.2 }))
  const cand1 = new FuelEngine(store1, false, { incremental: 'candidate' })
  assert.equal(cand1.activity('all', now).totals.callCount, 2)
  assert.equal(cand1.incrementalDiagnostics.rebuilds, 1)

  // External connection INSERT -> incremental catch-up WITHOUT full rebuild!
  store2.put(makeCall('ext-ins', now - HOUR, { usd: 0.3 }))
  assert.equal(cand1.activity('all', now).totals.callCount, 3)
  assert.equal(cand1.incrementalDiagnostics.rebuilds, 1, 'external INSERT should catch up incrementally, not rebuild')
  assertExactMatch(store1, now)

  // External connection UPDATE -> AFTER UPDATE trigger marks dirty -> rebuilds cleanly
  store2.dbHandle.prepare("UPDATE events SET at = ? WHERE id = 'a1'").run(now - 30 * 60 * 1000)
  const afterUpdate = cand1.activity('day', now)
  assert.equal(afterUpdate.totals.callCount, 3)
  assert.equal(cand1.incrementalDiagnostics.rebuilds, 2, 'external UPDATE must trigger rebuild')
  assertExactMatch(store1, now)

  // External connection DELETE / prune -> AFTER DELETE trigger marks dirty -> rebuilds cleanly
  store2.prune(now - 90 * 60 * 1000)
  assert.equal(cand1.activity('all', now).totals.callCount, 2)
  assert.equal(cand1.incrementalDiagnostics.rebuilds, 3, 'external DELETE must trigger rebuild')
  assertExactMatch(store1, now)

  // Active transaction read-your-own-writes + rollback must NOT pollute rollup
  assert.throws(() => {
    store1.writeTransaction(() => {
      store1.put(makeCall('tx-temp', now - 1000, { usd: 9.99 }))
      // Inside active transaction, candidate falls back to raw scan and sees uncommitted row
      const inTx = cand1.activity('all', now)
      assert.equal(inTx.totals.callCount, 3)
      throw new Error('intentional-rollback')
    })
  }, /intentional-rollback/)
  assert.equal(cand1.activity('all', now).totals.callCount, 2)
  assertExactMatch(store1, now)

  // Restart persistence: closing and reopening reuses persisted rollup with 0 rebuilds!
  store2.close()
  store1.close()
  reopened = new FuelStore(file)
  const cand2 = new FuelEngine(reopened, false, { incremental: 'candidate' })
  assert.equal(cand2.activity('all', now).totals.callCount, 2)
  assert.equal(cand2.incrementalDiagnostics.rebuilds, 0, 'reopen must reuse persisted rollup without rebuild')
  reopened.put(makeCall('after-reopen', now - 500, { usd: 0.05 }))
  assert.equal(cand2.activity('all', now).totals.callCount, 3)
  assert.equal(cand2.incrementalDiagnostics.rebuilds, 0)
  assertExactMatch(reopened, now)
})

test('shadow mode detects rollup corruption, throws in strictVerify, falls back safely otherwise', t => {
  const store = new FuelStore(':memory:')
  t.after(() => store.close())
  const now = Date.UTC(2026, 11, 18, 15, 0, 0)
  store.put(makeCall('k1', now - 3 * HOUR, { usd: 0.1 }))
  store.put(makeCall('k2', now - 2 * HOUR, { usd: 0.2 }))

  const strictShadow = new FuelEngine(store, false, { incremental: 'shadow', strictVerify: true })
  const safeShadow = new FuelEngine(store, false, { incremental: 'shadow', strictVerify: false })
  assert.equal(strictShadow.activity('all', now).totals.total, 360)

  // Deliberately tamper with the materialized rollup table to verify silent corruption is impossible
  store.dbHandle.exec('UPDATE fuel_rollup_route_hour SET total = total + 999')
  assert.throws(() => strictShadow.activity('all', now), IncrementalMismatchError)
  const safeResult = safeShadow.activity('all', now)
  assert.equal(safeResult.totals.total, 360, 'non-strict shadow must return authoritative raw result')
  assert.equal(safeShadow.incrementalDiagnostics.mismatches, 1)
  assert.match(safeShadow.incrementalDiagnostics.lastMismatch, /total/)
})

test('read-only SQLite connection falls back cleanly without error', async t => {
  const { IncrementalRollup } = await import('../dist/incremental.js')
  const dir = mkdtempSync(join(tmpdir(), 'fuel-inc-ro-'))
  const file = join(dir, 'ro.sqlite')
  const now = Date.UTC(2026, 11, 18, 12, 0, 0)
  const writer = new FuelStore(file)
  writer.put(makeCall('r1', now - 2 * HOUR, { usd: 0.05 }))
  writer.close()

  const rawRo = new DatabaseSync(file, { readOnly: true })
  const roStore = new FuelStore(file)
  t.after(() => {
    try { roStore.close() } catch {}
    try { rawRo.close() } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  // Read-only DB without rollup tables must refuse write, record fallback, and return null (triggering raw fallback)
  const roRollup = new IncrementalRollup(rawRo, 'candidate')
  assert.equal(roRollup.sync(), false)
  assert.equal(roRollup.diagnostics.fallbacks, 1)
  assert.ok(roRollup.diagnostics.lastFallbackReason)
  // Normal store still matches exactly
  assertExactMatch(roStore, now)
})

test('randomized adversarial fuzz: 120 mixed queries match raw scan identically', t => {
  const store = new FuelStore(':memory:')
  t.after(() => store.close())
  let seed = 0x12345678
  const rand = () => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return seed / 0x100000000 }
  const now = Date.UTC(2026, 11, 18, 16, 23, 45, 678)
  const providers = ['deepseek', 'openai', 'anthropic']
  const models = ['flash', 'reasoner', 'chat', 'zero']
  const sessions = Array.from({ length: 12 }, (_, i) => 'sess-' + i)

  store.writeTransaction(() => {
    for (let i = 0; i < 600; i++) {
      // Mix out-of-order timestamps, same-ms clusters, future timestamps, old expired rows
      const age = rand() < 0.05 ? -Math.floor(rand() * 5000) : Math.floor(rand() * 35 * DAY)
      const at = rand() < 0.1 ? now - Math.floor(age / 1000) * 1000 : now - age
      const provider = providers[Math.floor(rand() * providers.length)]
      const model = models[Math.floor(rand() * models.length)]
      const session = sessions[Math.floor(rand() * sessions.length)]
      const turn = rand() < 0.15 ? 0 : 1 + Math.floor(rand() * 5)
      const rKind = rand()
      let usage = null
      if (rKind > 0.12) {
        const isZero = model === 'zero' || rKind < 0.18
        const inputTokens = isZero ? 0 : Math.floor(rand() * 1500)
        const outputTokens = isZero ? 0 : Math.floor(rand() * 400)
        const cacheReadTokens = rand() < 0.3 ? undefined : (isZero ? 0 : Math.floor(rand() * 2000))
        const cacheWriteTokens = rand() < 0.5 ? undefined : (isZero ? 0 : Math.floor(rand() * 500))
        const reasoningTokens = rand() < 0.6 ? undefined : Math.floor(rand() * (outputTokens + 1))
        usage = account({ inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoningTokens })
      }
      const usd = usage === null || rand() < 0.2 ? null : (usage.total === 0 ? 0 : Number((usage.total * 0.0000123).toFixed(7)))
      const hitDrop = rand() < 0.1
      const contextGrowth = rand() < 0.2 ? Number((rand() * 0.8).toFixed(3)) : null
      store.put(makeCall('f-' + i, at, { session, turn, provider, model, usage, usd, hitDrop, contextGrowth }))
    }
  })

  const base = new FuelEngine(store, false, { incremental: 'off' })
  const cand = new FuelEngine(store, false, { incremental: 'candidate' })
  const shadow = new FuelEngine(store, false, { incremental: 'shadow', strictVerify: true })
  const periods = ['day', 'month', 'all']
  const orig = Date.now
  Date.now = () => now
  try {
    let checked = 0
    for (const period of periods) {
      const full = base.activity(period, now)
      const filters = [{}, ...full.routes.slice(0, 4).map(model => ({ model }))]
      const activeBuckets = full.buckets.filter(b => b.calls > 0)
      if (activeBuckets.length) {
        filters.push({ bucket: activeBuckets[0].at })
        filters.push({ bucket: activeBuckets.at(-1).at })
        if (full.routes[0]) filters.push({ model: full.routes[0], bucket: activeBuckets[0].at })
      }
      for (const filter of filters) {
        const aBase = base.activity(period, now, filter)
        const aCand = cand.activity(period, now, filter)
        assert.equal(verifyActivityEquivalence(aBase, aCand), null)
        assert.equal(verifyActivityEquivalence(aBase, shadow.activity(period, now, filter)), null)
        const sBase = base.snapshot(undefined, undefined, period, filter)
        const sCand = cand.snapshot(undefined, undefined, period, filter)
        assert.equal(verifyActivityEquivalence(sBase.activity, sCand.activity), null)
        for (let b = 2; b <= 3; b++) {
          assert.equal(verifyTotalsEquivalence('budget', { ...aBase.totals, total: sBase.budget[b].tokens, missingUsage: sBase.budget[b].missingUsage, estimatedUsd: sBase.budget[b].usd }, { ...aBase.totals, total: sCand.budget[b].tokens, missingUsage: sCand.budget[b].missingUsage, estimatedUsd: sCand.budget[b].usd }), null)
        }
        checked++
      }
    }
    assert.ok(checked >= 15)
  } finally {
    Date.now = orig
  }
})
