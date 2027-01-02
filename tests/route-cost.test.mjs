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

const warm='deepseek-flash',cheap='qwen-flash'
const messages=[{role:'user',content:'hello'},{role:'assistant',content:'hello'},{role:'user',content:'translate hello'}]
function setup(t){
  const store=new FuelStore(':memory:')
  const engine=new FuelEngine(store)
  const controls=new Controls(store,engine)
  t.after(()=>store.close())
  const prices=(cold=1)=>engine.configure({...engine.settings,pricing:{version:'fixture',routes:{
    ['p/'+warm]:{uncached:4,output:8,read:0.2,write:5},
    ['p/'+cheap]:{uncached:cold,output:1,read:0.1,write:cold},
  }}})
  prices()
  controls.save({...controls.policy,adaptive:true,route:true,rules:[{provider:'p',from:warm,to:cheap,maxChars:1000}]})
  const seed=(session='cached',status='stop',at=Date.now())=>store.put({
    kind:'call',session:engine.sessionId(session),id:session+'-'+status,turn:1,at,
    data:{provider:'p',model:warm,reason:status,usd:0.001,usage:{uncached:20,read:4000,write:0,prompt:4020,output:10,total:4030}},
  })
  return {store,engine,controls,prices,seed}
}

test('simple same-provider rule retains a cheaper warm prefix only for a valid recent sample',t=>{
  const {controls,prices,seed}=setup(t)
  const selected=id=>{
    let model=warm
    controls.select({session:{id},model:{current:()=>({provider:'p',model}),select:m=>{model=m.model}}},{content:'translate hello'})
    return model
  }
  seed()
  seed('old','stop',Date.now()-601000)
  seed('bad','error')
  assert.equal(selected('cached'),warm)
  assert.equal(selected('old'),cheap)
  assert.equal(selected('bad'),cheap)
  assert.equal(selected('clean'),cheap)
  prices(0.05)
  assert.equal(selected('cached'),cheap)
})

test('three consecutive failures pause only until reset or window expiry',t=>{
  const {controls,seed}=setup(t)
  controls.save({...controls.policy,failStop:true})
  const now=Date.now()
  seed('old','error',now-601000)
  seed('a','error',now-2000)
  seed('b','error',now-1000)
  assert.equal(controls.blocked('request'),undefined)
  seed('c','error',now)
  assert.equal(controls.blocked('request'),'three_failures')
  controls.resume()
  assert.equal(controls.blocked('request'),undefined)
})

test('loopback auto honors a session cache, manual preference, cold cost and channel cooldown',async t=>{
  const {store,engine,controls,seed,prices}=setup(t)
  const seen=[]
  let fail=false
  const local=createServer(async(req,res)=>{
    let raw=''
    for await(const chunk of req)raw+=chunk
    const model=JSON.parse(raw).model
    seen.push(model)
    res.setHeader('content-type','application/json')
    if(fail&&model===warm){res.writeHead(503);res.end('{}');return}
    res.end(JSON.stringify({model,choices:[{message:{role:'assistant',content:'ok'},finish_reason:'stop'}],
      usage:{prompt_tokens:4020,prompt_cache_hit_tokens:4000,prompt_cache_miss_tokens:20,completion_tokens:10,total_tokens:4030}}))
  })
  local.listen(0,'127.0.0.1')
  await once(local,'listening')
  const relays=new RelayStore(store)
  for(const [id,model] of [['hot',warm],['cold',cheap]])relays.save({id,name:id,provider:'p',
    baseUrl:'http://127.0.0.1:'+local.address().port+'/'+id+'/v1',apiKey:'dummy-local',models:[model],allowLocal:true})
  relays.setRoutingProfile('eco')
  const gw=new LocalRouterGateway(store,relays,engine,controls,()=>true)
  t.after(async()=>{await gw.stop();local.close()})
  gw.saveConfig({enabled:true})
  const {baseUrl}=await gw.sync(0)
  const headers={'Content-Type':'application/json',Authorization:'Bearer '+gw.status(true).token,'X-Fuel-From-Harness':'1'}
  const run=async(sessionId)=>{
    seen.length=0
    const req={provider:'fuel-router',model:'fuel/auto',sessionId,messages}
    for await(const res of nativeStream(req,async function*(){
      yield await fetch(baseUrl+'/chat/completions',{method:'POST',headers,body:JSON.stringify({model:'fuel/auto',messages,max_tokens:128})})
    })){
      await res.text()
      assert.equal(res.status,200)
    }
    return [...seen]
  }
  seed()
  assert.deepEqual(await run('clean'),[cheap])
  assert.deepEqual(await run('cached'),[warm])
  prices(0.05)
  assert.deepEqual(await run('cached'),[cheap])
  relays.setOverride('background',{routeId:'saved.hot',model:warm})
  assert.deepEqual(await run('manual'),[warm])
  fail=true
  assert.deepEqual(await run('fail-1'),[warm,cheap])
  assert.deepEqual(await run('fail-2'),[warm,cheap])
  assert.deepEqual(await run('cooldown'),[cheap])
})
