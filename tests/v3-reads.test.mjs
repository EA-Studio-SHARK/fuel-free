import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pythonClosure} from '../dist/python.js'
import {symbolClosure} from '../dist/symbols.js'
import {readRisk,pairedCost} from '../dist/net-benefit.js'
import {ReadTurn,restoreRead} from '../dist/reads.js'
const py='factor=7\nunused=99\ndef helper(n):\n    return n*factor\ndef price(n):\n    return helper(n)+5'
const sig=()=>new AbortController().signal
test('isolated Python retains whole definitions and transitive helper without unrelated constants',async()=>{
 assert.deepEqual((await pythonClosure(py,'price',sig())).ranges,[[1,1],[3,4],[5,6]])
})
test('python returns no excerpt on interpreter failure, unsupported binding, import, abort or oversized content',async()=>{
 for(const source of ['import os\n'+py,'@wrap\n'+py,py+'\nprice=123',py+'\ninvalid:','x'.repeat(100001)]){
   assert.equal(await pythonClosure(source,'price',sig()),undefined)
 }
 assert.equal(await pythonClosure(py,'price',AbortSignal.abort()),undefined)
})
test('dynamic TS or JS dependency access vetoes an excerpt',()=>{
 for(const code of ['obj[key]','eval("x")','import("abc")','Reflect.get(obj,key)']){
   assert.equal(symbolClosure('a.ts','function run(){return '+code+'}','run'),undefined)
 }
})
function attempt(){
 const meta={path:'/fixture/price.py',offset:1,totalLines:310,lines:Array.from({length:310},(_,i)=>({number:i+1,text:py.split('\n')[i]??'# sample row '+i}))}
 const turn=new ReadTurn(Buffer.alloc(32)),args={file_path:meta.path},id='one'
 turn.event('user/message',{source:{kind:'user'},content:[{type:'text',text:'精读 price.py price'}]})
 turn.event('step/start',{step:1})
 turn.event('assistant/message',{message:{content:[{type:'tool-call',name:'read',id}]}})
 turn.event('tool/call',{callId:id,step:1,name:'read',arguments:JSON.stringify(args)})
 const result={meta,content:restoreRead(meta),isError:false},original={kind:'accept'}
 const run=active=>turn.postVerified({callId:id,rootCallId:id,name:'read',arguments:args,signal:sig()},result,original,active)
 return {turn,result,original,run}
}
test('async parser checks turn lifetime before committing a replacement',async()=>{
 const {run,original,turn}=attempt()
 const pending=run(()=>true)
 turn.event('compaction/start',{})
 assert.equal(await pending,original)
 const other=attempt()
 assert.equal(await other.run(()=>false),other.original)
})
test('verified Python read is reversible and a held proposal records only its reason',async()=>{
 for(const risk of [undefined,'cache-drop']){
  const {turn,result,original,run}=attempt()
  turn.setRisk(risk)
  const changed=await run(()=>true)
  const message={toolCallId:'one',content:changed.content??result.content}
  const data={message,meta:result.meta}
  assert.equal(turn.holdReason(data),risk)
  const receipt=turn.event('tool/result',data)
  if(risk){assert.equal(changed,original);assert.equal(receipt,undefined)}
  else {assert.equal(receipt.strategy,'python-ast');assert.deepEqual(restoreRead(data.meta),result.content)}
 }
})
test('experimental guard distinguishes missing evidence, cache drop, recovery and output spikes',()=>{
 const normal={missing:false,recovered:false,routeChanged:false,hitDrop:false,previousOutput:100,output:355}
 assert.equal(readRisk(normal),undefined)
 for(const [k,v,r] of [['missing',true,'usage-gap'],['recovered',true,'recent-reread'],['routeChanged',true,'route-change'],['hitDrop',true,'cache-drop'],['output',356,'output-growth']]){
    assert.equal(readRisk({...normal,[k]:v}),r)
 }
})
test('historical C: 481 extra outputs crossed 418.89 break-even; missing data cannot be priced',()=>{
 const a={hit:768,miss:7379,output:160,write:0,toolCalls:0,toolCost:0,overhead:0,latencyMs:0,reasoning:0}
 const b={...a,hit:640,miss:5706,output:641}
 const prices={hit:.003,miss:.15,write:.15,output:.6,reasoningMode:'included'}
 const r=pairedCost(a,b,prices)
 assert.equal(r.extraOutput,481);assert.equal(r.extraOutputBreakEven.toFixed(2),'418.89')
 assert.ok(r.reduction<0);assert.equal(r.invoiceVerified,false)
 assert.equal(pairedCost(a,{...b,hit:null},prices),null)
})
