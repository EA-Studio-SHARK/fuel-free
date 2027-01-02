export function quotes(rates,volumes,allow=[]){
  if(volumes.length!==4||!volumes.every(v=>Number.isSafeInteger(v)&&v>=0&&v<=1e9))return []
  return Object.entries(rates).filter(([k])=>!allow.length||allow.includes(k)).flatMap(([k,v])=>{
    const prices=['uncached','read','write','output'].map(x=>v[x])
    if(!prices.every(n=>Number.isFinite(n)&&n>=0))return []
    if(volumes[1]&&v.capabilities?.cacheRead===false||volumes[2]&&v.capabilities?.cacheWrite===false)return []
    return [{name:k,usd:prices.reduce((n,p,i)=>n+p*volumes[i],0)/1e6}]
  }).sort((a,b)=>a.usd-b.usd)
}
export function rollup(f,by,start,end){
  const groups=new Map()
  for(const device of [f.local,...f.peers]){
    if(device.org!==f.local.org||device.fixture!==f.local.fixture)continue
    const member=f.members.find(m=>m.source===device.source)
    for(const r of device.rows){
      if(r.day<start||r.day>end)continue
      const name=by==='member'?(member?.name??device.device)+' · '+device.source.slice(0,8):
        by==='route'?r.route:by==='day'?new Date(r.day*86400000).toISOString().slice(0,10):device[by]
      const g=groups.get(name)??{name,calls:0,total:0,usd:0,missing:0,unpriced:0,read:0}
      g.calls+=r.calls;g.total+=r.total;g.usd+=r.usd;g.read+=r.read
      g.missing+=r.calls-r.reported;g.unpriced+=r.calls-r.priced
      groups.set(name,g)
    }
  }
  return [...groups.values()].sort((a,b)=>b.usd-a.usd||b.total-a.total)
}
export function csv(rows){
  return '\uFEFF'+rows.map(row=>row.map(v=>{
    const s=String(v??'')
    return '"'+(/^\s*[=+\-@]/.test(s)?"'":'')+s.replaceAll('"','""')+'"'
  }).join(',')).join('\r\n')
}