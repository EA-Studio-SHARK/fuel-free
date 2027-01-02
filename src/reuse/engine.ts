import { randomUUID } from 'node:crypto'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import {
  assertNoSecrets,
  computeArtifactDigest,
  fingerprintSource,
  normalizeRepoPath,
  signArtifact,
  verifyArtifactDigest,
  verifyArtifactSignature,
} from './fingerprint.js'
import { DependencyGraph, extractLocalImports } from './graph.js'
import { ReuseStore } from './store.js'
import type {
  AccessPolicy,
  AgentContext,
  ArtifactKind,
  ClearanceLevel,
  DependencyRef,
  FileFingerprint,
  IncrementalPlan,
  IncrementalPlanItem,
  InheritanceReceipt,
  IntelligenceArtifact,
  ValidityReason,
  ValidityReport,
  WorkspaceState,
} from './types.js'

const CLEARANCE_RANK: Record<ClearanceLevel, number> = {
  public: 0,
  team: 1,
  restricted: 2,
}

export interface CommitArtifactInput {
  key: string
  kind: ArtifactKind
  workspaceId: string
  scopePath: string
  producerAgent: string
  policy: AccessPolicy
  dependencies: DependencyRef[]
  payload: Record<string, unknown>
  estimatedTokens: number
  ttlMs?: number | null
  now?: number
  signSecret?: string
}

export interface InheritResult {
  outcome: 'inherited' | 'recompute_required' | 'denied'
  artifact: IntelligenceArtifact | null
  validity: ValidityReport | null
  receipt: InheritanceReceipt
}

export interface ReuseBundle {
  format: 'dsh-reuse/1'
  org: string
  workspaceId: string
  exportedAt: number
  artifacts: IntelligenceArtifact[]
}

export function isAuthorized(policy: AccessPolicy, agent: AgentContext): { ok: boolean; reason?: string } {
  if (policy.org !== agent.org) return { ok: false, reason: 'org_mismatch' }
  if (policy.workspaceId !== agent.workspaceId) return { ok: false, reason: 'workspace_mismatch' }
  if (policy.departments.length > 0 && !policy.departments.includes(agent.department)) {
    return { ok: false, reason: 'department_denied' }
  }
  if (CLEARANCE_RANK[agent.clearance] < CLEARANCE_RANK[policy.clearance]) {
    return { ok: false, reason: 'clearance_insufficient' }
  }
  return { ok: true }
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', '__pycache__', 'coverage'])
const SCAN_EXTS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.py', '.json'])

// Scan a local workspace directory into a deterministic WorkspaceState + static import DependencyGraph.
export function scanWorkspaceDirectory(rootDir: string, maxFiles = 2000, maxFileBytes = 512_000): {
  state: WorkspaceState
  graph: DependencyGraph
  sources: Map<string, string>
} {
  const files = new Map<string, FileFingerprint>()
  const sources = new Map<string, string>()

  const walk = (dir: string) => {
    if (files.size >= maxFiles) return
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (files.size >= maxFiles) return
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.')) walk(join(dir, entry.name))
        continue
      }
      if (!entry.isFile()) continue
      const full = join(dir, entry.name)
      const dot = entry.name.lastIndexOf('.')
      if (dot < 0 || !SCAN_EXTS.has(entry.name.slice(dot).toLowerCase())) continue
      const st = statSync(full)
      if (st.size > maxFileBytes) continue
      const rel = normalizeRepoPath(relative(rootDir, full))
      const src = readFileSync(full, 'utf8')
      files.set(rel, fingerprintSource(rel, src))
      sources.set(rel, src)
    }
  }
  walk(rootDir)

  const known = new Set(files.keys())
  const graph = new DependencyGraph()
  for (const [repoPath, src] of sources) {
    graph.addNode(repoPath)
    for (const dep of extractLocalImports(repoPath, src, known)) {
      graph.addDependency(repoPath, dep)
    }
  }
  return { state: { files }, graph, sources }
}

export function buildWorkspaceState(fileContents: Record<string, string>): {
  state: WorkspaceState
  graph: DependencyGraph
} {
  const files = new Map<string, FileFingerprint>()
  const normalizedMap = new Map<string, string>()
  for (const [rawPath, src] of Object.entries(fileContents)) {
    const p = normalizeRepoPath(rawPath)
    files.set(p, fingerprintSource(p, src))
    normalizedMap.set(p, src)
  }
  const known = new Set(files.keys())
  const graph = new DependencyGraph()
  for (const [p, src] of normalizedMap) {
    graph.addNode(p)
    for (const dep of extractLocalImports(p, src, known)) {
      graph.addDependency(p, dep)
    }
  }
  return { state: { files }, graph }
}

export class ReuseEngine {
  constructor(private readonly store: ReuseStore) {}

  // 1. Extract & commit a verifiable, tamper-proof intelligence artifact into the Enterprise Asset Library.
  commitArtifact(input: CommitArtifactInput): IntelligenceArtifact {
    assertNoSecrets(input.payload)
    const now = input.now ?? Date.now()
    const scopePath = normalizeRepoPath(input.scopePath)
    if (!Number.isSafeInteger(input.estimatedTokens) || input.estimatedTokens < 0) {
      throw new Error('invalid_estimated_tokens')
    }
    const deps: DependencyRef[] = input.dependencies.map(d => ({
      kind: d.kind,
      target: d.kind === 'artifact' ? d.target : normalizeRepoPath(d.target),
      expectedHash: d.expectedHash,
    }))
    const contentBytes = Buffer.byteLength(JSON.stringify(input.payload), 'utf8')
    const base: Omit<IntelligenceArtifact, 'digest' | 'signature'> = {
      id: randomUUID(),
      key: input.key,
      kind: input.kind,
      schemaVersion: 1,
      workspaceId: input.workspaceId,
      scopePath,
      producerAgent: input.producerAgent,
      createdAt: now,
      expiresAt: input.ttlMs != null ? now + input.ttlMs : null,
      policy: {
        org: input.policy.org,
        workspaceId: input.policy.workspaceId,
        departments: [...new Set(input.policy.departments)].sort(),
        clearance: input.policy.clearance,
      },
      dependencies: deps,
      payload: input.payload,
      estimatedTokens: input.estimatedTokens,
      contentBytes,
    }
    const artifact: IntelligenceArtifact = {
      ...base,
      digest: computeArtifactDigest(base),
    }
    if (input.signSecret) {
      artifact.signature = signArtifact(artifact, input.signSecret)
    }
    this.store.upsertArtifact(artifact)
    return artifact
  }

  // 2. Deterministic cryptographic & policy validity verifier (never blindly trusts cached analysis).
  verifyArtifact(
    artifact: IntelligenceArtifact,
    workspace: WorkspaceState,
    options: { agent?: AgentContext; now?: number; signSecret?: string; requireSignature?: boolean; visited?: Set<string> } = {},
  ): ValidityReport {
    const now = options.now ?? Date.now()
    const reasons: ValidityReason[] = []

    // Integrity check (tamper-proof digest + optional org HMAC signature)
    if (!verifyArtifactDigest(artifact)) {
      return {
        artifactId: artifact.id, key: artifact.key, valid: false, status: 'corrupted_digest', checkedAt: now,
        reasons: [{ target: artifact.id, kind: 'integrity', detail: 'digest_mismatch' }],
      }
    }
    if (options.requireSignature && (!options.signSecret || !verifyArtifactSignature(artifact, options.signSecret))) {
      return {
        artifactId: artifact.id, key: artifact.key, valid: false, status: 'corrupted_digest', checkedAt: now,
        reasons: [{ target: artifact.id, kind: 'integrity', detail: 'signature_invalid_or_missing' }],
      }
    }
    if (!options.requireSignature && artifact.signature && options.signSecret && !verifyArtifactSignature(artifact, options.signSecret)) {
      return {
        artifactId: artifact.id, key: artifact.key, valid: false, status: 'corrupted_digest', checkedAt: now,
        reasons: [{ target: artifact.id, kind: 'integrity', detail: 'signature_mismatch' }],
      }
    }

    // Permission / ACL check
    if (options.agent) {
      const auth = isAuthorized(artifact.policy, options.agent)
      if (!auth.ok) {
        return {
          artifactId: artifact.id, key: artifact.key, valid: false, status: 'permission_denied', checkedAt: now,
          reasons: [{ target: artifact.id, kind: 'policy', detail: auth.reason ?? 'denied' }],
        }
      }
    }

    // TTL expiration check
    if (artifact.expiresAt !== null && now >= artifact.expiresAt) {
      return {
        artifactId: artifact.id, key: artifact.key, valid: false, status: 'expired', checkedAt: now,
        reasons: [{ target: artifact.id, kind: 'ttl', detail: 'ttl_expired' }],
      }
    }

    // Dependency verification: file contentHash, interface exportHash, env_config, and transitive upstream artifacts
    const visited = options.visited ?? new Set<string>()
    visited.add(artifact.id)
    let hasMissing = false
    let hasUpstreamInvalid = false
    let hasPendingVerify = false
    let primaryImplValid = true
    let totalChecked = 0
    let failedCount = 0

    for (const dep of artifact.dependencies) {
      totalChecked++
      if (dep.kind === 'implementation' || dep.kind === 'interface') {
        const fp = workspace.files.get(dep.target)
        if (!fp) {
          hasMissing = true
          failedCount++
          if (dep.kind === 'implementation') primaryImplValid = false
          reasons.push({ target: dep.target, kind: dep.kind, detail: 'file_missing' })
          continue
        }
        const actual = dep.kind === 'implementation' ? fp.contentHash : fp.exportHash
        if (actual !== dep.expectedHash) {
          failedCount++
          if (dep.kind === 'implementation') primaryImplValid = false
          reasons.push({
            target: dep.target,
            kind: dep.kind,
            detail: dep.kind === 'interface' ? 'exported_interface_changed' : 'file_content_changed',
          })
        }
      } else if (dep.kind === 'env_config') {
        const actualEnv = workspace.env?.get(dep.target) ?? workspace.files.get(dep.target)?.contentHash
        if (actualEnv === undefined) {
          hasPendingVerify = true
          failedCount++
          reasons.push({ target: dep.target, kind: 'env_config', detail: 'env_unverified' })
          continue
        }
        if (actualEnv !== dep.expectedHash) {
          failedCount++
          reasons.push({ target: dep.target, kind: 'env_config', detail: 'env_config_changed' })
        }
      } else if (dep.kind === 'artifact') {
        if (visited.has(dep.target)) continue
        const upstream = this.store.getArtifactById(dep.target)
        if (!upstream) {
          hasMissing = true
          failedCount++
          reasons.push({ target: dep.target, kind: 'artifact', detail: 'upstream_artifact_missing' })
          continue
        }
        if (upstream.digest !== dep.expectedHash) {
          hasUpstreamInvalid = true
          failedCount++
          reasons.push({ target: dep.target, kind: 'artifact', detail: 'upstream_digest_changed' })
          continue
        }
        const sub = this.verifyArtifact(upstream, workspace, { ...options, visited })
        if (!sub.valid) {
          hasUpstreamInvalid = true
          failedCount++
          reasons.push({ target: upstream.key, kind: 'artifact', detail: 'upstream_' + sub.status })
        }
      }
    }

    if (reasons.length > 0) {
      const onlyPendingEnv = hasPendingVerify && reasons.every(r => r.kind === 'env_config' && r.detail === 'env_unverified')
      const partialEligible =
        !onlyPendingEnv &&
        !hasMissing &&
        !hasUpstreamInvalid &&
        primaryImplValid &&
        totalChecked >= 2 &&
        failedCount < totalChecked &&
        reasons.every(r => r.kind === 'env_config')
      const status = onlyPendingEnv
        ? 'pending_verify'
        : partialEligible
          ? 'partial_valid'
          : hasMissing
            ? 'missing_dependency'
            : hasUpstreamInvalid
              ? 'upstream_invalid'
              : 'stale_dependency'
      return { artifactId: artifact.id, key: artifact.key, valid: false, status, checkedAt: now, reasons }
    }
    return { artifactId: artifact.id, key: artifact.key, valid: true, status: 'valid', checkedAt: now, reasons: [] }
  }

  // 3. Cross-agent inheritance gate with auditable receipt ledger.
  inherit(
    key: string,
    agent: AgentContext,
    workspace: WorkspaceState,
    options: { now?: number; signSecret?: string; requireSignature?: boolean } = {},
  ): InheritResult {
    const now = options.now ?? Date.now()
    const artifact = this.store.getArtifactByKey(agent.workspaceId, key)
    if (!artifact) {
      const receipt: InheritanceReceipt = {
        id: randomUUID(), at: now, artifactId: '', artifactKey: key,
        producerAgent: '', consumerAgent: agent.agentId, consumerDepartment: agent.department,
        workspaceId: agent.workspaceId, outcome: 'recompute_required', status: 'missing', avoidedTokens: 0,
      }
      this.store.recordReceipt(receipt)
      return { outcome: 'recompute_required', artifact: null, validity: null, receipt }
    }

    const validity = this.verifyArtifact(artifact, workspace, { ...options, agent, now })
    const outcome: InheritanceReceipt['outcome'] = validity.valid
      ? 'inherited'
      : validity.status === 'permission_denied' ? 'denied' : 'recompute_required'

    const receipt: InheritanceReceipt = {
      id: randomUUID(), at: now, artifactId: artifact.id, artifactKey: artifact.key,
      producerAgent: artifact.producerAgent, consumerAgent: agent.agentId, consumerDepartment: agent.department,
      workspaceId: agent.workspaceId, outcome, status: validity.status,
      avoidedTokens: outcome === 'inherited' ? artifact.estimatedTokens : 0,
    }
    this.store.recordReceipt(receipt)
    return {
      outcome,
      artifact: outcome === 'inherited' ? artifact : null,
      validity,
      receipt,
    }
  }

  // 4. Incremental Computation Planner: partitions target scope into verified reusable nodes vs minimal dirty recompute DAG.
  planIncremental(
    targets: { key: string; scopePath: string; fallbackTokens?: number }[],
    agent: AgentContext,
    workspace: WorkspaceState,
    depGraph: DependencyGraph,
    options: { now?: number; signSecret?: string; requireSignature?: boolean } = {},
  ): IncrementalPlan {
    const now = options.now ?? Date.now()
    const reusable: IncrementalPlanItem[] = []
    const dirtyItems = new Map<string, IncrementalPlanItem>()
    const pathToKey = new Map<string, string>()

    for (const t of targets) {
      const scopePath = normalizeRepoPath(t.scopePath)
      pathToKey.set(scopePath, t.key)
      const artifact = this.store.getArtifactByKey(agent.workspaceId, t.key)
      if (!artifact) {
        dirtyItems.set(scopePath, {
          key: t.key, scopePath, action: 'recompute', artifactId: null,
          status: 'missing', reasons: [], estimatedTokens: t.fallbackTokens ?? 0,
        })
        continue
      }
      const report = this.verifyArtifact(artifact, workspace, { ...options, agent, now })
      if (report.valid) {
        reusable.push({
          key: t.key, scopePath, action: 'reuse', artifactId: artifact.id,
          status: 'valid', reasons: [], estimatedTokens: artifact.estimatedTokens,
        })
      } else {
        dirtyItems.set(scopePath, {
          key: t.key, scopePath, action: 'recompute', artifactId: artifact.id,
          status: report.status, reasons: report.reasons, estimatedTokens: artifact.estimatedTokens || (t.fallbackTokens ?? 0),
        })
      }
    }

    // Topologically order recompute items using the workspace dependency graph
    const orderedDirtyPaths = depGraph.topologicalOrder(dirtyItems.keys())
    const recompute: IncrementalPlanItem[] = orderedDirtyPaths.map(p => dirtyItems.get(p)!)

    const avoidedTokensEstimate = reusable.reduce((sum, x) => sum + x.estimatedTokens, 0)
    const recomputeTokensEstimate = recompute.reduce((sum, x) => sum + x.estimatedTokens, 0)
    const totalNodes = targets.length

    return {
      workspaceId: agent.workspaceId,
      plannedAt: now,
      totalNodes,
      reusableCount: reusable.length,
      recomputeCount: recompute.length,
      reusable,
      recompute,
      avoidedTokensEstimate,
      recomputeTokensEstimate,
      reuseRatio: totalNodes > 0 ? reusable.length / totalNodes : 0,
    }
  }

  // 5. Export/import signed enterprise asset bundles for offline or LAN team sharing.
  exportBundle(org: string, workspaceId: string, signSecret?: string, now = Date.now()): ReuseBundle {
    const list = this.store.listArtifacts(workspaceId)
      .filter(a => a.policy.org === org && !a.key.includes(':task:') && a.payload.source !== 'local_task' && a.payload.source !== 'approved_task')
      .map(a => signSecret ? { ...a, signature: signArtifact(a, signSecret) } : { ...a })
    return { format: 'dsh-reuse/1', org, workspaceId, exportedAt: now, artifacts: list }
  }

  importBundle(
    bundle: ReuseBundle,
    expectedOrg: string,
    options: { signSecret?: string; requireSignature?: boolean } = {},
  ): { imported: number; rejected: number } {
    if (!bundle || bundle.format !== 'dsh-reuse/1' || bundle.org !== expectedOrg || !Array.isArray(bundle.artifacts)) {
      throw new Error('invalid_reuse_bundle')
    }
    let imported = 0
    let rejected = 0
    for (const a of bundle.artifacts) {
      const prior=a && typeof a.id==='string'?this.store.getArtifactById(a.id):null
      if (!a || !a.payload || typeof a.key!=='string' || a.policy?.org !== expectedOrg || a.policy.workspaceId !== bundle.workspaceId ||
          a.workspaceId !== bundle.workspaceId || a.payload.source === 'local_task' || a.payload.source === 'approved_task' || a.key.includes(':task:') ||
          (prior && (prior.key!==a.key || prior.workspaceId!==a.workspaceId || prior.policy.org!==expectedOrg)) ||
          !verifyArtifactDigest(a)) {
        rejected++
        continue
      }
      if (options.requireSignature && (!options.signSecret || !verifyArtifactSignature(a, options.signSecret))) {
        rejected++
        continue
      }
      if (!options.requireSignature && a.signature && options.signSecret && !verifyArtifactSignature(a, options.signSecret)) {
        rejected++
        continue
      }
      try { assertNoSecrets(a.payload) } catch { rejected++; continue }
      this.store.upsertArtifact(a)
      imported++
    }
    return { imported, rejected }
  }

  metrics(workspaceId?: string, now = Date.now()) {
    return this.store.metrics(workspaceId, now)
  }

  listArtifacts(workspaceId?: string) {
    return this.store.listArtifacts(workspaceId)
  }

  listReceipts(workspaceId?: string, limit = 100) {
    return this.store.listReceipts(workspaceId, limit)
  }

  deleteArtifact(id: string) {
    return this.store.deleteArtifact(id)
  }

  clearWorkspace(workspaceId?: string) {
    return this.store.clearWorkspace(workspaceId)
  }

  listWorkspaces() {
    return this.store.listWorkspaces()
  }
}
