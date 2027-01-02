import test from 'node:test'
import assert from 'node:assert/strict'
import {ReadTurn,restoreRead} from '../dist/reads.js'
import {FuelEngine} from '../dist/engine.js'
import {FuelStore} from '../dist/store.js'
import {account} from '../dist/accounting.js'

const q = '解释 test.ts 里的 alpha'
function source(patch={}) {
  const samples = {3:'import type { Extra } from "./types"',9:'type Options = { n:number; other?:Extra }',
    85:'function helper(o:Options) {', 90:'  return o.n * 2',91:'}',
    151:'export function alpha(opt:Options) {',195:'  return helper(opt)',196:'}',...patch}
  const meta={path:'/project/test.ts',offset:1,totalLines:400,
    lines:Array.from({length:400},(_,i)=>({number:i+1,text:samples[i+1]??'// Untouched row number '+(i+1)}))}
  return {meta,content:restoreRead(meta),isError:false}
}
function newTurn(prompt=q){
  const turn=new ReadTurn(Buffer.alloc(32))
  turn.event('user/message',{source:{kind:'user'},content:[{type:'text',text:prompt}]})
  return turn
}
function run(turn,step=1,orig=source(),messages=[]){
  const id='id'+step, args={file_path:orig.meta.path}
  turn.event('step/start',{step});turn.request(messages)
  turn.event('assistant/message',{message:{content:[{type:'tool-call',name:'read',id}]}})
  turn.event('tool/call',{name:'read',callId:id,arguments:JSON.stringify(args),step})
  const decision=turn.post({name:'read',arguments:args,callId:id,rootCallId:id,signal:new AbortController().signal},orig,{kind:'accept'})
  const message={role:'tool',toolCallId:id,content:decision.content??orig.content}
  const receipt=turn.event('tool/result',{message,meta:orig.meta})
  return {message,receipt,text:message.content[0].text}
}
test('TS closure covers long bodies, transitive helpers and type imports without opening a file',()=>{
  const first=run(newTurn())
  assert.equal(first.receipt?.strategy,'typescript-ast')
  for(const line of [3,9,85,90,91,151,195,196]) assert.ok(first.text.includes(line+': '),'missing '+line)
  assert.ok(!first.text.includes('300: //'))
  assert.equal(first.receipt.imports,1)
  assert.ok(!JSON.stringify(first.receipt).includes('alpha'))
})
test('ambiguous / incomplete source or overly large closure returns the original instead of slicing',()=>{
  for(const patch of [{195:'return helper(',196:''},{196:'',399:'}'},{151:'// alpha only',195:'',196:''}]){
    const data=source(patch)
    assert.deepEqual(run(newTurn(),1,data).message.content,data.content)
  }
})
test('full read and multi-intent edit bypass both explicit and inferred focus',()=>{
  for(const prompt of ['精读 test.ts alpha\n修改这个函数','精读 test.ts alpha\nRewrite the body','精读 test.ts alpha\nRead the entire file']){
    assert.equal(run(newTurn(prompt)).receipt,undefined)
  }
})
test('compaction destroys pending eligibility and stops duplicate suppression for the rest of turn',()=>{
  const turn=newTurn('repeat')
  const original=run(turn)
  turn.event('compaction/start',{})
  const second=run(turn,2,source(),[original.message])
  assert.equal(run(turn,3,source(),[second.message]).receipt,undefined)
})

function loop(t, mode='balanced'){
  const db=new FuelStore(':memory:'); t.after(()=>db.close())
  const engine=new FuelEngine(db)
  engine.configure({...engine.settings,mode})
  const sessionId='sensor-sample'
  let seq=0
  const event=(type,data)=>engine.event(sessionId,{type,seq:++seq,time:Date.now(),data})
  event('turn/start',{turn:1})
  event('user/message',{source:{kind:'user'},content:[{type:'text',text:q}]})
  const step=(i,messages,hit=300,route='local')=>{
    event('step/start',{step:i})
    const done=engine.begin({sessionId,provider:'fixture',model:route,messages})
    done(hit===null?null:account({inputTokens:1000-hit,cacheReadTokens:hit,outputTokens:7}),'stop')
  }
  const read=(i,orig=source())=>{
    const id='t'+i
    const args={file_path:orig.meta.path}
    event('assistant/message',{message:{content:[{type:'tool-call',name:'read',id}]}})
    event('tool/call',{callId:id,name:'read',step:i,arguments:JSON.stringify(args)})
    const decision=engine.postRead({agent:{session:{id:sessionId}},name:'read',arguments:args,callId:id,rootCallId:id,signal:new AbortController().signal},orig,{kind:'accept'})
    const message={role:'tool',toolCallId:id,content:decision.content??orig.content}
    event('tool/result',{message,meta:orig.meta})
    return message
  }
  return {db,read,step,event,snapshot:()=>engine.snapshot()}
}
test('receipt requires exact request evidence; provider usage and cache delta are not savings',t=>{
  const {db,step,read,snapshot}=loop(t)
  step(1,[])
  const m=read(1)
  assert.equal(snapshot().receipts[0].evidence,'result')
  step(2,[m],400)
  read(2)
  const proof=snapshot().receipts[0]
  assert.equal(proof.evidence,'usage')
  assert.equal(proof.requestUsage.total,1007)
  assert.equal(proof.rereadCount,1)
  assert.ok(Math.abs(proof.cacheDelta-0.1)<1e-8)
  assert.equal(proof.netSavedTokens,null)
  assert.equal(proof.netSavedUsd,null)
  assert.equal(proof.tokenEstimate,null)
  assert.ok(!JSON.stringify(db.all()).includes('test.ts'))
  assert.ok(!JSON.stringify(db.all()).includes('helper'))
})
test('no attribution to edited request or absent usage, no cross-file count',t=>{
  for(const replaced of [true,false]){
    const {step,read,snapshot}=loop(t)
    step(1,[])
    const m=read(1)
    step(2,[replaced?{...m,content:'changed'}:m],null)
    const other=source()
    other.meta.path='/project/other.ts'
    other.content=restoreRead(other.meta)
    read(2,other)
    const [r]=snapshot().receipts
    assert.equal(r.evidence,replaced?'result':'request')
    assert.equal(r.requestUsage,null)
    assert.equal(r.cacheDelta,null)
    assert.equal(r.rereadCount,0)
  }
})
test('reused output requires a stable prefix and cannot cross provider routes',t=>{
  const {step,read,snapshot,event}=loop(t)
  event('user/message',{source:{kind:'user'},content:[{type:'text',text:'repeat'}]})
  step(1,[])
  const m=read(1)
  step(2,[m],350,'changed-model')
  const other=read(2)
  assert.deepEqual(other.content,m.content)
  assert.equal(snapshot().receipts.length,0)
})
