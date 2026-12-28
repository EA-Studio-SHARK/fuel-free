export const dayOf=at=>Math.floor((at+8*3600000)/86400000)
const blank=()=>({calls:0,reported:0,total:0,read:0,cacheInput:0,priced:0,usd:0})
function add(a,r){for(const key of Object.keys(a))a[key]+=r[key]}
export const hit=s=>s.cacheInput?s.read/s.cacheInput:null
export function summarize(state,{days=7,dept='',by='department'}={}){
  const today=dayOf(state.at??state.local.at),start=today-days+1
  const buckets=Array.from({length:days},blank)
  const all=blank(),scope=blank(),groups=new Map()
  const deptAll=new Map(),projAll=new Map()
  const nodes=[state.local,...state.peers]
  for(const node of nodes){
    if(!deptAll.has(node.department))deptAll.set(node.department,blank())
    if(!projAll.has(node.project))projAll.set(node.project,blank())
    for(const r of node.rows){
      if(r.day<today-29||r.day>today)continue
      add(all,r)
      add(deptAll.get(node.department),r)
      add(projAll.get(node.project),r)
      if(r.day<start||dept&&dept!==node.department)continue
      add(scope,r)
      add(buckets[r.day-start],r)
      const label=by==='route'?r.route:by==='device'?node.device+' · '+node.source.slice(0,8):node[by]
      const id=by==='device'?node.source:label
      if(!groups.has(id))groups.set(id,{label,stats:blank()})
      add(groups.get(id).stats,r)
    }
  }
  return {
    all,scope,groups:[...groups.values()],buckets,start,
    deptAll:Object.fromEntries(deptAll),
    projAll:Object.fromEntries(projAll),
    stale:state.peers.filter(p=>state.local.at-p.at>86400000).length,
  }
}
export function evaluateQuotas(state,summary){
  const alerts=[]
  const quotas=state.quotas||{usdBudget:0,departments:{},projects:{}}
  if(quotas.usdBudget>0){
    const ratio=summary.all.usd/quotas.usdBudget
    const incomplete=summary.all.priced<summary.all.calls
    if(ratio>=0.8)alerts.push({scope:'company',name:'企业费用预算',metric:'usd',used:summary.all.usd,limit:quotas.usdBudget,ratio,exceeded:ratio>=1,incomplete})
  }
  const checkMap=(kind,map,totals)=>{
    for(const [name,q] of Object.entries(map||{})){
      const stats=totals[name]||blank()
      if(q.tokens>0){
        const ratio=stats.total/q.tokens
        const incomplete=stats.reported<stats.calls
        if(ratio>=0.8)alerts.push({scope:kind,name,metric:'tokens',used:stats.total,limit:q.tokens,ratio,exceeded:ratio>=1,incomplete})
      }
      if(q.usd>0){
        const ratio=stats.usd/q.usd
        const incomplete=stats.priced<stats.calls
        if(ratio>=0.8)alerts.push({scope:kind,name,metric:'usd',used:stats.usd,limit:q.usd,ratio,exceeded:ratio>=1,incomplete})
      }
    }
  }
  checkMap('department',quotas.departments,summary.deptAll||{})
  checkMap('project',quotas.projects,summary.projAll||{})
  alerts.sort((a,b)=>b.ratio-a.ratio)
  return alerts
}
export function csvCell(raw){
  let s=String(raw??'')
  if(/^\s*[=+\-@\t\r]/.test(s))s="'"+s
  if(/[",\r\n]/.test(s))return '"'+s.replace(/"/g,'""')+'"'
  return s
}
export function toCsv(state,summary,{by='department',days=7,dept=''}={}){
  const fx=state.config?.fx||0
  const dimName={department:'部门',project:'项目',device:'设备',route:'模型路由'}[by]||by
  const header=['组织','统计区间','部门筛选','分组维度','名称','已知Token','用量占比','调用次数','缓存命中率',fx?'估算费用(CNY)':'估算费用(USD)','用量回报','计价回报','30天预算状态']
  const rows=[header.map(csvCell).join(',')]
  const quotas=state.quotas||{usdBudget:0,departments:{},projects:{}}
  const qMap=by==='department'?quotas.departments:by==='project'?quotas.projects:null
  const qTotals=by==='department'?summary.deptAll:by==='project'?summary.projAll:null
  for(const {label,stats:s} of summary.groups){
    const share=summary.scope.total&&s.reported?((s.total/summary.scope.total)*100).toFixed(1)+'%':'—'
    const h=hit(s)
    const rate=h==null?'—':(h*100).toFixed(1)+'%'
    const fee=s.priced?(s.usd*(fx||1)).toFixed(4)+(s.priced<s.calls?'+':''):'—'
    const knownTokens=s.reported?String(s.total)+(s.reported<s.calls?'+':''):'—'
    let budgetNote='未设限'
    if(qMap&&qMap[label]){
      const q=qMap[label],st=(qTotals&&qTotals[label])||blank()
      const parts=[]
      if(q.tokens){
        const partial=st.reported<st.calls
        parts.push('Token '+((st.total/q.tokens)*100).toFixed(1)+'%'+(partial?'(不完整)':''))
      }
      if(q.usd){
        const partial=st.priced<st.calls
        parts.push('费用 '+((st.usd/q.usd)*100).toFixed(1)+'%'+(partial?'(不完整)':''))
      }
      if(parts.length)budgetNote=parts.join(' / ')
    }
    rows.push([
      state.config?.org||'未设置',
      '近 '+days+' 天',
      dept||'全部部门',
      dimName,
      label,
      knownTokens,
      share,
      s.calls,
      rate,
      fee,
      s.reported+' / '+s.calls,
      s.priced+' / '+s.calls,
      budgetNote,
    ].map(csvCell).join(','))
  }
  return '\uFEFF'+rows.join('\r\n')+'\r\n'
}
