import {createHash} from 'node:crypto'
import type {FuelStore} from './store.js'

export const initialPlan={revision:0,repeat:0,steps:0,output:0,duplicateReads:false,allow:[] as string[]}
type Plan=typeof initialPlan
export type Trail={at:number;action:string;scope:string;actor:string;prevHash?:string;hash?:string}
function chainHash(prevHash:string,at:number,actor:string,action:string,scope:string){
  return createHash('sha256').update(JSON.stringify([prevHash,at,actor,action,scope])).digest('hex')
}
export function audit(store:FuelStore,action:string,scope='',actor='owner'){
  const list=store.setting<Trail[]>('spend.audit')??[]
  const at=Date.now()
  const prevHash=list[0]?.hash??'GENESIS'
  const hash=chainHash(prevHash,at,actor,action,scope)
  store.setting('spend.audit',[{at,action,scope,actor,prevHash,hash},...list].slice(0,300))
}
export function verifyAuditChain(entries:Trail[]):{valid:boolean;total:number;verified:number;brokenIndex:number|null}{
  if(!Array.isArray(entries)||!entries.length)return {valid:true,total:0,verified:0,brokenIndex:null}
  // Entries are stored newest-first; walk oldest -> newest.
  const chrono=[...entries].reverse()
  let verified=0
  let expectedPrev:string|null=null
  for(let i=0;i<chrono.length;i++){
    const e=chrono[i]
    if(!e.hash){
      expectedPrev=null
      continue
    }
    const prev=e.prevHash??'GENESIS'
    if(expectedPrev!==null&&prev!==expectedPrev){
      return {valid:false,total:entries.length,verified,brokenIndex:entries.length-1-i}
    }
    const computed=chainHash(prev,e.at,e.actor,e.action,e.scope)
    if(computed!==e.hash){
      return {valid:false,total:entries.length,verified,brokenIndex:entries.length-1-i}
    }
    verified++
    expectedPrev=e.hash
  }
  return {valid:true,total:entries.length,verified,brokenIndex:null}
}
export function validatePlan(v:Plan):Plan{
  const valid=(n:number,min:number,max:number)=>Number.isSafeInteger(n)&&(n===0||n>=min&&n<=max)
  if(!v||!valid(v.revision,1,Number.MAX_SAFE_INTEGER-1)||!valid(v.repeat,2,20)||!valid(v.steps,2,500)||!valid(v.output,16,8192)||
    !Array.isArray(v.allow)||v.allow.length>100||v.allow.some(s=>typeof s!=='string'||!/^[\w.@-]{1,100}\/[\w.@:/-]{1,120}$/.test(s)||s.includes('://')))
    throw Error('invalid_plan')
  if(typeof v.duplicateReads!=='boolean')throw Error('invalid_plan')
  return {revision:v.revision,repeat:v.repeat,steps:v.steps,output:v.output,duplicateReads:v.duplicateReads,allow:[...new Set(v.allow)].sort()}
}
type Turn={steps:number;repeats:number;last:string;seen:Set<number>;tools:Map<string,string>}
export class Economy {
  private turns=new Map<string,Turn>()
  constructor(private store:FuelStore){}
  get plan(){return this.store.setting<Plan>('spend.plan')??initialPlan}
  save(input:Plan,enterprise:boolean,locked:boolean){
    const next=validatePlan(input)
    this.store.writeTransaction(()=>{
      const current=this.plan
      if(next.revision!==current.revision)throw Error('conflict')
      if(JSON.stringify(next.allow)!==JSON.stringify(current.allow)&&(!enterprise||locked))throw Error('restricted')
      next.revision++
      this.store.setting('spend.plan',next)
      audit(this.store,'plan',JSON.stringify(next))
    })
  }
  end(id:string){this.turns.delete(id)}
  track(id:string,event:{type:string;seq:number;data:Record<string,unknown>}){
    if(event.type==='turn/end'||event.type==='turn/start')this.end(id)
    if(!['tool/result','tool/call','assistant/message'].includes(event.type))return
    const plan=this.plan
    if(!plan.repeat&&!plan.steps)return
    const row=this.turns.get(id)??{steps:0,repeats:0,last:'',seen:new Set<number>(),tools:new Map<string,string>()}
    if(row.seen.has(event.seq))return
    if(this.turns.size>=256&&!this.turns.has(id))this.end(this.turns.keys().next().value!)
    row.seen.add(event.seq)
    if(row.seen.size>512)row.seen.delete(row.seen.values().next().value!)
    this.turns.set(id,row)
    const d=(event.data??{}) as any,m=d.message
    const remember=(key:unknown,name:unknown)=>{
      if(typeof key!=='string'||!key||key.length>256||typeof name!=='string'||name.length>128)return
      row.tools.set(key,name)
      if(row.tools.size>128)row.tools.delete(row.tools.keys().next().value!)
    }
    if(event.type==='tool/call'){remember(d.callId,d.name);return}
    if(event.type==='assistant/message'){
      row.steps++
      if(Array.isArray(m?.content))for(const part of m.content)if(part?.type==='tool-call')remember(part.id,part.name)
      return
    }
    const key=m?.toolCallId??m?.source?.callId??m?.callId??d.callId
    const name=m?.toolName??m?.source?.name??d.name??row.tools.get(key)
    row.tools.delete(key)
    if(!plan.repeat)return
    const failed=m?.isError||d.meta?.exitCode||d.value?.exitCode
    const text=Array.isArray(m?.content)?m.content.filter((b:any)=>b?.type==='text'&&typeof b.text==='string').map((b:any)=>b.text).join('\n'):''
    // Ignore short successful status messages and edits. Only retain a digest in memory.
    if(!name||!text||(!failed&&(!/^(read|grep|glob|search|list)$/.test(name)||text.length<800))){
      row.repeats=0;row.last='';return
    }
    const hash=createHash('sha256').update(JSON.stringify([name,!!failed,text])).digest('hex')
    row.repeats=hash===row.last?row.repeats+1:1
    row.last=hash
  }
  blocked(id?:string,route?:{provider:string;model:string},checkTurn=true){
    const policy=this.plan
    if(route&&policy.allow.length&&!policy.allow.includes(route.provider+'/'+route.model))return 'model_policy'
    const row=id&&this.turns.get(id)
    if(!row||!checkTurn)return
    if(policy.repeat&&row.repeats>=policy.repeat)return 'repeated_result'
    if(policy.steps&&row.steps>=policy.steps)return 'step_limit'
  }
  view(){
    return {plan:this.plan,audit:this.store.setting<Trail[]>('spend.audit')??[]}
  }
}
