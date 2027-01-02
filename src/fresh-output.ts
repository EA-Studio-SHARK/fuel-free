import { createHash } from 'node:crypto'
import type { Execution, Outcome } from './reads.js'
import { requestsFullText } from './reads.js'
import type { TokenMeter } from './history.js'

type Block=Outcome['content'][number]
type Msg={role:string;content?:unknown;toolCallId?:string;isError?:boolean}
type Proof={id:string;name:string;digest:string;visibleDigest:string;command:string}
const shell=/^(?:pwsh|powershell|bash|sh|shell|terminal|exec|run_command)$/i
const search=/^(?:rg|grep|glob|search|list|find|ripgrep|list_dir|find_by_name|grep_search)$/i
const danger=/\b(?:fail(?:ed|ures?)?|error\w*|warn(?:ing)?s?|traceback|panic|fatal|exception|assert\w*|not ok|skipped|ignored|todo|deprecated)\b|失败|错误|警告|跳过|✖/i
const pass=/^\s*(?:test_\S+.*?\s+\.{3}\s+ok|ok\s+\d+\s+-\s+.+|test\s+\S+\s+\.{3}\s+ok|[✓✔]\s+.+|PASS\s+\S+.*|\S+\.py::\S+\s+PASSED(?:\s+\[\s*\d+%\])?)\s*$/i
const suite=/^(?:\s*(?:TAP version \d+|1\.\.\d+|# (?:tests|pass|fail) \d+|Ran \d+ tests?\b|test result:|ℹ (?:tests|pass|fail) \d+|Tests?:\s+\d+|Test Suites:|=+ .*\d+ passed\b|\d+ passed\b))/im
const digest=(text:string)=>createHash('sha256').update(text).digest('hex')
const size=(text:string)=>Buffer.byteLength(text,'utf8')
const protectedRequest=(s:string)=>requestsFullText(s)||/完整日志|所有测试名|保留.{0,6}(?:日志|输出)|逐条|全部日志|所有(?:输出|匹配|命中)|详细日志|每条|耗时|用时|性能分析|基准测试|benchmark|duration|timings?|full (?:test )?logs?|all (?:test names|matches|results|logs?)|exact output/i.test(s)

// Each run is replaced in place. Never cut off the middle of an unknown command,
// a traceback, source code, a diff, or a structured data payload.
export function reduceLog(raw:string,light=false){
  if(raw.length<600||raw.length>2_000_000||raw.includes('[FUEL')||/^\s*(?:[\[{"]|diff --git |@@ )/.test(raw.trimStart().slice(0,32))&&!/^\s*\[\d+%\]/.test(raw))return raw
  const lines=raw.split(/\r?\n/)
  const tests=suite.test(raw)
  const tap=tests&&/^TAP version (?:13|14)\s*$/m.test(raw)
  const py=tests&&/^=+ .*\bpassed\b.*=+\s*$/m.test(raw)
  const out:string[]=[]
  let omitted=0
  const flush=()=>{if(omitted){out.push('[FUEL · '+omitted+' passed tests omitted]');omitted=0}}
  for(let i=0;i<lines.length;i++){
    const line=lines[i]
    const clean=line.replace(/\x1b\[[0-9;]*m/g,'')
    // Node TAP emits a timing record after each passing test. Only consume a
    // complete, matching success block. Diagnostics, directives and failures stay.
    if(tap&&!light&&clean.startsWith('# Subtest: ')&&!danger.test(clean)){
      const status=lines[i+1]?.match(/^ok \d+ - (.+)$/)
      const end=lines[i+4]?.trim()==='...' ? i+4 : i+5
      if(status&&status[1]===clean.slice(11)&&!status[1].includes('#')&&
        lines[i+2]?.trim()==='---'&&/^duration_ms: [\d.]+$/.test(lines[i+3]?.trim()??'')&&
        (end===i+4||/^type: ['"]?test['"]?$/.test(lines[i+4]?.trim()??''))&&lines[end]?.trim()==='...'){
        omitted++;i=end;continue
      }
    }
    if(py&&!light&&/^\S+\.py\s+\.{5,}\s*\[\s*\d+%\]\s*$/.test(clean)){
      flush()
      out.push(clean.replace(/\.{5,}/,dots=>'['+dots.length+' passed]'))
      continue
    }
    if(tests&&!light&&clean.length<2048&&!danger.test(clean)&&pass.test(clean)&&!/^ok \d+ - .*#/.test(clean)){
      omitted++
      continue
    }
    flush()
    if(!danger.test(clean)&&clean.trim()&&/^(?:\s*(?:Downloading |Progress:|Building |Compiling |\d+% |\[\d+%\]|Collecting |Using cached ))/i.test(clean)){
      let j=i+1
      while(j<lines.length&&lines[j]===line)j++
      if(j-i>=4){out.push(clean+' [FUEL ×'+(j-i)+']');i=j-1;continue}
    }
    out.push(tests?clean:line)
  }
  flush()
  return out.join('\n')
}

// Group adjacent hits, retaining order, line numbers and complete matched text.
export function reduceSearch(raw:string){
  if(raw.length<900||raw.length>2_000_000||raw.includes('[FUEL'))return raw
  const out:string[]=[]
  let last=''
  const lines=raw.split(/\r?\n/)
  if(lines.at(-1)==='')lines.pop()
  for(const line of lines){
    const hit=/^((?:[a-zA-Z]:[\\/])?[^:\n]{1,400}):(\d{1,12}):(.*)$/.exec(line)
    if(!hit)return raw
    if(last!==hit[1]){out.push(hit[1]+':');last=hit[1]}
    out.push('  '+hit[2]+':'+hit[3])
  }
  return '[FUEL · file / line:match]\n'+out.join('\n')
}

export class FreshOutput {
  private pending?:Proof
  private visible?:Proof
  private keep=false
  private scoped=false
  private previous?:string
  private repeats=0
  reset(){this.pending=this.visible=this.previous=undefined;this.repeats=0}

  step(messages:readonly Msg[]){
    this.visible=undefined
    const last=messages.at(-1)
    const user=messages.findLast(m=>m.role==='user')
    if(user){
      const c=user.content
      const text=typeof c==='string'?c:Array.isArray(c)?c.map(b=>b?.text??'').join('\n'):''
      this.keep=!text||protectedRequest(text)
      this.scoped=true
    }
    if(last?.role==='user'||this.keep)this.reset()
    const proof=this.pending
    this.pending=undefined
    if(proof&&last?.role==='tool'&&!last.isError&&last.toolCallId===proof.id&&Array.isArray(last.content)&&last.content.length===1){
      const b=last.content[0]
      if(b?.type==='text'&&typeof b.text==='string'&&digest(b.text)===proof.visibleDigest)this.visible=proof
    }
  }
  get verbatim(){return this.keep||!this.scoped}
  // Detect unchanged large outputs independently of any compacted representation.
  get loop(){return this.repeats}
  apply(exec:Execution,result:Outcome,light:boolean,meter?:TokenMeter){
    const proof=this.visible
    this.visible=this.pending=undefined
    const name=exec.name, grep=search.test(name)
    if(this.verbatim||(!grep&&!shell.test(name))||result.concludesTurn||result.additionalContexts?.length||
       !Array.isArray(result.content)||result.content.some(b=>b?.type!=='text'||typeof b.text!=='string')){
      this.previous=undefined;this.repeats=0;return
    }
    const failed=!!(result.isError||(result.meta as any)?.exitCode||(result.value as any)?.exitCode)
    if(failed&&grep){this.previous=undefined;this.repeats=0;return}
    const original=result.content
    const single=original.length===1?original[0].text!:''
    const key=!failed&&single.length>=1200&&single.length<=2_000_000?digest(single):undefined
    const args=exec.arguments as {command?:string;cmd?:string}|undefined
    const command=args?digest(JSON.stringify(args)):undefined
    const shellSearch=shell.test(name)&&/^(?:rg|grep|ripgrep)\s/.test(String(args?.command??args?.cmd??'').trim())
    const fingerprint=key&&command?name+':'+command+':'+key:undefined
    this.repeats=fingerprint?(fingerprint===this.previous?this.repeats+1:1):0
    this.previous=fingerprint
    const same=key&&command&&proof&&proof.command===command&&proof.name===name&&proof.digest===key&&exec.callId!==proof.id
    let before=0,after=0
    const content=original.map((b):Block=>{
      const raw=b.text!
      const next=same?'[FUEL · identical to the immediately preceding '+name+' result, '+size(raw)+' bytes]':
        (grep||shellSearch)&&!failed?reduceSearch(raw):reduceLog(raw,light)
      if(next===raw||size(next)>size(raw)*0.85)return b
      before+=size(raw);after+=size(next)
      return {...b,text:next}
    })
    if(key&&command&&exec.callId&&!same)this.pending={id:exec.callId,name,command,digest:key,visibleDigest:digest(content[0].text!)}
    if(!before)return
    const estimate=(blocks:Block[])=>{const message={role:'tool',content:blocks,toolName:name,toolCallId:exec.callId,isError:failed};return meter?.estimateMessage(message)}
    const a=estimate(original),b=estimate(content)
    if(a!==undefined&&b!==undefined&&(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<=b||b<0)){
      this.pending=undefined
      return
    }
    return {content,bytes:before-after,tokens:a!==undefined&&b!==undefined?a-b:null,
      kind:same?'repeat_exact':grep||shellSearch?'search_trim':'test_log_trim'}
  }
}
