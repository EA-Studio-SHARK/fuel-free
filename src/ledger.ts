import type { RecordRow } from './store.js'
import type { Receipt } from './reads.js'
import type { CostStatus, ResolvedFieldStates, Usage } from './accounting.js'

type Result = {callId:string; receipt?:Receipt; rereadOf?:string}
type Call = {
  usageSource?:string; usageStatus?:string; readProof?:string; stable?:boolean|null
  usage:Usage|null; previousHit:number|null; usd:number|null; knownUsd?:number|null
  costStatus?:CostStatus; fieldStates?:ResolvedFieldStates|null; priceVersion:string|null
}

// A receipt records delivered bytes. A verified, visible request may also have
// usage. Neither tells us what the unmodified task would have cost.
export function readLedger(rows:RecordRow[]){
  const seen = new Map<string,Call>()
  const proofIds = new Map<string,string>()
  const again = new Map<string,number>()
  // Providers can reuse the same tool-call ID across conversations or turns.
  // Only link evidence occurring after one unique receipt in that scope.
  const key=(r:RecordRow,id:string)=>JSON.stringify([r.session,r.turn,id])
  const eligible=new Set<string>(), ambiguous=new Set<string>(), results=new Set<string>()
  for(const r of rows){
    const {kind,data}=r
    if(kind==='call'){
      const call=data as Call
      if(!call.readProof)continue
      const id=key(r,call.readProof)
      if(eligible.has(id) && !seen.has(id)) {seen.set(id,call); proofIds.set(id,r.id)}
    } else if(kind==='result'){
      const {callId,receipt,rereadOf}=data as Result
      const id=key(r,callId)
      if(results.has(id))ambiguous.add(id)
      results.add(id)
      if(receipt)eligible.add(id)
      if(rereadOf){
        const ref=key(r,rereadOf)
        if(eligible.has(ref))again.set(ref,(again.get(ref)??0)+1)
      }
    }
  }
  return rows.flatMap(row=>{
    const {receipt,callId}=row.data as Result
    if(row.kind!=='result'||!receipt) return []
    const id=key(row,callId)
    const call=ambiguous.has(id)?undefined:seen.get(id)
    const usage=call?.usage??null
    const cacheDelta=usage?.read!=null && usage.prompt && call?.previousHit!=null && call.stable!==false
      ? usage.read/usage.prompt-call.previousHit : null
    const requestCostStatus: CostStatus = call?.costStatus ?? (call?.usd != null ? 'complete' : 'unpriced')
    const requestKnownUsd = call ? (call.knownUsd ?? call.usd ?? null) : null
    const cacheEvidenceStatus = !call ? 'none'
      : cacheDelta !== null ? 'complete'
      : call.fieldStates?.read === 'not_applicable' ? 'not_applicable'
      : 'insufficient'
    return [{at:row.at,turn:row.turn,session:row.session,tool:'read',...receipt,
      byteReduction:receipt.before-receipt.after,
      evidence:usage?'usage':call?'request':'result',
      requestId:call?proofIds.get(id)??null:null,usageSource:call?.usageSource??'unknown',usageStatus:call?.usageStatus??'unknown',
      requestUsage:usage, requestEstimatedUsd:call?.usd??null, requestKnownUsd, requestCostStatus,
      priceVersion:call?.priceVersion??null, cacheDelta, cacheEvidenceStatus,
      rereadCount:receipt.strategy&&!ambiguous.has(id)?(again.get(id)??0):null,
      tokenEstimate:null,tokenEstimateSource:null,netSavedTokens:null,netSavedUsd:null}]
  })
}
