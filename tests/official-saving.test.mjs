import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { FreshOutput, reduceLog } from '../dist/fresh-output.js'
import { apply } from '../dist/plugin.js'
import { RelayStore } from '../dist/provider.js'
import { FuelStore } from '../dist/store.js'

const block=text=>({type:'text',text})
const output=text=>({content:[block(text)],isError:false})
const exec=(name,command,callId='a')=>({name,arguments:{command},callId})
const testrun=exec('pwsh','node --test')
const user={role:'user',content:'检查单元测试'}
const tap=['TAP version 13',...Array.from({length:45},(_,n)=>[
  '# Subtest: router case '+n,'ok '+(n+1)+' - router case '+n,
  '  ---','  duration_ms: 1.024',"  type: 'test'",'  ...'
].join('\n'))].join('\n')
const failure=['# Subtest: edge','not ok 46 - edge','  ---','  error: bad route',
  '  stack: |','    fn (test.js:4:20)','  ...','ok 47 - deferred # SKIP',
  '1..47','# tests 47','# pass 45','# fail 1','# skipped 1'].join('\n')
const search=Array.from({length:52},(_,i)=>'C:\\src\\engine\\billing\\current\\rates.ts:'+(i+1)+': rate('+i+')\r\n').join('')
const start=(content=user.content)=>{
  const f=new FreshOutput()
  f.step([{role:'user',content}])
  return f
}
test('TAP compacts passing blocks while retaining failure details, directives, summaries and sibling output',t=>{
  const raw=tap+'\n'+failure
  const event={...output(raw),isError:true}
  event.content.push(block('independent stderr'))
  const r=start().apply(testrun,event,false)
  assert.ok(r.content[0].text.includes('45 passed tests omitted'))
  assert.ok(r.content[0].text.includes(failure))
  assert.deepEqual(r.content[1],event.content[1])
  assert.equal(event.content[0].text,raw)
  assert.equal(r.tokens,null)
  assert.equal(Buffer.byteLength(raw)-r.bytes,Buffer.byteLength(r.content[0].text))
  t.diagnostic('synthetic TAP, first block bytes '+Buffer.byteLength(raw)+' -> '+Buffer.byteLength(r.content[0].text))
})

test('exact duplicate requires another call, same arguments and the prior visible reduced output',()=>{
  for(const mode of ['visible','modified','different command','same call','reset']){
    const f=start()
    const first=f.apply(testrun,output(tap),false)
    const prior={role:'tool',toolCallId:'a',content:mode==='modified'?[block('modified')]:first.content}
    if(mode==='reset')f.reset()
    f.step([user,prior])
    const command=mode==='different command'?'node --test other.mjs':'node --test'
    const b=f.apply(exec('pwsh',command,mode==='same call'?'a':'b'),output(tap),false)
    assert.equal(b.kind,mode==='visible'?'repeat_exact':'test_log_trim',mode)
  }
})

test('grep and shell rg retain every line and preserve unsupported mixed results',t=>{
  for(const name of ['grep','rg','pwsh','bash']){
    const call=exec(name,'rg -n rate')
    const r=start().apply(call,output(search),false)
    assert.equal(r.kind,'search_trim')
    assert.ok(r.content[0].text.includes('C:\\src\\engine\\billing\\current\\rates.ts:'))
    assert.deepEqual(r.content[0].text.split('\n').slice(2),Array.from({length:52},(_,i)=>'  '+(i+1)+': rate('+i+')'))
    assert.equal(start().apply(call,output(search+'warning: permission denied'),false),undefined)
    if(name==='rg')t.diagnostic('synthetic CRLF grep bytes '+Buffer.byteLength(search)+' -> '+Buffer.byteLength(r.content[0].text))
  }
})

test('no user scope, verbatim, non-beneficial meter, structured payloads and terminating results pass through',()=>{
  const event=output(tap)
  for(const f of [new FreshOutput(),start('逐字输出完整日志'),start('请分析每项耗时'),start('show full logs')])
    assert.equal(f.apply(testrun,event,false),undefined)
  assert.equal(start().apply(testrun,event,false,{estimateMessage:()=>10}),undefined)
  assert.equal(start().apply(testrun,{...event,concludesTurn:true},false),undefined)
  assert.equal(start().apply(testrun,{...event,content:[block(tap),{type:'image'}]},false),undefined)
  for(const raw of ['diff --git a b\n'+tap,JSON.stringify({tap}),tap.replaceAll('ok ','not ok ')])
    assert.equal(reduceLog(raw),raw)
})

test('isolated plugin hooks honor the engine switch independently of API connection and never mutate DeepSeek history',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'fuel-single-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let connected=false
  t.mock.method(RelayStore.prototype,'all',()=>connected?[{id:'test',provider:'deepseek'}]:[])
  for(const fold of [false,true]){
    const local=new FuelStore(join(dir,'dsh-fuel','telemetry.sqlite'))
    local.setting('controls.v1',{fold,capture:false,learn:false,stop:false,teamStop:false,strict:false,images:false,route:false,rules:[]})
    local.close()
    const clean=[],hooks={}
    const ctx={profileContext:{dir},on:(name,cb)=>{(hooks[name]??=[]).push(cb);return ()=>{}},
      inject:(_,fn)=>fn(ctx),effect:fn=>clean.push(fn()),webServer:{register:()=>()=>{}},
      connection:{admit:()=>({peer:{principal:{kind:'owner'}}})},
      tokenMeter:{estimateMessage:m=>JSON.stringify(m).length}}
    apply(ctx)
    try{
      let historyReads=0
      const session={id:'official',get surface(){historyReads++;return {nodes:[]}}}
      const agent={session,model:{current:()=>({provider:'deepseek',model:'deepseek-flash'})}}
      for(connected of [false,true]){
        const accept=async()=>({kind:'accept'})
        await hooks['agent/pre-step'][0]({agent,messages:[user]},accept)
        const result=await hooks['tools/post-execute'][0]({...testrun,agent},output(tap),accept)
        assert.equal(Boolean(result.content),fold)
      }
      assert.equal(historyReads,0)
    }finally{for(const fn of clean.reverse())if(typeof fn==='function')await fn()}
  }
})

