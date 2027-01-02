import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {apply} from '../dist/plugin.js'
import {RelayStore} from '../dist/provider.js'
import {FuelStore} from '../dist/store.js'
import {initialPlan} from '../dist/economy.js'

function harness(t){
  const dir=mkdtempSync(join(tmpdir(),'fuel-official-engine-')),clean=[],hooks={},routes=new Map()
  t.mock.method(RelayStore.prototype,'all',()=>[])
  const ctx={profileContext:{dir},on:(name,fn)=>{(hooks[name]??=[]).push(fn);return()=>{}},
    inject:(_,fn)=>fn(ctx),effect:fn=>clean.push(fn()),
    webServer:{register:r=>{routes.set(r.path,r.handler);return()=>{}}},
    connection:{admit:()=>({peer:{principal:{kind:'owner'}}})},tokenMeter:{estimateMessage:m=>JSON.stringify(m).length}}
  apply(ctx)
  t.after(async()=>{for(const fn of clean.reverse())if(typeof fn==='function')await fn();rmSync(dir,{recursive:true,force:true})})
  const call=async(body)=>{
    const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method:'POST',url:'/dsh-fuel/spend',socket:{remoteAddress:'127.0.0.1'},headers:{host:'127.0.0.1','x-dsh-fuel':'1','content-type':'application/json'}})
    let status,raw=''
    const res={setHeader(){},writeHead(code){status=code},end(chunk=''){raw+=chunk},once(){}}
    await routes.get('/dsh-fuel/spend')(req,res)
    return {status,body:JSON.parse(raw)}
  }
  const run=async()=>{
    const agent={session:{id:'official'},model:{current:()=>({provider:'deepseek',model:'deepseek-flash'})}},accept=async()=>({kind:'accept'})
    await hooks['agent/pre-step'][0]({agent,messages:[{role:'user',content:'检查单元测试'}]},accept)
    const text=['TAP version 13',...Array.from({length:50},(_,i)=>'# Subtest: synthetic '+i+'\nok '+(i+1)+' - synthetic '+i+'\n  ---\n  duration_ms: 1\n  ...'),'1..50','# tests 50','# pass 50','# fail 0'].join('\n')
    const result=await hooks['tools/post-execute'][0]({name:'pwsh',arguments:{command:'node --test'},callId:'official-test',agent},{content:[{type:'text',text}],isError:false},accept)
    return {result,text}
  }
  return {call,run}
}

test('official engine saves and trims fresh tool logs with zero relay while keeping its switch and enterprise boundary',async t=>{
  const h=harness(t)
  const enabled=await h.call({op:'plan',plan:{...initialPlan,repeat:3,steps:50,duplicateReads:true},fold:true,images:true})
  assert.equal(enabled.status,200,JSON.stringify(enabled.body))
  const on=await h.run()
  assert.ok(on.result.content?.[0].text.includes('passed tests omitted'))
  assert.ok(on.result.content[0].text.length<on.text.length)
  assert.equal((await h.call({op:'plan',allowOnly:true,plan:{...initialPlan,allow:[]}})).status,403,'enterprise allowlist stays isolated')
  assert.equal((await h.call({op:'plan',fold:false,images:false,plan:{...initialPlan,revision:1}})).status,200)
  assert.equal((await h.run()).result.content,undefined,'disabled fold must preserve original output')
})
