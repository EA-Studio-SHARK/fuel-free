import test from 'node:test'
import assert from 'node:assert/strict'
import { FuelEngine } from '../dist/engine.js'
import { FuelStore } from '../dist/store.js'
import { account } from '../dist/accounting.js'

test('a retained session, turn and budgets match the rolling window on both millisecond edges', t => {
  let now = Date.UTC(2026, 11, 12, 10, 5)
  t.mock.method(Date, 'now', () => now)
  const db = new FuelStore(':memory:')
  t.after(() => db.close())
  const engine = new FuelEngine(db)
  const day = 86_400_000
  engine.configure({ ...engine.settings, retentionDays: 1 })
  function add(id, at, tokens) {
    db.put({session:'s', turn:1, at, id, kind:'call', data:{
      model:'m', provider:'p', usage:account({inputTokens:tokens, outputTokens:0}), usd:null, changes:[]
    }})
  }
  add('expired', now-day, 11)
  add('current', now, 7)
  add('future', now+2, 19)
  let tag
  function check(total, ids) {
    const snapshot = engine.poll(tag, 's', 1, 'all')
    tag = snapshot.tag
    const {body} = snapshot
    assert.equal(body.activity.totals.total, total)
    assert.equal(body.sessionTotals.total, total)
    assert.equal(body.aggregate.total, total)
    assert.deepEqual(body.calls.map(row => row.id), ids)
    for (const scope of ['task','session']) assert.equal(body.budget.find(b => b.scope === scope).tokens, total)
  }
  check(18, ['expired','current'])
  now++
  check(7, ['current'])
  now++
  check(26, ['current','future'])
})

test('live prediction capture also respects the retention window', t => {
  let now = Date.UTC(2026, 11, 12, 10, 5)
  t.mock.method(Date, 'now', () => now)
  const db = new FuelStore(':memory:')
  t.after(() => db.close())
  const engine = new FuelEngine(db)
  const day = 86_400_000
  engine.configure({ ...engine.settings, retentionDays: 1 })
  // Seed expired historical samples just outside retention (> 1 day old)
  for (let i = 0; i < 6; i++) {
    db.put({ id: 'old-sample-' + i, session: 'old' + i, turn: 1, at: now - day - 10 - i, kind: 'sample', data: {
      provider: 'p', model: 'm', total: 5000, category: 'short', horizon: 2, calls: 2, medianCall: 2500, errors: {}, durationMs: 100
    }})
  }
  engine.event('live', { type: 'turn/start', seq: 1, time: now, data: { turn: 1 } })
  const finish = engine.begin({ provider: 'p', model: 'm', sessionId: 'live', messages: [{ role: 'user', content: 'hi' }] })
  finish(account({ inputTokens: 100, outputTokens: 20 }), 'stop')
  engine.event('live', { type: 'turn/end', seq: 2, time: now + 10, data: { turn: 1, reason: { kind: 'completed' } } })
  const samples = db.all({ kind: 'sample', since: now - day, until: now + 10 })
  assert.equal(samples.length, 1)
  // Because expired samples were excluded during capturePrediction, no calibration error was recorded from them.
  assert.deepEqual(samples[0].data.errors, {})
})
