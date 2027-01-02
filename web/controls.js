export function controlPanel(t,request,el){
  const box=el('div',null,'fuel-controls'),status=el('p',t('Loading…','读取中…'))
  status.setAttribute('role','status')
  const settings=el('div'),billing=el('div')
  box.append(status,settings,billing)
  const flags=[
    ['capture','Save brief conclusions locally and reuse after file checks (active mode)','本地保存简短结论与测试计数，核对文件后复用（需开启主动复用）'],
    ['learn','With task memory, index up to 80 local files per workspace and learn from rereads','配合任务记忆，在任务开始时索引当前工作区最多 80 个文件，并在本机学习重读偏好'],
    ['failStop','Pause after three consecutive call errors in ten minutes','10 分钟内连续 3 次调用报错，暂停新请求，错误移出时间窗后恢复'],
    ['adaptive','Auto routing: avoid failing channels and prefer lower rates in Eco','自动路由避开连续两次限流或故障的渠道 60 秒，省钱档优先选各项单价均不更高的候选'],
    ['stop','Block new requests at the configured budget','达到预算时拦截后续请求'],
    ['strict','Block on missing usage or missing cost for a money limit','用量不完整时拦截，金额限额缺价时也拦截'],
    ['fold','Shorten old long terminal results','缩短较早的超长终端输出'],
    ['images','Fold older duplicate images','折叠早期重复图片'],
    ['route','Route simple text requests to a cheaper model','简单文字任务切换至低价模型'],
  ]
  const action=(title,fn)=>{
    const button=el('button',title)
    button.type='button'
    button.onclick=async()=>{
      button.disabled=true
      try{await fn()}catch{status.textContent=t('Check the JSON format, dates and IDs.','请检查 JSON 格式、日期与记录编号。')}
      finally{button.disabled=false}
    }
    return button
  }
  const field=(title,hint)=>{
    const label=el('label',title),area=el('textarea')
    area.rows=4
    area.placeholder=hint
    area.spellcheck=false
    label.append(area)
    return {label,area}
  }
  function renderPolicy(policy){
    settings.replaceChildren()
    const checks={}
    for(const [key,en,zh] of flags){
      const item=el('label'),input=el('input')
      input.type='checkbox'
      input.checked=policy[key]
      checks[key]=input
      item.append(input,el('span',t(en,zh)))
      settings.append(item)
    }
    const baseline=el('input')
    baseline.placeholder='provider/model'
    baseline.value=policy.compareRoute||''
    const ref=el('label',t('Optional auto-routing comparison model. Configure prices for both routes.','自动路由对照模型（选填）。填写已配置单价的服务商/模型，不会调用对照模型。'))
    ref.append(baseline)
    settings.append(ref)
    const rules=field(t('Same-provider routing rules','同一服务商的模型路由规则'),'[{"provider":"p","from":"large","to":"small","maxChars":500}]')
    rules.area.value=policy.rules.length?JSON.stringify(policy.rules,null,2):''
    settings.append(el('p',t('Set both prices first. Concurrent calls can exceed a limit.','请先填写两个模型的单价。已发出的并发请求可能超额。')),
      rules.label,action(t('Save controls','保存管控设置'),()=>{
        const next=Object.fromEntries(Object.entries(checks).map(([k,v])=>[k,v.checked]))
        if(next.learn&&!next.capture){status.textContent=t('Enable task memory first.','请先勾选任务记忆。');return}
        next.compareRoute=baseline.value.trim()
        next.rules=JSON.parse(rules.area.value.trim()||'[]')
        return update({op:'save',policy:next})
      }))
  }
  const cap=el('input'), info=el('p'), summary=el('div')
  cap.type='number';cap.min='0';cap.step='any';cap.placeholder='USD'
  const capLabel=el('label',t('New shared budget (USD)','新一轮共享预算（美元）'))
  capLabel.append(cap)
  const loadMonth=async(previous=false)=>{
    const {ok,body}=await request('dsh-fuel/controls',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'monthly',previous})})
    if(!ok||!body?.totals||!Array.isArray(body.channels)||!Array.isArray(body.comparisons)||!Array.isArray(body.decisions)){last=null;summary.textContent=t('Report unavailable','月报暂不可用');return}
    last=body
    const money=n=>n==null?'—':'$'+Number(n).toFixed(6)
    const row=text=>summary.append(el('p',text))
    const m=body.totals
    summary.replaceChildren()
    row(new Date(body.until-1).toLocaleDateString()+' · '+t('Within retained history only','仅统计留存数据')+(body.truncated?t(' (partial month)','（不足整月）'):''))
    row(m.calls+t(' calls · known estimated spend ',' 次调用 · 已知估算费用 ')+(m.calls>0&&m.unpriced>=m.calls?'—':money(m.usd))+t(' · unpriced ',' · 缺价 ')+m.unpriced+t(' · missing usage ',' · 缺用量 ')+m.missing)
    for(const r of body.reductions||[])row(r.kind+' × '+r.n+' · '+(r.bytes/1024).toFixed(1)+' KB · '+t('estimated input reduction ','估算输入压减 ')+(r.estimatedTokens??'—')+' Token · '+t('unmetered ','未计量 ')+r.unmetered)
    const names={route:t('Route choices','路由选择'),blocked:t('Blocked requests','请求拦截'),skip:t('Skipped channels','跳过渠道'),fold:t('Context reductions','上下文精简'),failover:t('Failover decisions','故障切换决策'),resume:t('Manual resumes','手动恢复')}
    for(const d of body.decisions)row((names[d.action]||d.action)+' × '+d.n)
    row(t('Same-usage price difference (reference minus selected). Negative means higher cost. Not a bill or a guarantee.','同用量估算价差（对照减实际所选），负数表示更贵。只比较有完整价格的样本，不代表账单节省。'))
    if(!body.comparisons.length)row(t('No comparable calls yet.','暂无可比调用。请配置对照模型、单价并使用自动路由。'))
    for(const c of body.comparisons)row(c.baseline+' → '+c.provider+'/'+c.model+' × '+c.calls+' · '+c.version+' · '+money(c.reference)+' − '+money(c.routed)+' = '+money(c.difference))
    row(t('Gateway HTTP 2xx rate · mean time to response headers · 429 / 5xx. No synthetic probes.','渠道 HTTP 2xx 比例 · 平均响应头延迟 · 限流 / 服务端错误。仅统计真实网关尝试，不能判断回答质量。'))
    for(const c of body.channels)row(c.relay+' · '+c.accepted+'/'+c.attempts+' ('+(100*c.accepted/c.attempts).toFixed(1)+'%) · '+c.latency+' ms · '+c.limited+' / '+c.serverErrors)
  }
  let last
  box.append(el('h3',t('Shared spending limit','共享费用上限')),info,capLabel,
    el('p',t('All metered calls on this profile, including subagents. Stops new requests on missing prices or expired history. Concurrent requests may overshoot.','从确认时起累计此配置所有已计量调用，含子 Agent。缺价、留存不足或达限后暂停新请求。并发中的调用可能超额。其他预算仍生效。')),
    action(t('Start new limit','确认新预算'),async()=>{
      if(!(cap.valueAsNumber>0))return
      if(confirm(t('Reset the counter and start a new USD limit of ','重置共享计数并开始新预算，美元金额为 ')+cap.valueAsNumber+'?'))await update({op:'shared',usd:cap.valueAsNumber,confirm:true})
    }),
    action(t('Disable shared limit','关闭共享预算'),async()=>{if(confirm(t('Remove this shared limit?','确认取消共享上限？')))await update({op:'shared',usd:0,confirm:true})}),
    action(t('Reset error pause','解除连续报错暂停'),()=>update({op:'resume'})),
    el('h3',t('Monthly cost and channel report','月度费用与渠道报告')),
    action(t('This month','本月'),()=>loadMonth()),action(t('Last month','上月'),()=>loadMonth(true)),
    action(t('Export current report','导出当前报告'),()=>{
      if(!last)return
      const a=el('a');a.download='fuel-month-'+last.until+'.json'
      a.href=URL.createObjectURL(new Blob([JSON.stringify(last,null,2)],{type:'application/json'}))
      a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
    }),summary)
  void loadMonth().catch(()=>{summary.textContent=t('Report unavailable','月报暂不可用')})
  const imports=field(t('Paste invoices or independent usage records (JSON array)','粘贴账单或独立来源用量（JSON 数组）'),
    '[{"provider":"p","model":"m","from":1,"until":2,"usd":0.03,"tokens":400}]')
  const report=el('div')
  billing.append(el('h3',t('Invoice reconciliation','账单对账')),imports.label,
    el('p',t('Use Unix milliseconds. Do not import calls already counted by Harness.','时间用毫秒时间戳。请勿重复导入 Harness 已计量的调用。')),
    el('code','[{"source":"editor","id":"call-1","at":1,"model":"m","usage":{"inputTokens":10,"outputTokens":5}}]'),
    action(t('Import bills','导入账单'),()=>update({op:'bills',rows:JSON.parse(imports.area.value)})),
    action(t('Import usage','导入用量'),()=>update({op:'usage',rows:JSON.parse(imports.area.value)})),
    action(t('Refresh and sync file','刷新并同步文件'),()=>update({op:'sync'})),report)
  async function update(payload){
    const {ok,status:code,body}=await request('dsh-fuel/controls',payload?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)}:{})
    if(!ok||!body?.policy||!Array.isArray(body.invoices)||!Array.isArray(body.history)){
      status.textContent=code===403?t('Local access denied. Check Harness access.','本地接口拒绝访问，请检查 Harness 连接及访问权限。'):t('Could not load or save. Check the input.','读取或保存失败，请检查输入。')
      return
    }
    const s=body.shared
    info.textContent=s?new Date(s.from).toLocaleString()+' · $'+s.used.toFixed(6)+' / $'+s.usd+(s.expired?t(' · expired',' · 留存不足'):s.missing?t(' · missing prices',' · 缺价暂停'):s.used>=s.usd?t(' · paused',' · 已达限'):''):t('Shared limit off','共享预算未开启')
    if(!payload||payload.op==='save')renderPolicy(body.policy)
    if(payload?.rows)imports.area.value=''
    status.textContent=body.imported?t('Added / duplicates','新增 / 重复')+' '+body.imported.added+' / '+body.imported.duplicates:
      payload?t('Updated','已更新'):t('Optional settings','可选设置')
    const missing=t('Pending','待核对')
    report.replaceChildren(el('p',t('File sync','文件同步')+' · '+body.fileStatus))
    for(const bill of body.invoices){
      const row=el('details')
      const cny=typeof localStorage!=='undefined'&&localStorage.getItem('fuel-currency')==='cny'
      const fx=cny?(Number(localStorage.getItem('fuel-fx-rate'))||7.2):1
      const fmtMoney=v=>v==null?'—':(cny?'¥':'$')+(v*fx).toFixed(Math.abs(v*fx)<0.01?6:Math.abs(v*fx)<0.1?4:2)
      if(bill.deltaUsd!=null&&bill.deltaUsd < -0.000001&&!bill.missing&&!bill.unpriced)row.append(el('strong',t('Bill exceeds local estimate. Check rates, times and retries.','账单高于本机估算，请核对费率、时间范围和重试。')))
      row.append(el('summary',bill.provider+'/'+bill.model+' · '+new Date(bill.from).toLocaleString()+' · '+t('Local minus bill','本机减账单')+' '+(bill.deltaUsd==null?missing:fmtMoney(bill.deltaUsd))),
        el('p',t('Until (exclusive)','截至（不含）')+' '+new Date(bill.until).toLocaleString()+' · '+t('Bill','账单')+' '+fmtMoney(bill.usd)+' · '+t('Known local cost','本机已知费用')+' '+fmtMoney(bill.knownUsd)),
        el('p',t('Reported tokens','已报告 Token')+' '+bill.localTokens+' · Δ '+(bill.deltaTokens??missing)+' · '+t('Missing usage / costs','缺用量 / 缺金额')+' '+bill.missing+' / '+bill.unpriced))
      report.append(row)
    }
    report.append(el('h3',t('Recent decisions','本次运行的近期决策')))
    for(const e of body.history)report.append(el('p',new Date(e.at).toLocaleTimeString()+' · '+e.action+' · '+e.detail))
  }
  box.append(sessionComparison(t,request,el))
  void update().catch(()=>{status.textContent=t('Unavailable','暂不可用')})
  return box
}
export function sessionComparison(t,request,el){
  const box=el('div')
  const action=(name,fn)=>{
    const button=el('button',name,'btn-secondary')
    button.type='button'
    button.onclick=async()=>{
      button.disabled=true
      try{await fn()}catch{compare.replaceChildren(el('p',t('Cannot read sessions.','无法读取会话。')))}
      finally{button.disabled=false}
    }
    return button
  }
  const compare=el('div')
  box.append(el('h3',t('Compare reported usage','会话用量对比')),action(t('Load recent sessions','读取近期会话'),async()=>{
    const {ok,body}=await request('dsh-fuel/controls',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({op:'sessions'})})
    if(!ok||body.fixture||body.rows.length<2){
      compare.replaceChildren(el('p',t('Two recorded sessions are required.','需要至少两个非模拟会话。')))
      return
    }
    const selections=[t('Baseline','对照会话'),t('Comparison','比较会话')].map((name,i)=>{
      const select=el('select')
      select.setAttribute('aria-label',name)
      select.append(el('option',name))
      for(const r of body.rows)select.append(el('option',new Date(r.started).toLocaleString()+' · '+r.session.slice(0,8)+' · '+r.models+' · '+r.calls))
      select.onchange=render
      return select
    })
    const out=el('div')
    function render(){
      out.replaceChildren()
      const [a,b]=selections.map(s=>body.rows[s.selectedIndex-1])
      if(!a||!b||a===b)return
      if(a.models?.split(',').sort().join()!==b.models?.split(',').sort().join())
        out.append(el('strong',t('Model lists differ.','两次会话使用的模型不同。')))
      if(a.total>0&&b.total!=null){
        const delta=b.total-a.total
        out.append(el('strong',delta===0?t('Same total','总量相同'):
          (delta>0?t('More tokens used','多用'):t('Fewer tokens used','少用'))+' '+Math.abs(delta).toLocaleString()+' Token ('+(100*Math.abs(delta)/a.total).toFixed(2)+'%)'))
      }else out.append(el('p',t('No reliable percentage.','对照值为零或缺少用量，无法计算百分比。')))
      const cny=typeof localStorage!=='undefined'&&localStorage.getItem('fuel-currency')==='cny'
      const fx=cny?(Number(localStorage.getItem('fuel-fx-rate'))||7.2):1
      const labels={calls:t('Calls','调用次数'),uncached:t('Uncached input','未缓存输入'),read:t('Cache read','缓存读'),write:t('Cache write','缓存写'),output:t('Output','输出'),total:t('Total tokens','总 Token'),usd:cny?t('Estimated CNY','估算费用 (¥)'):t('Estimated USD','估算费用 ($)')}
      for(const [key,name] of Object.entries(labels)){
        const fmt=n=>n==null?'—':key==='usd'?(cny?'¥':'$')+(n*fx).toFixed(Math.abs(n*fx)<0.01?6:4):n.toLocaleString()
        const diff=a[key]==null||b[key]==null?null:a[key]-b[key]
        out.append(el('p',name+' · '+fmt(a[key])+' → '+fmt(b[key])+' · Δ '+fmt(diff)))
      }
    }
    compare.replaceChildren(el('p',t('Baseline minus comparison, within retention. Differences can reflect task and model changes. Missing fields are blank.','差值为对照减比较，仅统计保留期内的调用。任务和模型差异也会影响结果。缺失字段显示横线。')),...selections,out)
  }),compare)
  return box
}
