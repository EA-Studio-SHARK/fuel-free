import assert from 'node:assert/strict'
import test from 'node:test'
import { anthropicUsage, chatUsage, RelayStore, testRelayModel } from '../dist/provider.js'
import { estimateCostDetail } from '../dist/accounting.js'
import { FuelStore } from '../dist/store.js'
import { FuelEngine } from '../dist/engine.js'
import { Controls } from '../dist/controls.js'
import { LocalRouterGateway } from '../dist/router-gateway.js'

// Only this fixture's loopback listener may receive requests. All upstream responses
// are local JS stubs, with in-memory storage and nonsecret fixture tokens.
const rate = {uncached:2,read:1,write:3,output:4,capabilities:{cacheRead:true,cacheWrite:true}}
const native = {input_tokens:2,output_tokens:3,cache_read_input_tokens:5,cache_creation_input_tokens:7}
const zeros = {input_tokens:0,output_tokens:0,cache_read_input_tokens:0,cache_creation_input_tokens:0}
const asJson = x=>Response.json(x)
const asSse = xs=>new Response(xs.map(x=>'data: '+JSON.stringify(x)).join('\n\n'),{headers:{'Content-Type':'text/event-stream'}})
const frames=(start,delta,terminal=true)=>[{type:'message_start',message:{usage:start}},{type:'message_delta',usage:delta,delta:{stop_reason:'end_turn'}},...(terminal?[{type:'message_stop'}]:[])]
const antResponse = usage=>asJson({model:'upstream-label',content:[{type:'text',text:'ok'}],stop_reason:'end_turn',usage})
const chatResponse = usage=>asJson({model:'upstream-label',choices:[{message:{role:'assistant',content:'ok'},finish_reason:'stop'}],usage})
const parseSse = s=>s.split('\n').filter(l=>l.startsWith('data:')&&!l.includes('[DONE]')).map(l=>JSON.parse(l.slice(5)))
function saveRelay(relays,id,protocol,model){
  return relays.save({id,name:id,provider:id,baseUrl:'https://'+id+'.invalid/v1',apiKey:'synthetic-test-token',models:[model],protocol})
}
async function fixture(t,protocol,backup=false){
  const store=new FuelStore(':memory:'),relays=new RelayStore(store),engine=new FuelEngine(store),controls=new Controls(store,engine)
  if (backup) saveRelay(relays,'backup','openai','actual-backup')
  saveRelay(relays,'first',protocol,'asked-model')
  const gateway=new LocalRouterGateway(store,relays,engine,controls,()=>true)
  gateway.saveConfig({enabled:true})
  const {baseUrl}=await gateway.sync(0)
  const headers={Authorization:'Bearer '+gateway.status(true).token,'Content-Type':'application/json'}
  const transport=globalThis.fetch, attempts=[]; let upstream
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    const u=new URL(url)
    if (u.origin===new URL(baseUrl).origin) return transport(url,init)
    assert.ok(['first.invalid','backup.invalid'].includes(u.hostname))
    const b=JSON.parse(init.body);attempts.push([u.hostname,b.model])
    return upstream(u,b)
  })
  t.after(async()=>{await gateway.stop();store.close()})
  return {attempts,relays,store,engine, async call(handler,path='/chat/completions',stream=false,expected=200){
    upstream=handler
    const before=new Set(store.all({kind:'call'}).map(r=>r.id))
    const res=await fetch(baseUrl+path,{method:'POST',headers,body:JSON.stringify({model:'asked-model',messages:[{role:'user',content:'fixture'}],max_tokens:8,stream})})
    const raw=await res.text()
    assert.equal(res.status,expected,raw)
    return {headers:res.headers,wire:stream?parseSse(raw):JSON.parse(raw),rows:store.all({kind:'call'}).filter(r=>!before.has(r.id)).map(r=>r.data)}
  }}
}

// A test token and IDs below are synthetic. No endpoint receives actual traffic
// except this fixture's own loopback listener.
const valid=(protocol,id, extra={})=>{
  const headers={'Content-Type':'application/json',...extra}
  if(id!==undefined)headers['x-request-id']=id
  const data=protocol==='anthropic'
    ? {content:[{type:'text',text:'ok'}],stop_reason:'end_turn',usage:native,id:'msg-do-not-use'}
    : {choices:[{message:{role:'assistant',content:'ok'},finish_reason:'stop'}],id:'cmpl-do-not-use',usage:{prompt_tokens:0,completion_tokens:0,prompt_cache_hit_tokens:0,prompt_cache_write_tokens:0}}
  return Response.json(data,{headers})
}
const hex=/^[0-9a-f]{64}$/
for(const protocol of ['openai','anthropic']) for(const path of ['/chat/completions','/messages']){
  test(protocol+' '+path+' direct upstream ID: opaque digest; missing, arbitrary and unsafe values remain unknown',async t=>{
    const f=await fixture(t,protocol)
    const call=(id,headers)=>f.call(()=>valid(protocol,id,headers),path)
    const evidence=x=>x.rows[0].upstreamResponse
    const first=await call('sample-request-id')
    const a=evidence(first)
    assert.equal(a.source,'direct_gateway_response');assert.equal(a.protocol,protocol);assert.equal(a.status,200)
    assert.match(a.scopeDigest,hex);assert.match(a.requestIdDigest,hex)
    assert.equal(JSON.stringify(first.rows).includes('sample-request-id'),false)
    assert.equal(JSON.stringify(first.rows).includes('first.invalid'),false)
    assert.deepEqual(evidence(await call('sample-request-id')),a)
    assert.equal(evidence(await call(undefined,{'x-other-id':'sample-request-id'})).requestIdDigest,null)
    assert.equal(evidence(await call('a,b')).requestIdDigest,null)
    assert.equal(evidence(await call('one',{'request-id':'two'})).requestIdDigest,null)
    assert.equal(evidence(await call('x'.repeat(129))).requestIdDigest,null)
    assert.equal(evidence(await call('synthetic-test-token')).requestIdDigest,null)
    assert.equal(evidence(await call('sample-request-id',{'request-id':'sample-request-id'})).requestIdDigest,a.requestIdDigest)
    // Changing endpoint path within the same origin is a different scope.
    f.relays.save({id:'first',name:'first',provider:'first',baseUrl:'https://first.invalid/new',protocol,models:['asked-model']})
    const b=evidence(await call('sample-request-id'))
    assert.notEqual(b.scopeDigest,a.scopeDigest);assert.notEqual(b.requestIdDigest,a.requestIdDigest)
    // Older and ordinary host call records have no fabricated trace evidence.
    f.engine.begin({provider:'official',model:'fixture',messages:[]})(null,'stop')
    assert.equal(f.store.all({kind:'call'}).find(r=>r.data.provider==='official').data.upstreamResponse,undefined)
  })
}
for(const path of ['/chat/completions','/messages'])test(path+' failed and final endpoint responses retain separate scopes and status',async t=>{
  const f=await fixture(t,'openai',true)
  const run=await f.call(u=>u.hostname==='first.invalid'
    ?new Response('',{status:503,headers:{'x-request-id':'shared-id'}}):valid('openai','shared-id'),path)
  const a=run.rows.find(x=>x.provider==='first'),b=run.rows.find(x=>x.provider==='backup')
  assert.equal(a.model,'asked-model');assert.equal(a.usd,null);assert.equal(a.upstreamResponse.status,503)
  assert.equal(b.model,'actual-backup');assert.equal(b.upstreamResponse.status,200)
  assert.notEqual(a.upstreamResponse.scopeDigest,b.upstreamResponse.scopeDigest)
  assert.notEqual(a.upstreamResponse.requestIdDigest,b.upstreamResponse.requestIdDigest)
})
test('transport failure without response does not mint an upstream ID',async t=>{
  const f=await fixture(t,'openai')
  const result=await f.call(()=>{throw Error('fixture unreachable')},'/chat/completions',false,502)
  assert.equal(result.rows[0].upstreamResponse.status,null);assert.equal(result.rows[0].upstreamResponse.requestIdDigest,null)
  assert.equal(result.rows[0].usd,null)
})
test('stream response uses the same header evidence without consuming body',async t=>{
  const f=await fixture(t,'anthropic')
  const response=()=>new Response(frames(native,{output_tokens:3}).map(x=>'data: '+JSON.stringify(x)).join('\n\n'),{headers:{'Content-Type':'text/event-stream','request-id':'stream-synthetic'}})
  const result=await f.call(response,'/chat/completions',true)
  assert.match(result.rows[0].upstreamResponse.requestIdDigest,hex);assert.equal(result.rows[0].usage.total,17)
})
