import test from 'node:test'
import assert from 'node:assert/strict'
import {tapStream} from '../dist/stream.js'
import {account} from '../dist/accounting.js'
import {FuelEngine} from '../dist/engine.js'
import {FuelStore} from '../dist/store.js'

const usage={type:'usage',usage:{inputTokens:102,outputTokens:12,cacheReadTokens:50,totalTokens:164}}
const end={type:'finish',reason:{kind:'stop'}}
test('invalid cache, reasoning or total cannot silently turn into zero',()=>{
  for(const values of [{cacheReadTokens:-1},{cacheWriteTokens:'12'}, {totalTokens:NaN},{reasoningTokens:13}]){
    assert.equal(account({inputTokens:2,outputTokens:12,...values}),null)
  }
})
test('stream failure, early close and consumer cancellation remain unpriced and preserve original errors',async()=>{
  for(const mode of ['throw','eof','cancel']){
    const observed=[]
    const err=new Error('not retained')
    async function* source(){ yield usage; if(mode==='throw')throw err }
    const out=tapStream(source,()=>assert.fail(),reason=>observed.push(reason))
    assert.equal((await out.next()).value,usage)
    if(mode==='throw')await assert.rejects(out.next(),e=>e===err)
    else if(mode==='cancel')await out.return()
    else await out.next()
    assert.deepEqual(observed,[mode==='throw'?'stream-error':mode==='cancel'?'cancelled':'no-finish'])
  }
})
test('separate attempts are counted once each, durable events do not duplicate stream observations',async t=>{
  const store=new FuelStore(':memory:'); t.after(()=>store.close())
  const engine=new FuelEngine(store)
  const ev=(type,seq,data)=>engine.event('s',{type,seq,time:Date.now(),data:{turn:1,step:1,...data}})
  ev('turn/start',1); ev('step/start',2)
  const request={sessionId:'s',provider:'p',model:'m',messages:[]}
  const consume=async chunks=>{
    const save=engine.begin(request)
    async function* source(){yield* chunks}
    await Array.fromAsync(tapStream(source,save,r=>save(null,'aborted',r)))
  }
  await consume([usage])
  ev('assistant/attempt',3)
  await consume([usage,usage,end,end])
  ev('assistant/message',4,{usage:usage.usage})
  const s=engine.snapshot(undefined,undefined,'day')
  assert.equal(s.aggregate.callCount,2)
  assert.equal(s.aggregate.total,164)
  assert.equal(s.aggregate.missingUsage,1)
  assert.equal(s.aggregate.estimatedUsd,null)
  assert.equal(s.retries,1)
  assert.deepEqual(s.calls.map(c=>c.usageStatus),['no-finish','reported'])
  assert.equal(s.calls[1].usageSource,'adapter')
  assert.equal(s.calls[1].usageFrames,2)
  assert.notEqual(s.calls[0].id,s.calls[1].id)
})
test('empty, malformed and absent counters stay distinguishable with no raw text',async()=>{
  for(const [chunks,expected] of [[[end],'no-usage'],[[{type:'usage',usage:{inputTokens:0,outputTokens:0}},end],'empty-usage'],[[{type:'usage',usage:{inputTokens:'private'}},end],'invalid-usage']]){
    const seen=[]
    await Array.fromAsync(tapStream(async function*(){yield*chunks},(...a)=>seen.push(a)))
    assert.equal(seen[0][0],null)
    assert.equal(seen[0][2],expected)
    assert.ok(!JSON.stringify(seen).includes('private'))
  }
})
