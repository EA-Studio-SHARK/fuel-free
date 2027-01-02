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
  return {attempts, async call(handler,path='/chat/completions',stream=false,expected=200){
    upstream=handler
    const before=new Set(store.all({kind:'call'}).map(r=>r.id))
    const res=await fetch(baseUrl+path,{method:'POST',headers,body:JSON.stringify({model:'asked-model',messages:[{role:'user',content:'fixture'}],max_tokens:8,stream})})
    const raw=await res.text()
    assert.equal(res.status,expected,raw)
    return {headers:res.headers,wire:stream?parseSse(raw):JSON.parse(raw),rows:store.all({kind:'call'}).filter(r=>!before.has(r.id)).map(r=>r.data)}
  }}
}

test('independent cache meters: absent != zero; inconsistent or absent required totals are rejected',()=>{
  assert.equal(anthropicUsage({input_tokens:2}),null)
  assert.equal(anthropicUsage({output_tokens:3}),null)
  const partial=anthropicUsage({input_tokens:2,output_tokens:3,cache_read_input_tokens:0})
  assert.equal(partial.read,0);assert.equal(partial.write,null)
  assert.equal(estimateCostDetail(partial,rate).usd,null)
  const explicit=anthropicUsage(zeros)
  assert.equal(estimateCostDetail(explicit,rate).usd,0)
  const u=chatUsage({prompt_tokens:14,completion_tokens:3,total_tokens:17,prompt_cache_miss_tokens:9,prompt_cache_hit_tokens:5,prompt_cache_write_tokens:7})
  assert.deepEqual(u,anthropicUsage(native))
  assert.equal(chatUsage({prompt_tokens:4,completion_tokens:0,prompt_cache_hit_tokens:2,prompt_cache_write_tokens:3}),null)
})

for(const path of ['/chat/completions','/messages']){
  test('Anthropic meter on '+path+': missing vs explicit zero, final LF optional, truncated stream not a success',async t=>{
    const f=await fixture(t,'anthropic')
    const absent=await f.call(()=>antResponse({input_tokens:4}),path)
    assert.equal(absent.rows[0].usage,null);assert.equal(absent.rows[0].usd,null)
    if(path.startsWith('/chat')) assert.equal(absent.wire.usage,undefined)
    const full=await f.call(()=>antResponse(native),path)
    assert.deepEqual([full.rows[0].usage.uncached,full.rows[0].usage.read,full.rows[0].usage.write,full.rows[0].usage.output],[2,5,7,3])
    if(path.startsWith('/chat')) assert.deepEqual(chatUsage(full.wire.usage),anthropicUsage(native))
    const partial=await f.call(()=>asSse(frames({input_tokens:5,output_tokens:1,cache_read_input_tokens:0},{output_tokens:3})),path,true)
    assert.equal(partial.rows[0].usage.read,0);assert.equal(partial.rows[0].usage.write,null)
    if(path.startsWith('/chat')) {
      const u=partial.wire.at(-1).usage
      assert.equal(u.completion_tokens,3);assert.equal(u.prompt_tokens,undefined);assert.equal(u.prompt_cache_write_tokens,undefined)
    }
    const zero=await f.call(()=>asSse(frames(zeros,{output_tokens:0})),path,true)
    assert.deepEqual(zero.rows[0].usage,anthropicUsage(zeros))
    const noOutput=await f.call(()=>asSse(frames(native,{})),path,true)
    assert.equal(noOutput.rows[0].usage,null,'message_start output is provisional')
    const cut=await f.call(()=>asSse(frames(native,{output_tokens:2},false)),path,true)
    assert.equal(cut.rows[0].usage,null);assert.equal(cut.rows[0].reason,'error')
  })
}
for(const path of ['/chat/completions','/messages']){
  test('OpenAI meter on '+path+': missing response and premature EOF, retry counts the actual two attempts',async t=>{
    const f=await fixture(t,'openai',true)
    const missing=await f.call(()=>chatResponse(undefined),path)
    assert.equal(missing.rows[0].usage,null);assert.equal(missing.wire.usage,undefined)
    const cut=await f.call(()=>asSse([{choices:[{delta:{content:'partial'}}],usage:{prompt_tokens:2,completion_tokens:1}}]),path,true)
    assert.equal(cut.rows[0].usage,null);assert.equal(cut.rows[0].reason,'error')
    f.attempts.length=0
    const actual=await f.call(u=>u.hostname==='first.invalid'?new Response('',{status:503}):chatResponse({prompt_tokens:0,prompt_cache_hit_tokens:0,prompt_cache_write_tokens:0,completion_tokens:0}),path)
    assert.deepEqual(f.attempts,[['first.invalid','asked-model'],['backup.invalid','actual-backup']])
    assert.equal(actual.rows.length,2)
    const failed=actual.rows.find(x=>x.provider==='first'),final=actual.rows.find(x=>x.provider==='backup')
    assert.equal(failed.model,'asked-model');assert.equal(failed.usage,null);assert.equal(failed.usd,null);assert.equal(failed.reason,'error')
    assert.equal(final.model,'actual-backup');assert.equal(final.usage.total,0)
    assert.equal(actual.rows.some(x=>x.model==='upstream-label'),false,'returned labels are not billing-route evidence')
  })
}

test('endpoint identity changes require re-entry of a key; old diagnostics are not transplanted',()=>{
  const db=new FuelStore(':memory:')
  try {
    const rs=new RelayStore(db);saveRelay(rs,'first','openai','asked-model')
    rs.save({id:'first',name:'first',baseUrl:'https://first.invalid/second'})
    assert.throws(()=>rs.save({id:'first',name:'first',baseUrl:'https://other.invalid/v1'}),/new_endpoint_key_required/)
    assert.equal(rs.get('first').baseUrl,'https://first.invalid/second')
    rs.save({id:'first',name:'first',baseUrl:'https://other.invalid/v1',apiKey:'new-synthetic-key'})
    assert.equal(rs.get('first').apiKey,'new-synthetic-key')
  } finally {db.close()}
})
for (const protocol of ['openai','anthropic']){
  test(protocol+' probe: garbage 200, missing reply/model and credential echo',async t=>{
    const key='synthetic-test-token';let respond
    const relay={protocol,apiKey:key,baseUrl:'https://synthetic.invalid/v1',chatUrl:'https://synthetic.invalid/v1/chat/completions'}
    t.mock.method(globalThis,'fetch',async()=>respond())
    const send=()=>testRelayModel(relay,'asked-model')
    respond=()=>new Response('not JSON');assert.equal((await send()).error,'invalid_response')
    respond=()=>asJson({model:'fake'});assert.equal((await send()).ok,false)
    respond=()=>asJson(protocol==='openai'?{choices:[{message:{content:'fixture'}}]}:{content:[{type:'text',text:'fixture'}]})
    const noModel=await send();assert.equal(noModel.ok,true);assert.equal(noModel.returnedModel,undefined);assert.equal(noModel.reply,'fixture')
    respond=()=>new Response(key,{status:401})
    assert.equal(JSON.stringify(await send()).includes(key),false)
  })
}

for(const protocol of ['openai','anthropic']) for(const path of ['/chat/completions','/messages']) {
  test(protocol+' to '+path+': malformed 200 is not a successful call; HTTP failure omits arbitrary upstream text', async t=>{
    const f=await fixture(t,protocol)
    const invalid=await f.call(()=>asJson({usage:{},garbage:true}),path,false,502)
    assert.equal(invalid.rows[0].reason,'error');assert.equal(invalid.rows[0].usd,null)
    const rejected=await f.call(()=>new Response('synthetic-test-token',{status:401}),path,false,401)
    assert.equal(JSON.stringify(rejected.wire).includes('synthetic-test-token'),false)
  })
}
test('count endpoint distinguishes upstream explicit zero from failed count and local estimate',async t=>{
  const f=await fixture(t,'anthropic')
  const ok=await f.call(()=>asJson({input_tokens:0}),'/messages/count_tokens')
  assert.equal(ok.headers.get('x-fuel-count-source'),'upstream');assert.equal(ok.wire.input_tokens,0)
  const bad=await f.call(()=>asJson({tokens:null}),'/messages/count_tokens')
  assert.equal(bad.headers.get('x-fuel-count-source'),'local-estimate');assert.equal(bad.wire.fuel_count_source,'local_estimate');assert.ok(bad.wire.input_tokens>0)
})
