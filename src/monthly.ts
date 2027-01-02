import type { FuelStore } from './store.js'

// Only aggregate retained events. A lower model price does not establish causal savings.
export function monthly(store:FuelStore, days:number, previous=false, now=Date.now()){
  const start=new Date(now)
  start.setDate(1)
  start.setHours(0,0,0,0)
  const until=previous?+start:now+1
  if(previous)start.setMonth(start.getMonth()-1)
  const from=Math.max(+start,now-days*86400000)
  const range=[from,until]
  const db=store.dbHandle
  const totals=db.prepare(`SELECT count(*) calls, sum(json_extract(data,'$.usage.total')) tokens,
    sum(json_extract(data,'$.usd')) usd,count(*)-count(json_extract(data,'$.usd')) unpriced,
    count(*)-count(json_extract(data,'$.usage.total')) missing,
    sum(json_extract(data,'$.reason')='error') failures
    FROM events WHERE kind='call' AND at>=? AND at<?`).get(...range)
  const comparisons=db.prepare(`SELECT json_extract(data,'$.compareRoute') baseline,
    json_extract(data,'$.provider') provider,json_extract(data,'$.model') model,
    json_extract(data,'$.priceVersion') version,count(*) calls,
    sum(json_extract(data,'$.compareUsd')) reference,sum(json_extract(data,'$.usd')) routed,
    sum(json_extract(data,'$.compareUsd')-json_extract(data,'$.usd')) difference
    FROM events WHERE kind='call' AND at>=? AND at<? AND json_extract(data,'$.compareUsd') IS NOT NULL
    GROUP BY 1,2,3,4 ORDER BY calls DESC`).all(...range)
  const channels=db.prepare(`SELECT json_extract(data,'$.relay') relay,count(*) attempts,
    sum(json_extract(data,'$.ok')) accepted,round(avg(json_extract(data,'$.ms'))) latency,
    sum(json_extract(data,'$.status')=429) limited,sum(json_extract(data,'$.status')>=500) serverErrors
    FROM events WHERE kind='channel' AND at>=? AND at<? GROUP BY 1 ORDER BY 1.0*accepted/attempts DESC, latency ASC`).all(...range)
  const decisions=db.prepare(`SELECT json_extract(data,'$.action') action,count(*) n
    FROM events WHERE kind='control' AND at>=? AND at<? GROUP BY 1`).all(...range)
  const reductions=db.prepare(`SELECT json_extract(data,'$.kind') kind,count(*) n,
    sum(json_extract(data,'$.bytes')) bytes,sum(json_extract(data,'$.tokens')) estimatedTokens,
    count(*)-count(json_extract(data,'$.tokens')) unmetered FROM events
    WHERE kind='control' AND at>=? AND at<? AND json_extract(data,'$.bytes')>0 GROUP BY 1`).all(...range)
  return {reductions,from,until,truncated:from>+start,totals,comparisons,channels,decisions}
}
