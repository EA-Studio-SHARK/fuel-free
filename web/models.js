import {sessionComparison} from './controls.js'
import {quotes} from './spend.js'
// Local interop with okyssta/model-fingerprint (MIT), tokenizer + behaviour
// report layers. See docs/model-fingerprint-MIT.txt. No upstream network client.
// API & Client Switcher architecture aligned with MIT-licensed ecosystems
// (farion1231/cc-switch, musistudio/claude-code-router, Ollama, New API).
// See docs/open-source-compliance.zh.md.
const count=x=>Number.isSafeInteger(x)&&x>=0
export function fingerprint(report){
  const meta=report?.meta,layer=report?.tokenizer
  if(!/^model-fingerprint\/[\w.+-]{1,40}$/.test(meta?.tool)||!count(layer?.baseline_a)||!layer.probes)
    throw Error('report')
  const probes=new Map()
  for(const [id,p] of Object.entries(layer.probes).slice(0,256)){
    if(id==='__baseline_a'||(p?.status!=null&&![200,201].includes(p.status))||!count(p?.raw)||!count(p.text_len)||p.raw-layer.baseline_a!==p.norm)continue
    probes.set(id,{value:p.norm,length:p.text_len})
  }
  const repeats=layer.repeat_3x
  const stable=Array.isArray(repeats)&&repeats.length===3&&repeats.every(v=>count(v)&&v===repeats[0])
  const cells=new Map()
  for(const [id,c] of Object.entries(report.behaviour?.cells??{}).slice(0,128)){
    if(!c?.informative||!count(c.n)||c.n<3||!c.dist)continue
    const entries=Object.entries(c.dist)
    if(!entries.every(([,n])=>count(n))||entries.reduce((s,[,n])=>s+n,0)!==c.n)continue
    cells.set(id,new Map(entries.map(([word,n])=>[word,n/c.n])))
  }
  return {probes,stable,cells,baseline:layer.baseline_a,model:String(meta.model??'').slice(0,90),
    protocol:JSON.stringify([meta.tool,meta.api,meta.reasoning_effort,report.behaviour?.output_budget])}
}
export function compare(a,b){
  if(!a||!b||a.protocol!==b.protocol)return null
  let common=0,different=0,variation=0,cells=0
  for(const [k,p] of a.probes){
    const q=b.probes.get(k)
    if(q&&q.length===p.length){common++;if(q.value!==p.value)different++}
  }
  for(const [id,left] of a.cells){
    const right=b.cells.get(id)
    if(!right)continue
    cells++
    for(const k of new Set([...left.keys(),...right.keys()]))variation+=Math.abs((left.get(k)??0)-(right.get(k)??0))/2
  }
  return {common,different,baselineDelta:b.baseline-a.baseline,usable:a.stable&&b.stable&&common>=4,cells,variation:cells?variation/cells:null}
}
function liveSample(data){
  const counts=data.rows.map(r=>r.usage?.prompt)
  if(data.error||counts.length!==6||!counts.every(count))throw Error('incomplete')
  return {model:data.model,protocol:'fuel/v1',baseline:counts[0],stable:counts[0]===counts[5],cells:new Map(),
    probes:new Map(counts.slice(1,5).map((n,i)=>[i,{value:n-counts[0],length:1}]))}
}

// Compliant China domestic official APIs + generic custom / local open-source gateways only (mainland isolated).
const RELAY_PRESETS=[
  {cat:'cn',label:'DeepSeek 官方',name:'DeepSeek',url:'https://api.deepseek.com/v1',model:'deepseek-chat',protocol:'openai',local:false},
  {cat:'cn',label:'智谱 GLM',name:'Zhipu-GLM',url:'https://open.bigmodel.cn/api/paas/v4',model:'glm-4.5',protocol:'openai',local:false},
  {cat:'cn',label:'通义千问 / 百炼',name:'DashScope',url:'https://dashscope.aliyuncs.com/compatible-mode/v1',model:'qwen3-coder-plus',protocol:'openai',local:false},
  {cat:'cn',label:'火山方舟',name:'VolcEngine',url:'https://ark.cn-beijing.volces.com/api/v3',model:'doubao-seed-1-6',protocol:'openai',local:false},
  {cat:'cn',label:'Kimi / Moonshot',name:'Kimi',url:'https://api.moonshot.cn/v1',model:'kimi-k2',protocol:'openai',local:false},
  {cat:'cn',label:'MiniMax 国内',name:'MiniMax',url:'https://api.minimaxi.com/v1',model:'MiniMax-M1',protocol:'openai',local:false},
  {cat:'cn',label:'硅基流动',name:'SiliconFlow',url:'https://api.siliconflow.cn/v1',model:'deepseek-ai/DeepSeek-V3',protocol:'openai',local:false},
  {cat:'local',label:'自定义合规接口',name:'',url:'',model:'',protocol:'openai',local:false},
  {cat:'local',label:'Ollama 本地',name:'Ollama',url:'http://127.0.0.1:11434/v1',model:'qwen2.5-coder',protocol:'openai',local:true,key:'ollama'},
  {cat:'local',label:'LM Studio',name:'LMStudio',url:'http://127.0.0.1:1234/v1',model:'local-model',protocol:'openai',local:true,key:'lm-studio'},
  {cat:'local',label:'New API / One API',name:'NewAPI',url:'http://127.0.0.1:3000/v1',model:'deepseek-chat',protocol:'openai',local:true},
]
const CLIENTS=[
  {id:'harness',label:'DeepSeek Harness'},
  {id:'claude',label:'Claude Code'},
  {id:'codex',label:'Codex CLI'},
  {id:'gemini',label:'Gemini CLI'},
]
const number=n=>Number.isFinite(n)?n.toLocaleString():'—'
const money=n=>{
  if(!Number.isFinite(n))return '—'
  const cny=typeof localStorage!=='undefined'&&localStorage.getItem('fuel-currency')==='cny'
  const fx=cny?(Number(localStorage.getItem('fuel-fx-rate'))||7.2):1
  const val=n*fx,sym=cny?'¥':'$'
  const abs=Math.abs(val)
  const sign=val<0?'-':''
  return abs>0&&abs<1e-6?`${sign}<${sym}0.000001`:sign+sym+abs.toFixed(abs&&abs<0.01?6:abs&&abs<0.1?4:2)
}
function previewEndpoint(rawUrl,protocol){
  const u=String(rawUrl||'').trim().replace(/\/+$/,'')
  if(!u)return ''
  const base=/\/(chat\/completions|messages|models)$/.test(u)?u.replace(/\/(chat\/completions|messages|models)$/,'')
    :(/^https?:\/\/[^/]+$/.test(u)?u+'/v1':u)
  return base+(protocol==='anthropic'?'/messages':'/chat/completions')
}
function curlSnippet(relay,modelId){
  if(relay.protocol==='anthropic'){
    return `curl ${relay.baseUrl}/messages \\\n  -H "x-api-key: <YOUR_API_KEY>" \\\n  -H "anthropic-version: 2023-06-01" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${modelId}","max_tokens":32,"messages":[{"role":"user","content":"Reply OK"}]}'`
  }
  return `curl ${relay.baseUrl}/chat/completions \\\n  -H "Authorization: Bearer <YOUR_API_KEY>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"${modelId}","max_tokens":32,"messages":[{"role":"user","content":"Reply OK"}]}'`
}

export function modelPanel(t,el,add,_panel,request,goOrSettings,download){
  const go=typeof goOrSettings==='function'
    ?(target=>{try{goOrSettings(target)}catch{}})
    :(()=>{})
  const downloadFile=typeof download==='function'?download:((name,content,type='application/json')=>{
    const a=el('a');a.download=name
    a.href=URL.createObjectURL(new Blob([content],{type}))
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
  })

  const box=el('div',null,'fuel-models api-hub')
  const status=el('p',t('Loading API Routing & Engine…','正在读取 API 路由与省 Token 引擎…'),'fm-status')
  status.setAttribute('role','status')
  const body=el('div',null,'api-hub-body')
  box.append(status,body)

  const metric=(title,value,detail,unset=false)=>{
    const valNode=el('strong',value,unset?'is-unset':'')
    return add(el('div',null,'metric'),el('span',title),valNode,el('small',detail??''))
  }
  const segBtn=(label,active,fn,disabled=false)=>{
    const b=el('button',label);b.type='button';b.disabled=disabled
    b.setAttribute('aria-pressed',String(active));b.onclick=fn;return b
  }
  const btn=(label,fn,cls='btn-secondary')=>{const b=el('button',label,cls);b.type='button';b.onclick=fn;return b}
  const link=(label,fn,cls='text-button')=>{const b=el('button',label,cls);b.type='button';b.onclick=fn;return b}
  const field=(name,input)=>add(el('label'),el('span',name),input)
  const opt=(v,label)=>{const o=el('option',label);o.value=v;return o}
  const makeTable=(headers,rows,cls='')=>{
    const tbl=add(el('table',null,cls),
      add(el('thead'),add(el('tr'),...headers.map(h=>el('th',h)))),
      add(el('tbody'),...rows.map(r=>add(el('tr'),...r.map(v=>v instanceof Node?add(el('td'),v):el('td',v??'—'))))))
    const wrap=add(el('div',null,'table-scroll'),tbl)
    wrap.tabIndex=0
    return wrap
  }
  const islandOpen=new Map()
  const makeIsland=(id,title,build)=>{
    const d=el('details',null,'island')
    d.dataset.island=id
    d.open=islandOpen.get(id)??false
    const chev=el('span',null,'island-chevron');chev.setAttribute('aria-hidden','true')
    const sum=add(el('summary'),el('span',title,'island-title'),chev)
    const inner=el('div',null,'island-content')
    const fill=()=>{if(!inner.childNodes.length)inner.append(...build())}
    if(d.open)fill()
    sum.addEventListener('click',e=>{
      e.preventDefault()
      if(!d.open)fill()
      d.open=!d.open
      islandOpen.set(id,d.open)
    })
    return add(d,sum,inner)
  }

  const originalRequest=request
  request=async(...args)=>{
    try{return await originalRequest(...args)}
    catch{return {ok:false,status:0,body:null}}
  }
  let data=null,spend=null,busy=false
  let drawerOpen=false,editingId='',presetCat='cn'
  let expandedRelayId='',modelSearch=''
  let showTuning=false,showGwToken=false,snippetClient='',simResult=null
  let testOut='',sampleResult=null,offlineReports=[null,null]
  let draft={name:'',url:'',key:'',model:'',protocol:'openai',local:false,fetch:true,autoEnable:true}

  const setStatus=(msg,err=false)=>{
    status.textContent=msg
    status.className='fm-status'+(err?' err':'')
  }
  const presetName=plan=>!plan||plan.repeat===0&&plan.steps===0&&!plan.duplicateReads?'off'
    :plan.repeat===4&&plan.steps===80?'light'
    :plan.repeat===3&&plan.steps===50?'balanced'
    :plan.repeat===2&&plan.steps===30?'strict':'custom'

  async function runModelOp(payload,okMsg){
    if (['apply_client','restore_client'].includes(payload?.op) && !confirm(t(
      'This changes local client configuration and creates or restores backups. Claude Code settings, Codex config.toml AND auth.json, or Gemini .env may store plaintext keys or gateway tokens. These copies are outside FUEL database DPAPI protection. Review the client path before continuing. Restore may replace both Codex files. Continue?',
      '此操作将改写本机客户端配置并创建或恢复备份。Claude Code设置、Codex的config.toml和auth.json、Gemini的.env可能含明文密钥或网关令牌，不受FUEL数据库DPAPI保护。请先核对目标客户端路径；恢复Codex可能同时替换两份文件。是否继续？'
    ))) return {ok:false,cancelled:true}
    if(busy)return null
    if(payload?.op==='test_model'){if(!confirm(t('Send one test chat to this endpoint? Usage may be billed.','向所选端点发送一次测试对话，可能产生费用。继续吗？')))return null;payload={...payload,confirmCalls:1}}
    busy=true;setStatus(t('Processing…','处理中…'))
    try{
      const r=await request('dsh-fuel/models',payload?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}:{})
      if(!r.ok||!r.body){
        const errs={
          invalid_url:t('Invalid URL (HTTPS required for remote APIs).','接口地址无效（远程接口需使用 HTTPS）。'),
          private_host_blocked:t('Private/local address requires checking "Allow local gateway".','本机/内网地址请先勾选「允许连接本机开源网关」。'),
          invalid_name:t('Enter a valid interface name.','请输入有效的接口名称。'),
          invalid_key:t('Enter an API Key.','请填写 API Key。'),
          relay_not_found:t('API interface not found.','未找到对应的 API 接口。'),
          invalid_model:t('Invalid model ID.','模型名称无效。'),
        }
        setStatus(errs[r.body?.error]??(r.body?.error||t('Request failed.','操作失败，请检查配置。')),true)
        return null
      }
      data=r.body
      if(payload?.op==='save_relay'||payload?.op==='delete_relay'||payload?.op==='import_relays'){
        const sr=await request('dsh-fuel/spend')
        if(sr.ok&&sr.body?.stats&&sr.body?.plan&&sr.body?.policy)spend=sr.body
        else { setStatus(t('API change recorded, but engine data could not be refreshed. Retry to read the current state.','API 变更已记录，但未能读取新的引擎数据。请重试以核对当前状态。'),true);body.replaceChildren(status,btn(t('Retry','重试'),()=>loadAll()));return r.body }
      }
      if(okMsg)setStatus(typeof okMsg==='function'?okMsg(r.body):okMsg)
      else setStatus('')
      render()
      return r.body
    }finally{busy=false}
  }

  async function runSpendOp(payload,okMsg){
    if(busy)return null
    busy=true;setStatus(t('Updating engine…','正在更新引擎设置…'))
    try{
      const r=await request('dsh-fuel/spend',payload?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}:{})
      if(!r.ok||!r.body?.stats||!r.body?.plan||!r.body?.policy){
        const msg=r.status===409?t('Settings changed elsewhere. Refreshing…','配置已在别处更新，请刷新后重试。')
          :t('Could not save engine settings. Check inputs.','无法保存引擎设置，请核对数值或模型名。')
        setStatus(msg,true)
        return null
      }
      spend=r.body
      setStatus(okMsg||t('Engine updated.','引擎配置已更新。'))
      render()
      return r.body
    }finally{busy=false}
  }

  async function loadAll(){
    const [mr,sr]=await Promise.all([request('dsh-fuel/models'),request('dsh-fuel/spend')])
    if(!mr.ok||!Array.isArray(mr.body?.relays)||!sr.ok||!sr.body?.stats||!sr.body?.plan||!sr.body?.policy){
      setStatus(mr.status===403||sr.status===403?t('Local access denied. Check the Harness connection.','本机接口拒绝访问，请检查 Harness 连接。'):t('Unavailable. Check Harness connection.','暂不可用，请检查本机连接。'),true)
      const retry=btn(t('Retry','重试'),()=>{void loadAll()})
      body.replaceChildren(status,retry)
      return
    }
    data=mr.body
    spend=sr.ok&&sr.body?sr.body:null
    setStatus('')
    render()
  }

  function openAddDrawer(relay=null){
    drawerOpen=true
    if(relay){
      editingId=relay.id
      draft={name:relay.name,url:relay.baseUrl,key:'',model:relay.defaultModel||'',protocol:relay.protocol||'openai',local:Boolean(relay.allowLocal),fetch:false,autoEnable:false}
      presetCat=relay.allowLocal?'local':'cn'
    }else{
      editingId=''
      const p=RELAY_PRESETS[0]
      draft={name:p.name,url:p.url,key:'',model:p.model,protocol:p.protocol,local:p.local,fetch:true,autoEnable:(data?.relays?.length??0)===0}
      presetCat='cn'
    }
    render()
  }

  function render(){
    if(!data)return
    const relays=data.relays??[]
    const gw=data.gateway??{running:false,port:18430,baseUrl:'http://127.0.0.1:18430/v1',stats:{requests:0,routedAuto:0,failovers:0}}
    const analysis=data.analysis??{recommendations:[],totalModels:0}
    const profile=data.routingProfile??'balanced'
    const hasApi=relays.length>0
    const sp=spend
    const m=sp.monthly??{}
    const fd=sp.foldDiag??{}
    const curGear=presetName(sp.plan)
    const totalEnabledModels=relays.reduce((sum,r)=>sum+(r.enabledModels?.length||r.models?.length||0),0)

    // Aggregate transparent reduction & comparison metrics (never fake or inflate)
    const redRows=m.reductions??[]
    const summed=(items,key)=>items.length&&items.every(x=>Number.isFinite(x[key]))?items.reduce((sum,x)=>sum+x[key],0):null
    const monthlyReduction=redRows.length>0
    const redCount=monthlyReduction?summed(redRows,'n'):(Number.isFinite(fd.postTruncated)&&Number.isFinite(fd.folded)?fd.postTruncated+fd.folded:null)
    const redBytes=monthlyReduction?summed(redRows,'bytes'):fd.bytesSaved
    const redTok=monthlyReduction?summed(redRows,'estimatedTokens'):fd.tokensSavedEst
    const compRows=m.comparisons??[]
    const compCalls=compRows.reduce((s,c)=>s+(c.calls||0),0)
    const compDiffUsd=compRows.length && compRows.every(c=>Number.isFinite(c.difference))?compRows.reduce((s,c)=>s+c.difference,0):null
    const observed=sp.evolution?.dims?.shield?.cacheHitPct
    const cacheHitPct=sp.stats.calls>0 && sp.stats.cacheReportedCalls===sp.stats.calls && Number.isFinite(observed)?observed:null
    const allUnpriced=sp.stats.calls>0&&sp.stats.unpriced>=sp.stats.calls

    const nodes=[]
    nodes.push(status)

    // ═══════════════════════════════════════════════════════════════════
    // 1. TOP 4-METRIC KPI STRIP (Exact Overview .grid > .metric grammar)
    // ═══════════════════════════════════════════════════════════════════
    const profileNames={eco:t('Eco','极致省钱'),balanced:t('Balanced','均衡推荐'),quality:t('Quality','质量优先')}
    const gearNames={off:t('Off','已关闭'),light:t('Light','保守运行'),balanced:t('Balanced','均衡运行'),strict:t('Strict','强力运行'),custom:t('Custom','自定义运行')}
    const kpi1Val=hasApi?`${relays.length} ${t('APIs','条线路')}`:t('Not connected','未接入')
    const kpi1Sub=hasApi
      ?(gw.running?`${t('Gateway live','网关运行中')} · ${totalEnabledModels} ${t('models','个可用模型')}`:`${t('Gateway paused','网关未启动')} · ${totalEnabledModels} ${t('models','个可用模型')}`)
      :t('Configured providers & local APIs','可选服务商或本机网关')
    const kpi2Val=gw.stats?.routedAuto>0?`${number(gw.stats.routedAuto)} ${t('routed','次分流')}`:(profileNames[profile]??profile)
    const kpi2Sub=`${t('Strategy','当前策略')}：${profileNames[profile]??profile} · fuel/auto`
    const kpi3Val=redBytes>0?`-${(redBytes/1024).toFixed(1)} KB`:(gearNames[curGear]??t('Off','已关闭'))
    const kpi3Sub=redBytes>0
        ?`${redTok>0?`~${number(redTok)} Token · `:''}${number(redCount)} ${t('actions · estimated reduction','次降噪 · 估算压减')} · ${monthlyReduction?t('month','本月'):t('this run','本次运行')}`
        :!m.reductions&&!sp.foldDiag?t('Reduction data unavailable','未取得压减统计'):t('Waiting for tool output','等待工具输出触发精简')
    const kpi4Val=compCalls>0
      ?(compDiffUsd==null?'—':compDiffUsd>=0?`${t('Lower estimate: ','低 ')}${money(compDiffUsd)}`:`${t('Higher estimate: ','多 ')}${money(Math.abs(compDiffUsd))}`)
      :(sp.stats.calls===0?'—':allUnpriced?t('Incomplete estimate','估价不完整'):money(sp.stats.usd))
    const knownNote=sp.stats.unpriced>0?t(' · not fully priced: ',' · 未完整估价：')+number(sp.stats.unpriced)+(Number.isFinite(sp.stats.knownUsd)?t(' · known subtotal: ',' · 已知小计：')+money(sp.stats.knownUsd):''):''
    const kpi4Sub=compCalls>0
      ?`${t('Same-usage diff across ','同用量对照价差 · ')}${number(compCalls)} ${t('routed calls','次路由调用')}`
      :`${cacheHitPct!=null?`${t('Cache hit ','缓存命中 ')}${cacheHitPct}% · `:''}${number(sp.stats.calls)} ${t('calls in window','次调用')}${knownNote}`

    nodes.push(add(el('div',null,'grid'),
      metric(t('API Interfaces','API 接入状态'),kpi1Val,kpi1Sub,!hasApi),
      metric(t('Auto Model Routing','自动分配模型'),kpi2Val,kpi2Sub),
      metric(t('Token-Saving Engine','省 Token 引擎压减'),kpi3Val,kpi3Sub,false),
      metric(compCalls>0?t('Routed Cost Delta','路由同用量价差'):t('Period Estimate','周期估算费用'),kpi4Val,kpi4Sub,compCalls===0&&allUnpriced)))

    // ═══════════════════════════════════════════════════════════════════
    // 2. EMPTY-STATE VALUE PROPOSITION (Calm Overview .first-run + .attribution)
    // ═══════════════════════════════════════════════════════════════════
    if(!hasApi){
      const why=add(el('section',null,'first-run api-welcome'),
        el('h2',t('Connect an API for Auto Model Routing','接入 API，使用自动分配模型')),
        el('p',t('Local trimming works without an API. For routing, Windows keys are protected for the current OS user; older backups may still contain plaintext keys. Other operating systems currently store keys in local SQLite. Requests send credentials and payloads to your selected endpoint.','官方模型无需接入 API 也能本地节流。Windows自选路由密钥使用当前系统用户保护，旧备份可能含明文；其他系统仍保存在本地SQLite；调用时会把鉴权信息和请求内容发给你配置的端点。')),
        add(el('div',null,'attribution api-why-grid'),
          add(el('div',null,'api-why-col'),
            el('span','01 · AUTO MODEL ROUTING','api-eyebrow'),
            el('strong',t('Choose models by task','按任务设置路由')),
            el('p',t('Select which route handles short replies or longer coding tasks, then review usage and actual rates.','为短回复和复杂编程选择不同线路，之后对照用量与实际单价。'))),
          add(el('div',null,'api-why-col'),
            el('span','02 · BUILT-IN TOKEN ENGINE','api-eyebrow'),
            el('strong',t('Inspect tool-output reductions','查看工具输出压减记录')),
            el('p',t('Compacts verbose tool outputs and records reductions. Review retained errors and task quality; local trimming does not require an external API.','在结果进入上下文前精简冗长工具输出并记录压减。结合保留的错误信息和任务质量判断效果，本地节流无需外接 API。')))),
        add(el('div',null,'inline'),
          btn(t('+ Connect First API','+ 接入第一个合规 API'),()=>openAddDrawer(null),'btn-primary'),
          link(t('Scan local Ollama / LM Studio','扫描本机 Ollama / LM Studio'),async()=>{
            const r=await runModelOp({op:'scan_local_gateways'})
            if(!r)return
            const found=r.found??[]
            if(!found.length){setStatus(t('No local gateway detected on 11434 / 1234 / 3000.','未在本机 11434 / 1234 / 3000 端口发现运行中的开源网关。'));return}
            const first=found[0]
            drawerOpen=true;editingId='';presetCat='local'
            draft={name:first.name,url:first.baseUrl,key:first.id==='ollama'?'ollama':'lm-studio',model:first.models?.[0]||'',protocol:'openai',local:true,fetch:true,autoEnable:true}
            setStatus(t(`Found ${first.name} (${first.models?.length??0} models). Filled in form below.`,`已发现本机 ${first.name}（${first.models?.length??0} 个模型），已自动填入下方表单。`))
            render()
          })))
      nodes.push(why)
    }

    // ═══════════════════════════════════════════════════════════════════
    // 3. PANEL 1 — CONNECTED API INTERFACES (Domestic Compliant + Local)
    // ═══════════════════════════════════════════════════════════════════
    const gwDot=el('span',gw.running?`${t('Local Gateway Live','本地网关运行中')} · :${gw.port}`:t('Local Gateway Off','本地网关未启动'),'dot-status'+(gw.running?'':' muted'))
    const relayHead=add(el('div',null,'section-head'),
      add(el('div',null,'heading'),el('h2',t('Connected API Interfaces','已接入的 API 接口')),el('span',`${relays.length} ${t('configured','条')}`,'count')),
      add(el('div',null,'inline api-head-acts'),
        gwDot,
        hasApi?link(gw.running?t('Pause gateway','停用网关'):t('Start gateway','启动网关'),()=>runModelOp({op:'gateway_config',enabled:!gw.running},gw.running?t('Local gateway stopped.','本地路由网关已停用。'):t('Local gateway started and synced to Harness.','本地路由网关已启动并同步至 Harness。'))):el('span'),
        btn(drawerOpen&&!editingId?t('Close form','收起表单'):t('+ Add API','+ 添加 API 接口'),()=>{
          if(drawerOpen&&!editingId){drawerOpen=false;render()}
          else openAddDrawer(null)
        },'btn-primary')))

    const relayPanel=add(el('section',null,'panel'),relayHead)

    // Inline Add / Edit Drawer (clean Overview .form-fields style, domestic compliant presets ONLY)
    if(drawerOpen){
      const catSeg=add(el('div',null,'segments small'),
        segBtn(t('Domestic Official','国内合规官方'),presetCat==='cn',()=>{presetCat='cn';render()}),
        segBtn(t('Custom & Local OSS','自定义与本地开源'),presetCat==='local',()=>{presetCat='local';render()}))
      const presetRow=add(el('div',null,'session-filters api-preset-row'),
        ...RELAY_PRESETS.filter(p=>p.cat===presetCat).map(p=>{
          const active=draft.url&&draft.url===p.url&&draft.protocol===p.protocol
          const chip=el('button',p.label,'chip'+(active?' active':''))
          chip.type='button'
          chip.onclick=()=>{
            draft={...draft,name:p.name,url:p.url,model:p.model,protocol:p.protocol,local:p.local,key:p.key??draft.key}
            render()
          }
          return chip
        }))

      const nameIn=el('input');nameIn.value=draft.name;nameIn.placeholder=t('e.g. DeepSeek','如：DeepSeek')
      nameIn.oninput=()=>{draft.name=nameIn.value}
      const urlIn=el('input');urlIn.value=draft.url;urlIn.placeholder='https://api.deepseek.com/v1'
      const protoSel=el('select')
      protoSel.append(opt('openai',t('OpenAI Compatible (/chat/completions)','OpenAI 兼容协议 (/chat/completions)')),opt('anthropic',t('Anthropic Compatible (/messages)','Anthropic 兼容协议 (/messages)')))
      protoSel.value=draft.protocol
      const epPrev=el('small',previewEndpoint(draft.url,draft.protocol),'api-ep-prev')
      const syncEp=()=>{draft.url=urlIn.value;draft.protocol=protoSel.value;epPrev.textContent=previewEndpoint(draft.url,draft.protocol)}
      urlIn.oninput=syncEp;protoSel.onchange=syncEp

      const keyIn=el('input');keyIn.type='password';keyIn.value=draft.key
      keyIn.placeholder=editingId?t('Leave blank to keep existing key','留空表示保留原 API Key'):'sk-...'
      keyIn.oninput=()=>{draft.key=keyIn.value}
      const modIn=el('input');modIn.value=draft.model;modIn.placeholder=t('Optional, auto-fetched from /models','选填，保存时可自动拉取')
      modIn.oninput=()=>{draft.model=modIn.value}

      const fetchChk=el('input');fetchChk.type='checkbox';fetchChk.checked=draft.fetch
      fetchChk.onchange=()=>{draft.fetch=fetchChk.checked}
      const localChk=el('input');localChk.type='checkbox';localChk.checked=draft.local
      localChk.onchange=()=>{draft.local=localChk.checked}
      const autoEngChk=el('input');autoEngChk.type='checkbox';autoEngChk.checked=draft.autoEnable
      autoEngChk.onchange=()=>{draft.autoEnable=autoEngChk.checked}
      const probeHint=el('small','','save-status')

      const saveBtn=btn(editingId?t('Save Changes','保存修改'):t('Save & Connect','保存并接入'),async()=>{
        const res=await runModelOp({
          op:'save_relay',id:editingId||undefined,name:draft.name.trim(),baseUrl:draft.url.trim(),
          apiKey:draft.key.trim()||undefined,defaultModel:draft.model.trim()||undefined,
          protocol:draft.protocol,allowLocal:draft.local,fetchModels:draft.fetch,
          enableGateway:draft.autoEnable||!hasApi,autoEnableEngine:draft.autoEnable,
        },r=>{
          const extra=r.fetchError?`（${t('Model list note','模型拉取提示')}：${r.fetchError}）`:''
          return t('API connected. Auto routing & Token-saving engine are ready.','API 接口已接入，自动分配模型与省 Token 引擎已就绪。')+extra
        })
        if(res){drawerOpen=false;editingId='';draft.key='';if(!body.contains(status)||!status.classList.contains('err'))render()}
      },'btn-primary')

      const probeBtn=btn(t('Test Connection','先测连通性'),async()=>{
        probeHint.textContent=t('Probing…','正在探测接口连通性与可用模型…')
        probeHint.className='save-status'
        const r=await request('dsh-fuel/models',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
          op:'probe_relay',id:editingId||undefined,baseUrl:draft.url.trim(),apiKey:draft.key.trim(),protocol:draft.protocol,allowLocal:draft.local,
        })})
        if(r.ok&&r.body?.ok){
          const ms=r.body.latencyMs!=null?` · ${r.body.latencyMs} ms`:''
          probeHint.textContent=t(`Connected${ms} · ${r.body.models?.length??0} models found`,`连接成功${ms} · 检测到 ${r.body.models?.length??0} 个模型`)
        }else{
          probeHint.textContent=t('Connection failed: ','探测失败：')+(r.body?.error||r.status)
          probeHint.className='save-status error'
        }
      })

      relayPanel.append(add(el('div',null,'api-drawer form-fields'),
        add(el('div',null,'section-head api-drawer-head'),
          el('strong',editingId?t('Edit API Interface','编辑 API 接口'):t('Add Compliant API Interface','添加合规 API 接口')),
          catSeg),
        presetRow,
        add(el('div',null,'api-form-grid'),
          field(t('Interface Name','接口名称'),nameIn),
          field(t('Protocol','协议格式'),protoSel),
          field(t('API Base URL','接入地址 (Base URL)'),urlIn),
          field('API Key',keyIn),
          field(t('Default Model (optional)','默认模型（选填）'),modIn)),
        epPrev,
        el('p',t('Keys are stored in local SQLite without field encryption. Saving with model discovery or testing sends authentication to this endpoint. Chat and sampling also send request content.','密钥存于本地 SQLite，未做字段级加密。拉取模型或检测连接会向此端点发送鉴权；对话或采样还会发送请求内容。'),'api-soft-note'),
        add(el('div',null,'inline api-checks'),
          add(el('label',null,'fm-check'),fetchChk,el('span',t('Fetch model list automatically','保存时自动拉取模型列表'))),
          add(el('label',null,'fm-check'),autoEngChk,el('span',t('Enable local gateway & Balanced Token-saving engine','同步启用本地路由网关与「均衡」省 Token 引擎'))),
          add(el('label',null,'fm-check'),localChk,el('span',t('Allow localhost / LAN open-source gateway','允许连接本机 / 内网开源网关')))),
        add(el('div',null,'inline'),saveBtn,probeBtn,link(t('Cancel','取消'),()=>{drawerOpen=false;editingId='';render()}),probeHint)))
    }

    if(hasApi){
      const rows=relays.map(r=>{
        const enabledCount=r.enabledModels?.length||r.models?.length||0
        const totalCount=r.models?.length||enabledCount
        const titleCell=add(el('div',null,'stacked-cell'),
          add(el('div',null,'inline api-name-line'),
            el('strong',r.name),
            ...(r.active?[el('span',t('Primary','主力'),'badge none')]:[]),
            el('span',r.protocol==='anthropic'?'Anthropic':'OpenAI','api-proto-tag')),
          el('small',r.keyMask||t('Key saved locally','密钥已存本机')))
        const urlCell=add(el('div',null,'stacked-cell'),
          el('span',r.baseUrl,'api-mono'),
          el('small',r.defaultModel?`${t('Default','默认')}: ${r.defaultModel}`:t('No default model','未指定默认模型')))
        const modCell=add(el('div',null,'stacked-cell'),
          el('strong',`${enabledCount} / ${totalCount}`),
          el('small',t('enabled models','个已启用')))
        const healthCell=r.lastPingOk===true
          ?el('span',`${r.lastLatencyMs??'—'} ms · ${t('Healthy','正常')}`,'dot-status')
          :r.lastPingOk===false
            ?el('span',r.lastError?String(r.lastError).slice(0,36):t('Unreachable','连接失败'),'dot-status denied')
            :el('span',t('Untested','未测速'),'dot-status muted')
        const poolChk=el('input');poolChk.type='checkbox';poolChk.checked=r.inPool!==false
        poolChk.setAttribute('aria-label',t('Include in auto routing','参与自动分配'))
        poolChk.onchange=()=>runModelOp({op:'set_relay_pool',id:r.id,inPool:poolChk.checked},t('Routing pool updated.','路由池已更新。'))
        const acts=add(el('div',null,'inline api-row-acts'),
          link(expandedRelayId===r.id?t('Close models','收起模型'):t('Models','管理模型'),()=>{expandedRelayId=expandedRelayId===r.id?'':r.id;modelSearch='';render()}),
          link(t('Ping','测速'),()=>runModelOp({op:'ping_relay',id:r.id},res=>res.ok?`${r.name} · ${res.latencyMs} ms · ${res.fetchedCount} ${t('models','个模型')}`:`${r.name}: ${res.error||t('Failed','失败')}`)),
          ...(!r.active?[link(t('Set primary','设为主力'),()=>runModelOp({op:'set_active_relay',id:r.id},t('Primary interface updated.','已切换为主力接口。')))]:[]),
          link(t('Edit','编辑'),()=>openAddDrawer(r)),
          link(t('Remove','删除'),()=>{if(confirm(t(`Delete "${r.name}"?`,`确认移除接口「${r.name}」？`)))void runModelOp({op:'delete_relay',id:r.id},t('Interface removed.','接口已移除。'))},'text-button api-danger'))
        return [titleCell,urlCell,modCell,healthCell,poolChk,acts]
      })
      relayPanel.append(makeTable([t('Interface','接口与状态'),t('Endpoint','接入地址'),t('Models','可用模型'),t('Latency','连通性'),t('Pool','参与路由'),t('Actions','操作')],rows,'api-table'))

      // Inline Model Manager for expanded relay (flat hairline section, zero card clutter)
      const expanded=relays.find(r=>r.id===expandedRelayId)
      if(expanded){
        const allM=expanded.models??[]
        const enSet=new Set(expanded.enabledModels?.length?expanded.enabledModels:allM)
        const filtered=modelSearch.trim()?allM.filter(m=>m.toLowerCase().includes(modelSearch.trim().toLowerCase())):allM
        const searchIn=el('input');searchIn.value=modelSearch;searchIn.placeholder=t('Filter models…','搜索模型名称…')
        searchIn.oninput=()=>{modelSearch=searchIn.value;render()}
        const customIn=el('input');customIn.placeholder=t('Add custom model ID…','手动补充模型 ID（如 deepseek-reasoner）')
        const addModBtn=btn(t('+ Add','+ 添加'),async()=>{
          const id=customIn.value.trim();if(!id)return
          await runModelOp({op:'add_relay_model',id:expanded.id,model:id,makeDefault:false},t(`Added model ${id}.`,`已添加模型 ${id}。`))
        })
        const mmHead=add(el('div',null,'section-head api-mm-head'),
          add(el('div',null,'heading'),el('strong',`${expanded.name} · ${t('Model Manager','模型管理')}`),el('span',`${enSet.size} / ${allM.length}`,'count')),
          add(el('div',null,'inline'),
            link(t('Refresh from /models','重新拉取模型列表'),()=>runModelOp({op:'fetch_models',id:expanded.id},r=>`${t('Fetched','已拉取')} ${r.fetchedCount} ${t('models','个模型')}`)),
            link(t('Select all','全选'),()=>runModelOp({op:'set_relay_models',id:expanded.id,enabledModels:allM,defaultModel:expanded.defaultModel},t('All models enabled.','已启用全部模型。'))),
            link(t('Close','收起'),()=>{expandedRelayId='';render()})))
        const mmRows=filtered.slice(0,80).map(mid=>{
          const on=enSet.has(mid)
          const chk=el('input');chk.type='checkbox';chk.checked=on
          chk.onchange=()=>{
            const next=new Set(enSet)
            if(chk.checked)next.add(mid);else next.delete(mid)
            if(!next.size){chk.checked=true;return}
            void runModelOp({op:'set_relay_models',id:expanded.id,enabledModels:[...next],defaultModel:next.has(expanded.defaultModel)?expanded.defaultModel:[...next][0]})
          }
          const isDef=expanded.defaultModel===mid
          const check=expanded.modelChecks?.[mid]
          const stNode=check
            ?el('span',check.ok?`OK · ${check.latencyMs??'—'} ms`:String(check.error||t('Failed','失败')).slice(0,48),check.ok?'save-status':'save-status error')
            :el('span',isDef?t('Default','当前默认'):'—','count')
          const rowActs=add(el('div',null,'inline api-row-acts'),
            ...(!isDef?[link(t('Set default','设为默认'),()=>runModelOp({op:'set_relay_models',id:expanded.id,enabledModels:[...new Set([...enSet,mid])],defaultModel:mid},t(`Default set to ${mid}.`,`默认模型已设为 ${mid}。`)))]:[]),
            link(t('Test chat (1 call)','测试对话'),()=>runModelOp({op:'test_model',id:expanded.id,model:mid},res=>res.ok?`${mid} OK · ${res.check?.latencyMs??'—'} ms`:`${mid}: ${res.check?.error||t('Failed','失败')}`)))
          return [chk,el('span',mid,'api-mono'),stNode,rowActs]
        })
        relayPanel.append(add(el('div',null,'api-mm'),
          mmHead,
          add(el('div',null,'api-mm-tools'),searchIn,add(el('div',null,'inline api-mm-add'),customIn,addModBtn)),
          mmRows.length
            ?makeTable([t('On','启用'),t('Model ID','模型名称'),t('Test Result','实测状态'),t('Actions','操作')],mmRows,'api-table')
            :el('p',t('No matching models. Refresh or add a custom model ID.','没有匹配的模型，可点击右上角拉取或手动补充。'),'empty')))
      }
    }else if(!drawerOpen){
      relayPanel.append(el('p',t('No API interface configured yet. Click "+ Add API" above to get started.','尚未添加 API 接口，点击右上角「+ 添加 API 接口」即可 10 秒完成接入。'),'empty'))
    }
    nodes.push(relayPanel)

    // ═══════════════════════════════════════════════════════════════════
    // 4. PANEL 2 — AUTO MODEL ROUTING (fuel/auto · 6-Tier Table + Simulator)
    // ═══════════════════════════════════════════════════════════════════
    const profSeg=add(el('div',null,'segments'),
      segBtn(t('Eco','极致省钱'),profile==='eco',()=>runModelOp({op:'set_routing_profile',profile:'eco'},t('Routing strategy: Eco.','自动分配策略已切至「极致省钱」。'))),
      segBtn(t('Balanced','均衡推荐'),profile==='balanced',()=>runModelOp({op:'set_routing_profile',profile:'balanced'},t('Routing strategy: Balanced.','自动分配策略已切至「均衡推荐」。'))),
      segBtn(t('Quality','质量优先'),profile==='quality',()=>runModelOp({op:'set_routing_profile',profile:'quality'},t('Routing strategy: Quality.','自动分配策略已切至「质量优先」。'))))
    profSeg.setAttribute('role','group')

    const routePanel=add(el('section',null,'panel'),
      add(el('div',null,'section-head'),
        add(el('div',null,'heading'),
          el('h2',t('Auto Model Routing','自动分配模型')),
          el('span','fuel/auto','count')),
        profSeg))

    // Adaptive failover + comparison baseline bar (connects Codex's new controls.ts & router-gateway.ts directly!)
    const adaptChk=el('input');adaptChk.type='checkbox';adaptChk.checked=Boolean(sp.policy?.adaptive)
    adaptChk.onchange=()=>runSpendOp({op:'plan',adaptive:adaptChk.checked},adaptChk.checked?t('Adaptive failover & Eco rate preference enabled.','已开启故障自动避让与省钱档低价优先。'):t('Adaptive failover disabled.','已关闭故障自动避让。'))
    const cmpIn=el('input');cmpIn.value=sp.policy?.compareRoute||'';cmpIn.placeholder=t('Reference model (e.g. deepseek/deepseek-reasoner)','对照基准模型（如 provider/model，用于算省费价差）')
    cmpIn.className='api-cmp-input'
    const cmpBtn=btn(t('Save baseline','保存对照'),()=>runSpendOp({op:'plan',compareRoute:cmpIn.value.trim()},t('Comparison baseline saved.','同用量对照模型已保存。')))
    routePanel.append(add(el('div',null,'budget-line api-policy-strip'),
      add(el('label',null,'fm-check'),adaptChk,el('span',t('Auto-avoid failing channels (60s cooldown) & pick lowest-rate model in Eco','故障自动避让（连续 2 次限流/报错冷却 60 秒）且省钱档优先选低价模型'))),
      add(el('div',null,'inline api-cmp-wrap'),cmpIn,cmpBtn)))

    const scenarioMeta={
      background:[t('Background / Titles','后台与标题'),t('Session titles & light summaries — lowest cost','会话标题与轻量摘要，优先最低单价')],
      fast:[t('Quick Q&A','快速问答'),t('Simple lookups & short edits — fast and cheap','简单问答与小改，响应快成本低')],
      coding:[t('Daily Coding','日常编程'),t('Multi-file code edits & bug fixes','常规写代码与改 Bug，兼顾质量与成本')],
      reasoning:[t('Deep Reasoning','深度推理'),t('Architecture design & complex debugging','复杂排错与架构设计，自动上强模型')],
      long:[t('Long Context','超长上下文'),t('Large repos & long document analysis','大仓库与超长文本，自动选大窗口模型')],
      vision:[t('Vision / Images','视觉理解'),t('Screenshots & UI inspection','截图与界面分析，自动分配多模态模型')],
    }
    const allChoices=[]
    for(const r of relays){
      const list=r.enabledModels?.length?r.enabledModels:(r.models??[])
      for(const mid of list)allChoices.push({routeId:r.id,label:`${r.name} · ${mid}`,model:mid,val:`${r.id}||${mid}`})
    }
    const recs=analysis.recommendations??[]
    const routeRows=['background','fast','coding','reasoning','long','vision'].map(sc=>{
      const [scName,scDesc]=scenarioMeta[sc]
      const rec=recs.find(x=>x.scenario===sc)
      const sel=el('select');sel.className='api-route-sel'
      const recRelayName=rec?.recommended
        ?(relays.find(r=>r.id===rec.recommended.routeId)?.name||rec.recommended.provider||'API')
        :''
      const autoLabel=rec?.recommended
        ?`${t('Auto','自动推荐')} · ${recRelayName} / ${rec.recommended.model}`
        :(hasApi?t('Auto (no matching model yet — pick manually)','自动推荐（暂无匹配模型，可手动指定）'):t('Auto (connect an API first)','自动推荐（请先接入 API）'))
      sel.append(opt('',autoLabel))
      for(const c of allChoices)sel.append(opt(c.val,c.label))
      const isManual=Boolean(rec?.manual||rec?.overridden)
      sel.value=isManual&&rec?.recommended?`${rec.recommended.routeId}||${rec.recommended.model}`:''
      sel.disabled=!hasApi
      sel.onchange=()=>{
        if(!sel.value)void runModelOp({op:'set_scenario',scenario:sc,routeId:'',model:''},t(`Reset ${scName} to auto.`,`已恢复「${scName}」为自动推荐。`))
        else{
          const [routeId,model]=sel.value.split('||')
          void runModelOp({op:'set_scenario',scenario:sc,routeId,model},t(`Pinned ${scName} to ${model}.`,`已将「${scName}」固定分配至 ${model}。`))
        }
      }
      const modeCell=isManual
        ?el('span',t('Pinned','已手动指定'),'badge none')
        :el('span',hasApi?t('Auto','智能分配'):'—','count')
      return [el('strong',scName),el('span',scDesc,'api-muted-cell'),sel,modeCell]
    })
    routePanel.append(makeTable([t('Task Tier','任务类型'),t('When Used','适用场景'),t('Assigned Model','当前分配模型'),t('Mode','方式')],routeRows,'api-table'))

    // Clean inline 0-cost simulator
    const simIn=el('input');simIn.placeholder=t('Try a prompt to test routing with 0 cost (e.g. "refactor SQL lock logic")','输入示例任务 0 成本试算（如：重构数据库事务锁逻辑 / 翻译这段注释）')
    const simBtn=btn(t('Simulate (0 cost)','0 成本试算'),async()=>{
      const prompt=simIn.value.trim();if(!prompt)return
      const r=await request('dsh-fuel/models',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'simulate_route',prompt,profile})})
      if(r.ok&&r.body?.simulation){simResult=r.body.simulation;render()}
    })
    const simBar=add(el('div',null,'budget-line api-sim-bar'),simIn,simBtn)
    routePanel.append(simBar)
    if(simResult){
      const picked=simResult.selected?`${simResult.selected.relayName} / ${simResult.selected.model}`:t('No matching API yet','暂未匹配到已接入线路')
      routePanel.append(add(el('div',null,'method api-sim-res'),
        el('p',`${t('Complexity','复杂度')} ${simResult.score}/100 · ${t('Tier','命中档位')}：${scenarioMeta[simResult.scenario]?.[0]??simResult.scenario} → ${picked}（${(simResult.reasons??[]).slice(0,3).join(' / ')||t('rule match','规则匹配')}）`),
        link(t('Clear','清除'),()=>{simResult=null;render()})))
    }
    nodes.push(routePanel)

    // ═══════════════════════════════════════════════════════════════════
    // 5. PANEL 3 — BUILT-IN TOKEN-SAVING ENGINE & TRANSPARENT RESULTS
    // ═══════════════════════════════════════════════════════════════════
    const setGear=(p,foldOn)=>runSpendOp({op:'plan',plan:{...sp.plan,...p},fold:foldOn,images:foldOn},foldOn?t('Token-saving engine active.','省 Token 引擎已切换挡位并生效。'):t('Token-saving engine turned off.','省 Token 引擎已关闭。'))
    const gearSeg=add(el('div',null,'segments'),
      segBtn(t('Off','关闭'),curGear==='off',()=>setGear({repeat:0,steps:0,output:0,duplicateReads:false},false)),
      segBtn(t('Light','保守'),curGear==='light',()=>setGear({repeat:4,steps:80,output:0,duplicateReads:true},true)),
      segBtn(t('Balanced','均衡'),curGear==='balanced',()=>setGear({repeat:3,steps:50,output:4096,duplicateReads:true},true)),
      segBtn(t('Strict','强力'),curGear==='strict',()=>setGear({repeat:2,steps:30,output:2048,duplicateReads:true},true)))
    gearSeg.setAttribute('role','group')

    const engStatusBadge=el('span',curGear==='off'?t('Ready · Off','已就绪 · 未开启'):`${t('Active','运行中')} · ${gearNames[curGear]??curGear}`,'badge '+(curGear==='off'?'unset':'none'))

    const engPanel=add(el('section',null,'panel'),
      add(el('div',null,'section-head'),
        add(el('div',null,'heading'),el('h2',t('Built-In Token-Saving Engine','内置省 Token 引擎')),engStatusBadge),
        add(el('div',null,'inline'),
          gearSeg,
          link(showTuning?t('Hide tuning','收起微调'):t('Tune','微调参数'),()=>{showTuning=!showTuning;render()}))))

    {
      if(!hasApi) engPanel.append(el('p',t('Local trimming works with official models. Add an API only if you want external routing.','本地节流可用于官方模型。需要外接路由时，再添加 API 接口。'),'api-soft-note'))
      if(showTuning){
        const rIn=el('input');rIn.type='number';rIn.min='0';rIn.max='20';rIn.value=String(sp.plan.repeat??0)
        const sIn=el('input');sIn.type='number';sIn.min='0';sIn.max='500';sIn.value=String(sp.plan.steps??0)
        const oIn=el('input');oIn.type='number';oIn.min='0';oIn.max='8192';oIn.value=String(sp.plan.output??0)
        const dupChk=el('input');dupChk.type='checkbox';dupChk.checked=Boolean(sp.plan.duplicateReads)
        const failChk=el('input');failChk.type='checkbox';failChk.checked=Boolean(sp.policy?.failStop)
        engPanel.append(add(el('div',null,'api-drawer form-fields'),
          add(el('div',null,'api-form-grid'),
            field(t('Repeat Stop (0=off, 2–20)','连续重复拦截（0=关，2–20）'),rIn),
            field(t('Max Steps/Turn (0=off, 2–500)','单回合步数上限（0=关，2–500）'),sIn),
            field(t('External Output Cap (0=off, 16–8192)','外接输出上限（0=关，16–8192）'),oIn)),
          add(el('div',null,'inline api-checks'),
            add(el('label',null,'fm-check'),dupChk,el('span',t('Fold older duplicate reads (protects latest 8 results)','折叠旧重复读取（保护最近 8 条结果）'))),
            add(el('label',null,'fm-check'),failChk,el('span',t('Pause after 3 consecutive errors in 10 min','10 分钟内连续 3 次报错自动暂停')))),
          add(el('div',null,'inline'),
            btn(t('Save Tuning','保存微调'),()=>{
              const rv=Math.max(0,Math.round(Number(rIn.value)||0))
              const sv=Math.max(0,Math.round(Number(sIn.value)||0))
              const ov=Math.max(0,Math.round(Number(oIn.value)||0))
              void runSpendOp({op:'plan',plan:{...sp.plan,repeat:rv,steps:sv,output:ov,duplicateReads:dupChk.checked},failStop:failChk.checked},t('Tuning saved.','微调参数已保存。'))
            },'btn-primary'),
            link(t('Reset error pause','解除报错暂停'),async()=>{
              await request('dsh-fuel/controls',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'resume'})})
              setStatus(t('Error pause cleared.','已解除连续报错暂停。'))
            }))))
      }

      // 2-Column Overview .attribution Transparent Proof Split!
      const leftCol=el('div',null,'api-proof-col')
      leftCol.append(
        el('h2',t('Visible Reductions & Cost Delta (This Month)','可见降耗与路由价差（本月留存数据）')),
        el('p',t('Only verified local trims and priced comparisons are shown. Unmetered items stay blank instead of guessing.','仅统计本机真实触发的降噪与双方均有单价的同用量对比；未计量项显示横线，不以零代替。')))

      const kindLabels={
        test_log_trim:t('Test / terminal log denoising','测试与终端日志降噪'),
        search_trim:t('Search list compaction','搜索结果精简'),
        repeat_exact:t('Exact repeat deduplication','完全重复输出去重'),
        shell_trim:t('Shell output trimming','终端前置精简'),
      }
      if(redRows.length){
        const maxB=Math.max(1,...redRows.map(x=>x.bytes||0))
        for(const r of redRows){
          const bar=el('i');bar.style.width=Math.max(6,Math.round((r.bytes/maxB)*100))+'%'
          const tokStr=r.estimatedTokens!=null?` · ~${number(r.estimatedTokens)} Tok`:''
          leftCol.append(add(el('div',null,'source-line'),
            el('span',`${kindLabels[r.kind]??r.kind} × ${r.n}`),
            add(el('div'),bar),
            el('b',`-${(r.bytes/1024).toFixed(1)} KB${tokStr}`)))
        }
      }else if(fd.bytesSaved>0){
        const bar=el('i');bar.style.width='100%'
        leftCol.append(add(el('div',null,'source-line'),
          el('span',`${t('Session live reductions','本次运行实时降噪')} × ${fd.postTruncated+fd.folded}`),
          add(el('div'),bar),
          el('b',`-${(fd.bytesSaved/1024).toFixed(1)} KB${fd.tokensSavedEst?` · ~${number(fd.tokensSavedEst)} Tok`:''}`)))
      }else if(!m.reductions&&!sp.foldDiag){
        leftCol.append(el('p',t('Reduction records unavailable.','未取得压减记录。'),'api-soft-note'))
      }else{
        leftCol.append(el('p',t('No oversized logs triggered yet this month — once long test or search results appear, trimmed KB and metered Tokens show here immediately.','本月暂未触发大日志精简；运行开发任务产生冗长测试或搜索输出后，此处将实时显示压减体积与已计量 Token。'),'api-soft-note'))
      }

      if(compRows.length){
        leftCol.append(
          el('strong',t('Same-Usage Routed Price Difference','自动分配模型 · 同用量估算价差'),'api-sub-title'),
          makeTable([t('Comparison','对照 → 实际路由'),t('Calls','次数'),t('Est. Diff','估算价差')],
            compRows.slice(0,6).map(c=>[`${c.baseline} → ${c.provider}/${c.model}`,number(c.calls),money(c.difference)]),'api-mini-table'))
      }
      if((m.channels??[]).length){
        leftCol.append(
          el('strong',t('API Channel Health','API 渠道实测健康'),'api-sub-title'),
          makeTable([t('Channel','线路'),t('2xx Rate','成功率'),t('Latency','延迟'),t('429 / 5xx','限流/报错')],
            m.channels.slice(0,6).map(c=>[c.relay,`${c.accepted}/${c.attempts} (${(100*c.accepted/Math.max(1,c.attempts)).toFixed(0)}%)`,`${c.latency} ms`,`${c.limited} / ${c.serverErrors}`]),'api-mini-table'))
      }

      // Right Column: Live Engine Action Feed
      const cleanDecisions=(sp.decisions??[]).filter(d=>d.action!=='patch')
      const actLabels={
        blocked:t('Loop Stop','防空转拦截'),route:t('Auto Route','自动分配模型'),failover:t('Failover','故障切换'),
        fold:t('Token Trim','省 Token 降噪'),skip:t('Cooldown Skip','避让冷却线路'),resume:t('Resume','手动恢复'),
        plan:t('Gear Change','挡位调整'),controls:t('Controls','管控更新'),
      }
      const detailLabels={
        repeated_result:t('Repeated tool result stopped','连续重复结果拦截'),
        unchanged_tool_loop:t('Unchanged tool loop stopped','无变化死循环拦截'),
        step_limit:t('Per-turn step limit reached','单回合步数上限拦截'),
        three_failures:t('Paused after 3 consecutive errors','连续 3 次报错熔断暂停'),
        channel_cooldown:t('Channel in 60s cooldown','渠道故障冷却 60 秒避让'),
        shared_limit:t('Shared USD limit reached','共享费用上限拦截'),
        owner:t('Manual resume','手动恢复'),
      }
      const fmtDetail=e=>{
        const raw=String(e.detail??'')
        const mat=/^(test_log_trim|search_trim|repeat_exact|shell_trim):(.+)$/.exec(raw)
        if(mat)return `${kindLabels[mat[1]]??mat[1]} (-${mat[2]})`
        return detailLabels[raw]??(raw||'—')
      }
      const rightCol=el('div',null,'api-proof-col')
      rightCol.append(
        add(el('div',null,'api-col-head'),
          el('h2',t('Live Engine Feed','近期引擎运作流水')),
          el('span',`${cleanDecisions.length} ${t('records','条')}`,'count')),
        cleanDecisions.length
          ?makeTable([t('Time','时间'),t('Stage','环节'),t('Detail','详情')],
            cleanDecisions.slice(0,10).map(e=>[new Date(e.at).toLocaleTimeString(),actLabels[e.action]??e.action,fmtDetail(e)]),'api-mini-table')
          :el('p',t('No engine triggers yet — active trims, auto-routes & stops appear here in real time.','暂未产生运作记录，开启挡位并运行开发任务后实时记录于此。'),'api-soft-note'))

      engPanel.append(add(el('div',null,'attribution api-proof-split'),leftCol,rightCol))

      // Bottom transparent action links
      engPanel.append(add(el('div',null,'budget-line api-foot-links'),
        link(t('Export monthly report (JSON)','导出本月降耗与渠道报告'),async()=>{
          const r=await request('dsh-fuel/controls',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'monthly',previous:false})})
          if(r.ok&&r.body)downloadFile(`fuel-month-${new Date(r.body.until||Date.now()).toISOString().slice(0,10)}.json`,JSON.stringify(r.body,null,2),'application/json;charset=utf-8')
          else setStatus(t('Report unavailable. Retry the export.','未能导出月报，请重试。'),true)
        }),
        link(t('Configure model rates →','配置模型单价 →'),()=>go('rates')),
        link(t('Cache analysis →','查看缓存分析 →'),()=>go('cache')),
        link(t('Budget & shared cap →','预算与共享上限 →'),()=>go('controls')),
        link(t('REUSE Knowledge Base →','REUSE 跨会话知识库 →'),()=>go('reuse'))))
    }
    nodes.push(engPanel)

    // ═══════════════════════════════════════════════════════════════════
    // 6. COLLAPSIBLE .island DRAWERS (Zero Clutter, Exact Overview Pattern!)
    // ═══════════════════════════════════════════════════════════════════
    // Island 1: Multi-Client 1-Click Sync & Gateway Settings
    nodes.push(makeIsland('api-clients',t('Sync to Claude Code / Codex / Gemini CLI & Gateway Settings','一键同步到其他客户端（Claude Code / Codex / Gemini CLI）与网关设置'),()=>{
      const clients=data.clients??[]
      const cRows=CLIENTS.map(c=>{
        const st=clients.find(x=>x.id===c.id)
        if(c.id==='harness'){
          return [el('strong',c.label),el('span',gw.running?t('Synced automatically (fuel/auto)','已自动同步至模型下拉框 (fuel/auto)'):t('Start gateway to sync','启动网关后自动同步'),'dot-status'+(gw.running?'':' muted')),
            link(t('View snippet','查看配置'),()=>{snippetClient=snippetClient==='harness'?'':'harness';render()})]
        }
        const stText=st?.mode==='gateway'?t('Connected to FUEL Gateway','已接入 FUEL 本地路由')
          :st?.mode==='direct'?`${t('Direct','直连')} · ${st.baseUrl||''}`
          :st?.exists?t('Existing config found','检测到已有配置')
          :t('Not configured','未配置')
        const cActs=add(el('div',null,'inline api-row-acts'),
          link(t('Use FUEL Auto','接入自动路由'),()=>runModelOp({op:'apply_client',client:c.id,mode:'gateway',model:'fuel/auto'},t(`${c.label} synced to FUEL Auto (backup saved).`,`已将 ${c.label} 接入 FUEL 自动路由（原配置已自动备份）。`))),
          ...(st?.hasBackup?[link(t('Restore backup','恢复备份'),()=>runModelOp({op:'restore_client',client:c.id},t(`${c.label} restored.`,`已恢复 ${c.label} 原配置。`)))]:[]),
          link(t('Snippet','查看代码'),()=>{snippetClient=snippetClient===c.id?'':c.id;render()}))
        return [el('strong',c.label),el('span',stText,'dot-status'+(st?.mode==='gateway'?'':' muted')),cActs]
      })
      const portIn=el('input');portIn.type='number';portIn.min='1024';portIn.max='65535';portIn.value=String(gw.port||18430);portIn.className='api-port-in'
      const out=[
        makeTable([t('Client','客户端'),t('Status','接入状态'),t('Actions','操作')],cRows,'api-table'),
        add(el('div',null,'budget-line api-gw-bar'),
          el('span',`${t('Local Gateway','本地路由地址')}: `),el('code',gw.baseUrl,'fm-code'),
          el('span',t('Port','端口')),portIn,
          btn(t('Save Port','修改端口'),()=>runModelOp({op:'gateway_config',port:Number(portIn.value)||18430,enabled:gw.running},t('Gateway port updated.','网关端口已更新。'))),
          link(showGwToken?t('Hide token','隐藏令牌'):t('Show token','查看网关令牌'),async()=>{
            showGwToken=!showGwToken
            if(showGwToken)await runModelOp({op:'gateway_config',revealToken:true})
            else render()
          }),
          link(t('Rotate token','轮换令牌'),()=>{if(confirm(t('Rotate local gateway token? Clients must re-sync.','确认轮换本地网关令牌？已接入客户端需重新同步。')))void runModelOp({op:'gateway_config',rotateToken:true},t('Token rotated.','网关令牌已轮换。'))})),
      ]
      if(showGwToken&&gw.token){
        out.push(el('pre',`Base URL: ${gw.baseUrl}\nAPI Key:  ${gw.token}\nModel:    fuel/auto`))
      }
      if(snippetClient&&data.snippets?.[snippetClient]){
        out.push(el('pre',data.snippets[snippetClient]))
      }
      return out
    }))

    // Island 2: Equal-Task Comparison & Multi-Provider Rate Calculator
    nodes.push(makeIsland('api-compare',t('Equal-Task Session Comparison & Multi-Provider Rate Calculator','同等任务双会话对比与多厂商同用量比价'),()=>{
      const vols=[10000,0,0,1000].map(v=>{const i=el('input');i.type='number';i.min='0';i.max='1000000000';i.value=String(v);return i})
      const qOut=el('div')
      const drawQ=()=>{
        const list=quotes(sp.rates??{},vols.map(x=>x.valueAsNumber),sp.plan?.allow??[])
        qOut.replaceChildren(list.length
          ?makeTable([t('Provider / Model','服务商 / 模型'),t('Estimated Cost','同用量估算')],list.map(x=>[x.name,money(x.usd)]),'api-mini-table')
          :el('p',t('Configure model rates in Settings first.','请先在设置中填写或导入模型单价。'),'api-soft-note'))
      }
      vols.forEach(v=>{v.oninput=drawQ});drawQ()
      const left=add(el('div'),
        el('h2',t('Equal-Task Session Comparison','同等任务双会话对比')),
        el('p',t('Compare any two recorded sessions side-by-side (actual Tokens, cache reads and cost delta).','任选两次近期会话，直接核对真实 Token、缓存读取与费用差额。')),
        sessionComparison(t,request,el))
      const right=add(el('div'),
        el('h2',t('Multi-Provider Rate Calculator','多厂商同用量比价')),
        add(el('div',null,'api-form-grid'),
          ...[t('Uncached','未缓存输入'),t('Cache Read','缓存读'),t('Cache Write','缓存写'),t('Output','输出')].map((l,i)=>field(l,vols[i]))),
        qOut)
      return [add(el('div',null,'attribution api-proof-split'),left,right)]
    }))

    // Island 3: Live 1-Turn Test & Model Fingerprint Verification (MIT)
    nodes.push(makeIsland('api-verify',t('Test call & consistency checks','可选测试调用与分词、行为一致性对比'),()=>{
      const routeSel=el('select')
      const routes=(data.routes??[]).filter(r=>r?.origin&&r.model&&r.ready!==false&&r.managed!==false)
      if(routes.length){
        for(const r of routes)routeSel.append(opt(r.id,`${r.provider} · ${r.model}`))
      }else{
        routeSel.append(opt('',t('No route configured yet','请先在上方添加 API 接口')))
      }
      const promptIn=el('input');promptIn.placeholder=t('1-turn test prompt (e.g. Reply OK)','输入单次测试消息（例如：请只回复 OK）');promptIn.value='Reply OK'
      const testResBox=el('pre',testOut||'');if(!testOut)testResBox.hidden=true

      const runChatBtn=btn(t('Send 1 Test Call','发起 1 次测试对话'),async()=>{
        const sel=routes.find(r=>r.id===routeSel.value);if(!sel?.origin||busy||!confirm(t('Send this prompt as one potentially billable call to ','即将发送提示词并调用模型 1 次，可能计费。目标：')+sel.origin+'?'))return
        const r=await request('dsh-fuel/models',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
          op:'chat',id:sel.id,origin:sel.origin,model:sel.model,prompt:promptIn.value.trim()||'Reply OK',confirmCalls:1,
        })})
        const row=Array.isArray(r.body?.rows)?r.body.rows[0]:null
        if(r.ok&&row) {
          testOut=[sel.provider+'/'+sel.model,typeof row.answer==='string'?row.answer:t('(No answer text)','（未返回文本）'),
            t('Endpoint model label (not identity proof): ','端点返回的模型标签（不证明身份）：')+(row.returned??'—'),
            row.usage?t('Usage: ','用量：')+JSON.stringify(row.usage):t('Usage unavailable','未返回用量'),
            ...(r.body.error?[t('Provider or response status: ','端点或响应状态：')+String(r.body.error)]:[])].join('\n')
        } else testOut=t('Request unavailable: ','请求不可用：')+(r.body?.error??r.status)
        render()
      },'btn-primary')

      const sampleBtn=btn(t('Live 6-Call Tokenizer Sample','在线 6 次分词采样'),async()=>{
        const sel=routes.find(r=>r.id===routeSel.value);if(!sel)return
        if(!sel.origin||busy||!confirm(t('Send 6 potentially billable tokenizer probes to ','将发送 6 次可能计费的分词采样请求。目标：')+sel.origin+'?'))return
        const r=await request('dsh-fuel/models',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
          op:'sample',id:sel.id,origin:sel.origin,model:sel.model,confirmCalls:6,
        })})
        if(r.ok&&r.body&&!r.body.error){
          try{
            const fp=liveSample(r.body)
            sampleResult=`${t('Sample captured','采样完成')}: ${fp.model} · baseline=${fp.baseline} · stable=${fp.stable}`
          }catch{sampleResult=t('Incomplete sample response.','采样返回不完整。')}
        }else sampleResult=`Error: ${r.body?.error||r.status}`
        render()
      })

      runChatBtn.disabled=sampleBtn.disabled=!routes.length
      // Offline okyssta/model-fingerprint JSON report comparison (0 network calls)
      const cmpMsg=el('p',t('Read two local JSON reports to compare token counts and observed behaviour. This action makes no network request and cannot identify the underlying model.','在本机读取两份 JSON，比较分词计数及已观测行为；离线对比不联网，结果不能证明模型身份。'))
      const drawOffline=()=>{
        if(offlineReports[0]&&offlineReports[1]){
          const res=compare(offlineReports[0],offlineReports[1])
          if(!res)cmpMsg.textContent=t('Protocol mismatch between reports.','两份报告的协议或参数不一致，无法对比。')
          else if(!res.usable)cmpMsg.textContent=t('Insufficient or unstable probes.','样本数量不足或重复采样不稳定。')
          else if(res.different===0)cmpMsg.textContent=t('Sample tokenizer counts match','样本分词计数一致')
          else cmpMsg.textContent=`${t('Differences detected','发现分词计数差异')}: ${res.different}/${res.common} (Δ baseline ${res.baselineDelta})`
          if(res)cmpMsg.textContent+=res.cells?t(' · behaviour cells: ',' · 行为项：')+res.cells+t('; mean distribution difference: ','；平均分布差异：')+(100*res.variation).toFixed(1)+'%':t(' · No comparable behaviour cells.',' · 无可对比的行为项。')
        }
      }
      drawOffline()
      const fileInputs=[0,1].map(idx=>{
        const f=el('input');f.type='file';f.accept='.json,application/json'
        f.onchange=async()=>{
          const file=f.files?.[0];if(!file)return
          try{offlineReports[idx]=fingerprint(JSON.parse(await file.text()));drawOffline()}
          catch{offlineReports[idx]=null;cmpMsg.textContent=t('Invalid model-fingerprint JSON report.','无效的 model-fingerprint JSON 报告。')}
        }
        return field(idx===0?t('Baseline Report (JSON)','基准报告 A (JSON)'):t('Target Report (JSON)','对比报告 B (JSON)'),f)
      })
      const activeR=relays.find(r=>r.active)??relays[0]
      const curlBox=activeR?el('pre',curlSnippet(activeR,activeR.defaultModel||activeR.models?.[0]||'deepseek-chat')):null

      return [
        add(el('div',null,'form-fields'),
          add(el('div',null,'api-form-grid'),field(t('Select Model Route','选择线路与模型'),routeSel),field(t('Test Prompt','测试提示词'),promptIn)),
          add(el('div',null,'inline'),runChatBtn,sampleBtn),
          testResBox,
          ...(sampleResult?[el('p',sampleResult,'save-status')]:[]),
          el('strong',t('Offline token & behaviour comparison (MIT)','离线分词与行为报告对比（okyssta/model-fingerprint · MIT）'),'api-sub-title'),
          add(el('div',null,'api-form-grid'),...fileInputs),
          cmpMsg,
          ...(curlBox?[el('strong',t('cURL Quick Reference','cURL 测试命令'),'api-sub-title'),curlBox]:[])),
      ]
    }))

    body.replaceChildren(...nodes)
  }

  box.addEventListener('leave-models',()=>{showGwToken=false})
  void loadAll()
  return box
}
