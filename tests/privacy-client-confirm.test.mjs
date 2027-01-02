import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const source=readFileSync(new URL('../web/models.js',import.meta.url),'utf8')
const start=source.indexOf('  async function runModelOp(payload,okMsg){')
const end=source.indexOf('  async function runSpendOp(',start)
assert.ok(start>=0&&end>start)
const shipped=source.slice(start,end)
function context(accept,locale='zh'){
 const calls=[],prompts=[]
 const ctx=vm.createContext({busy:false,data:null,spend:null,t:(en,zh)=>locale==='zh'?zh:en,
  confirm:text=>{prompts.push(text);return accept},request:async(...args)=>{calls.push(args);return {ok:true,body:{relays:[]}}},
  setStatus(){},render(){}})
 vm.runInContext(shipped+';globalThis.invoke=runModelOp;',ctx)
 return {ctx,calls,prompts}
}

test('declining client apply or restore stops before any request and leaves busy state unchanged',async()=>{
 for(const op of ['apply_client','restore_client']){
  const {ctx,calls,prompts}=context(false)
  const result=await ctx.invoke({op,client:'codex'})
  assert.equal(result.cancelled,true);assert.equal(calls.length,0);assert.equal(prompts.length,1);assert.equal(ctx.busy,false)
  for(const text of ['config.toml','auth.json','明文','DPAPI'])assert.ok(prompts[0].includes(text))
 }
})

test('accepted client operation sends exactly one operation after explicit bilingual storage warning',async()=>{
 for(const locale of ['en','zh']){
  const {ctx,calls,prompts}=context(true,locale)
  await ctx.invoke({op:'apply_client',client:'codex',mode:'gateway'})
  assert.equal(calls.length,1);assert.equal(prompts.length,1);assert.equal(ctx.busy,false)
  assert.equal(JSON.parse(calls[0][1].body).op,'apply_client')
  for(const text of ['config.toml','auth.json','DPAPI'])assert.ok(prompts[0].includes(text))
 }
})
