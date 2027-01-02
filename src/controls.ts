import { randomUUID } from 'node:crypto'
import { monthly } from './monthly.js'
import { Billing } from './billing.js'
import {Economy,audit} from './economy.js'
import type { FuelStore } from './store.js'
import type { FuelEngine } from './engine.js'
import { localStart } from './activity.js'
import { messageText } from './reuse/tasks.js'

type Model={provider:string;model:string;reasoningEffort?:string}
export type ManagedAgent={session:{id:string};model?:{current():Model|undefined;select(m:Model):void}}
type Rule={provider:string;from:string;to:string;maxChars:number}
const defaults={capture:false,learn:false,stop:false,teamStop:false,strict:false,fold:false,images:false,route:false,adaptive:false,failStop:false,compareRoute:'',rules:[] as Rule[]}
type Policy=typeof defaults
export function parsePolicy(value:unknown):Policy{
  if(!value || typeof value!=='object')throw Error('invalid_policy')
  const v=value as Policy
  const flags=['capture','stop','teamStop','strict','fold','images','route'] as const
  const policy={...defaults}
  if(v.learn!==undefined&&typeof v.learn!=='boolean')throw Error('invalid_policy')
  policy.learn=v.learn===true
  for(const key of ['adaptive','failStop'] as const){
    if(v[key]!==undefined && typeof v[key]!=='boolean')throw Error('invalid_policy')
    policy[key]=v[key]===true
  }
  if(v.compareRoute!==undefined&&v.compareRoute!==''){
    if(typeof v.compareRoute!=='string'||!/^[\w.@-]{1,80}\/[\w.@/-]{1,160}$/.test(v.compareRoute))throw Error('invalid_baseline')
    policy.compareRoute=v.compareRoute
  }
  for(const k of flags){
    if(typeof v[k]!=='boolean')throw Error('invalid_policy')
    policy[k]=v[k]
  }
  if(!Array.isArray(v.rules)||v.rules.length>16)throw Error('invalid_rules')
  policy.rules=v.rules.map(r=>{
    if(![r.provider,r.from,r.to].every(s=>typeof s==='string'&&/^[\w.@/-]{1,100}$/.test(s))||
      !Number.isInteger(r.maxChars)||r.maxChars<1||r.maxChars>8000||r.from===r.to)throw Error('invalid_rule')
    return {provider:r.provider,from:r.from,to:r.to,maxChars:r.maxChars}
  })
  return policy
}
const over=(q:{tokens?:number;usd?:number}|undefined,tokens:number,usd:number,missing:boolean,unpriced:boolean,strict:boolean)=>
  !!q && ((q.tokens!==undefined&&(tokens>=q.tokens||strict&&missing)) ||
          (q.usd!==undefined&&(usd>=q.usd||strict&&(missing||unpriced))))

export class Controls {
  readonly economy:Economy
  readonly billing:Billing
  resetTasks=()=>{}
  teamLimit:(unknownPrice:boolean)=>string|undefined=()=>'governance_unavailable'
  private pending=new Map<string,{agent:ManagedAgent;original:Model;selected:Model}>()
  private history:{at:number;action:string;detail:string}[]=[]
  private current:Policy
  constructor(private store:FuelStore,private engine:FuelEngine){
    this.economy=new Economy(store)
    this.billing=new Billing(store,engine)
    this.current=parsePolicy(store.setting('controls.v1')??defaults)
    this.history=store.setting<typeof this.history>('decisions.v1')??[]
  }
  get policy(){return this.current}
  shared(){
    const cap=this.store.setting<{from:number;usd:number}>('shared.budget')
    if(!cap?.usd)return null
    const expired=cap.from<Date.now()-this.engine.settings.retentionDays*86400000
    const row=this.store.dbHandle.prepare("SELECT sum(json_extract(data,'$.usd')) usd,count(*)-count(json_extract(data,'$.usd')) missing FROM events WHERE kind='call' AND at>=?").get(cap.from)!
    return {...cap,expired,used:Number(row.usd),missing:Number(row.missing)}
  }
  startBudget(usd:unknown){
    if(typeof usd!=='number'||!Number.isFinite(usd)||usd<0||usd>1000000)throw Error('invalid_budget')
    const from=Date.now()
    this.store.writeTransaction(()=>{
      this.store.setting('shared.budget',{from,usd})
      audit(this.store,'shared_budget',String(usd))
    })
  }
  report(previous=false){return monthly(this.store,this.engine.settings.retentionDays,previous)}
  original(raw?:string, route?:Model){
    const pending=raw?this.pending.get(raw):undefined
    if(pending&&route?.provider===pending.selected.provider&&route.model===pending.selected.model)
      return pending.original.provider+'/'+pending.original.model
  }
  channel(relay:string,status:number,ms:number){
    try{this.store.put({id:randomUUID(),kind:'channel',session:'gateway',turn:0,at:Date.now(),
      data:{relay:relay.slice(0,96),status,ms,ok:status>=200&&status<300?1:0}})}catch{}
  }
  resume(){this.store.setting('guard.resume',Date.now());this.note('resume','owner')}
  reduction(kind:string,bytes:number,tokens:number|null){
    this.note('fold',kind+':'+(bytes/1024).toFixed(1)+'KB',{kind,bytes,tokens})
  }
  note(action:string,detail:string,reduction?:{kind:string;bytes:number;tokens:number|null}){
    if(['blocked','route','failover','fold','resume','skip'].includes(action)){
      try{this.store.put({id:randomUUID(),kind:'control',session:'controls',turn:0,at:Date.now(),data:{action,...reduction}})}catch{}
    }
    this.history.unshift({at:Date.now(),action,detail:detail.slice(0,140)})
    this.history.length=Math.min(this.history.length,40)
    try{this.store.setting('decisions.v1',this.history)}catch{}
  }
  save(input:unknown){
    const next=parsePolicy(input)
    this.store.writeTransaction(()=>{
      this.store.setting('controls.v1',next)
      audit(this.store,'controls',JSON.stringify(next))
    })
    this.current=next
    if(!next.capture||!next.learn)this.resetTasks()
  }
  view(){
    return {shared:this.shared(),policy:this.policy,history:this.history,invoices:this.billing.reconcile(),fileStatus:this.billing.fileStatus}
  }
  blocked(raw?:string,route?:Model){
    const p=this.policy
    try{
      const reason=this.economy.blocked(raw,route)
      if(reason)return reason
      const shared=this.shared()
      if(shared){
        if(shared.expired)return 'shared_retention'
        if(shared.missing||route&&!this.engine.settings.pricing.routes[route.provider+'/'+route.model])return 'shared_unpriced'
        if(shared.used>=shared.usd)return 'shared_limit'
      }
      if(p.failStop){
        const after=Math.max(Date.now()-10*60000,this.store.setting<number>('guard.resume')??0)
        const last=this.store.dbHandle.prepare("SELECT json_extract(data,'$.reason') reason FROM events WHERE kind='call' AND at>? ORDER BY at DESC,rowid DESC LIMIT 3").all(after)
        if(last.length===3&&last.every(r=>r.reason==='error'))return 'three_failures'
      }
      if(!p.stop&&!p.teamStop)return
      const unknownPrice=!!route&&!this.engine.settings.pricing.routes[route.provider+'/'+route.model]
      if(p.teamStop){
        const team=this.teamLimit(unknownPrice)
        if(team)return team
      }
      if(!p.stop)return
      const now=Date.now(),{budgets,retentionDays}=this.engine.settings
      const id=raw?this.engine.sessionId(raw):'unattributed'
      const turn=this.store.all({session:id,kind:'start',limit:1})[0]?.turn??0
      const since=now-retentionDays*86400000
      for(const scope of ['task','session','day','month'] as const){
        const limit=budgets[scope]
        if(limit?.tokens===undefined&&limit?.usd===undefined)continue
        if(p.strict&&limit.usd!==undefined&&unknownPrice)return scope+'_unknown_price'
        const scoped=scope==='task'||scope==='session'
        const start=scoped?since:localStart(now,scope)
        if(!scoped&&start<since&&p.strict)return scope+'_retention'
        const row=this.store.dbHandle.prepare("SELECT sum(json_extract(data,'$.usage.total')) AS tok,sum(json_extract(data,'$.usd')) AS usd,count(*)-count(json_extract(data,'$.usage.total')) AS missing,count(*)-count(json_extract(data,'$.usd')) AS unpriced FROM events WHERE kind='call' AND at BETWEEN ? AND ?"+
          (scoped?' AND session=?':'')+(scope==='task'?' AND turn=?':''))
          .get(Math.max(start,since),now,...(scoped?[id]:[]),...(scope==='task'?[turn]:[]))!
        if(over(limit,Number(row.tok),Number(row.usd),!!row.missing,!!row.unpriced,p.strict))return scope
      }
    }catch{return 'accounting_unavailable'}
  }
  // Estimate a cold switch using this session's last reported usage. Only use
  // comparable, recent samples. No generated traffic and no prompt storage.
  warmRoute(raw?:string){
    if(!raw)return
    const row=this.store.all({session:this.engine.sessionId(raw),kind:'call',limit:1})[0]
    if(!row||row.at<Date.now()-600000)return
    const d=row.data as {provider:string;model:string;reason:string;usage?:{uncached:number;read:number|null;write:number|null;output:number;prompt:number}}
    const u=d.usage
    if(!u||!u.read||u.read<1024||d.reason==='error'||d.reason==='aborted')return
    const key=d.provider+'/'+d.model
    const rate=this.engine.settings.pricing.routes[key]
    if(!rate)return
    const warm=u.uncached*rate.uncached+u.read*rate.read+(u.write??0)*rate.write+u.output*rate.output
    return {key,preferOver:(other:string)=>{
      const b=this.engine.settings.pricing.routes[other]
      return !!b&&warm<=u.prompt*b.uncached+u.output*b.output
    }}
  }
  select(agent:ManagedAgent,message:{content?:unknown}){
    if(!this.policy.route||!agent.model||this.pending.has(agent.session.id))return
    const current=agent.model.current()
    if(!current)return
    const content=message.content
    if(Array.isArray(content)&&content.some(x=>x?.type!=='text'))return
    const text=messageText(content).trim()
    if(!text||!/(翻译|改写文案|润色|拼写|摘要|总结|解释|translate|summari[sz]e|proofread)/i.test(text)||
       /修复|架构|修改|部署|安全|实现|调试|重构|代码|debug|implement|security|refactor|deploy|fix|code/i.test(text))return
    const rates=this.engine.settings.pricing.routes
    const a=rates[current.provider+'/'+current.model]
    const keys=['uncached','output','read','write'] as const
    if(!a)return
    const prior=this.warmRoute(agent.session.id)
    const candidates=this.policy.rules.flatMap(r=>{
      if(r.provider!==current.provider||r.from!==current.model||text.length>r.maxChars||
        this.economy.blocked(undefined,{provider:r.provider,model:r.to}))return []
      const b=rates[current.provider+'/'+r.to]
      if(!b||keys.some(k=>b[k]>a[k])||!keys.some(k=>b[k]<a[k]))return []
      if(prior?.key===current.provider+'/'+current.model&&prior.preferOver(r.provider+'/'+r.to))return []
      return [{...r,score:b.uncached+b.output}]
    })
    const rule=candidates.sort((x,y)=>x.score-y.score)[0]
    if(!rule)return
    const selected={provider:current.provider,model:rule.to}
    agent.model.select(selected)
    this.pending.set(agent.session.id,{agent,original:current,selected})
    this.note('route',current.model+' → '+rule.to)
  }
  restore(id:string){
    const row=this.pending.get(id)
    if(!row)return
    this.pending.delete(id)
    const model=row.agent.model,now=model?.current()
    if(now && now.provider===row.selected.provider && now.model===row.selected.model && !now.reasoningEffort)
      model?.select(row.original)
  }
}
