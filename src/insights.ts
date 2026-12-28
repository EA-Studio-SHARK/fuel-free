import type { Usage } from './accounting.js'
import { quantile } from './forecast.js'
import type { RecordRow } from './store.js'

type Event = {
  start?: number; usage?: Usage | null; hitDrop?: boolean; contextGrowth?: number | null
  step?: number; readDifferenceUsd?: number | null; cacheUsd?: number | null
  repeat?: number; repeated?: boolean; name?: string; bytes?: number; callId?: string
}
type Finding = { kind: string; at: number; value: number; tool?: string; callId?: string }
type Sample = { total: number; errors: Record<string,number> }

// Model observations belong to the measured request. Tool results precede a request,
// but the byte count cannot be attributed to a billed token count.
export function inspectTurn(rows: RecordRow[], sample: Sample | undefined, peers: number[]) {
  const findings: Finding[] = []
  const tools = new Map<string,string>()
  const steps = new Set<number>()
  const calls = rows.filter(r => r.kind === 'call')
  const byStart = calls.slice().sort((a,b) => ((a.data as Event).start ?? a.at) - ((b.data as Event).start ?? b.at))
  let next = 0
  let readDifferenceUsd = 0, pricedReads = 0, cacheUsd = 0, cachePricedCalls = 0
  let drops = 0, compactions = 0
  const settled = new Set<string>()
  for (const row of rows) {
    const data = row.data as Event
    const issue = (kind: string, value: number, tool?: string) => {
      while (next < byStart.length) {
        const candidate = byStart[next]
        if (!settled.has(candidate.id) && ((candidate.data as Event).start ?? candidate.at) >= row.at) break
        next++
      }
      findings.push({ kind, at: row.at, value, tool, callId: row.kind === 'call' ? row.id : byStart[next]?.id })
    }
    if (row.kind === 'call') {
      settled.add(row.id)
      if (data.readDifferenceUsd != null && data.usage?.read != null) {
        pricedReads += data.usage.read
        readDifferenceUsd += data.readDifferenceUsd
      }
      if (data.cacheUsd != null) { cacheUsd += data.cacheUsd; cachePricedCalls++ }
      if (data.hitDrop) { drops++; issue('drop',1) }
      if (data.contextGrowth != null && data.contextGrowth >= 0.35) issue('growth',data.contextGrowth)
      if (data.step && steps.has(data.step)) issue('retry',data.step)
      if (data.step) steps.add(data.step)
    } else if (row.kind === 'tool') {
      if (data.callId && data.name) tools.set(data.callId,data.name)
      if ((data.repeat ?? 0) >= 2) issue('repeat',data.repeat!,data.name)
    } else if (row.kind === 'result') {
      const tool = tools.get(data.callId ?? '')
      if (data.repeated) issue('duplicate',data.bytes ?? 0,tool)
      if ((data.bytes ?? 0) > 64000) issue('large',data.bytes!,tool)
    } else if (row.kind === 'compaction' && ++compactions >= 2) issue('compact',compactions)
  }
  const replay = sample ? Object.entries(sample.errors ?? {}).map(([step,error]) =>
    ({ step: Number(step), error, estimate: sample.total - error })) : []
  return { findings: findings.slice(-100).reverse(), findingCount: findings.length, drops,
    cacheUsd: cachePricedCalls ? cacheUsd : null, cachePricedCalls,
    readDifferenceUsd: pricedReads ? readDifferenceUsd : null, pricedReads, replay,
    peerMedian: peers.length >= 3 ? quantile(peers,0.5) : null, peerCount: peers.length }
}
