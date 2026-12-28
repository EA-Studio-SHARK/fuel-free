import assert from 'node:assert/strict'
import test from 'node:test'
import { FuelEngine } from '../dist/engine.js'
import { FuelStore } from '../dist/store.js'
import { account } from '../dist/accounting.js'

function fixture(t, zone = 'Asia/Shanghai') {
  const before = process.env.TZ
  process.env.TZ = zone
  const db = new FuelStore(':memory:')
  t.after(() => {
    db.close()
    if (before === undefined) delete process.env.TZ
    else process.env.TZ = before
  })
  const engine = new FuelEngine(db)
  let id = 0
  const put = (at, tokens, usd, session = 'demo', turn = 1) => db.put({
    id: String(++id), at, session, turn, kind: 'call',
    data: { usage: tokens == null ? null : account({ inputTokens: tokens, outputTokens: 0 }),
      usd, provider: 'test', model: 'flash', prefix: { sensitive: 'redacted' }, changes: [] }
  })
  return { engine, put }
}

test('local midnight and month boundary match the budget, excluding future calls', t => {
  const { engine, put } = fixture(t)
  const now = Date.parse('2026-12-01T00:30:00+08:00')
  put(now - 1800001, 7, 0.01)
  put(now - 1800000, 13, 0.02)
  put(now + 1, 50, 0.1)
  for (const period of ['day','month']) {
    const a = engine.activity(period, now)
    assert.equal(a.totals.total, 13)
    assert.equal(a.buckets[0].at, now - 1800000)
    assert.equal(a.buckets[0].estimatedUsd, 0.02)
    assert.equal(a.timeZone, 'Asia/Shanghai')
  }
  const current = new Date().setHours(0,0,0,0)
  put(current, 20, 0.03)
  const snapshot = engine.snapshot(undefined, undefined, 'day')
  assert.equal(snapshot.budget[2].tokens, snapshot.activity.totals.total)
  assert.equal(snapshot.budget[2].usd, snapshot.activity.totals.estimatedUsd)
})

test('partial totals preserve missing values and separate auxiliary calls from the last task', t => {
  const { engine, put } = fixture(t)
  const now = Date.now()
  put(now - 5000, 2, 0.01, 'abc', 7)
  put(now - 4000, 3, null, 'abc', 0)
  put(now - 3000, null, null, 'other')
  const a = engine.activity('all', now)
  assert.equal(a.sessions.length, 2)
  assert.equal(a.sessions[0].reportedCalls, 0)
  assert.equal(a.sessions[1].turn, 7)
  assert.equal(a.sessions[1].total, 5)
  assert.equal(a.sessions[1].estimatedUsd, null)
  assert.equal(a.sessions[1].knownUsd, 0.01)
  assert.equal(a.models[0].total, 5)
  assert.equal(JSON.stringify(a).includes('redacted'), false)
  assert.equal(engine.snapshot('abc', 7).aggregate.total, 2)
})

test('local calendar days stay aligned across daylight saving changes', t => {
  const { engine, put } = fixture(t, 'America/New_York')
  const now = new Date(2026, 2, 9, 0, 50).getTime()
  put(now - 3600000, 120, 0.04)
  put(now, 42, 0.01)
  const month = engine.activity('month', now)
  assert.deepEqual(month.buckets.slice(-2).map(b => [new Date(b.at).getHours(), b.total]), [[0,120],[0,42]])
  assert.equal(engine.activity('day', now - 3600000).buckets.length, 23)
})

test('alert deep links preserve the affected turn, even when newer calls exist', t => {
  const { engine,put } = fixture(t)
  const now = Date.now()
  const usage = account({inputTokens:75,outputTokens:25})
  for (const turn of [1,2]) engine.store.put({id:'flag'+turn, session:'demo', turn, at:now-5000+turn, kind:'call',
    data:{provider:'test',model:'flash',usage,usd:0.1,contextGrowth:turn===1?0.42:null,hitDrop:turn===2}})
  put(now,50,0.3,'demo',3)
  const a = engine.activity('all',now)
  const row = a.sessions[0]
  assert.deepEqual([row.growthTurn,row.dropTurn,row.turn],[1,2,3])
  assert.equal(row.total,250)
  assert.equal(row.estimatedUsd,0.5)
  assert.equal(a.buckets.reduce((sum,b) => sum+b.total,0),a.totals.total)
})

test('retention and missing data do not yield an apparently complete budget', t => {
  const {engine,put} = fixture(t)
  const now = Date.now()
  engine.configure({...engine.settings,retentionDays:1,budgets:{day:{usd:2},month:{tokens:200}}})
  put(now-2*86400000,1000,15)
  put(now,null,null)
  const s=engine.snapshot(undefined,undefined,'all')
  assert.equal(s.activity.totals.callCount,1)
  assert.equal(s.activity.totals.estimatedUsd,null)
  assert.ok(s.budget[2].incomplete)
  assert.ok(s.budget[3].incomplete)
})
