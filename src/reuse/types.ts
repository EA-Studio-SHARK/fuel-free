export type DependencyKind = 'implementation' | 'interface' | 'artifact' | 'env_config'

export type ArtifactKind =
  | 'module_summary'
  | 'architecture_map'
  | 'architecture_analysis'
  | 'bug_investigation'
  | 'test_evidence'
  | 'decision_record'
  | 'handoff_brief'
  | 'symbol_contract'
  | 'risk_audit'
  | 'dependency_digest'

export type ClearanceLevel = 'public' | 'team' | 'restricted'

export interface AccessPolicy {
  org: string
  workspaceId: string
  departments: string[] // empty = all departments within org + workspace
  clearance: ClearanceLevel
}

export interface AgentContext {
  agentId: string
  org: string
  workspaceId: string
  department: string
  clearance: ClearanceLevel
  sessionId?: string
}

export interface FileFingerprint {
  path: string // normalized POSIX-style repo-relative path (never absolute host path)
  contentHash: string // 64-char hex SHA-256 of normalized file text
  exportHash: string // 64-char hex SHA-256 of canonical exported API/symbol surface
  bytes: number
  language: 'ts' | 'js' | 'py' | 'json' | 'md' | 'other'
  symbols: string[]
}

export interface DependencyRef {
  kind: DependencyKind
  target: string // repo-relative path (for implementation/interface) or upstream artifactId (for artifact)
  expectedHash: string // contentHash for implementation, exportHash for interface, digest for artifact
}

export interface IntelligenceArtifact {
  id: string
  key: string // logical scope key, e.g. "module_summary:src/auth.ts"
  kind: ArtifactKind
  schemaVersion: number
  workspaceId: string
  scopePath: string // repo-relative path or module group
  producerAgent: string
  createdAt: number
  expiresAt: number | null
  policy: AccessPolicy
  dependencies: DependencyRef[]
  payload: Record<string, unknown> // structured analysis result (sanitized, zero secrets)
  estimatedTokens: number // producer's reported token cost to generate this artifact
  contentBytes: number
  digest: string // deterministic SHA-256 over canonical artifact envelope (tamper proof)
  signature?: string // optional org HMAC-SHA256 for cross-machine bundle sharing
}

export type ValidityStatus =
  | 'valid'
  | 'partial_valid'
  | 'pending_verify'
  | 'stale_dependency'
  | 'upstream_invalid'
  | 'expired'
  | 'permission_denied'
  | 'corrupted_digest'
  | 'missing_dependency'

export interface ValidityReason {
  target: string
  kind: DependencyKind | 'policy' | 'ttl' | 'integrity'
  detail: string
}

export interface ValidityReport {
  artifactId: string
  key: string
  valid: boolean
  status: ValidityStatus
  checkedAt: number
  reasons: ValidityReason[]
}

export interface WorkspaceState {
  files: Map<string, FileFingerprint>
  env?: Map<string, string> // optional runtime/config fingerprints (e.g. "node", "package.json", "schema.sql")
}

export interface IncrementalPlanItem {
  key: string
  scopePath: string
  action: 'reuse' | 'recompute'
  artifactId: string | null
  status: ValidityStatus | 'missing'
  reasons: ValidityReason[]
  estimatedTokens: number
}

export interface IncrementalPlan {
  workspaceId: string
  plannedAt: number
  totalNodes: number
  reusableCount: number
  recomputeCount: number
  reusable: IncrementalPlanItem[]
  recompute: IncrementalPlanItem[] // topologically ordered so upstream artifacts recompute first
  avoidedTokensEstimate: number
  recomputeTokensEstimate: number
  reuseRatio: number
}

export interface InheritanceReceipt {
  id: string
  at: number
  artifactId: string
  artifactKey: string
  producerAgent: string
  consumerAgent: string
  consumerDepartment: string
  workspaceId: string
  outcome: 'inherited' | 'recompute_required' | 'denied'
  status: ValidityStatus | 'missing'
  avoidedTokens: number // strictly 0 unless outcome === 'inherited'
}

export interface ReuseMetrics {
  totalArtifacts: number
  activeArtifacts: number
  totalEdges: number
  totalInheritances: number
  totalRecomputeMisses: number
  totalDenied: number
  verifiedAvoidedTokens: number
  uniqueAgentsServed: number
  hitRate: number | null
}
