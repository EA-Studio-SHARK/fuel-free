import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ReadTurn,restoreRead} from '../dist/reads.js'
import {readLedger} from '../dist/ledger.js'

function fixture(overrides={}){
  const lines={2:'import { band as toBand } from "./bands"',11:'const flat = 2',64:'function helper(n:number){return toBand(n) * 6 + flat}',
    164:'export function tripValue(km:number) {',165:'  if(km<=0)return 0;',221:'  return helper(km);',222:'}',...overrides}
  const meta={path:'/synthetic/trip.ts',totalLines:450,offset:1,lines:Array.from({length:450},(_,i)=>({
    number:i+1,text:lines[i+1]??'// neutral test data line '+(i+1)
  }))}
  return {meta,content:restoreRead(meta),isError:false}
}
function state(prompt='精读 trip.ts tripValue'){
  const turn=new ReadTurn(Buffer.alloc(32))
  turn.event('user/message',{source:{kind:'user'},content:[{type:'text',text:prompt}]})
  return turn
}
function run(t,n=1,{result=fixture(),messages=[],id='step-'+n,path='trip.ts',actual=path,range={},wire}={}){
  t.event('step/start',{step:n})
  t.request(messages)
  t.event('assistant/message',{message:{content:[{type:'tool-call',id,name:'read'}]}})
  t.event('tool/call',{name:'read',callId:id,step:n,arguments:wire??JSON.stringify({file_path:path,...range})})
  const response=t.post({name:'read',callId:id,rootCallId:id,arguments:{file_path:actual,...range},
    signal:new AbortController().signal},result,{kind:'accept'})
  const message={role:'tool',toolCallId:id,content:response.content??result.content}
  const data={message,meta:result.meta}
  const reread=t.reread(data)
  const receipt=t.event('tool/result',data)
  return {message,reread,receipt}
}

test('retain imported alias and transitive helper, reread returns original bytes after a focus',()=>{
  const t=state(), data=fixture()
  const first=run(t)
  assert.equal(first.receipt?.imports,1)
  const text=first.message.content[0].text
  for(const n of [2,11,64,164,165,221,222])assert.ok(text.includes(n+': '+data.meta.lines[n-1].text))
  assert.ok(!text.includes('450: '))
  const second=run(t,2,{messages:[first.message]})
  assert.deepEqual(second.message.content,data.content)
  assert.ok(second.reread)
})
test('local export alias is preserved with the referenced implementation',()=>{
  const result=fixture({405:'export {tripValue as totalCost}'})
  const first=run(state('精读 trip.ts totalCost'),1,{result})
  assert.equal(first.receipt?.strategy,'typescript-ast')
  for(const n of [2,11,64,164,221,405])assert.ok(first.message.content[0].text.includes(n+': '+result.meta.lines[n-1].text))
})
test('avoid extracting ambiguous instructions and English full-context requests, including repeated reads',()=>{
  for(const prompt of ['Fuel focus trip.ts tripValue\nRead every line.', '精读 trip.ts tripValue\n逐字核对',
    '精读 trip.ts tripValue\nFuel focus trip.ts helper', '分析 trip.ts 里的 tripValue 然后修正',
    '解释 trip.ts 里的 tripValue 在哪里并给出测试']){
    const t=state(prompt),first=run(t)
    assert.equal(first.receipt,undefined,prompt)
    if(/every line|逐字|修正/.test(prompt))assert.equal(run(t,2,{messages:[first.message]}).receipt,undefined,prompt)
  }
  const t=state('read twice')
  t.event('user/message',{source:{kind:'user'},content:[{type:'text',text:'another request'}]})
  const first=run(t)
  assert.equal(run(t,2,{messages:[first.message]}).receipt,undefined)
})
test('no focus based only on usage, unverified re-export, executable initializer or decorator',()=>{
  for(const overrides of [
    {305:'const trigger = helper(9)'},{320:'class C { static { helper(7) } }'},
    {333:'@log class A {}'}, {300:'export {foo} from "./elsewhere"'},
    {164:'export function alias(km:number) {',390:'function indirect(){ return tripValue(5) }'},
  ]){
    const result=fixture(overrides)
    assert.deepEqual(run(state(),1,{result}).message.content,result.content)
  }
})
test('different same-name file, malformed event, rewritten args or parent component leave output alone',()=>{
  for(const opts of [
    {path:'/another/trip.ts'},{path:'unknown/trip.ts'},{path:'../synthetic/trip.ts'},
    {wire:'invalid'},{actual:'/synthetic/trip.ts',path:'another.ts'}
  ])assert.equal(run(state(),1,opts).receipt,undefined)
  assert.ok(run(state(),1,{path:'./trip.ts'}).receipt)
})
test('ranged rereads and duplicate IDs cannot serve as proof even for a full-length host result',()=>{
  for(const opts of [{range:{offset:1,limit:450}},{id:'step-1'},{wire:'invalid'},{actual:'rewritten.ts'},{path:'elsewhere/trip.ts'}]){
    const t=state(),first=run(t)
    assert.equal(run(t,2,{messages:[first.message],...opts}).reread,undefined)
  }
  const t=state('repeat'),a=run(t),b=run(t,2,{id:'step-1',messages:[a.message]})
  assert.equal(run(t,3,{messages:[b.message]}).receipt,undefined)
})
test('receipt usage is scoped to a single turn/session after the result; reused IDs cannot inflate evidence',()=>{
  const row=(kind,data,session='s',turn=1)=>({session,turn,kind,data})
  const receipt=row('result',{callId:'same',receipt:{strategy:'typescript-ast',before:5000,after:1500}})
  const call={readProof:'same',usage:{read:75,prompt:100},previousHit:.5}
  const [bare]=readLedger([row('call',call),receipt,row('call',call,'other'),row('call',call,'s',2),
    row('result',{rereadOf:'same',callId:'2'},'s',2)])
  assert.equal(bare.evidence,'result')
  assert.equal(bare.rereadCount,0)
  const [ambiguous]=readLedger([receipt,row('call',call),row('result',{callId:'same'})])
  assert.equal(ambiguous.requestUsage,null)
  assert.equal(ambiguous.rereadCount,null)
  const [prior]=readLedger([row('result',{callId:'same'}),receipt,row('call',call)])
  assert.equal(prior.requestUsage,null)
  assert.equal(prior.rereadCount,null)
  const [changed]=readLedger([receipt,row('call',{...call,stable:false})])
  assert.deepEqual(changed.requestUsage,call.usage)
  assert.equal(changed.cacheDelta,null)
})

test('unsupported parsers keep long bodies and remote dependencies intact, without disabling verified repeat reuse',()=>{
  for(const ext of ['py','go','java','rs']){
    const path='price.'+ext, t=state('精读 '+path+' price')
    const meta={path:'/synthetic/'+path,offset:1,totalLines:310,lines:Array.from({length:310},(_,i)=>({
      number:i+1,text:({1:'factor = 7',107:'def price(count):',109:'    base = count * factor',184:'    return base + 5'})[i+1]??'# sample fixture row '+(i+1)
    }))}
    const result={meta,content:restoreRead(meta),isError:false}
    const first=run(t,1,{path,result})
    assert.equal(first.receipt,undefined,ext)
    assert.deepEqual(first.message.content,result.content)
    const again=run(t,2,{path,result,messages:[first.message]})
    assert.equal(again.receipt?.strategy,'visible-repeat')
    assert.deepEqual(run(t,3,{path,result,messages:[again.message]}).message.content,result.content)
  }
})
test('TS namespace import aliases retain the module source as well as local bindings',()=>{
  const result=fixture({2:'import * as pricing from "./rates";',43:'import toBand = pricing.unit;'})
  const first=run(state(),1,{result})
  assert.equal(first.receipt?.strategy,'typescript-ast')
  for(const n of [2,43,64,164,221])assert.ok(first.message.content[0].text.includes(n+': '+result.meta.lines[n-1].text),'missing line '+n)
  assert.equal(first.receipt.imports,1)
})

