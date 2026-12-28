import { chmodSync, closeSync, lstatSync, mkdirSync, openSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { CostStatus, Usage } from './accounting.js'

export interface RecordRow<T = unknown> {
  id: string
  session: string
  turn: number
  at: number
  kind: string
  data: T
}

interface StoredRow extends RecordRow<string> {}

// Keep SQLite, sidecars and restored snapshots private on POSIX, without
// modifying a shared parent directory, changing umask or granting new rights.
function prepareFile(file:string) {
  const dir=dirname(file)
  mkdirSync(dir,{recursive:true,mode:0o700})
  if(process.platform==='win32')return // ACLs are controlled by the host
  if(basename(file)!=='telemetry.sqlite'||!['dsh-fuel','dsh-fuel-pro'].includes(basename(dir)))return
  const directory=lstatSync(dir)
  if(!directory.isDirectory())throw Error('invalid telemetry directory')
  if(directory.mode & 0o077)chmodSync(dir,directory.mode & 0o700)
  // Use exclusive creation only for a *new* file. Opening/closing an existing
  // database file ourselves can drop POSIX locks held by another connection.
  if(!lstatSync(file,{throwIfNoEntry:false})){
    try{closeSync(openSync(file,'wx',0o600))}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e}
  }
  for(const suffix of ['','-wal','-shm','-journal']){
    const path=file+suffix
    try{
      const info=lstatSync(path)
      if(!info.isFile()||info.nlink!==1)throw Error('invalid telemetry file')
      if(info.mode & 0o077)chmodSync(path,info.mode & 0o600)
    }catch(e){
      // Another closing connection can remove a WAL/SHM between checks.
      if(!suffix||(e as NodeJS.ErrnoException).code!=='ENOENT')throw e
    }
  }
}

type UsageRows=ReturnType<FuelStore['usageBetween']>
export class FuelStore {
  private window?:{since:number;until:number;external:number;rows:UsageRows}
  private readonly queryCache = new Map<string, ReturnType<DatabaseSync['prepare']>>()
  private readonly stmts: {
    dataVersion: ReturnType<DatabaseSync['prepare']>
    totalChanges: ReturnType<DatabaseSync['prepare']>
    minSince: ReturnType<DatabaseSync['prepare']>
    minFuture: ReturnType<DatabaseSync['prepare']>
    putEvent: ReturnType<DatabaseSync['prepare']>
    usageRange: ReturnType<DatabaseSync['prepare']>
    getSetting: ReturnType<DatabaseSync['prepare']>
    setSetting: ReturnType<DatabaseSync['prepare']>
    initSetting: ReturnType<DatabaseSync['prepare']>
    pruneBefore: ReturnType<DatabaseSync['prepare']>
  }
  private externalVersion(){
    return Number(this.stmts.dataVersion.get()!.data_version)
  }
  revision(){
    return this.externalVersion()+':'+this.stmts.totalChanges.get()!.n
  }
  // Called only by the snapshot reader. Disjoint suffixes avoid re-parsing
  // a large history, while a second connection or a rewrite invalidates it.
  snapshotUsage(since:number,until:number):UsageRows {
    const external=this.externalVersion()
    const w=this.window
    if(this.db.isTransaction)return this.usageBetween(since,until)
    let rows:UsageRows
    if(w && external===w.external && since>=w.since && until>=w.until && since<=w.until) {
      rows=w.rows
      if(rows.length && rows[0].at<since)rows=rows.filter(row=>row.at>=since)
      if(until>w.until){
        const more=this.usageBetween(w.until+1,until)
        if(more.length)rows=rows.concat(more)
      }
    } else rows=this.usageBetween(since,until)
    this.window=rows.length<=30000?{external,since,until,rows}:undefined
    return rows
  }
  nextBoundary(now:number,retention:number){
    // SQL uses inclusive cutoffs. Expire exactly after the oldest counted event.
    const start=now-retention
    const first=this.stmts.minSince.get(start)!.at
    const future=this.stmts.minFuture.get(now)!.at
    return Math.min(first==null?Infinity:Number(first)+retention+1,future==null?Infinity:Number(future))
  }
  private readonly db: DatabaseSync
  get dbHandle() { return this.db }
  invalidateUsage(){ this.window=undefined }
  constructor(file: string) {
    if (file !== ':memory:') prepareFile(file)
    this.db = new DatabaseSync(file)
    try { this.db.exec(`
      PRAGMA busy_timeout = 2000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS events (
        id TEXT PRIMARY KEY, session TEXT NOT NULL, turn INTEGER NOT NULL,
        at INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_scope ON events(session, turn, at);
      CREATE INDEX IF NOT EXISTS events_time ON events(at);
      CREATE INDEX IF NOT EXISTS events_kind_time ON events(kind, at);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `)
      this.stmts = {
        dataVersion: this.db.prepare('PRAGMA data_version'),
        totalChanges: this.db.prepare('SELECT total_changes() AS n'),
        minSince: this.db.prepare('SELECT min(at) AS at FROM events WHERE at>=?'),
        minFuture: this.db.prepare('SELECT min(at) AS at FROM events WHERE at>?'),
        putEvent: this.db.prepare('INSERT INTO events VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING'),
        usageRange: this.db.prepare("SELECT at, session, turn, data FROM events WHERE kind = 'call' AND at BETWEEN ? AND ? ORDER BY at, rowid"),
        getSetting: this.db.prepare('SELECT value FROM settings WHERE key=?'),
        setSetting: this.db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value'),
        initSetting: this.db.prepare('INSERT OR IGNORE INTO settings VALUES (?, ?)'),
        pruneBefore: this.db.prepare('DELETE FROM events WHERE at < ?'),
      }
    } catch(error){ this.db.close(); throw error }
  }
  // Settings and the expiration they authorize commit as one change. Keep the
  // read of a previously saved retention policy inside the same writer lock.
  writeTransaction(change:()=>void) {
    this.window=undefined
    this.db.exec('BEGIN IMMEDIATE')
    try{
      change()
      this.db.exec('COMMIT')
    }catch(error){
      if(this.db.isTransaction)this.db.exec('ROLLBACK')
      throw error
    }
  }
  put(row: RecordRow): boolean {
    const result = this.stmts.putEvent.run(row.id, row.session, row.turn, row.at, row.kind, JSON.stringify(row.data))
    if(result.changes===1 && row.kind==='call' && this.window && row.at<=this.window.until){
      // Even same-millisecond writes must be included, in rowid order.
      this.window=undefined
    }
    return result.changes === 1
  }
  all(options: { since?: number; until?: number; session?: string; turn?: number; kind?: string; limit?: number } = {}): RecordRow[] {
    const { since = 0, until, session, turn, kind, limit = -1 } = options
    const filters = ['at >= ?']
    const params: (number | string)[] = [since]
    if (until !== undefined) { filters.push('at <= ?'); params.push(until) }
    if (session !== undefined) { filters.push('session = ?'); params.push(session) }
    if (turn !== undefined) { filters.push('turn = ?'); params.push(turn) }
    if (kind !== undefined) { filters.push('kind = ?'); params.push(kind) }
    const sql = `SELECT * FROM events WHERE ${filters.join(' AND ')} ORDER BY at DESC, rowid DESC LIMIT ?`
    let stmt = this.queryCache.get(sql)
    if (!stmt) {
      stmt = this.db.prepare(sql)
      this.queryCache.set(sql, stmt)
    }
    const rows = stmt.all(...params, limit) as unknown as StoredRow[]
    return rows.reverse().map(row => ({ ...row, data: JSON.parse(row.data) }))
  }
  // Stream calls for an explicit Pro refresh without retaining a second history array.
  *proCalls(since:number, until:number) {
    for (const row of this.stmts.usageRange.iterate(since,until)) {
      const {provider,model,usage,usd}=JSON.parse(String(row.data))
      yield {at:Number(row.at),provider,model,usage:usage as Usage|null,usd:usd as number|null}
    }
  }
  usageBetween(since: number, until: number) {
    const rows = this.stmts.usageRange.all(since, until) as unknown as {
      at: number; session: string; turn: number; data: string
    }[]
    const out = rows as unknown as {
      at: number; session: string; turn: number; provider: string; model: string
      hitDrop: number; growth: number | null; usage: Usage | null; usd: number | null
      knownUsd: number | null; costStatus?: CostStatus
    }[]
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      const data = JSON.parse(row.data) as {
        provider?: string; model?: string; hitDrop?: boolean | number
        contextGrowth?: number | null; usage?: Usage | null; usd?: number | null
        knownUsd?: number | null; costStatus?: CostStatus
      }
      out[i] = {
        at: row.at, session: row.session, turn: row.turn,
        provider: data.provider ?? '', model: data.model ?? '',
        hitDrop: data.hitDrop ? 1 : 0,
        growth: data.contextGrowth ?? null,
        usage: data.usage ?? null,
        usd: data.usd ?? null,
        knownUsd: data.knownUsd ?? null,
        costStatus: data.costStatus,
      }
    }
    return out
  }
  setting<T = unknown>(key: string): T | undefined
  setting<T>(key: string, value: T): T
  setting<T>(key: string, value?: T): T | undefined {
    if (value !== undefined) {
      this.stmts.setSetting.run(key, JSON.stringify(value))
      return value
    }
    const row = this.stmts.getSetting.get(key)
    return row ? JSON.parse(String(row.value)) as T : undefined
  }
  initialize(key: string, value: string): string {
    this.stmts.initSetting.run(key, JSON.stringify(value))
    return this.setting<string>(key)!
  }
  prune(before: number) { this.window=undefined;this.stmts.pruneBefore.run(before) }
  close() { this.db.close() }
}
