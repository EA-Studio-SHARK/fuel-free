// Search only text the host has already returned. Never resolve new paths.
export function focusTerms(question:string){
  return [...new Set((question.slice(-4096).match(/[A-Za-z_$][\w$]{3,60}|[\u4e00-\u9fff]{2,8}/g)??[])
    .map(x=>x.toLowerCase()).filter(x=>!/^(?:read|file|show|this|explain|with|from|what|that|return|function|class|const|export|test|please)$/.test(x)))].slice(-24)
}
export function excerpts(source:string,terms:string[]){
  if(!terms.length||source.length<2600)return ''
  const lines=source.split('\n')
  const candidates=lines.map((s,i)=>{
    const line=s.toLowerCase()
    const hits=terms.filter(t=>line.includes(t)).length
    const definition=/^\s*(?:export |async |public |private )*(?:class|function|def|interface|type|const|let|fn|func)\s+/.test(s)
    return {i,score:hits?hits*3+Number(definition):0}
  }).filter(x=>x.score).sort((a,b)=>b.score-a.score||a.i-b.i)
  const selected=new Set<number>()
  const budget=Math.min(2200,Math.floor(source.length/5))
  let length=0
  for(const {i} of candidates){
    if(selected.has(i))continue
    for(let j=Math.max(0,i-1);j<Math.min(lines.length,i+8);j++){
      if(selected.has(j)||lines[j].length>240)continue
      if(length+lines[j].length+8>budget)break
      selected.add(j)
      length+=lines[j].length+8
    }
    if(length>=budget-100||selected.size>=24)break
  }
  return selected.size?'相关原文节选（行号不连续处有省略）\n'+[...selected].sort((a,b)=>a-b)
    .map(i=>(i+1)+' | '+lines[i]).join('\n'):''
}
