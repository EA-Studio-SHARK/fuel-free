import { win32, posix } from 'node:path'
import { restoreRead } from '../reads.js'
import type { Execution, Outcome, Decision } from '../reads.js'
import { ReuseStore } from './store.js'
import { indexSelection } from './workflow.js'

const query = /^列出 ([\p{L}\p{N}_.-]{1,100}\.[cm]?[jt]s) 的显式导出名称$/u

export function selectExportRead(exec:Execution,result:Outcome,decision:Decision,question:string) {
  const name = typeof question === 'string' && query.exec(question.trim())?.[1]
  if (!name || exec.name !== 'read' || !exec.callId || exec.callId !== exec.rootCallId ||
    exec.parent !== undefined || exec.signal?.aborted !== false || result.isError !== false ||
    result.concludesTurn || result.additionalContexts?.length || decision.kind !== 'accept' ||
    'content' in decision || 'value' in decision || decision.additionalContexts?.length) return
  const args = exec.arguments as {file_path?:string}
  const path = args?.file_path
  if (!path || typeof path !== 'string' || Object.keys(args).length !== 1 ||
    !(posix.isAbsolute(path) || /^[a-z]:[\\/]/i.test(path)) ||
    path.split(/[\\/]/).includes('..') || win32.basename(path) !== name) return
  const meta = result.meta as {path:string;lines:{text:string}[]}
  if (meta?.path !== path || result.content?.length !== 1 || result.content[0]?.type !== 'text' ||
    typeof result.content[0].text !== 'string' || result.content[0].text.length > 100000 ||
    !Array.isArray(meta.lines) || meta.lines.length > 4096 ||
    meta.lines.reduce((size,l)=>size+(l?.text?.length ?? 0),0)>64000) return
  const original = restoreRead(meta)
  if (!original || original[0].text !== result.content[0].text) return
  return {name,source:meta.lines.map(line=>line.text).join('\n')}
}

// Shadow only. Never return an alternative tool decision. Retain no raw reads.
export class ExportProbe {
  private slots = new Map<string,{question?:string;store?:ReuseStore;count:number}>()
  private org?:string
  private totals = {matched:0,reused:0,originalBytes:0,indexBytes:0,skipped:0}
  status(){return {enabled:!!this.org,...this.totals}}
  configure(org?:string){
    for(const slot of this.slots.values()) slot.store?.close()
    this.slots.clear()
    this.org=org
    this.totals={matched:0,reused:0,originalBytes:0,indexBytes:0,skipped:0}
  }
  dispose(id:string){
    this.slots.get(id)?.store?.close()
    this.slots.delete(id)
  }
  step(id:string,messages:readonly unknown[]){
    if(!this.org || !id)return
    const prior=this.slots.get(id)
    if(prior) prior.question=undefined
    const last=messages.at(-1) as {role?:string;content?:unknown}
    if(last?.role!=='user')return
    const c=last.content
    const text=Array.isArray(c) && c.length===1 && c[0]?.type==='text'?c[0].text:c
    if(typeof text!=='string'||text.length>160||!query.test(text.trim()))return
    if(!prior && this.slots.size>=8)this.dispose(this.slots.keys().next().value!)
    const slot=prior??{count:0,question:undefined}
    slot.question=text.trim()
    this.slots.set(id,slot)
  }
  observe(exec:Execution,result:Outcome,decision:Decision,authorized:(org:string)=>boolean){
    if(!this.org)return
    const id=exec.agent?.session.id
    const slot=id && this.slots.get(id)
    if(!slot || !slot.question)return
    const question=slot.question
    slot.question=undefined
    try {
      const input=selectExportRead(exec,result,decision,question)
      if(!input)return
      if(!authorized(this.org)){this.configure();return}
      if(slot.count>=32){slot.store?.close();slot.store=undefined;slot.count=0}
      slot.store??=new ReuseStore(':memory:')
      const task=indexSelection(slot.store,this.org,[input])
      slot.count++
      this.totals.matched++
      this.totals.reused+=task.reused.length
      this.totals.originalBytes+=Buffer.byteLength(result.content[0].text!)
      this.totals.indexBytes+=Buffer.byteLength(JSON.stringify(task.index))
    } catch {this.totals.skipped++}
  }
}
