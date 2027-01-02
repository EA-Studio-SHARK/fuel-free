import {PersonalStateUnavailable,stateRead,readStats,readLog,recordActivity,type ReuseLiveLogEntry} from './personal-activity.js'
import { liveFile } from './reuse/live-file.js'
import { TaskMemory } from './reuse/tasks.js'
import { modelRequest, publicRoutes, RelayStore, fetchRelayModels, pingRelay, probeRelayEndpoint, testRelayModel, detectLocalGateways } from './provider.js'
import {scanLocal,workspaceKey,reaction,referenceScope,verifiedWindow,type Feedback,type LocalIndex} from './reuse/local.js'
import { Controls,type ManagedAgent } from './controls.js'
import { inspectDlp, defaultDlpPolicy, type DlpPolicy } from './dlp.js'
import { audit, verifyAuditChain } from './economy.js'
import { excerpts,focusTerms } from './reuse/excerpts.js'
import { FreshOutput } from './fresh-output.js'
import { foldHistory, emptyFoldDiagnostics, type FoldDiagnostics, type TokenMeter } from './history.js'
import { nativeStream } from './bridge.js'
import { LocalRouterGateway } from './router-gateway.js'
import { applyClientConfig, buildClientSnippet, inspectClients, restoreClientBackup, type TargetClientId } from './client-switch.js'
import { checkReads,requestsFullText } from './reads.js'
import type { Execution, Outcome, Decision } from './reads.js'
import { localCheck } from './replay.js'
import { randomBytes, createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { FuelEngine, SettingsConflict, validateSettings } from './engine.js'

import { ReuseEngine, ReuseStore, analyzeModuleExports, assertNoSecrets, buildSmartHandoff, buildWorkspaceState, evaluateReuseDecision, fingerprintSource, normalizeRepoPath } from './reuse/index.js'
import type { AgentContext, ArtifactKind, ClearanceLevel, TargetAgentKind } from './reuse/index.js'
import { indexSelection } from './reuse/workflow.js'
import { ExportProbe } from './reuse/auto.js'
import { FuelStore } from './store.js'
import { tapStream } from './stream.js'
import type { Chunk } from './stream.js'

type Session = { id: string;header?:{cwd?:string} }
type Event = Parameters<FuelEngine['event']>[1]
type Request = Parameters<FuelEngine['begin']>[0]
type Dispose = () => void
type Peer = { principal: { kind: string }; signal?: AbortSignal }
type Handler = (req: IncomingMessage, res: ServerResponse, peer?: Peer) => void | Promise<void>
interface Context {
  tokenMeter?: TokenMeter
  piAiProviders?: { register(provider: string, profile: Record<string, unknown>): { replace?(profile: Record<string, unknown>): void; dispose?(): void } | (() => void) }
  on(name:'agent/inbox/claimed',callback:(event:{agent:ManagedAgent;message:{content?:unknown}})=>void):Dispose
  profileContext: { dir: string }
  effect(callback: () => Dispose): void
  on(name: 'session/event', callback: (session: Session, event: Event) => void): Dispose
  on(name: 'session/disposed', callback: (session: Session) => void): Dispose
  on(name: 'agent/pre-step', callback: (event: { agent: { session: Session }; messages: Request['messages'] }, next: () => Promise<unknown>) => Promise<unknown>): Dispose
  on(name: 'tools/post-execute', callback: (exec: Execution, result: Outcome, next: () => Promise<Decision>) => Promise<Decision>): Dispose
  on(name: 'llm/stream', callback: (request: Request, next: () => AsyncIterable<Chunk>) => AsyncIterable<Chunk>): Dispose
  inject(names:['tokenMeter'],callback:(context:Context & {tokenMeter:TokenMeter})=>void):void
  inject(names:['piAiProviders'],callback:(context:Context)=>void):void
  inject(names: ['webServer', 'connection'], callback: (context: Context & {
    webServer: { register(route: { path: string; kind: 'exact'; auth:'required'; handler: Handler }): Dispose }
    connection: { admit(req: IncomingMessage): { rejection: number } | { peer: Peer } }
  }) => void): void
}

export const name = 'dsh-fuel'
export const inject = ['profileContext']

function localRequest(req: IncomingMessage) {
  if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')) return false
  if (Object.keys(req.headers).some(key => key === 'forwarded' || key === 'via' || key.startsWith('x-forwarded-'))) return false
  return /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(req.headers.host ?? '')
}

function send(res: ServerResponse, status: number, body: string | Buffer, type: string) {
  res.writeHead(status, {
    'Content-Type': type, 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'",
    'Referrer-Policy': 'no-referrer',
  })
  res.end(body)
}

function json(res: ServerResponse, status: number, data: unknown) {
  send(res, status, JSON.stringify(data), 'application/json; charset=utf-8')
}

async function settingsBody(req: IncomingMessage, max=65_536): Promise<unknown> {
  const chunks: Buffer[] = []
  let length = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length
    if (length > max) { req.resume(); throw new Error('body too large') }
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function registerWeb(ctx: Parameters<Parameters<Context['inject']>[1]>[0], engine: FuelEngine, local: FuelStore, probe:ExportProbe, controls:Controls, foldDiag:FoldDiagnostics) {
  const guard = (handler: Handler): Handler => (req, res, peer) => {
    if (!localRequest(req)) { json(res, 403, { error: 'local_only' }); return }
    // 0.3 passes the authenticated peer to required routes. The 0.2
    // webserver passes only (req,res) and requires explicit admission.
    if(peer?.signal?.aborted){ json(res,401,{error:'session_ended'}); return }
    const admission = peer===undefined ? ctx.connection.admit(req) : {peer}
    if ('rejection' in admission) { json(res, admission.rejection, { error: 'harness_auth_required' }); return }
    if (admission.peer?.principal?.kind !== 'owner') { json(res, 403, { error: 'owner_required' }); return }
    if(admission.peer.signal?.aborted){json(res,401,{error:'session_ended'});return}
    try { return Promise.resolve(handler(req,res,admission.peer)).catch(()=>{if(!res.headersSent)json(res,503,{error:'request_unavailable'});else if(!res.writableEnded)res.end()}) }
    catch { if(!res.headersSent)json(res,503,{error:'request_unavailable'}) }
  }
  const register = (path: string, handler: Handler) =>
    ctx.effect(() => ctx.webServer.register({ path: '/dsh-fuel' + path, kind: 'exact', auth:'required', handler: guard(handler) }))
  for (const [path, file, type] of [
    ['', 'index.html', 'text/html'],
    ['/styles.css', 'styles.css', 'text/css'],
    ['/community.css', 'community.css', 'text/css'],
    ['/community.js', 'community.js', 'text/javascript'],
    ['/community-qq.jpg', 'community-qq.jpg', 'image/jpeg'],

    ['/summary.js', 'summary.js', 'text/javascript'],
    ['/panel.js', 'panel.js', 'text/javascript'],
    ['/controls.js', 'controls.js', 'text/javascript'],
    ['/models.js', 'models.js', 'text/javascript'],
    ['/spend.js', 'spend.js', 'text/javascript'],
    ['/spend.css', 'spend.css', 'text/css'],
    ['/glass.js', 'glass.js', 'text/javascript'],
    ['/glass.css', 'glass.css', 'text/css'],
  ]) {
    const content = readFileSync(new URL('../web/' + file, import.meta.url))
    register(path, (req, res) => req.method === 'GET'
      ? send(res, 200, content, (type.startsWith('image/') ? type : type + '; charset=utf-8')) : json(res, 405, { error: 'method' }))
  }
  // Fixed local documents only; no user-supplied path or external navigation.
  for (const [id, file] of [
    ['privacy', '../docs/data-lifecycle.zh.md'],
    ['boundaries', '../docs/service-boundaries.zh.md'],
    ['license', '../LICENSE'],
    ['inventory', '../docs/third-party-notices.md'],
    ['glass', '../docs/LiquidGlass-MIT.txt'],
    ['fingerprint', '../docs/model-fingerprint-MIT.txt'],
    ['typescript', './parser/LICENSE.txt'],
    ['third-party', './parser/ThirdPartyNoticeText.txt'],
  ]) {
    const content = readFileSync(new URL(file, import.meta.url))
    register('/legal/' + id, (req, res) => req.method === 'GET'
      ? send(res, 200, content, 'text/plain; charset=utf-8') : json(res, 405, {error:'method'}))
  }
  const data=local,personalOrg='local-personal'
  let reuseStore:ReuseStore|undefined, reuseEngine:ReuseEngine|undefined, closed=false
  let relayStore:RelayStore|undefined,routerGateway:LocalRouterGateway|undefined
  let piAiSvc:Context['piAiProviders']|undefined
  let piAiHandle:{replace?(profile:Record<string,unknown>):void;dispose?():void}|(()=>void)|undefined
  const reuseDbPath=join(ctx.profileContext.dir,'dsh-fuel','personal-reuse.sqlite')
  const activeDlpPolicy=():DlpPolicy=>defaultDlpPolicy()
  const onDlpHit=(mode:string,rules:string[])=>{
    try{

      audit(data!,'dlp_'+mode,rules.join(','),'guard')
    }catch{}
  }
  const dlpGuard={policy:activeDlpPolicy,onHit:onDlpHit}
  const ensureRelay=()=>{

    relayStore??=new RelayStore(data!)
    return relayStore
  }

  const ensureGateway=()=>{

    routerGateway??=new LocalRouterGateway(data!,ensureRelay(),engine,controls,()=>!closed,dlpGuard)
    return routerGateway
  }
  const disposePiAi=()=>{
    try{
      if(typeof piAiHandle==='function')piAiHandle()
      else piAiHandle?.dispose?.()
    }catch{}
    piAiHandle=undefined
  }
  const syncPiAiBridge=()=>{
    try{
      if(!piAiSvc)return
      const gw=routerGateway
      const st=gw?.status(true)
      const catalog=gw?.catalog()??[]
      if(!st?.running||!st.token||!catalog.length){disposePiAi();return}
      // Verified against @deepseek-ai/dsh-llm-pi-ai v0.3.0-rc.4:
      // Must pass `headers.Authorization` (apiKey is ignored by resolveProfiles), `displayName`,
      // `defaultInput` for vision, and dispose+re-register so `llm/adapters-updated` refreshes ModelSelect.
      const profile={
        displayName:'FUEL 本地路由',
        api:'openai-completions',
        baseURL:st.baseUrl,
        headers:{Authorization:'Bearer '+st.token,'X-Fuel-From-Harness':'1'},
        defaultInput:['text','image'],
        models:catalog.slice(0,48).map(m=>({
          id:m.id,
          name:m.id==='fuel/auto'
            ?'FUEL Auto · 自动分流'
            :`${m.relay?.name||m.relay?.provider||'Relay'} · ${m.model}`,
        })),
      }
      disposePiAi()
      piAiHandle=piAiSvc.register('fuel-router',profile)
    }catch{}
  }
  ctx.inject(['piAiProviders'],service=>{
    if(!service.piAiProviders||typeof service.piAiProviders.register!=='function')return
    piAiSvc=service.piAiProviders
    syncPiAiBridge()
    service.effect(()=>()=>{disposePiAi();piAiSvc=undefined})
  })
  const ensureReuse=()=>{
    if(closed)throw Error('closed')
    if(!reuseStore){
      reuseStore=new ReuseStore(reuseDbPath)
      reuseStore.expireLocalTasks()
    }
    reuseEngine??=new ReuseEngine(reuseStore)
    return reuseEngine
  }
  controls.teamLimit=()=> 'governance_unavailable'
  // Only a previously enabled personal loopback gateway may resume.
  try{const gw=ensureGateway();if(gw.config().enabled)void gw.sync().then(syncPiAiBridge).catch(()=>controls.note('route','gateway_unavailable'))}catch{controls.note('route','gateway_unavailable')}
  let selection:ReuseStore|undefined
  const clearSelection=(all=true)=>{selection?.close();selection=undefined;if(all)probe.configure()}
  type ReuseMode='active'|'observe'|'off'
  const getReuseMode=():ReuseMode=>{


      const m=stateRead<string>(data,'reuse_mode')
      if(m==='active'||m==='observe'||m==='off')return m
      const legacy=stateRead<boolean>(data,'reuse_auto_capture')
      return legacy===true?'active':'off'

  }
  const getLiveStats=()=>readStats(data)
  const getLiveLog=()=>readLog(data)
  const recordLiveEvent=(entry:ReuseLiveLogEntry,rollback?:{bytes:number;tokens:number})=>{try{recordActivity(data,entry,rollback)}catch{/* host output always wins; transaction rolls back on failure */}}
  const editIntentRe=/修改|改为|改成|改写|删除|修复|写入|重构|替换|更正|修正|增加|新增|添加|实现|开发|制作|创建|补齐|优化|扩展|\b(?:add|create|build|develop|edit|write|rewrite|delete|fix|patch|refactor|replace|modify|rename|update|implement)\b/i
  type Guard={unsafe:boolean;outputs?:Set<string>;terms:string[];compacted:Map<string,{bytes:number;tokens:number;learnKey?:string;settled?:boolean}>;full:Set<string>}
  const indexes=new Map<string,LocalIndex>()
  const feedback=local.setting<Record<string,Feedback>>('adaptive.v1')??{}
  const learn=(key:string,reread:boolean,late=false)=>{
    const row=reaction(feedback[key],reread)
    if(late)row.hits=Math.max(row.rereads,row.hits-1)
    feedback[key]=row
    for(const [k,v] of Object.entries(feedback))
      if(Date.now()-v.at>30*86400000)delete feedback[k]
    for(const [k] of Object.entries(feedback).sort((a,b)=>b[1].at-a[1].at).slice(256))delete feedback[k]
    local.setting('adaptive.v1',feedback)
  }
  const scan=(sid:string,cwd?:string)=>{
    if(!cwd||!controls.policy.learn||!taskOrg())return
    const key=workspaceKey(cwd)
    const previous=indexes.get(key)
    indexes.delete(key)
    memory.bind(sid,undefined)
    const index=scanLocal(cwd,previous)
    if(!index)return
    indexes.set(key,index)
    if(indexes.size>6)indexes.delete(indexes.keys().next().value!)
    memory.bind(sid,index)
  }
  const sessionGuard=new Map<string,Guard>()
  const newGuard=():Guard=>({unsafe:true,terms:[],compacted:new Map(),full:new Set()})
  const memory=new TaskMemory()
  const taskOrg=()=>{
    if(!controls.policy.capture || getReuseMode()!=='active')return
    if(!closed)return personalOrg
  }
  controls.resetTasks=()=>{memory.reset();indexes.clear()}
  ctx.on('session/disposed',s=>{sessionGuard.delete(s.id);memory.forget(s.id)})
  ctx.on('session/event',(s,e)=>{
    try{
      if(e.type==='turn/start'){
        memory.forget(s.id)
        const guard=sessionGuard.get(s.id)
        if(guard){guard.unsafe=true;guard.terms=[]}
        return
      }
      if(e.type==='assistant/message' && !e.data.interrupted && taskOrg())
        memory.assistant(s.id,(e.data.message as {content?:unknown})?.content)
      if(e.type==='turn/end'){
        const org=taskOrg()
        if(org&&controls.policy.learn){
          for(const row of sessionGuard.get(s.id)?.compacted.values()??[]){
            if(!row.settled&&row.learnKey){learn(row.learnKey,false);row.settled=true}
          }
        }
        if(org && (e.data.reason as {kind?:string})?.kind==='completed')memory.finish(s.id,ensureReuse(),org)
        else memory.forget(s.id)
      }
    }catch{memory.forget(s.id)}
  })
  ctx.on('agent/pre-step',({agent,messages},next)=>{
    try{
      const sid=agent?.session?.id
      if(sid){
        const last=messages.at(-1) as {role?:string;content?:unknown}|undefined
        if(last?.role==='user'){
          const c=last.content
          const txt=typeof c==='string'?c:Array.isArray(c)?c.map((x:any)=>typeof x?.text==='string'?x.text:'').join('\n'):''
          const st=sessionGuard.get(sid)??newGuard()
          const dlpPol=activeDlpPolicy()
          if(dlpPol.mode!=='off'&&txt){
            const hit=inspectDlp(txt,dlpPol)
            if(hit.matched){
              onDlpHit(dlpPol.mode,hit.rules)
              if(dlpPol.mode==='block'){
                controls.note('blocked','dlp:'+hit.rules.join(','))
                return Promise.resolve({kind:'reject'})
              }
            }
          }
          const scope=referenceScope(txt)
          const intent=scope?.rest??txt
          st.outputs=scope?.names
          st.unsafe=!intent.trim()||requestsFullText(intent)||editIntentRe.test(intent)
          st.terms=st.unsafe?[]:focusTerms(txt)
          sessionGuard.set(sid,st)
          const org=taskOrg()
          if(org){
            memory.start(sid,org,txt)
            scan(sid,agent.session.header?.cwd)
          }
        }
      }
    }catch{}
    return next()
  })
  const reuseFileRe=/\.(?:[cm]?[jt]sx?|py|go|rs|java|vue|c|cpp|h|cs|html?|css|scss|less|json|md|sql|ya?ml)$/i
  ctx.on('tools/post-execute', async (exec,result,next)=>{
    const decision=await next()
    try {
      if(exec.agent?.session?.id && taskOrg()){
        const session=exec.agent.session
        const args=exec.arguments as {file_path?:string;path?:string}|undefined
        const target=['write','edit','multi_edit'].includes(exec.name)
          ?liveFile(String(args?.file_path||args?.path||''),session.header?.cwd,result):undefined
        if(exec.name==='apply_patch'&&!result.isError){
          memory.patched(session.id,session.header?.cwd,exec.arguments)
        }else memory.tool(session.id,exec.name,!result.isError,result.content,target)
        if(['apply_patch','write','edit','multi_edit'].includes(exec.name))scan(session.id,session.header?.cwd)
      }
      if(exec.name==='write' && !result.isError){
        const sid=exec.agent?.session?.id
        const mode=getReuseMode()
        if(sid && sid.length>=24 && mode!=='off'){
          {
            const args=(exec.arguments||{}) as {file_path?:unknown;path?:unknown;content?:unknown;text?:unknown}
            const rawPath=String(args.file_path||args.path||'')
            const text=typeof args.content==='string'?args.content:typeof args.text==='string'?args.text:''
            if(rawPath && text.length>=40 && text.length<=120_000 && reuseFileRe.test(rawPath)){
              assertNoSecrets([text])
              const beforeBytes=Buffer.byteLength(text,'utf8')
              const file=liveFile(rawPath,exec.agent?.session.header?.cwd,result)
              if(!file) return decision
              const {wsName,relPath}=file
              const fp=fingerprintSource(relPath,file.source ?? text)
              memory.observe(sid,wsName,fp)
              const re=ensureReuse()
              const agentId='session-'+createHash('sha256').update(sid).digest('hex').slice(0,24)
              const key='module_summary:'+relPath
              const existing=reuseStore!.getArtifactByKey(wsName,key)
              const estTok=Math.max(380,Math.round(fp.bytes*0.32+fp.symbols.length*60+180))
              re.commitArtifact({
                key,kind:'module_summary',workspaceId:wsName,scopePath:relPath,producerAgent:agentId,
                policy:{org:personalOrg,workspaceId:wsName,departments:[],clearance:'team'},
                dependencies:[{kind:'implementation',target:relPath,expectedHash:fp.contentHash}],
                payload:{language:fp.language,exports:fp.symbols,bytes:fp.bytes,source:'live_write'},
                estimatedTokens:estTok,
              })
              recordLiveEvent({at:Date.now(),path:relPath,action:existing?'updated':'indexed',beforeBytes,afterBytes:beforeBytes,savedTokens:0})
            }
          }
        }
      }
      if(exec.name==='read'){
        probe.observe(exec,result,decision,org=>{
          return !closed && org===personalOrg
        })
        const sid=exec.agent?.session?.id
        const mode=getReuseMode()
        if(sid && sid.length>=24 && mode!=='off' && !result.isError && decision.kind==='accept' && !('content' in decision) && !('value' in decision)){
          {
            const rawPath=String((exec.arguments as {file_path?:unknown})?.file_path||'')
            const text=result.content?.length===1 && result.content[0]?.type==='text'?result.content[0].text:''
            if(rawPath && typeof text==='string' && text.length>=40 && text.length<=120_000 && reuseFileRe.test(rawPath)){
              assertNoSecrets([text])
              const beforeBytes=Buffer.byteLength(text,'utf8')
              const file=liveFile(rawPath,exec.agent?.session.header?.cwd,result,text)
              if(!file) return decision
              const {wsName,relPath}=file
              const index=controls.policy.learn&&taskOrg()?indexes.get(wsName):undefined
              let fp=fingerprintSource(relPath,file.source ?? text)
              if(index&&text.startsWith('<path>')){
                const verified=verifiedWindow(exec.agent?.session.header?.cwd,fp,index)
                if(!verified){memory.forget(sid);return decision}
                fp=verified
              }
              memory.observe(sid,wsName,fp)
              const wsState={files:new Map([[relPath,fp]])}
              const re=ensureReuse()
              const agentId='session-'+createHash('sha256').update(sid).digest('hex').slice(0,24)
              const key='module_summary:'+relPath
              let existing=reuseStore!.getArtifactByKey(wsName,key)
              const guardKey=wsName+":"+relPath
              const learnKey=index?engine.sessionId(JSON.stringify([personalOrg,guardKey,index.branch,fp.contentHash])):undefined
              const guardSt=sessionGuard.get(sid)??newGuard()
              const unsafe=guardSt.unsafe||!!guardSt.outputs?.has(relPath.split('/').at(-1)!)
              sessionGuard.set(sid,guardSt)
              const session=engine.sessionId(sid)
              const previous=guardSt.compacted.get(guardKey)
              if(previous){
                if(previous.learnKey&&learnKey===previous.learnKey)learn(learnKey,true,previous.settled)
                guardSt.compacted.delete(guardKey)
                guardSt.full.add(guardKey)
                recordLiveEvent({session,at:Date.now(),path:relPath,action:'fallback_reread',beforeBytes,afterBytes:beforeBytes,savedTokens:0},previous)
              }
              const estTok=Math.max(380,Math.round(fp.bytes*0.32+fp.symbols.length*60+180))
              if(!existing&&index?.files.get(relPath)?.contentHash===fp.contentHash&&!index.affected.includes(relPath)&&!unsafe){
                existing=re.commitArtifact({key,kind:'module_summary',workspaceId:wsName,scopePath:relPath,producerAgent:agentId,
                  policy:{org:personalOrg,workspaceId:wsName,departments:[],clearance:'team'},
                  dependencies:[{kind:'implementation',target:relPath,expectedHash:fp.contentHash}],
                  payload:{language:fp.language,exports:fp.symbols,bytes:fp.bytes,source:'live_session'},estimatedTokens:estTok})
                controls.note('local_index',relPath)
                recordLiveEvent({session,at:Date.now(),path:relPath,action:'indexed',beforeBytes,afterBytes:beforeBytes,savedTokens:0})
              }
              if(existing && existing.kind==='module_summary' && existing.scopePath===relPath &&
                 existing.dependencies.some(d=>d.kind==='implementation'&&d.target===relPath&&d.expectedHash===fp.contentHash) &&
                 re.verifyArtifact(existing,wsState,{agent:{agentId,org:personalOrg,workspaceId:wsName,department:'研发部',clearance:'team'}}).valid){
                if(guardSt.full.has(guardKey))return decision
                if(index?.affected.includes(relPath)||learnKey&&feedback[learnKey]?.until>Date.now()){
                  controls.note('full',index?.affected.includes(relPath)?'dependency_changed':'reread_history')
                  return decision
                }
                const exps=fp.symbols
                const source=file.source??text
                const imps=Array.from(source.matchAll(/(?:from\s+|require\s*\(\s*)['"](\.[^'"\r\n]{1,120})['"]/g),m=>m[1])
                const linesCount=source.split('\n').length
                const task=!unsafe && taskOrg() ? memory.candidate(sid,re,personalOrg,relPath):undefined
                const outline=source.split('\n').flatMap((l,i)=>/^\s*(?:(?:export |async )*(?:class|function|def|interface|type)\s+|(?:it|test|describe)\s*\()/.test(l)
                  ? [String(i+1)+' '+l.trim().split('{')[0].slice(0,110)] : []).slice(0,14).join('\n')
                const compactText=[
                  `<path>${rawPath}</path>`,
                  '<type>file</type>',
                  '<content>',
                  `[FUEL REUSE 引擎 · 已校验未改动文件骨架 · 原文 ${linesCount} 行 / ${(beforeBytes/1024).toFixed(1)} KB]`,
                  exps.length ? `导出符号：${exps.slice(0,30).join(', ')}` : '导出符号：（内部模块）',
                  imps.length ? `本地依赖：${imps.slice(0,20).join(', ')}` : '',
                  outline,
                  excerpts(source,guardSt.terms),
                  task?.text,
                  '未变更。需要补充细节时可按行读取，或再次完整读取原文。',
                  '</content>',
                ].filter(Boolean).join('\n')
                const afterBytes=Buffer.byteLength(compactText,'utf8')
                const dec=evaluateReuseDecision({
                  originalBytes:beforeBytes,
                  compactedBytes:afterBytes,
                  editIntent:unsafe,
                  rereadRequested:guardSt.full.has(guardKey),
                  hashMatched:true,
                  authorized:true,
                })
                if(dec.action==='fallback_edit'){
                  recordLiveEvent({session,at:Date.now(),path:relPath,action:'fallback_edit',beforeBytes,afterBytes:beforeBytes,savedTokens:0})
                  return decision
                }
                if(dec.reuse){
                  const savedTokens=dec.netSavedTokens
                  if(mode==='active'){
                    if(existing.producerAgent!==agentId){
                      const hit=re.inherit(key,{agentId,org:personalOrg,workspaceId:wsName,department:'研发部',clearance:'team'},wsState)
                      if(hit.outcome!=='inherited'||hit.artifact?.id!==existing.id)return decision
                    }
                    if(task){
                      if(!task.used())return decision
                      controls.note('task',relPath)
                    }
                    guardSt.compacted.set(guardKey,{bytes:Math.max(0,beforeBytes-afterBytes),tokens:savedTokens,learnKey})
                    recordLiveEvent({session,task:!!task,localOnly:!task&&existing.producerAgent===agentId,at:Date.now(),path:relPath,action:'reused',beforeBytes,afterBytes,savedTokens})
                    return {kind:'accept',content:[{type:'text',text:compactText}]}
                  }else{
                    recordLiveEvent({session,at:Date.now(),path:relPath,action:'observed',beforeBytes,afterBytes,savedTokens})
                  }
                }
              }else{
                re.commitArtifact({
                  key,kind:'module_summary',workspaceId:wsName,scopePath:relPath,producerAgent:agentId,
                  policy:{org:personalOrg,workspaceId:wsName,departments:[],clearance:'team'},
                  dependencies:[{kind:'implementation',target:relPath,expectedHash:fp.contentHash}],
                  payload:{language:fp.language,exports:fp.symbols,bytes:fp.bytes,source:'live_session'},
                  estimatedTokens:estTok,
                })
                recordLiveEvent({at:Date.now(),path:relPath,action:existing?'updated':'indexed',beforeBytes,afterBytes:beforeBytes,savedTokens:0})
              }
            }
          }
        }
      }
    } catch { /* Analysis must never interfere with the host. */ }
    return decision
  })
  ctx.effect(()=>()=>{closed=true;disposePiAi();void routerGateway?.stop().catch(()=>{});clearSelection();reuseStore?.close()})

  register('/spend',async(req,res)=>{
    const origin=req.headers.origin
    if(req.headers['x-dsh-fuel']!=='1'||(origin!==undefined&&!['http://','https://'].some(s=>origin===s+req.headers.host))){
      json(res,403,{error:'same_origin_required'});return
    }
    try{

      if(req.method==='POST'&&req.headers['content-type']==='application/json'){
        const body=await settingsBody(req,32768) as any
        if(body.op==='plan'){
          const allowOnly=body.allowOnly===true
          if(allowOnly){json(res,403,{error:'enterprise_required'});return}
          if(body.plan)controls.economy.save(body.plan,false,false)
          if(!allowOnly&&(typeof body.fold==='boolean'||typeof body.images==='boolean'||typeof body.adaptive==='boolean'||typeof body.failStop==='boolean'||typeof body.compareRoute==='string')){
            controls.save({
              ...controls.policy,
              fold:typeof body.fold==='boolean'?body.fold:controls.policy.fold,
              images:typeof body.images==='boolean'?body.images:controls.policy.images,
              adaptive:typeof body.adaptive==='boolean'?body.adaptive:controls.policy.adaptive,
              failStop:typeof body.failStop==='boolean'?body.failStop:controls.policy.failStop,
              compareRoute:typeof body.compareRoute==='string'?body.compareRoute.trim():controls.policy.compareRoute,
            })
          }
        }

        else {json(res,403,{error:'restricted'});return}
      }else if(req.method!=='GET'){json(res,405,{error:'method'});return}

      const now=Date.now(),since=now-Math.min(30,engine.settings.retentionDays)*86400000
      const calls=local.usageBetween(since,now)
      const used=calls.filter(c=>c.usage!=null), priced=calls.filter(c=>c.usd!=null), partial=calls.filter(c=>(c.knownUsd??c.usd)!=null)
      const cacheReports=used.filter(c=>c.usage!.read!=null && (c.usage!.write!=null || c.usage!.fieldStates?.write==='not_applicable'))
      const sum=<T>(rows:T[],f:(row:T)=>number)=>rows.length?rows.reduce((n,row)=>n+f(row),0):null
      const estimatedUsd=calls.length&&priced.length===calls.length?sum(priced,c=>c.usd!):null
      const stats={calls:calls.length,missing:calls.length-used.length,unpriced:calls.length-priced.length,usd:estimatedUsd,estimatedUsd,
        knownUsd:sum(partial,c=>c.usd??c.knownUsd!),reportedCalls:used.length,cacheReportedCalls:cacheReports.length,
        tokens:sum(used,c=>c.usage!.total),read:sum(used.filter(c=>c.usage!.read!=null),c=>c.usage!.read!),output:sum(used,c=>c.usage!.output),drops:calls.filter(c=>c.hitDrop).length}
      const view=controls.view()
      const ecoView=controls.economy.view()
      const gwObj=ensureGateway()
      const gw=gwObj.status()
      const rs=ensureRelay()
      const relaysList=rs.publicList()
      const overrideCount=Object.keys(rs.getOverrides()).length
      const adaptiveCount=Object.keys(feedback).length
      const pricedCalls=Math.max(0,stats.calls-stats.unpriced)
      const rateCoverage=stats.calls>0?Math.round((pricedCalls/stats.calls)*100):null
      const cacheBase=sum(cacheReports,c=>c.usage!.prompt)
      const cacheHitPct=cacheBase&&cacheReports.length===calls.length?Math.round(100*cacheReports.reduce((n,c)=>n+c.usage!.read!,0)/cacheBase):null
      const lastDec=view.history.find(h=>h.action!=='patch')
      const lastStage=!lastDec?'idle':lastDec.detail==='shell_trim'?'trim':lastDec.action==='fold'?'fold':lastDec.action==='blocked'?'guard':(lastDec.action==='route'||lastDec.action==='failover')?'route':'learn'
      const dimSample=Math.min(25,Math.round(Math.log10(stats.calls+1)*9))
      const dimAdapt=Math.min(25,adaptiveCount*5+Math.min(10,foldDiag.skippedProtected*2)+(controls.policy.fold?5:0))
      const dimRoute=Math.min(25,Math.round((rateCoverage??0)*0.15)+Math.min(10,relaysList.length*5+overrideCount*2))
      const dimShield=(controls.policy.fold?8:0)+(controls.economy.plan.duplicateReads?6:0)+(controls.economy.plan.repeat>0||controls.economy.plan.steps>0?6:0)+(gw.running?5:0)
      const evoScore=Math.min(100,dimSample+dimAdapt+dimRoute+dimShield)
      const evoLevel=evoScore>=80?4:evoScore>=55?3:evoScore>=25?2:1
      const evolution={
        score:evoScore,
        level:evoLevel,
        lastStage,
        lastStageAt:lastDec?.at??null,
        dims:{
          samples:{score:dimSample,max:25,calls:stats.calls},
          adapt:{score:dimAdapt,max:25,learned:adaptiveCount,protected:foldDiag.skippedProtected},
          routing:{score:dimRoute,max:25,rateCoverage,relays:relaysList.length,overrides:overrideCount},
          shield:{score:dimShield,max:25,cacheHitPct},
        },
      }
      json(res,200,{...ecoView,auditIntegrity:verifyAuditChain(ecoView.audit),finance:null,stats,since,now,fixture:engine.fixture,
        rates:engine.settings.pricing.routes,decisions:view.history,invoices:view.invoices,foldDiag,
        monthly:controls.report(false),relaysCount:relaysList.length,shared:view.shared,
        engineMode:engine.settings.mode,policy:controls.policy,gatewayRunning:gw.running,gatewayStats:gwObj.stats,evolution})
    }catch(e){
      const error=e instanceof Error?e.message:''
      if(error==='conflict')json(res,409,{error})
      else if(error==='restricted'||error==='pin_required')json(res,403,{error})
      else json(res,400,{error:'invalid_or_unavailable'})
    }
  })
  let modelBusy=false
  register('/models',async(req,res,peer)=>{
    const origin=req.headers.origin
    if((origin!==undefined&&!['http://','https://'].some(s=>origin===s+req.headers.host))||
       req.headers['x-dsh-fuel']!=='1'){json(res,403,{error:'same_origin_required'});return}
    const authorized=()=>!closed
    if(!authorized()){json(res,503,{error:'store_unavailable'});return}
    const rs=ensureRelay(),gw=ensureGateway()
    const baseView=(revealToken=false)=>{
      const gwStatus=gw.status(revealToken)
      const gwOrigin=gwStatus.baseUrl.replace(/\/v1$/,'')
      const activeRelay=rs.publicList().find(r=>r.active)??rs.publicList()[0]
      const targetForSnippet={
        mode:gwStatus.running?'gateway' as const:'direct' as const,
        name:gwStatus.running?'FUEL':(activeRelay?.name||'FUEL'),
        baseUrl:gwStatus.running?gwStatus.baseUrl:(activeRelay?.baseUrl||gwStatus.baseUrl),
        apiKey:gwStatus.running?'<FUEL_GATEWAY_TOKEN>':'<RELAY_API_KEY>',
        model:gwStatus.running?'fuel/auto':(activeRelay?.defaultModel||'fuel/auto'),
      }
      return {
        ...publicRoutes(rs,engine.settings.pricing.routes),
        routingProfile:rs.getRoutingProfile(),
        recentRoutes:gw.recentRoutes,
        gateway:gwStatus,
        clients:inspectClients(gwOrigin),
        snippets:{
          harness:buildClientSnippet('harness',targetForSnippet,true),
          claude:buildClientSnippet('claude',targetForSnippet,true),
          codex:buildClientSnippet('codex',targetForSnippet,true),
          gemini:buildClientSnippet('gemini',targetForSnippet,true),
        },
        fixture:engine.fixture,
      }
    }
    if(req.method==='GET'){json(res,200,baseView());return}
    if(req.method!=='POST'||req.headers['content-type']!=='application/json'){json(res,405,{error:'method'});return}
    let body:any
    try{body=await settingsBody(req,98304)}catch{json(res,400,{error:'invalid_or_incomplete'});return}
    if(body?.op==='save_relay'){
      try{
        const saved=rs.save({
          id:typeof body.id==='string'?body.id:undefined,
          name:String(body.name??''),
          provider:typeof body.provider==='string'&&body.provider.trim()?body.provider.trim():undefined,
          baseUrl:String(body.baseUrl??''),
          apiKey:typeof body.apiKey==='string'?body.apiKey:undefined,
          defaultModel:typeof body.defaultModel==='string'?body.defaultModel:undefined,
          models:Array.isArray(body.models)?body.models:undefined,
          enabledModels:Array.isArray(body.enabledModels)?body.enabledModels:undefined,
          protocol:body.protocol==='anthropic'?'anthropic':'openai',
          allowLocal:Boolean(body.allowLocal),
          inPool:typeof body.inPool==='boolean'?body.inPool:undefined,
        })
        let fetchError=''
        if(body.fetchModels===true&&!engine.fixture){
          const target=rs.get(saved.id)
          if(target){
            const ping=await pingRelay(target,peer?.signal)
            rs.recordPing(saved.id,ping.ok,ping.latencyMs,ping.models,ping.error)
            if(!ping.ok&&ping.error)fetchError=ping.error
          }
        }
        if(body.enableGateway===true){
          gw.saveConfig({enabled:true})
          await gw.sync()
        }
        if(body.autoEnableEngine===true){
          const curPlan=controls.economy.plan
          if(!controls.policy.fold&&curPlan.repeat===0&&curPlan.steps===0&&!curPlan.duplicateReads){

            controls.economy.save({...curPlan,repeat:3,steps:50,output:4096,duplicateReads:true},false,false)
            controls.save({...controls.policy,fold:true,images:true,adaptive:true})
          }
        }
        syncPiAiBridge()
        json(res,200,{ok:true,relay:rs.publicList().find(r=>r.id===saved.id)??null,fetchError:fetchError||undefined,...baseView(body.enableGateway===true)})
      }catch(e){json(res,400,{error:e instanceof Error?e.message:'invalid_relay'})}
      return
    }
    if(body?.op==='set_active_relay'){
      try{
        rs.setActive(String(body.id??''))
        syncPiAiBridge()
        json(res,200,{ok:true,...baseView()})
      }catch{json(res,400,{error:'relay_not_found'})}
      return
    }
    if(body?.op==='set_relay_pool'){
      try{
        rs.setInPool(String(body.id??''),Boolean(body.inPool))
        syncPiAiBridge()
        json(res,200,{ok:true,...baseView()})
      }catch{json(res,400,{error:'relay_not_found'})}
      return
    }
    if(body?.op==='set_relay_models'){
      try{
        const enabled=Array.isArray(body.enabledModels)?body.enabledModels.map(String):[]
        const dm=typeof body.defaultModel==='string'?body.defaultModel:undefined
        rs.setEnabledModels(String(body.id??''),enabled,dm)
        syncPiAiBridge()
        json(res,200,{ok:true,...baseView()})
      }catch(e){json(res,400,{error:e instanceof Error?e.message:'invalid_models'})}
      return
    }
    if(body?.op==='add_relay_model'){
      try{
        rs.addCustomModel(String(body.id??''),String(body.model??''),Boolean(body.makeDefault))
        syncPiAiBridge()
        json(res,200,{ok:true,...baseView()})
      }catch(e){json(res,400,{error:e instanceof Error?e.message:'invalid_model'})}
      return
    }
    if(body?.op==='import_relays'){
      try{
        const items=Array.isArray(body.relays)?body.relays.slice(0,20):[]
        let imported=0
        for(const item of items){
          if(!item||typeof item!=='object'||!item.name||!item.baseUrl||!item.apiKey)continue
          rs.save({
            name:String(item.name),
            baseUrl:String(item.baseUrl),
            apiKey:String(item.apiKey),
            defaultModel:typeof item.defaultModel==='string'?item.defaultModel:undefined,
            models:Array.isArray(item.models)?item.models.map(String):undefined,
            enabledModels:Array.isArray(item.enabledModels)?item.enabledModels.map(String):undefined,
            protocol:item.protocol==='anthropic'?'anthropic':'openai',
            allowLocal:Boolean(item.allowLocal),
            inPool:typeof item.inPool==='boolean'?item.inPool:true,
          })
          imported++
        }
        syncPiAiBridge()
        json(res,200,{ok:true,imported,...baseView()})
      }catch(e){json(res,400,{error:e instanceof Error?e.message:'import_failed'})}
      return
    }
    if(body?.op==='apply_client'){
      const client=body.client as TargetClientId
      if(client!=='claude'&&client!=='codex'&&client!=='gemini'){json(res,400,{error:'invalid_client'});return}
      const useGateway=body.mode!=='direct'
      if(useGateway){
        if(!rs.all().length){json(res,400,{error:'relay_not_found'});return}
        if(!gw.status().running){gw.saveConfig({enabled:true});await gw.sync();syncPiAiBridge()}
        const gwFull=gw.status(true)
        const applied=applyClientConfig(client,{mode:'gateway',name:'FUEL',baseUrl:gwFull.baseUrl,apiKey:gwFull.token||'',model:String(body.model||'fuel/auto')})
        audit(data!,'client_switch',`${client}:gateway`)
        json(res,200,{ok:true,...applied,...baseView()})
      }else{
        const target=rs.get(String(body.relayId??''))??rs.all()[0]
        if(!target){json(res,400,{error:'relay_not_found'});return}
        const applied=applyClientConfig(client,{mode:'direct',name:target.name,baseUrl:target.baseUrl,apiKey:target.apiKey,model:String(body.model||target.defaultModel||target.models[0]||'')})
        audit(data!,'client_switch',`${client}:direct:${target.name}`)
        json(res,200,{ok:true,...applied,...baseView()})
      }
      return
    }
    if(body?.op==='restore_client'){
      const client=body.client as TargetClientId
      if(client!=='claude'&&client!=='codex'&&client!=='gemini'){json(res,400,{error:'invalid_client'});return}
      const restored=restoreClientBackup(client)
      audit(data!,'client_restore',`${client}:${restored.restored}`)
      json(res,200,{ok:restored.restored,...restored,...baseView()})
      return
    }
    if(body?.op==='delete_relay'){
      rs.remove(String(body.id??''))
      syncPiAiBridge()
      json(res,200,{ok:true,...baseView()})
      return
    }
    if(body?.op==='set_scenario'){
      try{
        const sc=body.scenario
        const target=body.routeId&&body.model?{routeId:String(body.routeId),model:String(body.model)}:null
        rs.setOverride(sc,target)
        json(res,200,{ok:true,...baseView()})
      }catch{json(res,400,{error:'invalid_scenario'})}
      return
    }
    if(body?.op==='set_routing_profile'){
      rs.setRoutingProfile(body.profile)
      json(res,200,{ok:true,...baseView()})
      return
    }
    if(body?.op==='simulate_route'){
      const sim=gw.simulateRoute({
        prompt:String(body.prompt??''),
        hasImage:Boolean(body.hasImage),
        toolCount:Number(body.toolCount)||0,
        maxTokens:Number(body.maxTokens)||0,
        profile:body.profile,
      })
      json(res,200,{ok:true,simulation:sim})
      return
    }
    if(body?.op==='gateway_config'){
      try{
        if(body.enabled!==undefined||body.port!==undefined||body.rotateToken===true){
          gw.saveConfig({
            enabled:typeof body.enabled==='boolean'?body.enabled:undefined,
            port:typeof body.port==='number'?body.port:undefined,
            rotateToken:body.rotateToken===true,
          })
          await gw.sync()
          syncPiAiBridge()
        }
        const reveal=Boolean(body.revealToken||body.rotateToken||body.enabled===true)
        json(res,200,{ok:true,...baseView(reveal)})
      }catch{json(res,400,{error:'gateway_config_failed'})}
      return
    }
    if(engine.fixture){json(res,403,{error:'fixture'});return}
    if(body?.op==='ping_relay'){
      const target=rs.get(String(body.id??''))
      if(!target){json(res,400,{error:'relay_not_found'});return}
      const ping=await pingRelay(target,peer?.signal)
      rs.recordPing(target.id,ping.ok,ping.latencyMs,ping.models,ping.error)
      syncPiAiBridge()
      json(res,200,{ok:ping.ok,status:ping.status,latencyMs:ping.latencyMs,fetchedCount:ping.models.length,error:ping.error,...baseView()})
      return
    }
    if(body?.op==='probe_relay'){
      try{
        const existing=typeof body.id==='string'&&body.id?rs.get(body.id):undefined
        if(existing&&!(typeof body.apiKey==='string'&&body.apiKey.trim())&&new URL(String(body.baseUrl??existing.baseUrl)).origin!==new URL(existing.baseUrl).origin){json(res,400,{error:'new_endpoint_key_required'});return}
        const apiKey=typeof body.apiKey==='string'&&body.apiKey.trim()?body.apiKey.trim():(existing?.apiKey||'')
        if(!apiKey){json(res,400,{error:'invalid_key'});return}
        const probed=await probeRelayEndpoint({
          baseUrl:String(body.baseUrl??existing?.baseUrl??''),
          apiKey,
          protocol:body.protocol==='anthropic'?'anthropic':'openai',
          allowLocal:Boolean(body.allowLocal),
        },peer?.signal)
        json(res,200,probed)
      }catch(e){json(res,400,{error:e instanceof Error?e.message:'probe_failed'})}
      return
    }
    if(body?.op==='test_model'){
      if(body.confirmCalls!==1){json(res,400,{error:'confirmation_required',calls:1});return}
      const target=rs.get(String(body.id??''))
      if(!target){json(res,400,{error:'relay_not_found'});return}
      const modelId=String(body.model||target.defaultModel||target.models[0]||'').trim()
      if(!modelId){json(res,400,{error:'invalid_model'});return}
      const check=await testRelayModel(target,modelId,peer?.signal)
      rs.recordModelCheck(target.id,modelId,check)
      json(res,200,{ok:check.ok,check,model:modelId,...baseView()})
      return
    }
    if(body?.op==='scan_local_gateways'){
      const found=await detectLocalGateways(peer?.signal)
      json(res,200,{ok:true,found})
      return
    }
    if(body?.op==='fetch_models'){
      const target=rs.get(String(body.id??''))
      if(!target){json(res,400,{error:'relay_not_found'});return}
      const fetched=await fetchRelayModels(target,peer?.signal)
      if(fetched.models.length)rs.updateModels(target.id,fetched.models)
      syncPiAiBridge()
      json(res,200,{ok:!fetched.error,fetchedCount:fetched.models.length,error:fetched.error,...baseView()})
      return
    }
    if(modelBusy){json(res,409,{error:'busy'});return}
    const controller=new AbortController()
    res.once?.('close',()=>controller.abort())
    const signal=peer?.signal?AbortSignal.any([controller.signal,peer.signal]):controller.signal
    modelBusy=true
    try{
      const result=await modelRequest(body,engine,controls,signal,authorized,rs,dlpGuard)
      if(!signal.aborted)json(res,200,result)
    }catch{if(!signal.aborted)json(res,400,{error:'invalid_or_incomplete'})}
    finally{modelBusy=false}
  })

  register('/controls',async(req,res)=>{
    const origin=req.headers.origin
    if((origin!==undefined&&!['http://','https://'].some(s=>origin===s+req.headers.host))||
       req.headers['x-dsh-fuel']!=='1'){json(res,403,{error:'same_origin_required'});return}
    try{
      if(req.method==='GET'){json(res,200,controls.view());return}
      if(req.method!=='POST'||req.headers['content-type']!=='application/json'){json(res,405,{error:'method'});return}
      const body=await settingsBody(req,524288) as {op:string;policy?:unknown;rows?:unknown}
      let imported
      if(body.op==='shared'){
        const cap=body as {usd?:unknown;confirm?:boolean}
        if(cap.confirm!==true){json(res,403,{error:'confirmation_required'});return}
        controls.startBudget(cap.usd);json(res,200,controls.view());return
      }
      if(body.op==='monthly'){json(res,200,controls.report((body as {previous?:boolean}).previous===true));return}
      if(body.op==='resume'){controls.resume();json(res,200,controls.view());return}
      if(body.op==='sessions'){
        json(res,200,{...controls.billing.sessions(),fixture:engine.fixture})
        return
      }
      if(body.op==='save'){
        const next=body.policy as {teamStop?:boolean;capture?:boolean;strict?:boolean}
        if(next.teamStop){json(res,403,{error:'enterprise_required'});return}
        controls.save(next)
      }else if(body.op==='bills')controls.billing.importBills(body.rows)
      else if(body.op==='usage')imported=controls.billing.importUsage(body.rows)
      else if(body.op==='sync')controls.billing.sync()
      else throw Error('invalid_action')
      json(res,200,{...controls.view(),imported})
    }catch{json(res,400,{error:'invalid_controls_or_import'})}
  })

  register('/capabilities',(req,res)=>req.method==='GET'?json(res,200,{edition:'free',enterprise:false,personal:{controls:true,models:true,reuse:true,spend:true}}):json(res,405,{error:'method'}))
  register('/reuse/index', async (req,res)=>{
    if(req.method!=='POST' || req.headers['content-type']!=='application/json'
      || req.headers['x-dsh-fuel']!=='1' || (req.headers.origin!==undefined &&
        !['http://','https://'].some(prefix=>req.headers.origin===prefix+req.headers.host))){
      json(res,403,{error:'local_post_required'});return
    }
    try{

      const body=await settingsBody(req,262144) as { files?:unknown; clear?:boolean; probe?:boolean|'status' }
      if(closed){json(res,503,{error:'store_unavailable'});return}
      if(body.clear===true){clearSelection(false);json(res,200,{cleared:true});return}
      if(typeof body.probe==='boolean'||body.probe==='status'){
        if(typeof body.probe==='boolean')probe.configure(body.probe?personalOrg:undefined)
        json(res,200,probe.status());return
      }
      // Private, bounded, session-local storage isolated from simulation and imported bundles.
      selection??=new ReuseStore(':memory:')
      const stats=selection.metrics()
      if(stats.totalArtifacts>240 || stats.totalInheritances+stats.totalRecomputeMisses>=1024) {
        clearSelection(false);selection=new ReuseStore(':memory:')
      }
      json(res,200,indexSelection(selection,personalOrg,body.files))
    }catch{json(res,400,{error:'invalid_or_unsupported_selection'})}
  })

  register('/reuse', async (req,res)=>{
    const origin=req.headers.origin
    if((origin!==undefined && !['http://','https://'].some(s=>origin===s+req.headers.host)) ||
      req.headers['x-dsh-fuel']!=='1'){json(res,403,{error:'same_origin_required'});return}
    try{
      if(closed){json(res,503,{error:'store_unavailable'});return}
      const engineReuse=ensureReuse()
      if(req.method==='GET'){
        const params=new URL(req.url??'','http://localhost').searchParams
        const ws=params.get('workspace')||undefined
        json(res,200,{

          workspaces:engineReuse.listWorkspaces(),
          reuseMode:getReuseMode(),
          autoCapture:getReuseMode()!=='off',
          liveStats:getLiveStats(),
          localIndexes:[...indexes.values()].map(i=>({workspace:i.workspace,count:i.files.size,partial:i.partial,changed:i.changed,affected:i.affected,edges:[...i.edges]})),
          directCount:Object.values(feedback).filter(r=>r.until>Date.now()).length,
          liveLog:getLiveLog(),
          probe:probe.status(),
          metrics:engineReuse.metrics(ws),
          artifacts:engineReuse.listArtifacts(ws).slice(0,200),
          receipts:engineReuse.listReceipts(ws,60),
        })
        return
      }
      if(req.method==='POST' && req.headers['content-type']==='application/json'){
        let body:any
        try{body=await settingsBody(req,4_194_304)}catch{json(res,400,{error:'invalid'});return}
        if(closed){json(res,503,{error:'store_unavailable'});return}
        const op=body?.op
        if(op==='forget_learning'){
          for(const key of Object.keys(feedback))delete feedback[key]
          for(const guard of sessionGuard.values())for(const row of guard.compacted.values())delete row.learnKey
          local.setting('adaptive.v1',feedback)
          json(res,200,{directCount:0});return
        }
        if(op==='set_mode'){
          const m=body.mode
          if(m!=='active'&&m!=='observe'&&m!=='off'){json(res,400,{error:'invalid_mode'});return}
          data!.setting('reuse_mode',m)
          if(m!=='active')controls.resetTasks()
          json(res,200,{reuseMode:m,autoCapture:m!=='off',liveStats:getLiveStats(),liveLog:getLiveLog()});return
        }
        if(op==='auto_capture'){
          const en=Boolean(body.enabled)
          data!.setting('reuse_mode',en?'active':'off')
          if(!en)controls.resetTasks()
          json(res,200,{reuseMode:en?'active':'off',autoCapture:en,probe:probe.status()});return
        }
        if(op==='probe'){
          if(typeof body.enabled==='boolean'){
            probe.configure(body.enabled ? personalOrg : undefined)
            data!.setting('reuse_mode',body.enabled?'active':'off')
            if(!body.enabled)controls.resetTasks()
          }
          json(res,200,{reuseMode:getReuseMode(),autoCapture:getReuseMode()!=='off',probe:probe.status()});return
        }
        if(op==='delete_artifact' && typeof body.id==='string'){
          const deleted=engineReuse.deleteArtifact(body.id)
          const ws=typeof body.workspaceId==='string'&&body.workspaceId?body.workspaceId:undefined
          json(res,200,{
            deleted,
            workspaces:engineReuse.listWorkspaces(),
            metrics:engineReuse.metrics(ws),
            artifacts:engineReuse.listArtifacts(ws).slice(0,100),
            receipts:engineReuse.listReceipts(ws,50),
          });return
        }
        if(op==='clear'){
          const ws=typeof body.workspaceId==='string'&&body.workspaceId?body.workspaceId:undefined
          if(ws)indexes.delete(ws)
          else indexes.clear()
          const cleared=engineReuse.clearWorkspace(ws)
          memory.reset()
          if(!ws){
            data!.setting('reuse_live_stats',{savedBytes:0,savedTokens:0,hits:0,fallbacks:0,indexed:0})
            data!.setting('reuse_live_log',[])
          }
          json(res,200,{
            cleared,
            workspaces:engineReuse.listWorkspaces(),
            reuseMode:getReuseMode(),
            liveStats:getLiveStats(),
            liveLog:getLiveLog(),
            metrics:engineReuse.metrics(ws),
            artifacts:engineReuse.listArtifacts(ws).slice(0,200),
            receipts:engineReuse.listReceipts(ws,50),
          });return
        }
        if(op==='export_bundle'){
          const wsId=String(body.workspaceId||'default').trim()||'default'
          const signSecret=typeof body.signSecret==='string'&&body.signSecret.trim()?body.signSecret.trim():undefined
          const bundle=engineReuse.exportBundle(personalOrg,wsId,signSecret)
          json(res,200,{bundle});return
        }
        if(op==='import_bundle'){
          const signSecret=typeof body.signSecret==='string'&&body.signSecret.trim()?body.signSecret.trim():undefined
          const requireSignature=Boolean(body.requireSignature)
          const result=engineReuse.importBundle(body.bundle,personalOrg,{signSecret,requireSignature})
          const ws=typeof body.bundle?.workspaceId==='string'?body.bundle.workspaceId:undefined
          json(res,200,{
            result,
            workspaces:engineReuse.listWorkspaces(),
            metrics:engineReuse.metrics(ws),
            artifacts:engineReuse.listArtifacts(ws).slice(0,100),
            receipts:engineReuse.listReceipts(ws,50),
          });return
        }
        if(op==='verify_all'){
          const wsId=String(body.workspaceId||'default').trim()||'default'
          const files=body.files&&typeof body.files==='object'&&!Array.isArray(body.files)?body.files as Record<string,string>:{}
          const {state:wsState}=buildWorkspaceState(files)
          const agent:AgentContext|undefined=body.agent&&typeof body.agent==='object'?{
            agentId:String(body.agent.agentId||'verifier'),
            org:personalOrg,
            workspaceId:wsId,
            department:String(body.agent.department||'engineering'),
            clearance:(['public','team','restricted'].includes(body.agent.clearance)?body.agent.clearance:'team') as ClearanceLevel,
          }:undefined
          const reports=engineReuse.listArtifacts(wsId).map(a=>engineReuse.verifyArtifact(a,wsState,{agent}))
          json(res,200,{workspaceId:wsId,reports});return
        }
        if(op==='scan_incremental'){
          const wsId=String(body.workspaceId||'workspace-main').trim()||'workspace-main'
          const rawMods=Array.isArray(body.modules)?body.modules:[]
          if(!rawMods.length || rawMods.length>64){json(res,400,{error:'invalid_modules'});return}
          const filesObj:Record<string,string>={}
          let originalBytes=0
          for(const m of rawMods){
            if(!m||typeof m.path!=='string'||typeof m.source!=='string'||!m.path.trim()||m.source.length>64000){
              json(res,400,{error:'invalid_module'});return
            }
            assertNoSecrets([m.path,m.source])
            filesObj[m.path]=m.source
            originalBytes+=Buffer.byteLength(m.source,'utf8')
          }
          const {state:wsState,graph}=buildWorkspaceState(filesObj)
          const modules=rawMods.map((m:any)=>{
            const explicit=Array.isArray(m.requires)?m.requires.filter((x:unknown)=>typeof x==='string'):[]
            const autoDeps=graph.dependenciesOf(m.path)
            return {path:m.path,source:m.source,requires:[...new Set([...explicit,...autoDeps])]}
          })
          const clearance:ClearanceLevel=['public','team','restricted'].includes(body.clearance)?body.clearance:'team'
          const policyClearance:ClearanceLevel=['public','team','restricted'].includes(body.policyClearance)?body.policyClearance:clearance
          const department=String(body.department||'engineering').trim()||'engineering'
          const policyDepts=Array.isArray(body.policyDepartments)?body.policyDepartments.map(String):[department]
          const agent:AgentContext={
            agentId:String(body.agentId||'agent-local').trim()||'agent-local',
            org:personalOrg,
            workspaceId:wsId,
            department,
            clearance,
          }
          const ttlMs=typeof body.ttlMs==='number'&&Number.isSafeInteger(body.ttlMs)&&body.ttlMs>0?body.ttlMs:3_600_000
          const execRes=analyzeModuleExports(reuseStore!,{
            agent,
            policy:{org:personalOrg,workspaceId:wsId,departments:policyDepts,clearance:policyClearance},
            modules,
            ttlMs,
          })
          const summaryIndex=Array.from(execRes.results,([path,a])=>({path,kind:a.kind,payload:a.payload}))
          const summaryBytes=Buffer.byteLength(JSON.stringify(summaryIndex),'utf8')
          const edges=Array.from(wsState.files.keys()).map(p=>({path:p,dependencies:graph.dependenciesOf(p)}))
          json(res,200,{
            workspaceId:wsId,
            agent,
            computed:execRes.computed,
            reused:execRes.reused,
            edges,
            summaryIndex,
            candidateDelta:{
              originalBytes,
              summaryBytes,
              deltaBytes:originalBytes-summaryBytes,
              ratio:originalBytes>0?(originalBytes-summaryBytes)/originalBytes:0,
            },
            workspaces:engineReuse.listWorkspaces(),
            metrics:engineReuse.metrics(wsId),
            artifacts:engineReuse.listArtifacts(wsId).slice(0,100),
            receipts:engineReuse.listReceipts(wsId,50),
          });return
        }
        if(op==='commit'){
          const art=engineReuse.commitArtifact({
            key:String(body.key||''),
            kind:body.kind||'module_summary',
            workspaceId:String(body.workspaceId||'default'),
            scopePath:String(body.scopePath||''),
            producerAgent:String(body.producerAgent||'agent-local'),
            policy:{
              org:personalOrg,
              workspaceId:String(body.workspaceId||'default'),
              departments:Array.isArray(body.departments)?body.departments.map(String):[],
              clearance:body.clearance||'team',
            },
            dependencies:Array.isArray(body.dependencies)?body.dependencies:[],
            payload:body.payload&&typeof body.payload==='object'?body.payload:{},
            estimatedTokens:Number(body.estimatedTokens||0),
            ttlMs:typeof body.ttlMs==='number'?body.ttlMs:null,
          })
          json(res,200,{artifact:art,workspaces:engineReuse.listWorkspaces(),metrics:engineReuse.metrics(art.workspaceId)})
          return
        }
        if(op==='index_project'){
          const wsId=String(body.workspaceId||'local-project').trim().slice(0,64)||'local-project'
          const rawMods=Array.isArray(body.modules)?body.modules:[]
          if(!rawMods.length||rawMods.length>200){json(res,400,{error:'invalid_modules'});return}
          const filesObj:Record<string,string>={}
          let skippedCount=0
          for(const m of rawMods){
            if(!m||typeof m.path!=='string'||typeof m.source!=='string'||!m.path.trim()||m.source.length>120_000){
              skippedCount++;continue
            }
            try{
              const norm=normalizeRepoPath(m.path)
              assertNoSecrets([norm,m.source])
              filesObj[norm]=m.source
            }catch{skippedCount++}
          }
          const validPaths=Object.keys(filesObj)
          if(!validPaths.length){json(res,400,{error:'no_valid_source_files'});return}
          const {state:wsState,graph}=buildWorkspaceState(filesObj)
          const agentId=String(body.agentId||'agent-architect-01').trim()||'agent-architect-01'
          const department=String(body.department||'研发部').trim()||'研发部'
          const org=personalOrg
          const agent:AgentContext={agentId,org,workspaceId:wsId,department,clearance:'team'}
          const reused:string[]=[],computed:string[]=[]
          for(const p of validPaths){
            const fp=wsState.files.get(p)!
            const key='module_summary:'+p
            const deps=[
              {kind:'implementation' as const,target:p,expectedHash:fp.contentHash},
              ...graph.dependenciesOf(p).filter(d=>d!==p&&wsState.files.has(d)).map(d=>({
                kind:'interface' as const,target:d,expectedHash:wsState.files.get(d)!.exportHash,
              })),
            ]
            const hit=engineReuse.inherit(key,agent,wsState)
            if(hit.outcome==='inherited'&&hit.artifact){
              reused.push(p)
            }else{
              const estTok=Math.max(450,Math.round(fp.bytes*0.42+fp.symbols.length*90+340))
              engineReuse.commitArtifact({
                key,kind:'module_summary',workspaceId:wsId,scopePath:p,producerAgent:agentId,
                policy:{org,workspaceId:wsId,departments:[],clearance:'team'},
                dependencies:deps,
                payload:{
                  language:fp.language,
                  exports:fp.symbols,
                  imports:graph.dependenciesOf(p).filter(d=>d!==p),
                  dependents:graph.dependentsOf(p).filter(d=>d!==p),
                  bytes:fp.bytes,
                },
                estimatedTokens:estTok,
              })
              computed.push(p)
            }
          }
          // If body.simulateTeamHandoff is true, immediately simulate 2 downstream agents (Feature Dev + QA Test) inheriting this project!
          if(body.simulateTeamHandoff===true){
            for(const ag of ['agent-backend-02','agent-test-03']){
              const consumer:AgentContext={agentId:ag,org,workspaceId:wsId,department,clearance:'team'}
              for(const p of validPaths)engineReuse.inherit('module_summary:'+p,consumer,wsState)
            }
          }
          json(res,200,{
            workspaceId:wsId,
            computed,
            reused,
            skippedCount,
            workspaces:engineReuse.listWorkspaces(),
            metrics:engineReuse.metrics(wsId),
            artifacts:engineReuse.listArtifacts(wsId).slice(0,200),
            receipts:engineReuse.listReceipts(wsId,60),
          });return
        }
        if(op==='simulate_handoff'){
          const wsId=String(body.workspaceId||'').trim()
          const org=personalOrg
          if(wsId && engineReuse.listArtifacts(wsId).length>0){
            const arts=engineReuse.listArtifacts(wsId)
            // Reconstruct synthetic workspace state from stored hashes so real indexed projects can test multi-agent inheritance anytime!
            const fakeFiles=new Map<string,any>()
            for(const a of arts){
              const impl=a.dependencies.find(d=>d.kind==='implementation')
              if(impl){
                fakeFiles.set(a.scopePath,{
                  path:a.scopePath,contentHash:impl.expectedHash,exportHash:impl.expectedHash,
                  bytes:Number(a.payload?.bytes||1200),language:(a.payload?.language as any)||'ts',symbols:(a.payload?.exports as string[])||[],
                })
              }
            }
            for(const a of arts){
              for(const d of a.dependencies){
                if(d.kind==='interface'&&fakeFiles.has(d.target))fakeFiles.get(d.target).exportHash=d.expectedHash
              }
            }
            const nextAgent='agent-team-'+Math.floor(100+Math.random()*899)
            const consumer:AgentContext={agentId:nextAgent,org,workspaceId:wsId,department:'研发部',clearance:'team'}
            let inheritedCount=0,savedNow=0
            for(const a of arts){
              const h=engineReuse.inherit(a.key,consumer,{files:fakeFiles})
              if(h.outcome==='inherited'){inheritedCount++;savedNow+=h.receipt.avoidedTokens}
            }
            json(res,200,{
              workspaceId:wsId,
              consumerAgent:nextAgent,
              inheritedCount,
              savedNow,
              workspaces:engineReuse.listWorkspaces(),
              metrics:engineReuse.metrics(wsId),
              artifacts:engineReuse.listArtifacts(wsId).slice(0,200),
              receipts:engineReuse.listReceipts(wsId,60),
            });return
          }
          // Rich 12-module multi-layer full-stack architecture sandbox across 3 collaborating agents!
          const demoWs='fullstack-12-demo'
          const demoFiles:Record<string,string>={
            'src/core/config.ts':'export interface AppConfig { env: string; maxConcurrency: number }\nexport function loadConfig(): AppConfig { return { env: "prod", maxConcurrency: 64 } }',
            'src/core/crypto.ts':'export function hashDigest(input: string): string { return "sha256:" + input.length }\nexport function verifyDigest(a: string, b: string): boolean { return a === b }',
            'src/db/schema.ts':'import { AppConfig } from "../core/config"\nexport interface TenantRow { id: string; org: string; quotaTokens: number }\nexport function initSchema(cfg: AppConfig): boolean { return Boolean(cfg.env) }',
            'src/db/repository.ts':'import { TenantRow, initSchema } from "./schema"\nimport { loadConfig } from "../core/config"\nexport function findTenant(id: string): TenantRow { initSchema(loadConfig()); return { id, org: "Enterprise", quotaTokens: 500000 } }',
            'src/auth/session.ts':'import { hashDigest, verifyDigest } from "../core/crypto"\nimport { findTenant } from "../db/repository"\nexport interface AuthPrincipal { tenantId: string; role: string; sig: string }\nexport function authenticate(id: string): AuthPrincipal { const t = findTenant(id); return { tenantId: t.id, role: "admin", sig: hashDigest(t.org) + String(verifyDigest("a","a")) } }',
            'src/auth/rbac.ts':'import { AuthPrincipal } from "./session"\nexport function assertClearance(p: AuthPrincipal, required: string): boolean { return p.role === "admin" || p.role === required }',
            'src/billing/rates.ts':'import { loadConfig } from "../core/config"\nexport interface ModelRate { uncached: number; cached: number; output: number }\nexport function resolveRate(model: string): ModelRate { loadConfig(); return model.includes("reasoner") ? { uncached: 0.55, cached: 0.14, output: 2.19 } : { uncached: 0.27, cached: 0.07, output: 1.1 } }',
            'src/billing/ledger.ts':'import { ModelRate, resolveRate } from "./rates"\nimport { findTenant } from "../db/repository"\nexport function settleUsage(tenantId: string, model: string, tokens: number): number { const t = findTenant(tenantId); const r: ModelRate = resolveRate(model); return Math.min(t.quotaTokens, tokens) * r.uncached / 1e6 }',
            'src/reuse/dag.ts':'import { hashDigest } from "../core/crypto"\nexport interface DagNode { path: string; exportHash: string; deps: string[] }\nexport function computeDirtyClosure(nodes: DagNode[], changed: string): string[] { hashDigest(changed); return nodes.filter(n => n.path === changed || n.deps.includes(changed)).map(n => n.path) }',
            'src/api/middleware.ts':'import { authenticate } from "../auth/session"\nimport { assertClearance } from "../auth/rbac"\nexport function guardRequest(tenantId: string): boolean { const p = authenticate(tenantId); return assertClearance(p, "team") }',
            'src/api/gateway.ts':'import { guardRequest } from "./middleware"\nimport { settleUsage } from "../billing/ledger"\nimport { computeDirtyClosure } from "../reuse/dag"\nexport function dispatchAgentTurn(tenantId: string, model: string, tokens: number): { allowed: boolean; cost: number; dirty: number } { const allowed = guardRequest(tenantId); const cost = settleUsage(tenantId, model, tokens); const dirty = computeDirtyClosure([], "none").length; return { allowed, cost, dirty } }',
            'workers/audit_report.py':'def build_finops_digest(org: str, total_tokens: int, reused_tokens: int) -> dict:\n    ratio = reused_tokens / max(1, total_tokens + reused_tokens)\n    return {"org": org, "saved": reused_tokens, "reuse_ratio": round(ratio, 4)}\n',
          }
          const {state:wsState,graph}=buildWorkspaceState(demoFiles)
          const order=graph.topologicalOrder()
          const estWeights=[1450,1520,1680,1920,2150,1580,1840,2240,2480,1760,2620,1560]
          order.forEach((p,idx)=>{
            const fp=wsState.files.get(p)!
            const deps=[
              {kind:'implementation' as const,target:p,expectedHash:fp.contentHash},
              ...graph.dependenciesOf(p).map(d=>({kind:'interface' as const,target:d,expectedHash:wsState.files.get(d)!.exportHash})),
            ]
            engineReuse.commitArtifact({
              key:'module_summary:'+p,kind:'module_summary',workspaceId:demoWs,scopePath:p,
              producerAgent:'agent-architect-01',
              policy:{org,workspaceId:demoWs,departments:[],clearance:'team'},
              dependencies:deps,
              payload:{
                language:fp.language,
                exports:fp.symbols,
                imports:graph.dependenciesOf(p),
                dependents:graph.dependentsOf(p),
                bytes:fp.bytes,
              },
              estimatedTokens:estWeights[idx%estWeights.length],
            })
          })
          for(const ag of ['agent-feature-02','agent-test-03']){
            const consumer:AgentContext={agentId:ag,org,workspaceId:demoWs,department:'研发部',clearance:'team'}
            for(const p of order)engineReuse.inherit('module_summary:'+p,consumer,wsState)
          }
          // Single-file internal implementation edit on src/billing/ledger.ts -> only 1/12 recomputes!
          const edited={...demoFiles,'src/billing/ledger.ts':demoFiles['src/billing/ledger.ts'].replace('1e6','1000000')}
          const {state:wsV2,graph:gV2}=buildWorkspaceState(edited)
          const planAfterEdit=engineReuse.planIncremental(order.map(p=>({key:'module_summary:'+p,scopePath:p})),
            {agentId:'agent-review-04',org,workspaceId:demoWs,department:'研发部',clearance:'team'},wsV2,gV2)
          json(res,200,{
            workspaceId:demoWs,
            incrementalAfterEdit:planAfterEdit,
            workspaces:engineReuse.listWorkspaces(),
            metrics:engineReuse.metrics(demoWs),
            artifacts:engineReuse.listArtifacts(demoWs).slice(0,200),
            receipts:engineReuse.listReceipts(demoWs,60),
          });return
        }
        if(op==='simulate'){
          // Safe local multi-agent demonstration: initial commit -> Agent B full inherit -> 1-file edit -> minimal incremental recompute
          const wsId='demo-workspace'
          const org=personalOrg
          const filesV1:Record<string,string>={
            'src/core/types.ts':'export interface User { id: string; role: string }\nexport function formatRole(u: User): string { return u.role }',
            'src/auth/guard.ts':'import { User } from "../core/types"\nexport function canAccess(u: User): boolean { return u.role === "admin" }',
            'src/billing/meter.ts':'import { User } from "../core/types"\nexport function billUser(u: User): number { return 42 }',
            'src/api/routes.ts':'import { canAccess } from "../auth/guard"\nimport { billUser } from "../billing/meter"\nexport function handle(): boolean { return Boolean(canAccess && billUser) }',
          }
          const {state:wsState,graph}=buildWorkspaceState(filesV1)
          const order=graph.topologicalOrder()
          for(const p of order){
            const fp=wsState.files.get(p)!
            const deps=[
              {kind:'implementation' as const,target:p,expectedHash:fp.contentHash},
              ...graph.dependenciesOf(p).map(d=>({kind:'interface' as const,target:d,expectedHash:wsState.files.get(d)!.exportHash})),
            ]
            engineReuse.commitArtifact({
              key:'module_summary:'+p,
              kind:'module_summary',
              workspaceId:wsId,
              scopePath:p,
              producerAgent:'agent-architect-01',
              policy:{org,workspaceId:wsId,departments:['研发部','架构组'],clearance:'team'},
              dependencies:deps,
              payload:{summary:'Verified module analysis for '+p,exports:fp.symbols},
              estimatedTokens:1850,
            })
          }
          const consumer:AgentContext={agentId:'agent-worker-02',org,workspaceId:wsId,department:'研发部',clearance:'team'}
          for(const p of order)engineReuse.inherit('module_summary:'+p,consumer,wsState)
          const planBeforeEdit=engineReuse.planIncremental(order.map(p=>({key:'module_summary:'+p,scopePath:p})),consumer,wsState,graph)
          // Simulate editing ONLY src/billing/meter.ts implementation (interface unchanged -> only billing/meter recomputes!)
          const filesV2={...filesV1,'src/billing/meter.ts':'import { User } from "../core/types"\nexport function billUser(u: User): number { return 84 }'}
          const {state:wsStateV2,graph:graphV2}=buildWorkspaceState(filesV2)
          const planAfterEdit=engineReuse.planIncremental(order.map(p=>({key:'module_summary:'+p,scopePath:p})),consumer,wsStateV2,graphV2)
          json(res,200,{
            plan:planBeforeEdit,
            incrementalAfterEdit:planAfterEdit,
            workspaces:engineReuse.listWorkspaces(),
            metrics:engineReuse.metrics(wsId),
            artifacts:engineReuse.listArtifacts(wsId),
            receipts:engineReuse.listReceipts(wsId,20),
          })
          return
        }
        if(body.op==='commit_unit'){
          const allowedKinds:ArtifactKind[]=['architecture_analysis','bug_investigation','test_evidence','decision_record','handoff_brief','module_summary']
          const kind:ArtifactKind=allowedKinds.includes(body.kind)?body.kind:'architecture_analysis'
          const wsId=typeof body.workspaceId==='string'&&body.workspaceId.trim()?body.workspaceId.trim().slice(0,64):'default-workspace'
          const scopePath=normalizeRepoPath(typeof body.scopePath==='string'&&body.scopePath.trim()?body.scopePath.trim():`${kind}/${Date.now()}`)
          const objective=typeof body.objective==='string'?body.objective.trim().slice(0,240):''
          const summary=typeof body.summary==='string'?body.summary.trim().slice(0,1600):''
          if(!summary){json(res,400,{error:'summary_required'});return}
          const evidence=Array.isArray(body.evidence)?body.evidence.map((x:unknown)=>String(x||'').trim()).filter(Boolean).slice(0,12):[]
          const deps=Array.isArray(body.dependencies)?body.dependencies.filter((d:any)=>d && typeof d.target==='string' && typeof d.expectedHash==='string').map((d:any)=>({
            kind:(d.kind==='interface'||d.kind==='artifact'||d.kind==='env_config')?d.kind:'implementation',
            target:String(d.target),
            expectedHash:String(d.expectedHash),
          })):[]
          const producer=typeof body.producerAgent==='string'&&body.producerAgent.trim()?body.producerAgent.trim().slice(0,48):'deepseek-harness'
          const estTok=typeof body.estimatedTokens==='number'&&Number.isFinite(body.estimatedTokens)&&body.estimatedTokens>=0?Math.round(body.estimatedTokens):Math.max(600,Math.round(Buffer.byteLength(summary,'utf8')*2.5))
          const artifact=engineReuse.commitArtifact({
            key:`${kind}:${scopePath}`,
            kind,
            workspaceId:wsId,
            scopePath,
            producerAgent:producer,
            policy:{org:personalOrg,workspaceId:wsId,departments:[],clearance:'team'},
            dependencies:deps,
            payload:{objective:objective||scopePath,summary,evidence,source:'manual_unit'},
            estimatedTokens:estTok,
          })
          recordLiveEvent({at:Date.now(),path:scopePath,action:'indexed',beforeBytes:Buffer.byteLength(summary,'utf8'),afterBytes:Buffer.byteLength(summary,'utf8'),savedTokens:0})
          json(res,200,{
            ok:true,
            artifact,
            artifacts:engineReuse.listArtifacts(),
            metrics:engineReuse.metrics(),
            liveStats:getLiveStats(),
            liveLog:getLiveLog(),
          })
          return
        }
        if(body.op==='generate_handoff'){
          const targetRaw=typeof body.targetAgent==='string'?body.targetAgent:'codex'
          const targetAgent:TargetAgentKind=(['codex','claude-code','deepseek-harness','generic'] as const).includes(targetRaw as TargetAgentKind)?(targetRaw as TargetAgentKind):'codex'
          const wsId=typeof body.workspaceId==='string'&&body.workspaceId.trim()?body.workspaceId.trim():undefined
          let wsState:ReturnType<typeof buildWorkspaceState>['state']|undefined
          if(body.files && typeof body.files==='object'){
            wsState=buildWorkspaceState(body.files as Record<string,string>).state
            if(body.env && typeof body.env==='object'){
              wsState.env=new Map(Object.entries(body.env as Record<string,string>).map(([k,v])=>[k,String(v)]))
            }
          }
          const brief=buildSmartHandoff(engineReuse,{workspaceId:wsId,targetAgent,workspaceState:wsState})
          json(res,200,{ok:true,handoff:brief})
          return
        }
        json(res,400,{error:'invalid'});return
      }
      json(res,405,{error:'method'})
    }catch(e){
      if(e instanceof PersonalStateUnavailable){json(res,503,{error:'personal_state_unavailable'});return}
      json(res,400,{error:e instanceof Error&&/^[a-z_]{1,60}$/.test(e.message)?e.message:'reuse_error'})
    }
  })

  // No enterprise service, database, network listener or fixture path is constructed by this distribution.
  register('/enterprise',(_req,res)=>json(res,403,{error:'enterprise_deployment_required'}))
  register('/api', async (req, res) => {
    const sameOrigin = req.headers.origin === undefined
      || ['http://', 'https://'].some(scheme => req.headers.origin === scheme + req.headers.host)
    if (!sameOrigin || req.headers['x-dsh-fuel'] !== '1') {
      json(res, 403, { error: 'same_origin_required' })
      return
    }
    if(new URL(req.url ?? '/', 'http://localhost').searchParams.get('check')==='tariff'){
      const rates=engine.publicPricing
      if(req.method==='GET'){json(res,200,rates.status());return}
      if(req.method!=='POST'||engine.fixture){json(res,403,{error:'unavailable'});return}
      try{
        const b=await settingsBody(req,4096) as {op:string;year:number;dates:unknown}
        if(b.op==='refresh'){
          if(Date.now()-rates.status().lastAttempt<60000){json(res,429,rates.status());return}
          await rates.refresh()
        }else if(b.op==='calendar')rates.setCalendar(b.year,b.dates)
        else throw Error()
        json(res,200,rates.status())
      }catch{json(res,400,{error:'invalid_tariff'})}
      return
    }
    if (req.method === 'GET') {
      try {
        const params = new URL(req.url ?? '', 'http://localhost').searchParams
        if (params.get('check') === 'replay') { json(res, 200, {...localCheck(),checks:checkReads()}); return }
        const rawSession = params.get('session') ?? ''
        const session = /^([a-f0-9]{64}|unattributed)$/.test(rawSession) ? rawSession : undefined
        const rawTurn = params.get('turn')
        const turn = rawTurn && /^\d{1,12}$/.test(rawTurn) ? Number(rawTurn) : undefined
        const rawPeriod = params.get('period')
        const period = rawPeriod === 'day' || rawPeriod === 'month' || rawPeriod === 'all' ? rawPeriod : undefined
        const model = params.get('model') ?? ''
        const bucket = params.get('bucket') ?? ''
        const tag=req.headers['x-fuel-revision']
        const poll=engine.poll(typeof tag==='string'?tag:undefined,session, turn, period, {
          model: /^[a-zA-Z0-9_.:/@-]{1,321}$/.test(model) ? model : undefined,
          bucket: /^\d{1,15}$/.test(bucket) ? Number(bucket) : undefined,
        })
        res.setHeader('X-Fuel-Revision',poll.tag)
        if(poll.body===null)send(res,204,'','application/json')
        else json(res,200,poll.body)
      } catch { json(res, 503, { error: 'store_unavailable' }) }
    } else if (req.method === 'PUT' && req.headers['content-type'] === 'application/json') {
      let desired
      try { desired=validateSettings(await settingsBody(req)) }
      catch { json(res, 400, { error: 'invalid_settings' }); return }
      const raw=req.headers['x-fuel-settings-revision']
      if(raw!==undefined && (typeof raw!=='string'||!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw)))){
        json(res,400,{error:'invalid_revision'});return
      }
      const expected=raw===undefined?undefined:Number(raw)
      try {
        const saved=engine.configure(desired,expected,{rejectUnversionedShorten:true})
        res.setHeader('X-Fuel-Settings-Revision',String(engine.settingsRevision))
        json(res,200,saved)
      } catch(error) {
        if(error instanceof SettingsConflict){
          json(res,409,{error:'settings_changed',reason:error.reason,settingsRevision:error.currentRevision})
          return
        }
        json(res, 503, { error: 'store_unavailable' })
      }
    } else json(res, 405, { error: 'method' })
  })
}

export function apply(ctx: Context) {
  const probe=new ExportProbe()
  let engine: FuelEngine
  let store: FuelStore
  let warned = false
  const warn = () => {
    if (warned) return
    warned = true
    process.stderr.write('[dsh-fuel] Local collection unavailable or incomplete. Check the profile data directory.\n')
  }
  try {
    store = new FuelStore(join(ctx.profileContext.dir, 'dsh-fuel', 'telemetry.sqlite'))
    try { engine = new FuelEngine(store, process.env.DSH_FUEL_FIXTURE === '1') }
    catch(error){ store.close(); throw error }
  } catch { warn(); return }
  const controls=new Controls(store,engine)
  const foldDiag=emptyFoldDiagnostics()
  const fresh=new Map<string,FreshOutput>()
  const official=new Set<string>()
  const verbatim=new Set<string>()
  let meter:TokenMeter|undefined
  ctx.inject(['tokenMeter'],service=>{
    meter=service.tokenMeter
    service.effect(()=>()=>{meter=undefined})
  })
  if(process.env.DSH_FUEL_BILLS_FILE)ctx.effect(()=>{
    controls.billing.sync()
    const timer=setInterval(()=>controls.billing.sync(),900000)
    timer.unref()
    return ()=>clearInterval(timer)
  })
  ctx.effect(() => () => store.close())
  const restore=(id:string)=>{try{controls.restore(id)}catch{controls.note('restore','model_unavailable')}}
  ctx.on('agent/inbox/claimed',({agent,message})=>{
    try{
      restore(agent.session.id)
      controls.select(agent,message)
    }catch{controls.note('route','model_unavailable')}
  })
  ctx.on('session/event', (session, event) => {
    if(event.type==='turn/start'||event.type==='turn/end'){verbatim.delete(session.id);fresh.delete(session.id);official.delete(session.id)}
    if(event.type==='turn/end')restore(session.id)
    if(event.type==='tool/result'&&(event as {surfaceOp?:{op:string}}).surfaceOp?.op==='replace')return
    try { controls.economy.track(session.id,event) } catch { warn() }
    try { engine.event(session.id, event) } catch { warn() }
  })
  ctx.on('session/disposed', session => {verbatim.delete(session.id);fresh.delete(session.id);official.delete(session.id);controls.economy.end(session.id);restore(session.id);probe.dispose(session.id);engine.disposeSession(session.id)})

  ctx.on('agent/pre-step', ({ agent, messages }, next) => {
    const limit=controls.blocked(agent.session.id)
    if(limit){controls.note('blocked',limit);restore(agent.session.id);return Promise.resolve({kind:'reject'})}
    const sid=agent.session.id
    const last=messages.at(-1) as {role?:string;content?:unknown}|undefined
    if(last?.role==='user'){const c=last.content;const t=typeof c==='string'?c:Array.isArray(c)?c.map(x=>typeof x?.text==='string'?x.text:'').join('\n'):'';if(requestsFullText(t))verbatim.add(sid)}
    try{
      const plan=controls.economy.plan
      const policy=controls.policy
      if(verbatim.has(sid)||(!policy.fold&&!policy.images&&!plan.duplicateReads))fresh.delete(sid)
      else{
        const state=fresh.get(sid)??new FreshOutput()
        fresh.set(sid,state)
        state.step(messages)
        if(policy.fold&&plan.repeat&&state.loop>=plan.repeat&&!state.verbatim){
          controls.note('blocked','unchanged_tool_loop')
          restore(sid)
          return Promise.resolve({kind:'reject'})
        }
        // Never invalidate an already transmitted DeepSeek prompt prefix.
        const route=(agent as ManagedAgent).model?.current()
        const preserve=official.has(sid)||!route||route.provider==='fuel-router'||/deepseek/i.test(route.provider+' '+route.model)
        if(!preserve&&!state.verbatim&&messages.length&&meter){
          const count=foldHistory(agent.session,meter,{...policy,duplicateReads:plan.duplicateReads},foldDiag)
          if(count)controls.note('fold',String(count))
        }
      }
    }catch{fresh.delete(sid);controls.note('fold','unsupported')}
    try { probe.step(agent.session.id,messages) } catch { warn() }
    try { engine.classify(agent.session.id, messages) } catch { warn() }
    return next()
  })
  ctx.on('tools/post-execute', async (exec,result,next) => {
    const decision=await next()
    if(verbatim.has(exec.agent?.session.id??''))return decision
    if(exec.name==='read'||decision.kind!=='accept'||decision.content!==undefined||decision.value!==undefined){
      fresh.get(exec.agent?.session.id??'')?.reset()
    }
    if(exec.name==='read'){
      try { return await engine.postVerified(exec,result,decision) }
      catch { warn(); return decision }
    }
    if(decision.kind==='accept'&&(decision as any).content===undefined&&(decision as any).value===undefined){
      try{
        const sid=exec.agent?.session.id
        if(!sid||!controls.policy.fold)return decision
        const trimmed=fresh.get(sid)?.apply(exec,result,controls.economy.plan.repeat===4,meter)
        if(trimmed){
          foldDiag.postTruncated++
          foldDiag.bytesSaved+=trimmed.bytes
          if(trimmed.tokens!==null)foldDiag.tokensSavedEst+=trimmed.tokens
          controls.reduction(trimmed.kind,trimmed.bytes,trimmed.tokens)
          return {...decision,content:trimmed.content}
        }
      }catch{}
    }
    return decision
  })
  ctx.on('llm/stream', (request, next) => {
    if(request.sessionId&&/deepseek/i.test(request.provider+' '+request.model))official.add(request.sessionId)
    // The gateway checks the actual route (including any failover) and owns its only ledger entry.
    if(request.provider==='fuel-router')return nativeStream(request,next)
    const limit=controls.blocked(request.sessionId,request)
    if(limit){
      controls.note('blocked',limit)
      return (async function*(){throw Error('FUEL budget stop: '+limit)})()
    }
    try {
      const complete = engine.begin({...request,compareRoute:controls.original(request.sessionId,request)})
      return tapStream(next, (usage, reason, status, frames) => {
        try { complete(usage, reason, status, frames) } catch { warn() }
      }, (gap,frames) => {
        try { complete(null, gap==='cancelled'?'aborted':'error', gap, frames) } catch { warn() }
      })
    } catch { warn(); return next() }
  })
  ctx.inject(['webServer', 'connection'], web => registerWeb(web, engine, store, probe,controls,foldDiag))
}
