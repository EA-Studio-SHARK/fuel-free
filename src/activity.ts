import { totals } from './accounting.js'
import type { FuelStore } from './store.js'

export type ActivityFilter = { model?: string; bucket?: number }
export type ActivityPeriod = 'day' | 'month' | 'all'
type Rows = ReturnType<FuelStore['usageBetween']>
const day = 86400000

export function localStart(time: number, period: ActivityPeriod) {
  if (period === 'all') return 0
  const d = new Date(time)
  return new Date(d.getFullYear(), d.getMonth(), period === 'day' ? d.getDate() : 1).getTime()
}

function groupBy(rows: Rows, key: (item: Rows[number]) => string) {
  const groups = new Map<string, Rows>()
  for (const row of rows) {
    const name = key(row)
    if (!groups.has(name)) groups.set(name, [])
    groups.get(name)!.push(row)
  }
  return groups
}

export function activitySummary(period: ActivityPeriod, now: number, cutoff: number, history: Rows, filter: ActivityFilter = {}) {
  const start = localStart(now, period)
  const since = Math.max(start, cutoff)
  const periodRows = history.filter(row => row.at >= since)
  const routeOf = (row: Rows[number]) => row.provider + '/' + row.model
  const routes = [...new Set(periodRows.map(routeOf))].sort()
  const calls = filter.model ? periodRows.filter(row => routeOf(row) === filter.model) : periodRows
  let selected = calls
  let bucket: number | null = null
  const first = period === 'all' ? calls[0]?.at ?? now : since
  const days = period === 'all' && now - first > 45 * day ? 7 : 1
  const hourly = period === 'day'
  const buckets = []
  let cursor = 0
  for (let at = localStart(first, 'day'); at <= now;) {
    // Advance dates by calendar units, but hours by elapsed time (including repeated DST hours).
    const d = new Date(at)
    const next = hourly ? at + 3600000 : new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime()
    const from = cursor
    while (cursor < calls.length && calls[cursor].at < next) cursor++
    const slice = calls.slice(from, cursor)
    if (filter.bucket === at) { selected = slice; bucket = at }
    const sum = totals(slice)
    buckets.push({ at, until: next, hit: sum.cacheHitRate, total: sum.total, reportCount: sum.reportedCalls, calls: sum.callCount,
      estimatedUsd: sum.estimatedUsd, knownUsd: sum.knownUsd, unpricedCalls: sum.unpricedCalls, partialPricedCalls: sum.partialPricedCalls,
      legacyPricedCalls: sum.legacyPricedCalls,
      uncached: sum.uncached, read: sum.read, write: sum.write, output: sum.output })
    at = next
  }
  const sessions = [...groupBy(selected, row => row.session)].map(([session, rows]) => {
    const task = rows.findLast(row => row.turn > 0)
    const last = rows.at(-1)!
    const drop = rows.findLast(row => row.hitDrop)
    const growth = rows.findLast(row => row.growth != null && row.growth >= 0.35)
    return { session, at: last.at, model: (task ?? last).model, turn: task?.turn ?? 0,
      dropTurn: drop?.turn, growthTurn: growth?.turn,
      ...totals(rows) }
  }).sort((a, b) => b.at - a.at)
  const models = [...groupBy(calls, row => row.provider + '/' + row.model)]
    .map(([model, rows]) => ({ model, ...totals(rows) })).sort((a, b) => b.total - a.total)
  return { period, routes, dailyUntil:period==='all' && days===1 && calls.length?first+45*day+1:null, model: filter.model ?? '', bucket, since, today: localStart(now, 'day'), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    truncated: period !== 'all' && since > start, bucketMs: hourly ? 3600000 : days * day,
    buckets, totals: totals(calls), sessions, models }
}
