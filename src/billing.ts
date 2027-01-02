import { readFileSync,statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { createHash } from 'node:crypto'
import type { FuelStore } from './store.js'
import type { FuelEngine } from './engine.js'
import { account,estimateCostDetail } from './accounting.js'

type Invoice={provider:string;model:string;from:number;until:number;usd:number;tokens?:number}
const label=(s:unknown):string=>{
  if(typeof s!=='string'||!/^[\w./:-]{1,96}$/.test(s)||s.includes('://'))throw Error('invalid_route')
  return s
}
const timestamp=(v:unknown)=>{
  if(!Number.isSafeInteger(v)||Number(v)<1||Number(v)>8640000000000000)throw Error('invalid_time')
  return Number(v)
}
const validCount=(n:unknown)=>Number.isSafeInteger(n)&&Number(n)>=0
function invoice(x:Invoice):Invoice {
  const from=timestamp(x.from),until=timestamp(x.until)
  if(until<=from||!Number.isFinite(x.usd)||x.usd<0||x.usd>1e9||
    (x.tokens!==undefined&&!validCount(x.tokens)))throw Error('invalid_invoice')
  return {provider:label(x.provider),model:label(x.model),from,until,usd:x.usd,tokens:x.tokens}
}
export class Billing {
  constructor(private store:FuelStore,private engine:FuelEngine){}
  private invoices(){return this.store.setting<Invoice[]>('invoices.v1')??[]}
  importBills(input:unknown){
    if(!Array.isArray(input)||!input.length||input.length>200)throw Error('invoice_count')
    const rows=this.invoices()
    for(const value of input){
      const row=invoice(value)
      const same=rows.findIndex(x=>x.provider===row.provider&&x.model===row.model&&x.from===row.from&&x.until===row.until)
      if(same>=0)rows[same]=row
      else rows.push(row)
    }
    if(rows.length>500)throw Error('invoice_capacity')
    if(JSON.stringify(rows)!==JSON.stringify(this.invoices()))this.store.setting('invoices.v1',rows)
  }
  fileStatus='disabled'
  sync(){
    const file=process.env.DSH_FUEL_BILLS_FILE
    if(!file)return
    try{
      if(!isAbsolute(file)||!file.endsWith('.json')||file.startsWith('\\\\')||file.startsWith('//'))throw Error()
      const stat=statSync(file)
      if(!stat.isFile()||stat.size>262144)throw Error()
      this.importBills(JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,'')))
      this.fileStatus='ok'
    }catch{this.fileStatus='invalid'}
  }
  // Usage exports must be from a distinct source, never imported as
  // additional Harness usage. Provider-scoped external ids are idempotent.
  importUsage(rows:unknown){
    if(!Array.isArray(rows)||!rows.length||rows.length>500)throw Error('usage_count')
    const pricing=this.engine.settings.pricing
    const events=rows.map(x=>{
      const source=label(x.source),model=label(x.model),provider='external.'+source
      if(typeof x.id!=='string'||!x.id||x.id.length>160)throw Error('invalid_id')
      const usage=account(x.usage)
      if(!usage)throw Error('invalid_usage')
      const at=timestamp(x.at)
      if(at>Date.now()||at<Date.now()-this.engine.settings.retentionDays*86400000)throw Error('outside_retention')
      const id='ext:'+createHash('sha256').update(JSON.stringify([source,x.id])).digest('hex')
      const rate=pricing.routes[provider+'/'+model]
      const cost=estimateCostDetail(usage,rate)
      return {id,session:'external.'+source,turn:0,at,kind:'call',data:{
        provider,model,usage,usageStatus:'reported',usageSource:'import',usd:cost.usd,knownUsd:cost.knownUsd,
        charges:cost.charges,costStatus:cost.status,fieldStates:cost.fieldStates,priceVersion:rate?pricing.version:null,
        purpose:'external',reason:'reported',start:at,durationMs:0,step:0,changes:[],prefix:null,stable:null}}
    })
    let added=0
    const db=this.store.dbHandle
    db.exec('BEGIN IMMEDIATE')
    try{
      const get=db.prepare('SELECT at,data FROM events WHERE id=?')
      for(const event of events){
        const old=get.get(event.id)
        if(old){
          const prior=JSON.parse(String(old.data))
          if(old.at!==event.at||prior.model!==event.data.model||JSON.stringify(prior.usage)!==JSON.stringify(event.data.usage))throw Error('conflicting_usage_id')
        }else if(this.store.put(event))added++
      }
      db.exec('COMMIT')
    }catch(e){db.exec('ROLLBACK');throw e}
    this.store.invalidateUsage()
    return {added,duplicates:events.length-added}
  }
  // Compare reported session totals, independent of byte-based reuse estimates.
  sessions(){
    const now=Date.now(),since=now-this.engine.settings.retentionDays*86400000
    const rows=this.store.dbHandle.prepare(
      "SELECT session,min(at) AS started,max(at) AS ended,count(*) AS calls,"+
      "group_concat(DISTINCT json_extract(data,'$.provider')||'/'||json_extract(data,'$.model')) AS models,"+
      ['usage.total','usage.uncached','usage.read','usage.write','usage.output','usd'].map(field=>{
        const expr="json_extract(data,'$."+field+"')"
        return 'CASE WHEN count('+expr+')=count(*) THEN sum('+expr+') END AS '+field.split('.').at(-1)
      }).join(',')+
      " FROM events WHERE kind='call' AND at BETWEEN ? AND ? AND session!='unattributed' AND session NOT LIKE 'external.%'"+
      " GROUP BY session ORDER BY ended DESC LIMIT 100").all(since,now)
    return {since,now,rows}
  }
  reconcile(){
    const now=Date.now(),oldest=now-this.engine.settings.retentionDays*86400000
    const bills=this.invoices().sort((a,b)=>b.until-a.until)
    const summaries=new Map<string,ReturnType<FuelStore['usageBetween']>>()
    if(bills.length){
      for(const r of this.store.usageBetween(Math.max(oldest,Math.min(...bills.map(b=>b.from))),now)){
        const k=JSON.stringify([r.provider,r.model])
        if(!summaries.has(k))summaries.set(k,[])
        summaries.get(k)!.push(r)
      }
    }
    return bills.map(b=>{
      let calls=0,missing=0,tokens=0,unpriced=0,known=0
      for(const r of summaries.get(JSON.stringify([b.provider,b.model]))??[]){
        if(r.at<b.from||r.at>=b.until)continue
        calls++
        if(!r.usage)missing++
        else tokens+=r.usage.total
        if(r.usd==null)unpriced++
        known+=r.usd??r.knownUsd??0
      }
      const covered=b.from>=oldest&&b.until<=now&&calls>0&&!missing
      return {...b,calls,missing,unpriced,localTokens:tokens,knownUsd:known,
        deltaUsd:covered&&!unpriced?Number((known-b.usd).toFixed(9)):null,
        deltaTokens:covered&&b.tokens!==undefined?tokens-b.tokens:null}
    })
  }
}
