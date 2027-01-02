import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { DependencyRef, InheritanceReceipt, IntelligenceArtifact, ReuseMetrics } from './types.js'

// Independent Enterprise Intelligence Asset Library store.
// Strictly decoupled from Fuel telemetry storage (`dsh-fuel/telemetry.sqlite`).
export class ReuseStore {
  private readonly db: DatabaseSync

  constructor(file: string) {
    if (file !== ':memory:') {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
    }
    this.db = new DatabaseSync(file)
    try {
      this.db.exec(`
        PRAGMA busy_timeout = 2000;
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS reuse_artifacts (
          id TEXT PRIMARY KEY,
          key TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          scope_path TEXT NOT NULL,
          producer_agent TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER,
          estimated_tokens INTEGER NOT NULL,
          digest TEXT NOT NULL,
          json TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS reuse_artifacts_ws_key ON reuse_artifacts(workspace_id, key);
        CREATE INDEX IF NOT EXISTS reuse_artifacts_scope ON reuse_artifacts(workspace_id, scope_path);
        CREATE TABLE IF NOT EXISTS reuse_edges (
          artifact_id TEXT NOT NULL,
          dep_kind TEXT NOT NULL,
          dep_target TEXT NOT NULL,
          expected_hash TEXT NOT NULL,
          PRIMARY KEY (artifact_id, dep_kind, dep_target),
          FOREIGN KEY (artifact_id) REFERENCES reuse_artifacts(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS reuse_edges_target ON reuse_edges(dep_target);
        CREATE TABLE IF NOT EXISTS reuse_receipts (
          id TEXT PRIMARY KEY,
          at INTEGER NOT NULL,
          artifact_id TEXT NOT NULL,
          artifact_key TEXT NOT NULL,
          producer_agent TEXT NOT NULL,
          consumer_agent TEXT NOT NULL,
          consumer_dept TEXT NOT NULL,
          workspace_id TEXT NOT NULL,
          outcome TEXT NOT NULL,
          status TEXT NOT NULL,
          avoided_tokens INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS reuse_receipts_ws_time ON reuse_receipts(workspace_id, at DESC);
      `)
    } catch (e) {
      this.db.close()
      throw e
    }
  }

  writeTransaction<T>(fn: () => T): T {
    const nested = this.db.isTransaction
    this.db.exec(nested ? 'SAVEPOINT reuse_write' : 'BEGIN IMMEDIATE')
    try {
      const out = fn()
      this.db.exec(nested ? 'RELEASE reuse_write' : 'COMMIT')
      return out
    } catch (e) {
      if (this.db.isTransaction) this.db.exec(nested
        ? 'ROLLBACK TO reuse_write; RELEASE reuse_write' : 'ROLLBACK')
      throw e
    }
  }

  upsertArtifact(artifact: IntelligenceArtifact): void {
    this.writeTransaction(() => {
      // Remove previous artifact for same (workspace_id, key) so edges stay clean
      const prev = this.db.prepare('SELECT id FROM reuse_artifacts WHERE workspace_id=? AND key=?').get(artifact.workspaceId, artifact.key) as { id: string } | undefined
      if (prev && prev.id !== artifact.id) {
        this.db.prepare('DELETE FROM reuse_artifacts WHERE id=?').run(prev.id)
      }
      this.db.prepare(`
        INSERT INTO reuse_artifacts (id, key, workspace_id, kind, scope_path, producer_agent, created_at, expires_at, estimated_tokens, digest, json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          key=excluded.key, workspace_id=excluded.workspace_id, kind=excluded.kind,
          scope_path=excluded.scope_path, producer_agent=excluded.producer_agent,
          created_at=excluded.created_at, expires_at=excluded.expires_at,
          estimated_tokens=excluded.estimated_tokens, digest=excluded.digest, json=excluded.json
      `).run(
        artifact.id, artifact.key, artifact.workspaceId, artifact.kind, artifact.scopePath,
        artifact.producerAgent, artifact.createdAt, artifact.expiresAt, artifact.estimatedTokens,
        artifact.digest, JSON.stringify(artifact),
      )
      this.db.prepare('DELETE FROM reuse_edges WHERE artifact_id=?').run(artifact.id)
      const insEdge = this.db.prepare('INSERT INTO reuse_edges (artifact_id, dep_kind, dep_target, expected_hash) VALUES (?, ?, ?, ?)')
      for (const dep of artifact.dependencies) {
        insEdge.run(artifact.id, dep.kind, dep.target, dep.expectedHash)
      }
    })
  }

  getArtifactById(id: string): IntelligenceArtifact | null {
    const row = this.db.prepare('SELECT json FROM reuse_artifacts WHERE id=?').get(id) as { json: string } | undefined
    return row ? JSON.parse(row.json) as IntelligenceArtifact : null
  }

  getArtifactByKey(workspaceId: string, key: string): IntelligenceArtifact | null {
    const row = this.db.prepare('SELECT json FROM reuse_artifacts WHERE workspace_id=? AND key=?').get(workspaceId, key) as { json: string } | undefined
    return row ? JSON.parse(row.json) as IntelligenceArtifact : null
  }

  listArtifacts(workspaceId?: string): IntelligenceArtifact[] {
    const rows = (workspaceId
      ? this.db.prepare('SELECT json FROM reuse_artifacts WHERE workspace_id=? ORDER BY created_at DESC').all(workspaceId)
      : this.db.prepare('SELECT json FROM reuse_artifacts ORDER BY created_at DESC').all()) as { json: string }[]
    return rows.map(r => JSON.parse(r.json) as IntelligenceArtifact)
  }

  findArtifactsDependingOn(depTarget: string): IntelligenceArtifact[] {
    const rows = this.db.prepare(`
      SELECT a.json FROM reuse_artifacts a
      INNER JOIN reuse_edges e ON e.artifact_id = a.id
      WHERE e.dep_target = ?
    `).all(depTarget) as { json: string }[]
    return rows.map(r => JSON.parse(r.json) as IntelligenceArtifact)
  }

  expireLocalTasks(now=Date.now()){
    this.db.prepare("DELETE FROM reuse_artifacts WHERE expires_at<=? AND json_extract(json,'$.payload.source') IN ('local_task','approved_task')").run(now)
  }

  deleteArtifact(id: string): boolean {
    return this.db.prepare('DELETE FROM reuse_artifacts WHERE id=?').run(id).changes > 0
  }

  clearWorkspace(workspaceId?: string): { deletedArtifacts: number; deletedReceipts: number } {
    return this.writeTransaction(() => {
      if (workspaceId) {
        const deletedArtifacts = Number(this.db.prepare('DELETE FROM reuse_artifacts WHERE workspace_id=?').run(workspaceId).changes)
        const deletedReceipts = Number(this.db.prepare('DELETE FROM reuse_receipts WHERE workspace_id=?').run(workspaceId).changes)
        return { deletedArtifacts, deletedReceipts }
      }
      const deletedArtifacts = Number(this.db.prepare('DELETE FROM reuse_artifacts').run().changes)
      const deletedReceipts = Number(this.db.prepare('DELETE FROM reuse_receipts').run().changes)
      return { deletedArtifacts, deletedReceipts }
    })
  }

  listWorkspaces(): string[] {
    const rows = this.db.prepare(`
      SELECT DISTINCT workspace_id FROM (
        SELECT workspace_id FROM reuse_artifacts
        UNION
        SELECT workspace_id FROM reuse_receipts
      ) ORDER BY workspace_id ASC
    `).all() as { workspace_id: string }[]
    return rows.map(r => r.workspace_id)
  }

  recordReceipt(receipt: InheritanceReceipt): void {
    this.db.prepare(`
      INSERT INTO reuse_receipts (id, at, artifact_id, artifact_key, producer_agent, consumer_agent, consumer_dept, workspace_id, outcome, status, avoided_tokens)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      receipt.id, receipt.at, receipt.artifactId, receipt.artifactKey, receipt.producerAgent,
      receipt.consumerAgent, receipt.consumerDepartment, receipt.workspaceId,
      receipt.outcome, receipt.status, receipt.avoidedTokens,
    )
  }

  listReceipts(workspaceId?: string, limit = 100): InheritanceReceipt[] {
    const rows = (workspaceId
      ? this.db.prepare('SELECT * FROM reuse_receipts WHERE workspace_id=? ORDER BY at DESC LIMIT ?').all(workspaceId, limit)
      : this.db.prepare('SELECT * FROM reuse_receipts ORDER BY at DESC LIMIT ?').all(limit)) as Record<string, unknown>[]
    return rows.map(r => ({
      id: String(r.id),
      at: Number(r.at),
      artifactId: String(r.artifact_id),
      artifactKey: String(r.artifact_key),
      producerAgent: String(r.producer_agent),
      consumerAgent: String(r.consumer_agent),
      consumerDepartment: String(r.consumer_dept),
      workspaceId: String(r.workspace_id),
      outcome: r.outcome as InheritanceReceipt['outcome'],
      status: r.status as InheritanceReceipt['status'],
      avoidedTokens: Number(r.avoided_tokens),
    }))
  }

  metrics(workspaceId?: string, now = Date.now()): ReuseMetrics {
    const whereA = workspaceId ? 'WHERE workspace_id=?' : ''
    const argsA = workspaceId ? [workspaceId] : []
    const totalArtifacts = Number((this.db.prepare(`SELECT count(*) AS n FROM reuse_artifacts ${whereA}`).get(...argsA) as { n: number }).n)
    const activeArtifacts = Number((this.db.prepare(`SELECT count(*) AS n FROM reuse_artifacts ${whereA ? whereA + ' AND' : 'WHERE'} (expires_at IS NULL OR expires_at > ?)`).get(...argsA, now) as { n: number }).n)
    const totalEdges = Number((this.db.prepare(
      workspaceId
        ? 'SELECT count(*) AS n FROM reuse_edges e INNER JOIN reuse_artifacts a ON a.id=e.artifact_id WHERE a.workspace_id=?'
        : 'SELECT count(*) AS n FROM reuse_edges',
    ).get(...argsA) as { n: number }).n)
    const agg = this.db.prepare(`
      SELECT
        SUM(CASE WHEN outcome='inherited' THEN 1 ELSE 0 END) AS hits,
        SUM(CASE WHEN outcome='recompute_required' THEN 1 ELSE 0 END) AS misses,
        SUM(CASE WHEN outcome='denied' THEN 1 ELSE 0 END) AS denied,
        COALESCE(SUM(CASE WHEN outcome='inherited' THEN avoided_tokens ELSE 0 END), 0) AS saved,
        COUNT(DISTINCT CASE WHEN outcome='inherited' THEN consumer_agent END) AS agents
      FROM reuse_receipts ${whereA}
    `).get(...argsA) as Record<string, number | null>
    const hits = Number(agg.hits ?? 0)
    const misses = Number(agg.misses ?? 0)
    const denied = Number(agg.denied ?? 0)
    const totalChecks = hits + misses
    return {
      totalArtifacts,
      activeArtifacts,
      totalEdges,
      totalInheritances: hits,
      totalRecomputeMisses: misses,
      totalDenied: denied,
      verifiedAvoidedTokens: Number(agg.saved ?? 0),
      uniqueAgentsServed: Number(agg.agents ?? 0),
      hitRate: totalChecks > 0 ? hits / totalChecks : null,
    }
  }

  // Raw SQLite edge lookup for diagnostics
  edgesOf(artifactId: string): DependencyRef[] {
    const rows = this.db.prepare('SELECT dep_kind, dep_target, expected_hash FROM reuse_edges WHERE artifact_id=?').all(artifactId) as Record<string, string>[]
    return rows.map(r => ({ kind: r.dep_kind as DependencyRef['kind'], target: r.dep_target, expectedHash: r.expected_hash }))
  }

  close(): void {
    this.db.close()
  }
}
