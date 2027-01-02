import assert from 'node:assert/strict'
import test from 'node:test'
import { FuelEngine } from '../dist/engine.js'
import { FuelStore } from '../dist/store.js'
import { account } from '../dist/accounting.js'

function fixture(t) {
  const db = new FuelStore(':memory:')
  t.after(() => db.close())
  const engine = new FuelEngine(db)
  const config = { ...engine.settings, pricing:{ version:'v1', routes:{
    'test/model':{uncached:2,read:0.5,write:3,output:5}
  }}}
  engine.configure(config)
  let seq = 0
  const emit = (type, data={}) => engine.event('example',{type,seq:++seq,time:Date.now(),data:{turn:1,...data}})
  const request = {provider:'test',model:'model',sessionId:'example',messages:[]}
  const call = (inputTokens,cacheReadTokens,system='A') =>
    engine.begin({...request,system})(account({inputTokens,cacheReadTokens,cacheWriteTokens:0,outputTokens:10}),'stop')
  emit('turn/start')
  return {db,engine,config,emit,call}
}

test('cost comparison uses the rate captured on each call, including negative spreads',t=>{
  const {engine,config,call}=fixture(t)
  call(20,80)
  config.pricing.routes['test/model'].read=4
  engine.configure(config)
  call(20,80)
  const data=engine.snapshot()
  assert.deepEqual(data.calls.map(c=>c.readDifferenceUsd),[0.00012,-0.00016])
  assert.equal(data.insights.pricedReads,160)
  assert.ok(Math.abs(data.insights.readDifferenceUsd + 0.00004)<1e-12)
})

test('trace connects repeated tool and large output to the next request without exposing arguments', t=>{
  const {engine,emit,call}=fixture(t)
  emit('step/start',{step:1})
  call(20,80)
  for (const callId of ['one','two']) {
    emit('tool/call',{name:'read',arguments:{file:'private.txt'},callId})
    emit('tool/result',{message:{toolCallId:callId,content:'sensitive'.repeat(8000)}})
  }
  emit('step/start',{step:2})
  call(170,30,'B')
  const data=engine.snapshot()
  assert.equal(data.calls[1].previousHit,0.8)
  assert.equal(data.calls[1].previousPrompt,100)
  assert.equal(data.calls[1].contextGrowth,1)
  assert.ok(data.calls[1].changes.includes('system_changed'))
  for (const kind of ['repeat','large','growth','drop','duplicate']) {
    assert.ok(data.insights.findings.some(f=>f.kind===kind && f.callId===data.calls[1].id),kind)
  }
  assert.ok(!JSON.stringify(data).includes('private.txt'))
  assert.ok(!JSON.stringify(data).includes('sensitive'))
})

test('model filter and interval drilldown respect scope without changing global budget',t=>{
  const {db,engine,call}=fixture(t)
  call(20,80)
  const now=Date.now()
  db.put({id:'other',session:'other',turn:1,kind:'call',at:now,data:{provider:'alt',model:'model',usage:account({inputTokens:550,outputTokens:0}),usd:null}})
  db.put({id:'old',session:'old',turn:2,kind:'call',at:now-86400000*2,data:{provider:'test',model:'model',usage:account({inputTokens:90,outputTokens:0}),usd:null}})
  const a=engine.snapshot(undefined,undefined,'all',{model:'test/model'}).activity
  const b=engine.snapshot(undefined,undefined,'all',{model:'test/model',bucket:a.buckets.at(-1).at})
  assert.equal(a.totals.total,200)
  assert.equal(a.routes.length,2)
  assert.equal(a.sessions.length,2)
  assert.equal(b.activity.sessions.length,1)
  assert.equal(b.activity.sessions[0].total,110)
  assert.equal(b.budget[2].tokens,660)
})

test('completed forecasts reconstruct only stored out-of-sample predictions',t=>{
  const {db,engine,emit,call}=fixture(t)
  for(let i=0;i<6;i++) db.put({id:'train'+i,at:Date.now()-1000,session:'other',turn:i,kind:'sample',
    data:{provider:'test',model:'model',category:'short',total:200,horizon:2,calls:2,medianCall:100,errors:{}}})
  call(20,80)
  call(70,80)
  emit('turn/end',{reason:{kind:'completed'}})
  const s=engine.snapshot()
  assert.equal(s.prediction,null)
  assert.deepEqual(s.insights.replay.map(v=>v.estimate),[200,220])
  assert.equal(s.insights.replay[1].error,50)
  assert.equal(s.insights.peerMedian,200)
})
