import test from 'node:test'
import assert from 'node:assert/strict'
import { FuelEngine,cacheDrop } from '../dist/engine.js'
import { FuelStore } from '../dist/store.js'
import { ReadTurn, restoreRead } from '../dist/reads.js'
import { replay } from '../dist/replay.js'
import { account } from '../dist/accounting.js'

const usage=(read,prompt=1000)=>account({inputTokens:prompt-read,cacheReadTokens:read,outputTokens:7})
test('15 pp alert is exact across denominators and missing usage',()=>{
  assert.equal(cacheDrop(usage(700),usage(550)),true)
  assert.equal(cacheDrop(usage(700),usage(551)),false)
  assert.equal(cacheDrop(usage(700),usage(540)),true)
  assert.equal(cacheDrop(usage(7,10),usage(11,20)),true)
  assert.equal(cacheDrop(usage(7,10),usage(550000000000001,1e15)),false)
  assert.equal(cacheDrop(usage(7,10),null),false)
  assert.equal(cacheDrop(usage(0,0),usage(0)),false)
})
test('alert is reflected in turn diagnostics and overview',t=>{
  const db=new FuelStore(':memory:');t.after(()=>db.close())
  const engine=new FuelEngine(db)
  engine.event('a',{type:'turn/start',data:{turn:1},seq:1,time:Date.now()})
  for(const read of [700,550])engine.begin({provider:'p',model:'m',sessionId:'a',messages:[]})(usage(read),'stop')
  const s=engine.snapshot(undefined,undefined,'day')
  assert.equal(s.insights.drops,1)
  assert.equal(s.activity.sessions[0].dropTurn,1)
})
function fixture(text='const uniqueSymbol = 123',totalLines=360){
  const meta={path:'/project/test.ts',offset:1,totalLines,lines:Array.from({length:totalLines},(_,i)=>({number:i+1,text:i===33||i===254?text:'// sample source line '+i}))}
  return {meta,isError:false,content:restoreRead(meta)}
}
const accept={kind:'accept'}
const directive='精读 test.ts uniqueSymbol\n核对定义'
function setup(prompt='',source='user'){
  const turn=new ReadTurn(Buffer.alloc(32))
  turn.event('user/message',{source:{kind:source},content:[{type:'text',text:prompt}]})
  return turn
}
function read(turn,step,orig=fixture(),opts={}){
  const id='id'+step
  const args=opts.args??{file_path:'/project/test.ts'}
  turn.event('step/start',{step})
  turn.request(opts.messages??[])
  const op={type:'tool-call',name:'read',id}
  turn.event('assistant/message',{message:{content:opts.parallel?[op,op]:[op]}})
  turn.event('tool/call',{callId:id,name:'read',step,arguments:JSON.stringify(args)})
  const decision=turn.post({arguments:args,callId:id,rootCallId:id,signal:{aborted:false},name:'read',...opts.exec},orig,opts.decision??accept)
  const message={role:'tool',toolCallId:id,content:opts.override??decision.content??orig.content}
  const receipt=turn.event('tool/result',{message,meta:orig.meta})
  return {decision,message,receipt}
}
test('explicit focus keeps all matching windows, line numbers, and exact recoverability',()=>{
  const t=setup(directive), original=fixture()
  const baseline=structuredClone(original)
  const result=read(t,1,original)
  assert.deepEqual(result.receipt.ranges,[[12,52],[233,273]])
  for(const i of [34,255])assert.ok(result.message.content[0].text.includes(i+': const uniqueSymbol'))
  assert.ok(result.receipt.after<result.receipt.before)
  assert.deepEqual(original,baseline)
  assert.deepEqual(restoreRead(original.meta),baseline.content)
  assert.deepEqual(read(t,2,original,{messages:[result.message]}).message.content,baseline.content)
  assert.ok(!JSON.stringify(result.receipt).includes('uniqueSymbol'))
})
test('only an explicit user directive can narrow full-file reads',()=>{
  for(const [text,source] of [[directive,'skill-catalog'],['请用精读 test.ts uniqueSymbol'],['精读 other.ts uniqueSymbol'],['精读 test.ts missingSymbol'],['精读 test.ts sample']])
    assert.equal(read(setup(text,source),1).decision,accept)
})
test('downstream decisions, cancellation, ranges, errors and unverified metadata pass through',()=>{
  for(const opts of [{parallel:true},{args:{file_path:'test.ts',offset:1}},{exec:{parent:Symbol()}},{exec:{signal:{aborted:true}}},{decision:{kind:'block'}},{decision:{kind:'accept',value:1}},{decision:{kind:'accept',content:[]}}]){
    assert.equal(read(setup(directive),1,fixture(),opts).decision,opts.decision??accept)
  }
  for(const patch of [{isError:true},{meta:null},{additionalContexts:[{}]},{content:[{type:'image'}]},{meta:fixture('tampered').meta}]){
    assert.equal(read(setup(directive),1,{...fixture(),...patch}).decision,accept)
  }
  assert.equal(read(setup(directive),1,fixture(),{override:[]}).receipt,undefined)
})
test('reuse requires the exact previous result still present in the request and allows a full reread',()=>{
  const t=setup(), first=read(t,1)
  const second=read(t,2,fixture(),{messages:[first.message]})
  assert.equal(second.receipt.kind,'reuse')
  assert.deepEqual(read(t,3,fixture(),{messages:[second.message]}).message.content,first.message.content)
  for(const change of ['hidden','different','compacted','arguments','new user','step gap']){
    const t=setup(), first=read(t,1)
    if(change==='compacted') t.event('compaction/start',{})
    if(change==='new user') t.event('user/message',{source:{kind:'user'}})
    const second=read(t,change==='step gap'?3:2,change==='different'?fixture('edited'):fixture(),{
      messages:change==='hidden'?[]:[first.message],args:change==='arguments'?{file_path:'test.ts'}:undefined})
    assert.equal(second.decision,accept,change)
  }
})
test('only balanced mode creates a live optimizer, disabling takes effect mid-turn',t=>{
  for(const mode of ['observe','suggest','balanced']){
    const db=new FuelStore(':memory:');t.after(()=>db.close())
    const e=new FuelEngine(db)
    e.configure({...e.settings,mode})
    e.event('x',{type:'turn/start',seq:1,time:Date.now(),data:{turn:1}})
    assert.equal(e.snapshot().turnMode,mode)
    const active=()=>e.sessions.get(e.sessionId('x')).reads
    assert.equal(Boolean(active()),mode==='balanced')
    e.configure({...e.settings,mode:'observe'})
    assert.equal(active(),undefined)
  }
})
test('skill inventory and injected context are separated from actual user input',()=>{
  const messages=['user','skill-catalog','runtime-context'].map(kind=>({role:'user',source:{kind},content:'abcdef'}))
  const {sizes}=replay({messages}).summary
  assert.deepEqual([sizes.user,sizes.skills,sizes.injected],[8,8,8])
})
test('simple code lookup works without a directive, whole-file and editing requests keep full data',()=>{
  for(const q of ['请解释 test.ts 中的 uniqueSymbol 是怎么判断的？','分析 test.ts 里的 uniqueSymbol']){
    assert.equal(read(setup(q),1).receipt?.kind,'focus')
  }
  for(const q of ['请修改 test.ts 中的 uniqueSymbol','解释 test.ts 中的 uniqueSymbol 和 other','分析 test.ts 里的 uniqueSymbol 的调用链',directive+'，需要完整读取','解释 test.ts 中的 uniqueSymbol 的所有依赖']){
    assert.equal(read(setup(q),1).decision,accept,q)
  }
})
test('explicit whole-file request also bypasses duplicate suppression',()=>{
  const t=setup('完整读取全文两次'),first=read(t,1)
  assert.equal(read(t,2,fixture(),{messages:[first.message]}).decision,accept)
})
test('explicit Chinese requests for complete code or edits override focus and adjacent reuse',()=>{
  for (const request of ['请给出完整的代码','返回完整的源代码','完整的文件','返回全部源码','请勿省略任何一行','不得省略','不可截断','别省略','禁止截断','更改费率','把费率改为 5','改成 7']) {
    const t=setup('精读 test.ts uniqueSymbol\n'+request)
    const first=read(t,1)
    assert.equal(first.decision,accept,request)
    assert.equal(read(t,2,fixture(),{messages:[first.message]}).decision,accept,request)
  }
})
test('negative edit restrictions preserve explicit focus, but later edits still opt out',()=>{
  for(const rule of ['禁止其他工具、执行代码、联网、读取别的文件或更改任何内容。','请勿更改文件。','不得更改费率。']){
    const prompt=directive+'。'+rule
    assert.equal(read(setup(prompt),1).receipt?.kind,'focus')
    assert.equal(read(setup(prompt+'然后更改费率。'),1).decision,accept)
  }
})
