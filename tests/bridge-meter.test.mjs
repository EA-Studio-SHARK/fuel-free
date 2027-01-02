import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {nativeStream} from '../dist/bridge.js'
import {Controls} from '../dist/controls.js'
import {FuelEngine} from '../dist/engine.js'
import {LocalRouterGateway} from '../dist/router-gateway.js'
import {RelayStore} from '../dist/provider.js'
import {FuelStore} from '../dist/store.js'

const model='deepseek-flash'
const rates={uncached:2,output:4,read:1,write:3,capabilities:{cacheRead:true,cacheWrite:false}}
const near=(x,y)=>assert.ok(typeof x==='number'&&Math.abs(x-y)<1e-10,`${x} != ${y}`)

async function fixture(t,anthropic=false){
  const store=new FuelStore(':memory:')
  const hits=[]
  const fake=createServer(async(req,res)=>{
    let buf=''
    for await(const chunk of req)buf+=chunk
    const body=JSON.parse(buf)
    hits.push(body.model)
    if(anthropic){
      const usage={input_tokens:20,cache_read_input_tokens:30,cache_creation_input_tokens:5,output_tokens:7}
      if(body.stream){
        res.setHeader('content-type','text/event-stream')
        for(const evt of [{type:'message_start',message:{usage}},{type:'message_delta',usage:{output_tokens:7},delta:{stop_reason:'end_turn'}},{type:'message_stop'}]){
          res.write('data: '+JSON.stringify(evt)+'\n\n')
        }
        return res.end()
      }
      res.setHeader('content-type','application/json')
      return res.end(JSON.stringify({id:'m',model,content:[{type:'text',text:'ok'}],usage,stop_reason:'end_turn'}))
    }
    const output=body.messages[0].content==='slow'?8:4
    const usage={prompt_tokens:20,prompt_cache_hit_tokens:12,prompt_cache_miss_tokens:8,completion_tokens:output,total_tokens:20+output}
    const data=JSON.stringify({model,choices:[{message:{role:'assistant',content:'ok'},finish_reason:'stop'}],usage})
    res.setHeader('content-type',body.stream?'text/event-stream':'application/json')
    const finish=()=>res.end(body.stream?'data: '+data:data)
    if(output===8)setTimeout(finish,40)
    else finish()
  })
  fake.listen(0,'127.0.0.1')
  await once(fake,'listening')
  const engine=new FuelEngine(store)
  const relays=new RelayStore(store)
  const controls=new Controls(store,engine)
  const gateway=new LocalRouterGateway(store,relays,engine,controls,()=>true)
  t.after(async()=>{await gateway.stop();fake.close();store.close()})
  relays.save({id:'loop',name:'Loop',provider:'loop',baseUrl:'http://127.0.0.1:'+fake.address().port+'/v1',apiKey:'dummy-local',models:[model],allowLocal:true,protocol:anthropic?'anthropic':'openai'})
  engine.configure({...engine.settings,pricing:{version:'test',routes:{['loop/'+model]:anthropic?{...rates,capabilities:{cacheRead:true,cacheWrite:true}}:rates,'loop/reference':{...rates,output:8}}}})
  controls.save({...controls.policy,stop:true,strict:true,compareRoute:'loop/reference'})
  gateway.saveConfig({enabled:true})
  const {baseUrl}=await gateway.sync(0)
  const headers={'Content-Type':'application/json',Authorization:'Bearer '+gateway.status(true).token,'X-Fuel-From-Harness':'1'}
  const call=async(text,stream=false,linked=true,path='/chat/completions')=>{
    const messages=[{role:'user',content:text}]
    const send=async()=>{const res=await fetch(baseUrl+path,{method:'POST',headers,body:JSON.stringify({model:'fuel/auto',messages,stream,max_tokens:200})});await res.text();return res.status}
    if(!linked)return send()
    const req={provider:'fuel-router',model:'fuel/auto',sessionId:text,messages}
    const statuses=[]
    for await(const status of nativeStream(req,async function*(){yield await send()}))statuses.push(status)
    return statuses[0]
  }
  return {engine,store,controls,hits,call}
}

test('concurrent native gateway calls keep session, actual price, final SSE usage and monthly baseline',async t=>{
  const {call,store,engine,controls,hits}=await fixture(t)
  assert.deepEqual(await Promise.all([call('slow',true),call('fast')]),[200,200])
  assert.deepEqual(hits,[model,model])
  assert.equal(store.all({kind:'call'}).length,2)
  for(const [session,output] of [['slow',8],['fast',4]]){
    const rows=store.all({kind:'call',session:engine.sessionId(session)})
    assert.equal(rows.length,1,session)
    const entry=rows[0].data
    assert.equal(entry.provider,'loop')
    assert.equal(entry.model,model)
    assert.equal(entry.usage.output,output)
    near(entry.usd,(8*2+12+output*4)/1e6)
  }
  const report=controls.report()
  assert.equal(report.comparisons.length,1)
  near(report.comparisons[0].difference,12*4/1e6)
  assert.equal(report.totals.tokens,52)
})

test('header alone cannot suppress metering and a shared limit stops the next upstream request',async t=>{
  const {call,controls,hits,store}=await fixture(t)
  controls.startBudget(0.00002)
  assert.equal(await call('standalone',false,false),200)
  assert.equal(store.all({kind:'call'}).length,1)
  assert.equal(await call('next'),429)
  assert.equal(hits.length,1)
})

test('native session budget blocks only this session and strict missing price blocks before send',async t=>{
  const {call,engine,hits}=await fixture(t)
  engine.configure({...engine.settings,budgets:{session:{usd:0.00002}}})
  assert.equal(await call('a'),200)
  assert.equal(await call('a'),429)
  assert.equal(await call('b'),200)
  engine.configure({...engine.settings,pricing:{version:'unknown',routes:{}}})
  assert.equal(await call('c'),429)
  assert.equal(hits.length,2)
})

test('Anthropic native and translated JSON/SSE preserve disjoint cached tokens',async t=>{
  const {call,store}=await fixture(t,true)
  for(const path of ['/chat/completions','/messages']){
    for(const stream of [false,true])assert.equal(await call('probe',stream,false,path),200)
  }
  const rows=store.all({kind:'call'})
  assert.equal(rows.length,4)
  for(const {data} of rows){
    assert.equal(data.usage.total,62)
    assert.equal(data.usage.uncached,20)
    near(data.usd,(20*2+30+5*3+7*4)/1e6)
  }
})
