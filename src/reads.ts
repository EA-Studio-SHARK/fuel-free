export type Risk = 'usage-gap'|'cache-evidence-missing'|'cache-drop'|'recent-reread'|'route-change'|'output-growth'
export function readRisk(signal:{
  missing:boolean; cacheMissing?:boolean; hitDrop:boolean; recovered:boolean; routeChanged:boolean;
  output:number|null; previousOutput:number|null
}): Risk | undefined {
  if(signal.missing) return 'usage-gap'
  if(signal.recovered) return 'recent-reread'
  if(signal.routeChanged) return 'route-change'
  if(signal.cacheMissing) return 'cache-evidence-missing'
  if(signal.hitDrop) return 'cache-drop'
  if(signal.output!=null && signal.previousOutput!=null &&
      signal.output>=2*signal.previousOutput && signal.output-signal.previousOutput>=256)return 'output-growth'
}
import { pythonClosure } from './python.js'
import { symbolClosure } from './symbols.js'
import { digest } from './cache.js'
import { basename, isAbsolute, sep } from 'node:path'

type Block = { type: string; text?: string; name?: string; id?: string }
type Message = { role: string; content?: unknown; toolCallId?: string }
export type Execution = { agent?: {session: {id: string; header?: {cwd?:string}}}; parent?: unknown; callId: string; rootCallId: string;
  name: string; signal: AbortSignal; arguments: unknown }
export type Outcome = { content: Block[]; isError: boolean; value?: unknown; meta?: unknown; additionalContexts?: unknown[]; concludesTurn?: boolean }
export type Decision = { kind: 'accept' | 'block'; content?: Block[]; value?: unknown; additionalContexts?: unknown[] }
type Window = { path: string; offset: number; totalLines: number; lines: {number:number; text:string}[] }
type Target = { file: string; symbol: string }
export type Receipt = { strategy?: 'python-ast'|'typescript-ast'|'windows'|'visible-repeat'; imports?: number; kind: 'focus' | 'reuse'; before: number; after: number; ranges: number[][]; total: number }
type Pending = { original: string; output: string; receipt?: Receipt }
const size = (content: unknown) => Buffer.byteLength(JSON.stringify(content))
const record = (x: unknown) => x && typeof x === 'object' ? x as Record<string,unknown> : {}

// Reconstruct from official, persisted read metadata. Refuse unfamiliar, partial
// or truncated presentations. Fuel never reads a path or keeps the file itself.
export function requestsFullText(text:string){return forceFull.test(text)}

export function restoreRead(meta: unknown): Block[] | null {
  const m = meta as Window
  if (!m || typeof m.path !== 'string' || /[\r\n<>]/.test(m.path) || m.offset !== 1 ||
      !Array.isArray(m.lines) || m.totalLines !== m.lines.length || !m.lines.length || m.totalLines > 4096 ||
      !m.lines.every((l,i)=>l?.number===i+1 && typeof l.text==='string' && !/[\r\n]|\(line truncated to \d+ chars\)/.test(l.text))) return null
  return [{ type:'text', text:'<path>'+m.path+'</path>\n<type>file</type>\n<content>\n'+
    m.lines.map(l=>l.number+': '+l.text).join('\n')+'\n\n(End of file - total '+m.totalLines+' lines)\n</content>' }]
}

const forceFull=/全文|完整(?:地|的)?(?:读取|查看|文件|内容|源码|源?代码|上下文|原文|输出)|读取完整|通读|逐行|逐字|原样|(?:不(?:要|能|得|可)?|勿|别|禁止)(?:省略|裁剪|折叠|截断|压缩)|全部(?:内容|源码|源?代码|行)|所有行|整份|全文件|整个文件|\b(?:whole|entire|complete|full)\s+(?:source|file|text|contents?|context|code|output|result)|\bin full\b|\b(?:verbatim|unabridged|untruncated|unmodified)\b|\bread all\b|\bevery line\b|\b(?:do not|don't|never|no)\s+(?:omit|truncate|compress|elide|summari[sz]e|shorten)/i
const mutating=/修改|改为|改成|改写|删除|修复|写入|重构|替换|改动|更正|修正|调用链|所有依赖|\b(edit|write|rewrite|delete|fix|patch|refactor|replace|modify|rename|update|implement)\b/i

// A prohibition may end a list of forbidden actions. Do not suppress a
// separate edit instruction elsewhere in the same prompt.
function requestsMutation(text: string) {
  if (mutating.test(text)) return true
  if (!text.includes('更改')) return false
  const remaining = text.replace(/(?:禁止|不得|严禁|请勿|不要)(?:[^。！？；，\n更]{1,80}[或及、])?更改/g, '')
  return remaining.includes('更改')
}

// Match the actual executed read to its corresponding event. Preserve the
// distinction between an absolute path and another file with the same name.
// Resolve nothing on disk. An ambiguous relative path is never normalized.
function readArgument(args:unknown):string|undefined {
  const input=record(args), file=input.file_path
  if(Object.keys(input).length!==1 || typeof file!=='string' || !file || /[\x00-\x1f]/.test(file)) return
  if(file.split(/[\\/]/).includes('..'))return
  return file
}

function matchesPath(actual:string,file:string){
  if(process.platform==='win32'){
    const a=actual.replace(/\\/g,'/'), f=file.replace(/\\/g,'/')
    if(isAbsolute(file)||f.startsWith('/')) return a===f
    const rel=f.startsWith('./')?f.slice(2):f
    return a===f||a===rel||a.endsWith('/'+rel)
  }
  if(isAbsolute(file)) return actual===file
  const rel=file.startsWith('.'+sep)?file.slice(2):file
  return actual===file||actual===rel||actual.endsWith(sep+rel)
}

function directive(data: Record<string, unknown>): Target | undefined {
  if (record(data.source).kind !== 'user' || !Array.isArray(data.content) || data.content.length!==1 ||
      data.content[0]?.type!=='text' || typeof data.content[0].text!=='string') return
  const text=data.content[0].text.trim()
  if(text.length>2000 || forceFull.test(text)) return
  if(requestsMutation(text) || /(?:\r?\n)[ \t]*(?:精读|Fuel focus)[ \t]+/.test(text)) return
  const explicit=/^(?:精读|Fuel focus)[ \t]+([\w.-]+\.(?:ts|tsx|js|jsx|mjs|py))[ \t]+([a-zA-Z_][\w]{2,79})[ \t]*(?:\r?\n|$)/.exec(text)
  if(explicit) return {file:explicit[1],symbol:explicit[2]}
  // Recognize a single, narrowly framed read-only question. Never infer a
  // target from a tool, a reminder, a document, a filename alone or an edit.
  if(text.length>240 || /[\r\n]|修改|改写|删除|修复|写入|重构|替换|所有|依赖|调用链|上下文/.test(text)) return
  const natural=/^(?:请)?(?:只读分析|解释|查看|定位|分析)\s*[`「]?([\w.-]+\.(?:ts|tsx|js|jsx|mjs))[`」]?\s*(?:里|中)(?:的)?\s*[`「]?([a-zA-Z_][\w]{2,79})[`」]?([^a-zA-Z0-9_$]*)$/.exec(text)
  if(natural && /^\s*(?:的(?:定义|作用|逻辑|实现|返回值|参数)|是怎么(?:判断|实现|计算|工作)的|怎么用|做了什么|有什么用|在哪里)?\s*[。？！!?]?$/.test(natural[3])) return {file:natural[1],symbol:natural[2]}
}

type Parsed = Awaited<ReturnType<typeof pythonClosure>>
function focused(m: Window, target: Target, parsed?:Parsed) {
  if (basename(m.path)!==target.file) return
  const word=new RegExp('(?:^|[^a-zA-Z0-9_$])'+target.symbol+'(?![a-zA-Z0-9_$])')
  const hits=m.lines.filter(l=>word.test(l.text))
  if (!hits.length || hits.length>8) return
  // Windows alone can drop a return branch or constants outside the window.
  // Require an AST; adjacent-repeat reuse stays available to every language.
  const py=target.file.endsWith('.py')
  const ast=py?parsed:symbolClosure(target.file,m.lines.map(l=>l.text).join('\n'),target.symbol)
  if(!ast) return
  const windows=hits.map(({number})=>[Math.max(1,number-22),Math.min(m.totalLines,number+18)])
  const candidates=[...windows,...ast.ranges].sort((a,b)=>a[0]-b[0])
  const ranges:number[][]=[]
  for(const [first,last] of candidates){
    const prev=ranges.at(-1)
    if(prev && prev[1]+4>=first) prev[1]=Math.max(prev[1],last)
    else ranges.push([first,last])
  }
  const length=ranges.reduce((n,[start,end])=>n+end-start+1,0)
  if (ranges.length>8 || length>m.totalLines*0.6) return
  const lines=ranges.map(([first,last])=>m.lines.slice(first-1,last).map(l=>l.number+': '+l.text).join('\n')).join('\n[lines omitted]\n')
  const text='[DSH Fuel: excerpt only, lines '+ranges.map(pair=>pair.join('-')).join(', ')+' of '+m.totalLines+'. Other lines omitted. Read this file again for the full result before edits or if context is missing.]\n'+lines
  return {text,ranges, strategy:py?'python-ast' as const:'typescript-ast' as const,imports:ast.imports}
}

// One instance per live turn. A new tool batch, retry, edit, compaction or
// cancellation invalidates prior eligibility. Only a committed result counts.
export class ReadTurn {
  private confirmed?: {id:string;digest:string;path:string;ref:string}
  private target?: Target
  private previous?: {id:string; output:string; args:string; step:number}
  private visible=false
  private current?: {id:string; args:string; fileHash:string; verifiedFull?:string}
  private ids=new Set<string>()
  private single?: string
  private pending?: Pending
  private step=0
  private used=false
  private bypass=false
  private users=0
  private risk?:Risk
  private held?:{id:string;reason:Risk;original:string}
  setRisk(risk:Risk|undefined) { this.risk=risk }
  holdReason(data:Record<string,unknown>) {
    const entry=this.held, message=record(data.message)
    this.held=undefined
    if(!entry || message.isError || entry.id!==message.toolCallId || digest(this.key,message.content)!==entry.original)return
    return entry.reason
  }
  constructor(private key:Buffer){}
  event(type:string,data:Record<string,unknown>): Receipt | undefined {
    if(type==='user/message' && record(data.source).kind==='user'){
      this.users++
      if(this.users!==1 || !Array.isArray(data.content) || data.content.length!==1 ||
        data.content[0]?.type!=='text' || typeof data.content[0]?.text!=='string' ||
        forceFull.test(data.content[0].text) || requestsMutation(data.content[0].text))this.bypass=true
      this.target=this.users===1 ? directive(data) : undefined
      this.previous=undefined
      this.visible=false
    }
    if(type==='step/start'){
      this.step=Number(data.step)
      this.single=undefined
      this.current=undefined
      this.pending=undefined
      this.visible=false
    }
    if(type==='assistant/message'){
      const blocks=record(data.message).content
      const ops=Array.isArray(blocks)?blocks.filter(b=>b?.type==='tool-call'):[]
      this.single=ops.length===1 && ops[0].name==='read' ? ops[0].id : undefined
      if(!this.single) this.previous=undefined
    }
    if(type==='compaction/start'||type==='assistant/attempt'){
      this.bypass=true
      this.previous=undefined
      this.target=undefined
      this.current=undefined
      this.pending=undefined
    }
    if(type==='tool/call'){
      if(this.current || typeof data.callId!=='string' || !data.callId || this.ids.has(data.callId) || this.ids.size>=256){
        this.bypass=true
        this.current=this.pending=this.previous=undefined
        return
      }
      this.ids.add(data.callId)
      this.current=undefined
      this.pending=undefined
      if(data.name!=='read'||typeof data.callId!=='string'||this.single!==data.callId||
        typeof data.arguments!=='string'||this.step!==data.step){
        this.previous=undefined
        return
      }
      let file
      try{file=readArgument(JSON.parse(data.arguments))}catch{ /* unsupported host serialization */ }
      if(!file){this.previous=undefined;return}
      this.current={id:data.callId,args:digest(this.key,data.arguments),fileHash:digest(this.key,file)}
    }
    if(type==='tool/result'){
      const m=record(data.message)
      const call=this.current, p=this.pending
      this.pending=undefined
      this.current=undefined
      this.previous=undefined
      if(!call||!p||m.isError||call.id!==m.toolCallId||digest(this.key,m.content)!==p.output) return
      if(!p.receipt) this.previous={...call,output:p.output,step:this.step}
      else {
        const full=restoreRead(data.meta)
        if(full && digest(this.key,full)===p.original){
          this.confirmed={id:call.id,digest:p.output,path:digest(this.key,record(data.meta).path),ref:digest(this.key,call.id)}
          return p.receipt
        }
      }
    }
  }
  // Only a full, exact read after the first receipt counts as a reread.
  // Path hashes live in the turn object; they are not stored in SQLite.
  reread(data:Record<string,unknown>) {
    const proof=this.confirmed, call=this.current, message=record(data.message)
    if(this.bypass || !proof || !call || call.id===proof.id || message.toolCallId!==call.id || message.isError ||
      digest(this.key,record(data.meta).path)!==proof.path) return
    const full=restoreRead(data.meta)
    if(full && call.verifiedFull && digest(this.key,full)===call.verifiedFull &&
      digest(this.key,message.content)===call.verifiedFull) return proof.ref
  }
  request(messages:readonly Message[], stable=true){
    const last=messages.at(-1)
    this.visible=stable && !!this.previous && last?.role==='tool' && last.toolCallId===this.previous.id &&
      digest(this.key,last.content)===this.previous.output
    const proof=this.confirmed
    if(!this.bypass && proof && last?.role==='tool' && last.toolCallId===proof.id && digest(this.key,last.content)===proof.digest) return proof.ref
  }
  async postVerified(exec:Execution,result:Outcome,decision:Decision,active:()=>boolean) {
    const target=this.target, call=this.current
    if(!target?.file.endsWith('.py') || this.step!==1 || this.used) return this.post(exec,result,decision)
    const verified=this.verified(exec,result,decision)
    if(!verified || basename(verified.m.path)!==target.file)return decision
    const parsed=await pythonClosure(verified.m.lines.map(l=>l.text).join('\n'),target.symbol,exec.signal)
    if(!parsed || !active() || this.current!==call || this.target!==target ||
       digest(this.key,result.content)!==verified.original)return decision
    return this.post(exec,result,decision,parsed)
  }
  private verified(exec:Execution,result:Outcome,decision:Decision) {
    const call=this.current
    if(!call || this.bypass || exec.name!=='read' || exec.parent!==undefined || exec.signal.aborted ||
      call.id!==exec.callId || exec.callId!==exec.rootCallId || result.isError!==false || result.concludesTurn ||
      result.additionalContexts?.length || decision.kind!=='accept' || 'value' in decision || 'content' in decision ||
      decision.additionalContexts?.length || result.content.length!==1 || result.content[0].type!=='text') return
    const file=readArgument(exec.arguments)
    if (!file || digest(this.key,file)!==call.fileHash || this.users!==1) return
    const before=size(result.content)
    if((!this.used && before<4096) || before>100000) return
    const m=result.meta as Window
    const full=restoreRead(m)
    if(!full || JSON.stringify(full)!==JSON.stringify(result.content) || !matchesPath(m.path,file)) return
    const original=digest(this.key,full)
    return {original,before,m,call}
  }
  post(exec:Execution,result:Outcome,decision:Decision,parsed?:Parsed):Decision {
    const verified=this.verified(exec,result,decision)
    if(!verified)return decision
    const {original,before,m,call}=verified
    if(this.used){
      // A follow-up must pass the same top-level, unmodified execution gates.
      // Never substitute a second excerpt or count a rewritten tool result.
      call.verifiedFull=original
      return decision
    }
    const prior=this.previous
    const same=this.visible && prior && prior.step+1===this.step && prior.id!==call.id && prior.args===call.args && prior.output===original
    const focus=this.step===1 && this.target ? focused(m,this.target,parsed) : undefined
    if(!same && !focus){ this.pending={original,output:original}; return decision }
    const text=focus?.text ?? '[DSH Fuel: identical to the immediately preceding read of this file. Use its complete content. Read again for a full copy.]'
    const content=[{type:'text',text}]
    const after=size(content)
    if(before-after<2048 || after>before*0.75) return decision
    if(this.risk) {
      this.held={id:call.id,reason:this.risk,original}
      this.pending={original,output:original}
      return decision
    }
    this.pending={original,output:digest(this.key,content),receipt:{kind:focus?'focus':'reuse',before,after,
      ranges:focus?.ranges??[],total:m.totalLines,strategy:focus?.strategy??'visible-repeat',imports:focus?.imports}}
    this.used=true
    return {...decision,content}
  }
}

// In-memory preflight uses the same gate, acceptance and receipt code as the host.
// It never touches a session, an API or the user's workspace.
export function checkReads() {
  const meta={path:'/sample/usage.ts',offset:1,totalLines:300,lines:Array.from({length:300},(_,i)=>({
    number:i+1,text:i===155?'const cacheLimit = 42':'// sample data row '+i
  }))}
  const content=restoreRead(meta)!
  const run=(focus:boolean,edit:boolean)=>{
    const state=new ReadTurn(Buffer.alloc(32))
    state.event('user/message',{source:{kind:'user'},content:[{type:'text',text:focus?'精读 usage.ts cacheLimit':'Read twice'}]})
    let last:Message[]=[]
    let receipt:Receipt|undefined
    for(let step=1;step<=3;step++){
      const id='example'+step
      const args={file_path:meta.path}
      state.event('step/start',{step})
      state.request(last)
      state.event('assistant/message',{message:{content:[{type:'tool-call',name:'read',id}]}})
      state.event('tool/call',{name:'read',callId:id,arguments:JSON.stringify(args),step})
      const current=structuredClone(meta)
      if(edit && step>1) current.lines[155].text+='!'
      const full=restoreRead(current)!
      const result=state.post({name:'read',arguments:args,callId:id,rootCallId:id,signal:new AbortController().signal},
        {content:full,meta:current,isError:false},{kind:'accept'})
      const delivered=result.content??full
      const message={role:'tool',toolCallId:id,content:delivered}
      const entry=state.event('tool/result',{message,meta:current})
      if(entry) receipt=entry
      last=[message]
      if(edit && step===2) return {protected:!entry && delivered===full}
      if(focus && step===1 && !delivered[0]?.text?.includes('156: const cacheLimit = 42')) return {}
      if(step===3 && JSON.stringify(delivered)!==JSON.stringify(content)) return {}
    }
    return {receipt}
  }
  return {focus:run(true,false).receipt,reuse:run(false,false).receipt,edited:run(false,true).protected}
}
