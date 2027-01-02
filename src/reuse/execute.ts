import { isAuthorized, ReuseEngine } from './engine.js'
import { fingerprintSource, normalizeRepoPath, sha256Hex, stripLineEndings } from './fingerprint.js'
import { DependencyGraph } from './graph.js'
import type { ReuseStore } from './store.js'
import type { AccessPolicy, AgentContext, DependencyRef, FileFingerprint, IntelligenceArtifact } from './types.js'

type Summary = Record<string, unknown>
export interface ModuleInput {
  path: string
  source: string
  // Complete direct inputs declared by the host, including non-import dependencies.
  requires: string[]
}
export interface AnalysisJob {
  agent: AgentContext
  policy: AccessPolicy
  modules: ModuleInput[]
  // Change whenever analyzer, configuration, prompt or model changes.
  revision: string
  ttlMs: number
  analyze: (path: string, source: string, upstream: ReadonlyMap<string, Summary>) => Summary
}

// Trusted local host only. The caller supplies authenticated context, a complete
// input graph and a pure synchronous analyzer. Never hold this transaction over I/O.
export function executeAnalysis(store: ReuseStore, job: AnalysisJob) {
  const { agent, policy, revision, ttlMs } = structuredClone({
    agent: job.agent, policy: job.policy, revision: job.revision, ttlMs: job.ttlMs,
  })
  const levels = ['public', 'team', 'restricted']
  if (![agent.agentId, agent.org, agent.workspaceId, agent.department].every(s => typeof s === 'string' && s.trim())
    || !levels.includes(agent.clearance) || !levels.includes(policy.clearance)
    || !Array.isArray(policy.departments) || !isAuthorized(policy, agent).ok) throw Error('denied')
  const now = Date.now()
  if (!revision.trim() || !Number.isSafeInteger(ttlMs) || ttlMs <= 0 || !Number.isSafeInteger(now + ttlMs))
    throw Error('invalid_analysis_options')

  const graph = new DependencyGraph()
  const files = new Map<string, FileFingerprint>()
  const sources = new Map<string, string>()
  for (const input of job.modules) {
    const path = normalizeRepoPath(input.path)
    if (files.has(path)) throw Error('duplicate_module')
    const source = stripLineEndings(input.source)
    files.set(path, fingerprintSource(path, source))
    sources.set(path, source)
    graph.addNode(path)
    for (const raw of input.requires) {
      const dep = normalizeRepoPath(raw)
      if (path === dep) throw Error('dependency_cycle')
      graph.addDependency(path, dep)
    }
  }
  const order = graph.topologicalOrder()
  const seen = new Set<string>()
  for (const path of order) {
    if (!files.has(path)) throw Error('missing_module')
    if (graph.dependenciesOf(path).some(dep => !seen.has(dep))) throw Error('dependency_cycle')
    seen.add(path)
  }

  const engine = new ReuseEngine(store)
  const namespace = [policy.org, policy.workspaceId, policy.clearance, [...new Set(policy.departments)].sort(),
    revision, ttlMs]
  return store.writeTransaction(() => {
    const results = new Map<string, IntelligenceArtifact>()
    const reused: string[] = []
    const computed: string[] = []
    for (const path of order) {
      const inputs = graph.dependenciesOf(path).sort()
      // Bind the whole input graph, even if a parent's source stayed identical.
      const parentKeys = inputs.map(dep => results.get(dep)!.key)
      const key = 'analysis-v1:' + sha256Hex(JSON.stringify([...namespace, path, parentKeys]))
      const dependencies: DependencyRef[] = [
        { kind: 'implementation', target: path, expectedHash: files.get(path)!.contentHash },
      ]
      for (const dep of inputs) {
        const parent = results.get(dep)!
        dependencies.push({ kind: 'artifact', target: parent.id, expectedHash: parent.digest })
      }
      const hit = engine.inherit(key, agent, { files }, { now })
      if (hit.outcome === 'denied') throw Error('denied')
      if (hit.artifact) {
        const a = hit.artifact
        if (a.scopePath !== path || a.kind !== 'module_summary' || a.expiresAt !== a.createdAt + ttlMs
          || a.dependencies.length !== dependencies.length || dependencies.some((dep, i) => {
            const actual = a.dependencies[i]
            return actual.kind !== dep.kind || actual.target !== dep.target || actual.expectedHash !== dep.expectedHash
          })) throw Error('inconsistent_artifact')
        results.set(path, a)
        reused.push(path)
        continue
      }

      const upstream = new Map(inputs.map(dep => [dep, structuredClone(results.get(dep)!.payload)]))
      const payload = job.analyze(path, sources.get(path)!, upstream)
      if (!payload || Object.getPrototypeOf(payload) !== Object.prototype || typeof payload.then === 'function')
        throw Error('invalid_summary')
      const json = JSON.stringify(payload, (_, value) => {
        if (['undefined', 'function', 'symbol'].includes(typeof value) ||
          (typeof value === 'number' && !Number.isFinite(value))) throw Error('invalid_summary')
        return value
      })
      const summary = JSON.parse(json)
      if (!summary || typeof summary !== 'object' || Array.isArray(summary)) throw Error('invalid_summary')
      results.set(path, engine.commitArtifact({
        key, scopePath: path, workspaceId: agent.workspaceId, producerAgent: agent.agentId,
        kind: 'module_summary', policy, dependencies, payload: summary,
        ttlMs, now, estimatedTokens: 0,
      }))
      computed.push(path)
    }
    return { computed, reused, results }
  })
}

// Offline structural analysis. Persist only symbol names and dependency paths.
export function analyzeModuleExports(store: ReuseStore, input: Omit<AnalysisJob, 'analyze' | 'revision'>) {
  return executeAnalysis(store, {
    ...input,
    revision: 'fuel/module-exports/v1',
    analyze(path, source, upstream) {
      const { language, symbols } = fingerprintSource(path, source)
      const dependencies = Array.from(upstream, ([module, summary]) => ({
        module, symbols: summary.symbols,
      }))
      return { language, symbols, dependencies }
    },
  })
}
