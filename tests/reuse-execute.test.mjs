import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeModuleExports, ReuseStore, ReuseEngine, executeAnalysis, fingerprintSource } from '../dist/reuse/index.js'

function fixture(t) {
  const store = new ReuseStore(':memory:')
  t.after(() => store.close())
  const calls = []
  const job = {
    agent: { agentId:'A', org:'org', workspaceId:'repo', department:'dev', clearance:'team' },
    policy: { org:'org', workspaceId:'repo', departments:['dev'], clearance:'team' },
    revision:'symbols/1', ttlMs:60000,
    modules:[
      {path:'app.ts', source:'export const app = 1', requires:['lib.ts']},
      {path:'lib.ts', source:'export const lib = 1', requires:['base.ts']},
      {path:'other.ts', source:'export const other = 1', requires:[]},
      {path:'base.ts', source:'export const base = 1', requires:[]},
    ],
    analyze(path, source, upstream) {
      calls.push(path)
      return { symbols:[...fingerprintSource(path,source).symbols,
        ...Array.from(upstream.values()).flatMap(s => s.symbols)] }
    },
  }
  return { job, store, calls, engine:new ReuseEngine(store), run:() => executeAnalysis(store,job) }
}

test('50 sequential agents share results, then only three affected modules execute', t => {
  const {job,run,calls,engine} = fixture(t)
  const first = run()
  assert.equal(first.computed.length,4)
  for (let i=1; i<50; i++) {
    job.agent.agentId = 'agent-'+i
    const next = run()
    assert.equal(next.reused.length,4)
    assert.deepEqual(next.results,first.results)
  }
  assert.equal(calls.length,4)
  assert.equal(engine.metrics().totalInheritances,196)
  assert.equal(engine.metrics().verifiedAvoidedTokens,0)
  job.modules[3].source = 'export const changed = 1'
  const after = run()
  assert.deepEqual(after.computed,['base.ts','lib.ts','app.ts'])
  assert.deepEqual(after.reused,['other.ts'])
  assert.ok(after.results.get('app.ts').payload.symbols.includes('changed'))
  assert.equal(run().computed.length,0)
})

test('a changed edge or revision invalidates even with identical source', t => {
  const {job,run} = fixture(t)
  run()
  job.modules[1].requires = []
  assert.deepEqual(run().computed,['lib.ts','app.ts'])
  job.revision = 'symbols/2'
  assert.equal(run().computed.length,4)
})

test('denied contexts cannot execute or read, organizations are isolated', t => {
  const {job,run,calls} = fixture(t)
  run()
  for (const override of [{org:'other'},{department:'sales'},{workspaceId:'two'},{clearance:'public'},{clearance:'unknown'}]) {
    const original = job.agent
    job.agent = {...original,...override}
    assert.throws(run,/denied/)
    job.agent = original
  }
  assert.equal(calls.length,4)
  job.policy.org = job.agent.org = 'other'
  assert.equal(run().computed.length,4)
  job.policy.org = job.agent.org = 'org'
  assert.equal(run().reused.length,4)
})

test('bad graphs fail before any work', t => {
  const {job,run,calls} = fixture(t)
  job.modules[3].requires = ['absent.ts']
  assert.throws(run,/missing_module/)
  job.modules[3].requires = ['app.ts']
  assert.throws(run,/dependency_cycle/)
  job.modules[3].requires = ['base.ts']
  assert.throws(run,/dependency_cycle/)
  job.modules[3].requires = []
  job.modules.push({...job.modules[0],path:'./app.ts'})
  assert.throws(run,/duplicate_module/)
  assert.deepEqual(calls,[])
})

test('failed downstream analysis restores prior library and receipts', t => {
  const {job,run,engine} = fixture(t)
  const before = run()
  const receipts = engine.listReceipts()
  const original = job.modules[3].source
  job.modules[3].source += ' + 2'
  const analyze = job.analyze
  job.analyze = (...args) => {
    if (args[0] === 'app.ts') throw Error('interrupted')
    return analyze(...args)
  }
  assert.throws(run,/interrupted/)
  assert.deepEqual(engine.listReceipts(),receipts)
  job.modules[3].source = original
  assert.deepEqual(run().results,before.results)
})

test('expiry forces new work', t => {
  const {job,run} = fixture(t)
  t.mock.timers.enable({apis:['Date'],now:100})
  run()
  t.mock.timers.tick(job.ttlMs)
  assert.equal(run().computed.length,4)
})

test('built-in analyzer retains structural data and refreshes imported symbols', t => {
  const {job,store} = fixture(t)
  const run = () => analyzeModuleExports(store,job)
  const first = run()
  assert.deepEqual(first.results.get('lib.ts').payload.dependencies,[{module:'base.ts',symbols:['base']}])
  assert.ok(!JSON.stringify(first.results.get('base.ts')).includes('export const'))
  job.agent.agentId = 'B'
  assert.equal(run().computed.length,0)
  job.modules[3].source = 'export const next = 2'
  assert.deepEqual(run().results.get('lib.ts').payload.dependencies,[{module:'base.ts',symbols:['next']}])
})
