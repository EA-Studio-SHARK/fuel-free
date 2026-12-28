import type { DatabaseSync } from 'node:sqlite'
import type { CostStatus, Usage } from './accounting.js'
import { totals } from './accounting.js'
import type { ActivityFilter, ActivityPeriod } from './activity.js'
import { localStart } from './activity.js'
import type { FuelStore } from './store.js'

export type IncrementalMode = 'off' | 'shadow' | 'candidate'

export interface IncrementalDiagnostics {
  mode: IncrementalMode
  syncs: number
  rebuilds: number
  caughtUpRows: number
  candidateHits: number
  fallbacks: number
  mismatches: number
  lastFallbackReason: string | null
  lastMismatch: string | null
}

type UsageRow = ReturnType<FuelStore['usageBetween']>[number]
type Totals = ReturnType<typeof totals>

interface Acc {
  callCount: number
  reportedCalls: number
  missingUsage: number
  unpricedCalls: number
  partialPricedCalls: number
  legacyPricedCalls: number
  uncached: number
  output: number
  read: number
  write: number
  reasoning: number
  total: number
  writeReportedCalls: number
  cacheReportedCalls: number
  cachePrompt: number
  reasoningReportedCalls: number
  knownUsd: number
}

interface RouteHourDelta extends Acc {
  hourAt: number
  provider: string
  model: string
  minAt: number
  minRowId: number
}

interface SessionHourDelta extends Acc {
  hourAt: number
  provider: string
  model: string
  session: string
  firstAt: number
  firstRowId: number
  lastAt: number
  lastRowId: number
  lastModel: string
  taskAt: number | null
  taskRowId: number | null
  taskTurn: number | null
  taskModel: string | null
  dropAt: number | null
  dropRowId: number | null
  dropTurn: number | null
  growthAt: number | null
  growthRowId: number | null
  growthTurn: number | null
}

interface RawRow {
  rowid: number
  at: number
  session: string
  turn: number
  provider: string
  model: string
  hitDrop: number
  growth: number | null
  usage: Usage | null
  usd: number | null
  knownUsd: number | null
  costStatus?: CostStatus
}

const HOUR = 3_600_000
const DAY = 86_400_000
const SCHEMA_VERSION = 3
const BATCH_SIZE = 2048

function emptyAcc(): Acc {
  return {
    callCount: 0, reportedCalls: 0, missingUsage: 0, unpricedCalls: 0, partialPricedCalls: 0, legacyPricedCalls: 0,
    uncached: 0, output: 0, read: 0, write: 0, reasoning: 0, total: 0,
    writeReportedCalls: 0, cacheReportedCalls: 0, cachePrompt: 0,
    reasoningReportedCalls: 0, knownUsd: 0,
  }
}

function addRowToAcc(acc: Acc, usage: Usage | null, usd: number | null, knownUsd?: number | null, costStatus?: CostStatus) {
  acc.callCount++
  if (usd === null) {
    acc.unpricedCalls++
    if (costStatus === 'partial' || (costStatus === undefined && typeof knownUsd === 'number' && Number.isFinite(knownUsd) && knownUsd >= 0)) {
      acc.partialPricedCalls++
      if (typeof knownUsd === 'number' && Number.isFinite(knownUsd) && knownUsd >= 0) acc.knownUsd += knownUsd
    }
  } else {
    acc.knownUsd += usd
    if (costStatus === undefined) acc.legacyPricedCalls++
  }
  if (!usage) { acc.missingUsage++; return }
  acc.reportedCalls++
  acc.uncached += usage.uncached
  acc.output += usage.output
  acc.total += usage.total
  if (usage.write !== null) acc.writeReportedCalls++
  acc.write += usage.write ?? 0
  if (usage.read !== null) {
    acc.cacheReportedCalls++
    acc.cachePrompt += usage.prompt
    acc.read += usage.read
  }
  if (usage.reasoning !== null) {
    acc.reasoning += usage.reasoning
    acc.reasoningReportedCalls++
  }
}

function mergeAcc(target: Acc, source: Acc) {
  target.callCount += source.callCount
  target.reportedCalls += source.reportedCalls
  target.missingUsage += source.missingUsage
  target.unpricedCalls += source.unpricedCalls
  target.partialPricedCalls += source.partialPricedCalls
  target.legacyPricedCalls += source.legacyPricedCalls
  target.uncached += source.uncached
  target.output += source.output
  target.read += source.read
  target.write += source.write
  target.reasoning += source.reasoning
  target.total += source.total
  target.writeReportedCalls += source.writeReportedCalls
  target.cacheReportedCalls += source.cacheReportedCalls
  target.cachePrompt += source.cachePrompt
  target.reasoningReportedCalls += source.reasoningReportedCalls
  target.knownUsd += source.knownUsd
}

function finalizeAcc(acc: Acc): Totals {
  return {
    callCount: acc.callCount,
    reportedCalls: acc.reportedCalls,
    missingUsage: acc.missingUsage,
    unpricedCalls: acc.unpricedCalls,
    partialPricedCalls: acc.partialPricedCalls,
    legacyPricedCalls: acc.legacyPricedCalls,
    uncached: acc.uncached,
    output: acc.output,
    read: acc.read,
    write: acc.write,
    reasoning: acc.reasoning,
    total: acc.total,
    writeReportedCalls: acc.writeReportedCalls,
    cacheReportedCalls: acc.cacheReportedCalls,
    cachePrompt: acc.cachePrompt,
    cacheHitRate: acc.cachePrompt ? acc.read / acc.cachePrompt : null,
    reasoningReportedCalls: acc.reasoningReportedCalls,
    knownUsd: acc.knownUsd,
    estimatedUsd: acc.callCount > 0 && acc.unpricedCalls === 0 ? acc.knownUsd : null,
  }
}

function earlier(aAt: number, aRow: number, bAt: number, bRow: number) {
  return aAt < bAt || (aAt === bAt && aRow < bRow)
}

function later(aAt: number, aRow: number, bAt: number, bRow: number) {
  return aAt > bAt || (aAt === bAt && aRow > bRow)
}

function parseRawRow(row: { rowid: number; at: number; session: string; turn: number; data: string }): RawRow {
  const data = JSON.parse(row.data) as {
    provider?: string; model?: string; hitDrop?: boolean | number
    contextGrowth?: number | null; usage?: Usage | null; usd?: number | null
    knownUsd?: number | null; costStatus?: CostStatus
  }
  return {
    rowid: Number(row.rowid),
    at: Number(row.at),
    session: row.session,
    turn: Number(row.turn),
    provider: data.provider ?? '',
    model: data.model ?? '',
    hitDrop: data.hitDrop ? 1 : 0,
    growth: data.contextGrowth ?? null,
    usage: data.usage ?? null,
    usd: data.usd ?? null,
    knownUsd: data.knownUsd ?? null,
    costStatus: data.costStatus,
  }
}

export class IncrementalMismatchError extends Error {
  constructor(message: string, readonly detail: unknown) {
    super(message)
    this.name = 'IncrementalMismatchError'
  }
}

export function resolveIncrementalMode(explicit?: IncrementalMode): IncrementalMode {
  if (explicit === 'off' || explicit === 'shadow' || explicit === 'candidate') return explicit
  const env = process.env.DSH_FUEL_INCREMENTAL
  if (env === 'shadow' || env === 'candidate') return env
  return 'off'
}

// Persistent UTC-hour incremental rollup over the authoritative `events` table.
// - Zero schema changes to `events` or `settings`.
// - Zero AFTER INSERT triggers (avoids per-insert write amplification).
// - AFTER UPDATE / AFTER DELETE triggers mark `dirty = 1` inside the same SQLite transaction.
// - Lazy catch-up reads only `rowid > last_rowid` in bounded 2048-row chunks.
// - Queries combine full UTC hour buckets with exact millisecond edge scans, falling back
//   cleanly to raw scanning on active transactions, read-only stores, or non-hour timezone offsets.
export class IncrementalRollup {
  private initialized = false
  private stmts?: {
    getMeta: ReturnType<DatabaseSync['prepare']>
    setMeta: ReturnType<DatabaseSync['prepare']>
    rawAfterRowId: ReturnType<DatabaseSync['prepare']>
    rawRange: ReturnType<DatabaseSync['prepare']>
    upsertRoute: ReturnType<DatabaseSync['prepare']>
    upsertSession: ReturnType<DatabaseSync['prepare']>
    selectRouteHours: ReturnType<DatabaseSync['prepare']>
    sumRouteHours: ReturnType<DatabaseSync['prepare']>
    groupSessionsAll: ReturnType<DatabaseSync['prepare']>
    groupSessionsModel: ReturnType<DatabaseSync['prepare']>
  }
  readonly diagnostics: IncrementalDiagnostics

  constructor(private readonly db: DatabaseSync, mode: IncrementalMode) {
    this.diagnostics = {
      mode,
      syncs: 0,
      rebuilds: 0,
      caughtUpRows: 0,
      candidateHits: 0,
      fallbacks: 0,
      mismatches: 0,
      lastFallbackReason: null,
      lastMismatch: null,
    }
  }

  private ensureInitialized() {
    if (this.initialized) return
    const existingMeta = this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'fuel_rollup_meta'").get()
    if (existingMeta) {
      const row = this.db.prepare('SELECT version FROM fuel_rollup_meta WHERE id = 1').get() as { version?: number } | undefined
      if (!row || Number(row.version) !== SCHEMA_VERSION) {
        this.db.exec(`
          DROP TABLE IF EXISTS fuel_rollup_route_hour;
          DROP TABLE IF EXISTS fuel_rollup_session_hour;
          UPDATE fuel_rollup_meta SET version = ${SCHEMA_VERSION}, last_rowid = 0, dirty = 1 WHERE id = 1;
        `)
      }
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS fuel_rollup_meta (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        version INTEGER NOT NULL,
        last_rowid INTEGER NOT NULL,
        dirty INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS fuel_rollup_route_hour (
        hour_at INTEGER NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        min_at INTEGER NOT NULL,
        min_rowid INTEGER NOT NULL,
        call_count INTEGER NOT NULL,
        reported_calls INTEGER NOT NULL,
        missing_usage INTEGER NOT NULL,
        unpriced_calls INTEGER NOT NULL,
        partial_priced_calls INTEGER NOT NULL,
        legacy_priced_calls INTEGER NOT NULL,
        uncached INTEGER NOT NULL,
        output INTEGER NOT NULL,
        read_tokens INTEGER NOT NULL,
        write_tokens INTEGER NOT NULL,
        reasoning_tokens INTEGER NOT NULL,
        total INTEGER NOT NULL,
        write_reported INTEGER NOT NULL,
        cache_reported INTEGER NOT NULL,
        cache_prompt INTEGER NOT NULL,
        reasoning_reported INTEGER NOT NULL,
        known_usd REAL NOT NULL,
        PRIMARY KEY (hour_at, provider, model)
      );
      CREATE TABLE IF NOT EXISTS fuel_rollup_session_hour (
        hour_at INTEGER NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        session TEXT NOT NULL,
        first_at INTEGER NOT NULL,
        first_rowid INTEGER NOT NULL,
        last_at INTEGER NOT NULL,
        last_rowid INTEGER NOT NULL,
        last_model TEXT NOT NULL,
        task_at INTEGER,
        task_rowid INTEGER,
        task_turn INTEGER,
        task_model TEXT,
        drop_at INTEGER,
        drop_rowid INTEGER,
        drop_turn INTEGER,
        growth_at INTEGER,
        growth_rowid INTEGER,
        growth_turn INTEGER,
        call_count INTEGER NOT NULL,
        reported_calls INTEGER NOT NULL,
        missing_usage INTEGER NOT NULL,
        unpriced_calls INTEGER NOT NULL,
        partial_priced_calls INTEGER NOT NULL,
        legacy_priced_calls INTEGER NOT NULL,
        uncached INTEGER NOT NULL,
        output INTEGER NOT NULL,
        read_tokens INTEGER NOT NULL,
        write_tokens INTEGER NOT NULL,
        reasoning_tokens INTEGER NOT NULL,
        total INTEGER NOT NULL,
        write_reported INTEGER NOT NULL,
        cache_reported INTEGER NOT NULL,
        cache_prompt INTEGER NOT NULL,
        reasoning_reported INTEGER NOT NULL,
        known_usd REAL NOT NULL,
        PRIMARY KEY (hour_at, provider, model, session)
      );
      CREATE TRIGGER IF NOT EXISTS fuel_rollup_events_au
      AFTER UPDATE ON events
      BEGIN
        UPDATE fuel_rollup_meta SET dirty = 1 WHERE id = 1;
      END;
      CREATE TRIGGER IF NOT EXISTS fuel_rollup_events_ad
      AFTER DELETE ON events
      BEGIN
        UPDATE fuel_rollup_meta SET dirty = 1 WHERE id = 1;
      END;
      INSERT OR IGNORE INTO fuel_rollup_meta (id, version, last_rowid, dirty)
      VALUES (1, ${SCHEMA_VERSION}, 0, 1);
    `)
    this.stmts = {
      getMeta: this.db.prepare('SELECT version, last_rowid, dirty FROM fuel_rollup_meta WHERE id = 1'),
      setMeta: this.db.prepare('UPDATE fuel_rollup_meta SET version = ?, last_rowid = ?, dirty = ? WHERE id = 1'),
      rawAfterRowId: this.db.prepare(
        "SELECT rowid, at, session, turn, data FROM events WHERE rowid > ? AND kind = 'call' ORDER BY rowid LIMIT ?"
      ),
      rawRange: this.db.prepare(
        "SELECT rowid, at, session, turn, data FROM events WHERE kind = 'call' AND at BETWEEN ? AND ? ORDER BY at, rowid"
      ),
      upsertRoute: this.db.prepare(`
        INSERT INTO fuel_rollup_route_hour (
          hour_at, provider, model, min_at, min_rowid,
          call_count, reported_calls, missing_usage, unpriced_calls, partial_priced_calls, legacy_priced_calls,
          uncached, output, read_tokens, write_tokens, reasoning_tokens, total,
          write_reported, cache_reported, cache_prompt, reasoning_reported, known_usd
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(hour_at, provider, model) DO UPDATE SET
          min_rowid = CASE
            WHEN excluded.min_at < min_at OR (excluded.min_at = min_at AND excluded.min_rowid < min_rowid)
            THEN excluded.min_rowid ELSE min_rowid END,
          min_at = CASE WHEN excluded.min_at < min_at THEN excluded.min_at ELSE min_at END,
          call_count = call_count + excluded.call_count,
          reported_calls = reported_calls + excluded.reported_calls,
          missing_usage = missing_usage + excluded.missing_usage,
          unpriced_calls = unpriced_calls + excluded.unpriced_calls,
          partial_priced_calls = partial_priced_calls + excluded.partial_priced_calls,
          legacy_priced_calls = legacy_priced_calls + excluded.legacy_priced_calls,
          uncached = uncached + excluded.uncached,
          output = output + excluded.output,
          read_tokens = read_tokens + excluded.read_tokens,
          write_tokens = write_tokens + excluded.write_tokens,
          reasoning_tokens = reasoning_tokens + excluded.reasoning_tokens,
          total = total + excluded.total,
          write_reported = write_reported + excluded.write_reported,
          cache_reported = cache_reported + excluded.cache_reported,
          cache_prompt = cache_prompt + excluded.cache_prompt,
          reasoning_reported = reasoning_reported + excluded.reasoning_reported,
          known_usd = known_usd + excluded.known_usd
      `),
      upsertSession: this.db.prepare(`
        INSERT INTO fuel_rollup_session_hour (
          hour_at, provider, model, session,
          first_at, first_rowid, last_at, last_rowid, last_model,
          task_at, task_rowid, task_turn, task_model,
          drop_at, drop_rowid, drop_turn,
          growth_at, growth_rowid, growth_turn,
          call_count, reported_calls, missing_usage, unpriced_calls, partial_priced_calls, legacy_priced_calls,
          uncached, output, read_tokens, write_tokens, reasoning_tokens, total,
          write_reported, cache_reported, cache_prompt, reasoning_reported, known_usd
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(hour_at, provider, model, session) DO UPDATE SET
          first_rowid = CASE
            WHEN excluded.first_at < first_at OR (excluded.first_at = first_at AND excluded.first_rowid < first_rowid)
            THEN excluded.first_rowid ELSE first_rowid END,
          first_at = CASE WHEN excluded.first_at < first_at THEN excluded.first_at ELSE first_at END,
          last_model = CASE
            WHEN excluded.last_at > last_at OR (excluded.last_at = last_at AND excluded.last_rowid > last_rowid)
            THEN excluded.last_model ELSE last_model END,
          last_rowid = CASE
            WHEN excluded.last_at > last_at OR (excluded.last_at = last_at AND excluded.last_rowid > last_rowid)
            THEN excluded.last_rowid ELSE last_rowid END,
          last_at = CASE WHEN excluded.last_at > last_at THEN excluded.last_at ELSE last_at END,
          task_turn = CASE
            WHEN excluded.task_at IS NOT NULL AND (task_at IS NULL OR excluded.task_at > task_at OR (excluded.task_at = task_at AND excluded.task_rowid > task_rowid))
            THEN excluded.task_turn ELSE task_turn END,
          task_model = CASE
            WHEN excluded.task_at IS NOT NULL AND (task_at IS NULL OR excluded.task_at > task_at OR (excluded.task_at = task_at AND excluded.task_rowid > task_rowid))
            THEN excluded.task_model ELSE task_model END,
          task_rowid = CASE
            WHEN excluded.task_at IS NOT NULL AND (task_at IS NULL OR excluded.task_at > task_at OR (excluded.task_at = task_at AND excluded.task_rowid > task_rowid))
            THEN excluded.task_rowid ELSE task_rowid END,
          task_at = CASE
            WHEN excluded.task_at IS NOT NULL AND (task_at IS NULL OR excluded.task_at > task_at)
            THEN excluded.task_at ELSE task_at END,
          drop_turn = CASE
            WHEN excluded.drop_at IS NOT NULL AND (drop_at IS NULL OR excluded.drop_at > drop_at OR (excluded.drop_at = drop_at AND excluded.drop_rowid > drop_rowid))
            THEN excluded.drop_turn ELSE drop_turn END,
          drop_rowid = CASE
            WHEN excluded.drop_at IS NOT NULL AND (drop_at IS NULL OR excluded.drop_at > drop_at OR (excluded.drop_at = drop_at AND excluded.drop_rowid > drop_rowid))
            THEN excluded.drop_rowid ELSE drop_rowid END,
          drop_at = CASE
            WHEN excluded.drop_at IS NOT NULL AND (drop_at IS NULL OR excluded.drop_at > drop_at)
            THEN excluded.drop_at ELSE drop_at END,
          growth_turn = CASE
            WHEN excluded.growth_at IS NOT NULL AND (growth_at IS NULL OR excluded.growth_at > growth_at OR (excluded.growth_at = growth_at AND excluded.growth_rowid > growth_rowid))
            THEN excluded.growth_turn ELSE growth_turn END,
          growth_rowid = CASE
            WHEN excluded.growth_at IS NOT NULL AND (growth_at IS NULL OR excluded.growth_at > growth_at OR (excluded.growth_at = growth_at AND excluded.growth_rowid > growth_rowid))
            THEN excluded.growth_rowid ELSE growth_rowid END,
          growth_at = CASE
            WHEN excluded.growth_at IS NOT NULL AND (growth_at IS NULL OR excluded.growth_at > growth_at)
            THEN excluded.growth_at ELSE growth_at END,
          call_count = call_count + excluded.call_count,
          reported_calls = reported_calls + excluded.reported_calls,
          missing_usage = missing_usage + excluded.missing_usage,
          unpriced_calls = unpriced_calls + excluded.unpriced_calls,
          partial_priced_calls = partial_priced_calls + excluded.partial_priced_calls,
          legacy_priced_calls = legacy_priced_calls + excluded.legacy_priced_calls,
          uncached = uncached + excluded.uncached,
          output = output + excluded.output,
          read_tokens = read_tokens + excluded.read_tokens,
          write_tokens = write_tokens + excluded.write_tokens,
          reasoning_tokens = reasoning_tokens + excluded.reasoning_tokens,
          total = total + excluded.total,
          write_reported = write_reported + excluded.write_reported,
          cache_reported = cache_reported + excluded.cache_reported,
          cache_prompt = cache_prompt + excluded.cache_prompt,
          reasoning_reported = reasoning_reported + excluded.reasoning_reported,
          known_usd = known_usd + excluded.known_usd
      `),
      selectRouteHours: this.db.prepare(
        'SELECT * FROM fuel_rollup_route_hour WHERE hour_at >= ? AND hour_at < ? ORDER BY hour_at'
      ),
      sumRouteHours: this.db.prepare(`
        SELECT
          coalesce(SUM(call_count), 0) AS call_count,
          coalesce(SUM(reported_calls), 0) AS reported_calls,
          coalesce(SUM(missing_usage), 0) AS missing_usage,
          coalesce(SUM(unpriced_calls), 0) AS unpriced_calls,
          coalesce(SUM(partial_priced_calls), 0) AS partial_priced_calls,
          coalesce(SUM(legacy_priced_calls), 0) AS legacy_priced_calls,
          coalesce(SUM(uncached), 0) AS uncached,
          coalesce(SUM(output), 0) AS output,
          coalesce(SUM(read_tokens), 0) AS read_tokens,
          coalesce(SUM(write_tokens), 0) AS write_tokens,
          coalesce(SUM(reasoning_tokens), 0) AS reasoning_tokens,
          coalesce(SUM(total), 0) AS total,
          coalesce(SUM(write_reported), 0) AS write_reported,
          coalesce(SUM(cache_reported), 0) AS cache_reported,
          coalesce(SUM(cache_prompt), 0) AS cache_prompt,
          coalesce(SUM(reasoning_reported), 0) AS reasoning_reported,
          coalesce(SUM(known_usd), 0.0) AS known_usd
        FROM fuel_rollup_route_hour
        WHERE hour_at >= ? AND hour_at < ?
      `),
      groupSessionsAll: this.db.prepare(`
        SELECT
          session,
          MIN(printf('%016d:%012d', first_at, first_rowid)) AS first_key,
          MAX(printf('%016d:%012d:%s', last_at, last_rowid, last_model)) AS last_key,
          MAX(CASE WHEN task_at IS NOT NULL THEN printf('%016d:%012d:%d:%s', task_at, task_rowid, task_turn, task_model) END) AS task_key,
          MAX(CASE WHEN drop_at IS NOT NULL THEN printf('%016d:%012d:%d', drop_at, drop_rowid, drop_turn) END) AS drop_key,
          MAX(CASE WHEN growth_at IS NOT NULL THEN printf('%016d:%012d:%d', growth_at, growth_rowid, growth_turn) END) AS growth_key,
          SUM(call_count) AS call_count,
          SUM(reported_calls) AS reported_calls,
          SUM(missing_usage) AS missing_usage,
          SUM(unpriced_calls) AS unpriced_calls,
          SUM(partial_priced_calls) AS partial_priced_calls,
          SUM(legacy_priced_calls) AS legacy_priced_calls,
          SUM(uncached) AS uncached,
          SUM(output) AS output,
          SUM(read_tokens) AS read_tokens,
          SUM(write_tokens) AS write_tokens,
          SUM(reasoning_tokens) AS reasoning_tokens,
          SUM(total) AS total,
          SUM(write_reported) AS write_reported,
          SUM(cache_reported) AS cache_reported,
          SUM(cache_prompt) AS cache_prompt,
          SUM(reasoning_reported) AS reasoning_reported,
          SUM(known_usd) AS known_usd
        FROM fuel_rollup_session_hour
        WHERE hour_at >= ? AND hour_at < ?
        GROUP BY session
      `),
      groupSessionsModel: this.db.prepare(`
        SELECT
          session,
          MIN(printf('%016d:%012d', first_at, first_rowid)) AS first_key,
          MAX(printf('%016d:%012d:%s', last_at, last_rowid, last_model)) AS last_key,
          MAX(CASE WHEN task_at IS NOT NULL THEN printf('%016d:%012d:%d:%s', task_at, task_rowid, task_turn, task_model) END) AS task_key,
          MAX(CASE WHEN drop_at IS NOT NULL THEN printf('%016d:%012d:%d', drop_at, drop_rowid, drop_turn) END) AS drop_key,
          MAX(CASE WHEN growth_at IS NOT NULL THEN printf('%016d:%012d:%d', growth_at, growth_rowid, growth_turn) END) AS growth_key,
          SUM(call_count) AS call_count,
          SUM(reported_calls) AS reported_calls,
          SUM(missing_usage) AS missing_usage,
          SUM(unpriced_calls) AS unpriced_calls,
          SUM(partial_priced_calls) AS partial_priced_calls,
          SUM(legacy_priced_calls) AS legacy_priced_calls,
          SUM(uncached) AS uncached,
          SUM(output) AS output,
          SUM(read_tokens) AS read_tokens,
          SUM(write_tokens) AS write_tokens,
          SUM(reasoning_tokens) AS reasoning_tokens,
          SUM(total) AS total,
          SUM(write_reported) AS write_reported,
          SUM(cache_reported) AS cache_reported,
          SUM(cache_prompt) AS cache_prompt,
          SUM(reasoning_reported) AS reasoning_reported,
          SUM(known_usd) AS known_usd
        FROM fuel_rollup_session_hour
        WHERE hour_at >= ? AND hour_at < ? AND (provider || '/' || model) = ?
        GROUP BY session
      `),
    }
    this.initialized = true
  }

  private accumulateIntoDeltas(
    rawRows: { rowid: number; at: number; session: string; turn: number; data: string }[],
    routeDeltas: Map<string, RouteHourDelta>,
    sessionDeltas: Map<string, SessionHourDelta>,
  ) {
    let maxRowId = 0
    for (let i = 0; i < rawRows.length; i++) {
      const r = parseRawRow(rawRows[i])
      if (r.rowid > maxRowId) maxRowId = r.rowid
      const hourAt = Math.floor(r.at / HOUR) * HOUR

      const rKey = hourAt + '\0' + r.provider + '\0' + r.model
      let rd = routeDeltas.get(rKey)
      if (!rd) {
        rd = { ...emptyAcc(), hourAt, provider: r.provider, model: r.model, minAt: r.at, minRowId: r.rowid }
        routeDeltas.set(rKey, rd)
      } else if (earlier(r.at, r.rowid, rd.minAt, rd.minRowId)) {
        rd.minAt = r.at
        rd.minRowId = r.rowid
      }
      addRowToAcc(rd, r.usage, r.usd, r.knownUsd, r.costStatus)

      const sKey = rKey + '\0' + r.session
      let sd = sessionDeltas.get(sKey)
      if (!sd) {
        sd = {
          ...emptyAcc(),
          hourAt, provider: r.provider, model: r.model, session: r.session,
          firstAt: r.at, firstRowId: r.rowid,
          lastAt: r.at, lastRowId: r.rowid, lastModel: r.model,
          taskAt: null, taskRowId: null, taskTurn: null, taskModel: null,
          dropAt: null, dropRowId: null, dropTurn: null,
          growthAt: null, growthRowId: null, growthTurn: null,
        }
        sessionDeltas.set(sKey, sd)
      } else {
        if (earlier(r.at, r.rowid, sd.firstAt, sd.firstRowId)) {
          sd.firstAt = r.at
          sd.firstRowId = r.rowid
        }
        if (later(r.at, r.rowid, sd.lastAt, sd.lastRowId)) {
          sd.lastAt = r.at
          sd.lastRowId = r.rowid
          sd.lastModel = r.model
        }
      }
      if (r.turn > 0 && (sd.taskAt === null || later(r.at, r.rowid, sd.taskAt, sd.taskRowId!))) {
        sd.taskAt = r.at
        sd.taskRowId = r.rowid
        sd.taskTurn = r.turn
        sd.taskModel = r.model
      }
      if (r.hitDrop && (sd.dropAt === null || later(r.at, r.rowid, sd.dropAt, sd.dropRowId!))) {
        sd.dropAt = r.at
        sd.dropRowId = r.rowid
        sd.dropTurn = r.turn
      }
      if (r.growth !== null && r.growth >= 0.35 && (sd.growthAt === null || later(r.at, r.rowid, sd.growthAt, sd.growthRowId!))) {
        sd.growthAt = r.at
        sd.growthRowId = r.rowid
        sd.growthTurn = r.turn
      }
      addRowToAcc(sd, r.usage, r.usd, r.knownUsd, r.costStatus)
    }
    return maxRowId
  }

  private flushDeltas(routeDeltas: Map<string, RouteHourDelta>, sessionDeltas: Map<string, SessionHourDelta>) {
    const stmts = this.stmts!
    for (const d of routeDeltas.values()) {
      stmts.upsertRoute.run(
        d.hourAt, d.provider, d.model, d.minAt, d.minRowId,
        d.callCount, d.reportedCalls, d.missingUsage, d.unpricedCalls, d.partialPricedCalls, d.legacyPricedCalls,
        d.uncached, d.output, d.read, d.write, d.reasoning, d.total,
        d.writeReportedCalls, d.cacheReportedCalls, d.cachePrompt, d.reasoningReportedCalls, d.knownUsd,
      )
    }
    for (const d of sessionDeltas.values()) {
      stmts.upsertSession.run(
        d.hourAt, d.provider, d.model, d.session,
        d.firstAt, d.firstRowId, d.lastAt, d.lastRowId, d.lastModel,
        d.taskAt, d.taskRowId, d.taskTurn, d.taskModel,
        d.dropAt, d.dropRowId, d.dropTurn,
        d.growthAt, d.growthRowId, d.growthTurn,
        d.callCount, d.reportedCalls, d.missingUsage, d.unpricedCalls, d.partialPricedCalls, d.legacyPricedCalls,
        d.uncached, d.output, d.read, d.write, d.reasoning, d.total,
        d.writeReportedCalls, d.cacheReportedCalls, d.cachePrompt, d.reasoningReportedCalls, d.knownUsd,
      )
    }
    routeDeltas.clear()
    sessionDeltas.clear()
  }

  sync(): boolean {
    if (this.db.isTransaction) {
      this.diagnostics.fallbacks++
      this.diagnostics.lastFallbackReason = 'active-transaction'
      return false
    }
    try {
      this.ensureInitialized()
      const stmts = this.stmts!
      const meta = stmts.getMeta.get() as unknown as { version: number; last_rowid: number; dirty: number }
      let lastRowId = Number(meta.last_rowid)
      const needsRebuild = Number(meta.dirty) !== 0 || Number(meta.version) !== SCHEMA_VERSION

      // Fast path: check if there are any new call rows before starting a write transaction.
      if (!needsRebuild) {
        const probe = stmts.rawAfterRowId.all(lastRowId, 1) as unknown as { rowid: number }[]
        if (!probe.length) return true
      }

      this.db.exec('BEGIN IMMEDIATE')
      try {
        const locked = stmts.getMeta.get() as unknown as { version: number; last_rowid: number; dirty: number }
        lastRowId = Number(locked.last_rowid)
        const rebuild = Number(locked.dirty) !== 0 || Number(locked.version) !== SCHEMA_VERSION
        if (rebuild) {
          this.db.exec('DELETE FROM fuel_rollup_route_hour; DELETE FROM fuel_rollup_session_hour;')
          lastRowId = 0
          this.diagnostics.rebuilds++
        }
        const routeDeltas = new Map<string, RouteHourDelta>()
        const sessionDeltas = new Map<string, SessionHourDelta>()
        let processed = 0
        while (true) {
          const batch = stmts.rawAfterRowId.all(lastRowId, BATCH_SIZE) as unknown as {
            rowid: number; at: number; session: string; turn: number; data: string
          }[]
          if (!batch.length) break
          lastRowId = this.accumulateIntoDeltas(batch, routeDeltas, sessionDeltas)
          processed += batch.length
          if (routeDeltas.size >= 4096 || sessionDeltas.size >= 8192) {
            this.flushDeltas(routeDeltas, sessionDeltas)
          }
          if (batch.length < BATCH_SIZE) break
        }
        if (routeDeltas.size || sessionDeltas.size) {
          this.flushDeltas(routeDeltas, sessionDeltas)
        }
        stmts.setMeta.run(SCHEMA_VERSION, lastRowId, 0)
        this.db.exec('COMMIT')
        this.diagnostics.syncs++
        this.diagnostics.caughtUpRows += processed
        return true
      } catch (err) {
        if (this.db.isTransaction) this.db.exec('ROLLBACK')
        throw err
      }
    } catch (err) {
      this.diagnostics.fallbacks++
      this.diagnostics.lastFallbackReason = err instanceof Error ? err.message : String(err)
      return false
    }
  }

  private rawRowsIn(since: number, until: number): RawRow[] {
    if (since > until) return []
    const rows = this.stmts!.rawRange.all(since, until) as unknown as {
      rowid: number; at: number; session: string; turn: number; data: string
    }[]
    const out: RawRow[] = new Array(rows.length)
    for (let i = 0; i < rows.length; i++) out[i] = parseRawRow(rows[i])
    return out
  }

  private alignedBounds(since: number, until: number) {
    if (since > until) return { alignedStart: 0, alignedEnd: 0, hasMiddle: false }
    const alignedStart = Math.ceil(since / HOUR) * HOUR
    const alignedEnd = Math.floor((until + 1) / HOUR) * HOUR
    return { alignedStart, alignedEnd, hasMiddle: alignedStart < alignedEnd }
  }

  private routeRowToAcc(row: Record<string, unknown>): Acc {
    return {
      callCount: Number(row.call_count),
      reportedCalls: Number(row.reported_calls),
      missingUsage: Number(row.missing_usage),
      unpricedCalls: Number(row.unpriced_calls),
      partialPricedCalls: Number(row.partial_priced_calls),
      legacyPricedCalls: Number(row.legacy_priced_calls),
      uncached: Number(row.uncached),
      output: Number(row.output),
      read: Number(row.read_tokens),
      write: Number(row.write_tokens),
      reasoning: Number(row.reasoning_tokens),
      total: Number(row.total),
      writeReportedCalls: Number(row.write_reported),
      cacheReportedCalls: Number(row.cache_reported),
      cachePrompt: Number(row.cache_prompt),
      reasoningReportedCalls: Number(row.reasoning_reported),
      knownUsd: Number(row.known_usd),
    }
  }

  // Exact totals for a closed timestamp window [since, until] without loading all rows.
  totalsBetween(since: number, until: number, synced = false): Totals | null {
    if (!synced && !this.sync()) return null
    const acc = emptyAcc()
    if (since > until) return finalizeAcc(acc)
    const { alignedStart, alignedEnd, hasMiddle } = this.alignedBounds(since, until)
    if (!hasMiddle) {
      for (const r of this.rawRowsIn(since, until)) addRowToAcc(acc, r.usage, r.usd, r.knownUsd, r.costStatus)
      return finalizeAcc(acc)
    }
    if (since < alignedStart) {
      for (const r of this.rawRowsIn(since, alignedStart - 1)) addRowToAcc(acc, r.usage, r.usd, r.knownUsd, r.costStatus)
    }
    const mid = this.stmts!.sumRouteHours.get(alignedStart, alignedEnd) as unknown as Record<string, unknown> | undefined
    if (mid && Number(mid.call_count) > 0) mergeAcc(acc, this.routeRowToAcc(mid))
    if (alignedEnd <= until) {
      for (const r of this.rawRowsIn(alignedEnd, until)) addRowToAcc(acc, r.usage, r.usd, r.knownUsd, r.costStatus)
    }
    return finalizeAcc(acc)
  }

  queryActivity(period: ActivityPeriod, now: number, cutoff: number, filter: ActivityFilter = {}, synced = false) {
    if (!synced && !this.sync()) return null
    const start = localStart(now, period)
    const since = Math.max(start, cutoff)
    const until = now

    // Verify local day/hour boundaries align to whole UTC hours (guards half-hour timezones like +05:30).
    if (localStart(now, 'day') % HOUR !== 0 || localStart(since, 'day') % HOUR !== 0) {
      this.diagnostics.fallbacks++
      this.diagnostics.lastFallbackReason = 'non-hour-timezone-offset'
      return null
    }

    const { alignedStart, alignedEnd, hasMiddle } = this.alignedBounds(since, until)
    let leftRaw: RawRow[] = []
    let rightRaw: RawRow[] = []
    let midRouteRows: Record<string, unknown>[] = []

    if (since <= until) {
      if (!hasMiddle) {
        leftRaw = this.rawRowsIn(since, until)
      } else {
        if (since < alignedStart) leftRaw = this.rawRowsIn(since, alignedStart - 1)
        midRouteRows = this.stmts!.selectRouteHours.all(alignedStart, alignedEnd) as unknown as Record<string, unknown>[]
        if (alignedEnd <= until) rightRaw = this.rawRowsIn(alignedEnd, until)
      }
    }

    const routeSet = new Set<string>()
    const modelMap = new Map<string, { model: string; minAt: number; minRowId: number; acc: Acc }>()
    const totalAcc = emptyAcc()
    let firstFilteredAt: number | null = null

    const feedRouteRaw = (r: RawRow) => {
      const route = r.provider + '/' + r.model
      routeSet.add(route)
      if (filter.model && route !== filter.model) return
      if (firstFilteredAt === null || r.at < firstFilteredAt) firstFilteredAt = r.at
      addRowToAcc(totalAcc, r.usage, r.usd, r.knownUsd, r.costStatus)
      let entry = modelMap.get(route)
      if (!entry) {
        entry = { model: route, minAt: r.at, minRowId: r.rowid, acc: emptyAcc() }
        modelMap.set(route, entry)
      } else if (earlier(r.at, r.rowid, entry.minAt, entry.minRowId)) {
        entry.minAt = r.at
        entry.minRowId = r.rowid
      }
      addRowToAcc(entry.acc, r.usage, r.usd, r.knownUsd, r.costStatus)
    }

    for (let i = 0; i < leftRaw.length; i++) feedRouteRaw(leftRaw[i])
    for (let i = 0; i < midRouteRows.length; i++) {
      const row = midRouteRows[i]
      const route = String(row.provider) + '/' + String(row.model)
      routeSet.add(route)
      if (filter.model && route !== filter.model) continue
      const minAt = Number(row.min_at), minRowId = Number(row.min_rowid)
      if (firstFilteredAt === null || minAt < firstFilteredAt) firstFilteredAt = minAt
      const acc = this.routeRowToAcc(row)
      mergeAcc(totalAcc, acc)
      let entry = modelMap.get(route)
      if (!entry) {
        entry = { model: route, minAt, minRowId, acc: emptyAcc() }
        modelMap.set(route, entry)
      } else if (earlier(minAt, minRowId, entry.minAt, entry.minRowId)) {
        entry.minAt = minAt
        entry.minRowId = minRowId
      }
      mergeAcc(entry.acc, acc)
    }
    for (let i = 0; i < rightRaw.length; i++) feedRouteRaw(rightRaw[i])

    const routes = [...routeSet].sort()
    const first = period === 'all' ? (firstFilteredAt ?? now) : since
    const firstDayStart = localStart(first, 'day')
    if (firstDayStart % HOUR !== 0) {
      this.diagnostics.fallbacks++
      this.diagnostics.lastFallbackReason = 'non-hour-first-day-offset'
      return null
    }
    const days = period === 'all' && now - first > 45 * DAY ? 7 : 1
    const hourly = period === 'day'

    // Build bucket schedule and assign all hour rows + edge raw rows in a single linear pass.
    const bucketDefs: { at: number; next: number; acc: Acc }[] = []
    let selectedBucket: number | null = null
    let selectedRange: [number, number] = [since, until]

    for (let at = firstDayStart; at <= now;) {
      const d = new Date(at)
      const next = hourly ? at + HOUR : new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime()
      if (next % HOUR !== 0) {
        this.diagnostics.fallbacks++
        this.diagnostics.lastFallbackReason = 'non-hour-bucket-boundary'
        return null
      }
      bucketDefs.push({ at, next, acc: emptyAcc() })
      if (filter.bucket === at) {
        selectedBucket = at
        selectedRange = [Math.max(since, at), Math.min(until, next - 1)]
      }
      at = next
    }

    const assignRawToBuckets = (rows: RawRow[]) => {
      let bi = 0
      for (let i = 0; i < rows.length; i++) {
        const r = rows[i]
        if (filter.model && (r.provider + '/' + r.model) !== filter.model) continue
        while (bi < bucketDefs.length && r.at >= bucketDefs[bi].next) bi++
        if (bi < bucketDefs.length && r.at >= bucketDefs[bi].at) {
          addRowToAcc(bucketDefs[bi].acc, r.usage, r.usd, r.knownUsd, r.costStatus)
        }
      }
    }
    assignRawToBuckets(leftRaw)
    {
      let bi = 0
      for (let i = 0; i < midRouteRows.length; i++) {
        const row = midRouteRows[i]
        if (filter.model && (String(row.provider) + '/' + String(row.model)) !== filter.model) continue
        const hAt = Number(row.hour_at)
        while (bi < bucketDefs.length && hAt >= bucketDefs[bi].next) bi++
        if (bi < bucketDefs.length && hAt >= bucketDefs[bi].at) {
          mergeAcc(bucketDefs[bi].acc, this.routeRowToAcc(row))
        }
      }
    }
    assignRawToBuckets(rightRaw)

    const buckets = bucketDefs.map(b => {
      const sum = finalizeAcc(b.acc)
      return {
        at: b.at, until: b.next, hit: sum.cacheHitRate, total: sum.total,
        reportCount: sum.reportedCalls, calls: sum.callCount,
        estimatedUsd: sum.estimatedUsd, knownUsd: sum.knownUsd, unpricedCalls: sum.unpricedCalls, partialPricedCalls: sum.partialPricedCalls,
        legacyPricedCalls: sum.legacyPricedCalls,
        uncached: sum.uncached, read: sum.read, write: sum.write, output: sum.output,
      }
    })

    // Sessions aggregation over selectedRange [selSince, selUntil].
    const [selSince, selUntil] = selectedRange
    interface SessionAgg {
      session: string
      firstAt: number; firstRowId: number
      lastAt: number; lastRowId: number; lastModel: string
      taskAt: number | null; taskRowId: number | null; taskTurn: number | null; taskModel: string | null
      dropAt: number | null; dropRowId: number | null; dropTurn: number | null
      growthAt: number | null; growthRowId: number | null; growthTurn: number | null
      acc: Acc
    }
    const sessionMap = new Map<string, SessionAgg>()

    const feedSessionRaw = (r: RawRow) => {
      if (filter.model && (r.provider + '/' + r.model) !== filter.model) return
      let s = sessionMap.get(r.session)
      if (!s) {
        s = {
          session: r.session,
          firstAt: r.at, firstRowId: r.rowid,
          lastAt: r.at, lastRowId: r.rowid, lastModel: r.model,
          taskAt: null, taskRowId: null, taskTurn: null, taskModel: null,
          dropAt: null, dropRowId: null, dropTurn: null,
          growthAt: null, growthRowId: null, growthTurn: null,
          acc: emptyAcc(),
        }
        sessionMap.set(r.session, s)
      } else {
        if (earlier(r.at, r.rowid, s.firstAt, s.firstRowId)) { s.firstAt = r.at; s.firstRowId = r.rowid }
        if (later(r.at, r.rowid, s.lastAt, s.lastRowId)) { s.lastAt = r.at; s.lastRowId = r.rowid; s.lastModel = r.model }
      }
      if (r.turn > 0 && (s.taskAt === null || later(r.at, r.rowid, s.taskAt, s.taskRowId!))) {
        s.taskAt = r.at; s.taskRowId = r.rowid; s.taskTurn = r.turn; s.taskModel = r.model
      }
      if (r.hitDrop && (s.dropAt === null || later(r.at, r.rowid, s.dropAt, s.dropRowId!))) {
        s.dropAt = r.at; s.dropRowId = r.rowid; s.dropTurn = r.turn
      }
      if (r.growth !== null && r.growth >= 0.35 && (s.growthAt === null || later(r.at, r.rowid, s.growthAt, s.growthRowId!))) {
        s.growthAt = r.at; s.growthRowId = r.rowid; s.growthTurn = r.turn
      }
      addRowToAcc(s.acc, r.usage, r.usd, r.knownUsd, r.costStatus)
    }

    const parseKey2 = (k: string) => [Number(k.slice(0, 16)), Number(k.slice(17, 29))] as const
    const parseKey3Str = (k: string) => [Number(k.slice(0, 16)), Number(k.slice(17, 29)), k.slice(30)] as const
    const parseKey3Num = (k: string) => [Number(k.slice(0, 16)), Number(k.slice(17, 29)), Number(k.slice(30))] as const
    const parseTaskKey = (k: string) => {
      const rest = k.slice(30)
      const sep = rest.indexOf(':')
      return [Number(k.slice(0, 16)), Number(k.slice(17, 29)), Number(rest.slice(0, sep)), rest.slice(sep + 1)] as const
    }

    const feedSessionGrouped = (row: Record<string, unknown>) => {
      const session = String(row.session)
      const [firstAt, firstRowId] = parseKey2(String(row.first_key))
      const [lastAt, lastRowId, lastModel] = parseKey3Str(String(row.last_key))
      let s = sessionMap.get(session)
      if (!s) {
        s = {
          session, firstAt, firstRowId, lastAt, lastRowId, lastModel,
          taskAt: null, taskRowId: null, taskTurn: null, taskModel: null,
          dropAt: null, dropRowId: null, dropTurn: null,
          growthAt: null, growthRowId: null, growthTurn: null,
          acc: emptyAcc(),
        }
        sessionMap.set(session, s)
      } else {
        if (earlier(firstAt, firstRowId, s.firstAt, s.firstRowId)) { s.firstAt = firstAt; s.firstRowId = firstRowId }
        if (later(lastAt, lastRowId, s.lastAt, s.lastRowId)) { s.lastAt = lastAt; s.lastRowId = lastRowId; s.lastModel = lastModel }
      }
      if (row.task_key !== null) {
        const [tAt, tRow, tTurn, tModel] = parseTaskKey(String(row.task_key))
        if (s.taskAt === null || later(tAt, tRow, s.taskAt, s.taskRowId!)) {
          s.taskAt = tAt; s.taskRowId = tRow; s.taskTurn = tTurn; s.taskModel = tModel
        }
      }
      if (row.drop_key !== null) {
        const [dAt, dRow, dTurn] = parseKey3Num(String(row.drop_key))
        if (s.dropAt === null || later(dAt, dRow, s.dropAt, s.dropRowId!)) {
          s.dropAt = dAt; s.dropRowId = dRow; s.dropTurn = dTurn
        }
      }
      if (row.growth_key !== null) {
        const [gAt, gRow, gTurn] = parseKey3Num(String(row.growth_key))
        if (s.growthAt === null || later(gAt, gRow, s.growthAt, s.growthRowId!)) {
          s.growthAt = gAt; s.growthRowId = gRow; s.growthTurn = gTurn
        }
      }
      mergeAcc(s.acc, this.routeRowToAcc(row))
    }

    if (selSince <= selUntil) {
      const selBounds = this.alignedBounds(selSince, selUntil)
      if (!selBounds.hasMiddle) {
        for (const r of this.rawRowsIn(selSince, selUntil)) feedSessionRaw(r)
      } else {
        if (selSince < selBounds.alignedStart) {
          for (const r of this.rawRowsIn(selSince, selBounds.alignedStart - 1)) feedSessionRaw(r)
        }
        let midSess: Record<string, unknown>[]
        if (filter.model) {
          midSess = this.stmts!.groupSessionsModel.all(selBounds.alignedStart, selBounds.alignedEnd, filter.model) as unknown as Record<string, unknown>[]
        } else {
          midSess = this.stmts!.groupSessionsAll.all(selBounds.alignedStart, selBounds.alignedEnd) as unknown as Record<string, unknown>[]
        }
        for (let i = 0; i < midSess.length; i++) feedSessionGrouped(midSess[i])
        if (selBounds.alignedEnd <= selUntil) {
          for (const r of this.rawRowsIn(selBounds.alignedEnd, selUntil)) feedSessionRaw(r)
        }
      }
    }

    // Preserve exact tie-break order: first appearance order (firstAt, firstRowId), then stable sort by b.at - a.at.
    const sessions = [...sessionMap.values()]
      .sort((a, b) => a.firstAt - b.firstAt || a.firstRowId - b.firstRowId)
      .map(s => ({
        session: s.session,
        at: s.lastAt,
        model: s.taskModel ?? s.lastModel,
        turn: s.taskTurn ?? 0,
        dropTurn: s.dropTurn ?? undefined,
        growthTurn: s.growthTurn ?? undefined,
        ...finalizeAcc(s.acc),
      }))
      .sort((a, b) => b.at - a.at)

    const models = [...modelMap.values()]
      .sort((a, b) => a.minAt - b.minAt || a.minRowId - b.minRowId)
      .map(m => ({ model: m.model, ...finalizeAcc(m.acc) }))
      .sort((a, b) => b.total - a.total)

    this.diagnostics.candidateHits++
    return {
      period,
      routes,
      dailyUntil: period === 'all' && days === 1 && totalAcc.callCount ? first + 45 * DAY + 1 : null,
      model: filter.model ?? '',
      bucket: selectedBucket,
      since,
      today: localStart(now, 'day'),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      truncated: period !== 'all' && since > start,
      bucketMs: hourly ? HOUR : days * DAY,
      buckets,
      totals: finalizeAcc(totalAcc),
      sessions,
      models,
    }
  }
}

function approxEqual(a: number | null, b: number | null): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  return Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b))
}

function diffTotals(path: string, expected: Totals, actual: Totals): string | null {
  const exactKeys: (keyof Totals)[] = [
    'callCount', 'reportedCalls', 'missingUsage', 'unpricedCalls', 'partialPricedCalls', 'legacyPricedCalls',
    'uncached', 'output', 'read', 'write', 'reasoning', 'total',
    'writeReportedCalls', 'cacheReportedCalls', 'cachePrompt', 'reasoningReportedCalls',
  ]
  for (const k of exactKeys) {
    if (expected[k] !== actual[k]) return `${path}.${k}: expected ${expected[k]}, got ${actual[k]}`
  }
  for (const k of ['cacheHitRate', 'knownUsd', 'estimatedUsd'] as const) {
    if (!approxEqual(expected[k], actual[k])) return `${path}.${k}: expected ${expected[k]}, got ${actual[k]}`
  }
  return null
}

// Strict equivalence verifier used in `shadow` mode and automated equivalence tests.
// Returns null when identical, or a diagnostic mismatch string.
export function verifyActivityEquivalence(
  expected: ReturnType<typeof import('./activity.js').activitySummary>,
  actual: ReturnType<typeof import('./activity.js').activitySummary>,
): string | null {
  for (const k of ['period', 'dailyUntil', 'model', 'bucket', 'since', 'today', 'timeZone', 'truncated', 'bucketMs'] as const) {
    if (expected[k] !== actual[k]) return `activity.${k}: expected ${expected[k]}, got ${actual[k]}`
  }
  if (JSON.stringify(expected.routes) !== JSON.stringify(actual.routes)) {
    return `activity.routes: expected ${JSON.stringify(expected.routes)}, got ${JSON.stringify(actual.routes)}`
  }
  const tDiff = diffTotals('activity.totals', expected.totals, actual.totals)
  if (tDiff) return tDiff

  if (expected.buckets.length !== actual.buckets.length) {
    return `activity.buckets.length: expected ${expected.buckets.length}, got ${actual.buckets.length}`
  }
  for (let i = 0; i < expected.buckets.length; i++) {
    const eb = expected.buckets[i], ab = actual.buckets[i]
    for (const k of ['at', 'until', 'total', 'reportCount', 'calls', 'unpricedCalls', 'partialPricedCalls', 'legacyPricedCalls', 'uncached', 'read', 'write', 'output'] as const) {
      if (eb[k] !== ab[k]) return `activity.buckets[${i}].${k}: expected ${eb[k]}, got ${ab[k]}`
    }
    if (!approxEqual(eb.hit, ab.hit)) return `activity.buckets[${i}].hit: expected ${eb.hit}, got ${ab.hit}`
    if (!approxEqual(eb.estimatedUsd, ab.estimatedUsd)) return `activity.buckets[${i}].estimatedUsd: expected ${eb.estimatedUsd}, got ${ab.estimatedUsd}`
    if (!approxEqual(eb.knownUsd, ab.knownUsd)) return `activity.buckets[${i}].knownUsd: expected ${eb.knownUsd}, got ${ab.knownUsd}`
  }

  if (expected.models.length !== actual.models.length) {
    return `activity.models.length: expected ${expected.models.length}, got ${actual.models.length}`
  }
  for (let i = 0; i < expected.models.length; i++) {
    if (expected.models[i].model !== actual.models[i].model) {
      return `activity.models[${i}].model: expected ${expected.models[i].model}, got ${actual.models[i].model}`
    }
    const mDiff = diffTotals(`activity.models[${i}]`, expected.models[i], actual.models[i])
    if (mDiff) return mDiff
  }

  if (expected.sessions.length !== actual.sessions.length) {
    return `activity.sessions.length: expected ${expected.sessions.length}, got ${actual.sessions.length}`
  }
  for (let i = 0; i < expected.sessions.length; i++) {
    const es = expected.sessions[i], as = actual.sessions[i]
    for (const k of ['session', 'at', 'model', 'turn', 'dropTurn', 'growthTurn'] as const) {
      if (es[k] !== as[k]) return `activity.sessions[${i}].${k}: expected ${es[k]}, got ${as[k]}`
    }
    const sDiff = diffTotals(`activity.sessions[${i}]`, es, as)
    if (sDiff) return sDiff
  }
  return null
}

export function verifyTotalsEquivalence(label: string, expected: Totals, actual: Totals): string | null {
  return diffTotals(label, expected, actual)
}

export function summarizeFromRaw(rows: UsageRow[]) {
  return totals(rows)
}
