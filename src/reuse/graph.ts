import { dirname, posix } from 'node:path'
import { detectLanguage, normalizeRepoPath, stripLineEndings } from './fingerprint.js'

export interface GraphEdge {
  from: string // dependent node (consumer)
  to: string   // dependency node (upstream provider)
}

// Extract static local relative imports from TS/JS/Python source files.
export function extractLocalImports(repoPath: string, source: string, knownFiles: Set<string>): string[] {
  const path = normalizeRepoPath(repoPath)
  const lang = detectLanguage(path)
  const text = stripLineEndings(source)
  const baseDir = dirname(path).replace(/\\/g, '/')
  const found = new Set<string>()

  const tryResolve = (spec: string) => {
    if (!spec.startsWith('.')) return
    const joined = posix.normalize((baseDir === '.' ? '' : baseDir + '/') + spec)
    const stripped = joined.replace(/\.(?:js|mjs|cjs|ts|tsx|mts|cts|py)$/, '')
    const candidates = [
      joined,
      stripped + '.ts',
      stripped + '.tsx',
      stripped + '.mts',
      stripped + '.js',
      stripped + '.mjs',
      stripped + '.py',
      joined + '/index.ts',
      joined + '/index.js',
      joined + '/__init__.py',
    ]
    for (const c of candidates) {
      if (knownFiles.has(c) && c !== path) {
        found.add(c)
        return
      }
    }
  }

  if (lang === 'ts' || lang === 'js') {
    const patterns = [
      /(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+['"]([^'"]+)['"]/g,
      /import\s+['"]([^'"]+)['"]/g,
      /require\(\s*['"]([^'"]+)['"]\s*\)/g,
    ]
    for (const re of patterns) {
      let m: RegExpExecArray | null
      while ((m = re.exec(text)) !== null) tryResolve(m[1])
    }
  } else if (lang === 'py') {
    const fromRe = /^from\s+(\.+)([A-Za-z0-9_.]*)\s+import\s+/gm
    let m: RegExpExecArray | null
    while ((m = fromRe.exec(text)) !== null) {
      const dots = m[1].length
      const mod = m[2].replace(/\./g, '/')
      const prefix = dots === 1 ? './' : '../'.repeat(dots - 1)
      tryResolve(prefix + (mod || '__init__'))
    }
  }

  // Static cross-language links. Never follow URLs or evaluate templates.
  const refs=/\b(?:src|href)\s*=\s*["']([^"']+)["']|@import\s+["']([^"']+)["']|#include\s+"([^"]+)"|\bimport\(\s*["']([^"']+)["']\s*\)/g
  for(const match of text.matchAll(refs)){
    const spec=(match[1]??match[2]??match[3]??match[4]).split(/[?#]/)[0]
    if(spec&&!/^(?:\/|[a-z]+:)/i.test(spec))tryResolve(spec.startsWith('.')?spec:'./'+spec)
  }
  return [...found].sort()
}

export class DependencyGraph {
  private readonly forward = new Map<string, Set<string>>() // node -> dependencies it relies on
  private readonly reverse = new Map<string, Set<string>>() // node -> dependents relying on it

  addNode(id: string): void {
    if (!this.forward.has(id)) this.forward.set(id, new Set())
    if (!this.reverse.has(id)) this.reverse.set(id, new Set())
  }

  // `dependent` depends on `dependency`
  addDependency(dependent: string, dependency: string): void {
    if (dependent === dependency) return
    this.addNode(dependent)
    this.addNode(dependency)
    this.forward.get(dependent)!.add(dependency)
    this.reverse.get(dependency)!.add(dependent)
  }

  dependenciesOf(node: string): string[] {
    return [...(this.forward.get(node) ?? [])].sort()
  }

  dependentsOf(node: string): string[] {
    return [...(this.reverse.get(node) ?? [])].sort()
  }

  nodes(): string[] {
    return [...this.forward.keys()].sort()
  }

  // O(|affected|) BFS over reverse edges: returns all nodes transitively impacted by changed roots.
  impactClosure(changedNodes: Iterable<string>): Set<string> {
    const impacted = new Set<string>()
    const queue: string[] = []
    for (const n of changedNodes) {
      if (!impacted.has(n)) {
        impacted.add(n)
        queue.push(n)
      }
    }
    for (let i = 0; i < queue.length; i++) {
      const cur = queue[i]
      for (const dep of this.reverse.get(cur) ?? []) {
        if (!impacted.has(dep)) {
          impacted.add(dep)
          queue.push(dep)
        }
      }
    }
    return impacted
  }

  // Topological order where upstream dependencies appear BEFORE their dependents.
  // Handles cycles gracefully by appending cyclic members deterministically.
  topologicalOrder(subset?: Iterable<string>): string[] {
    const allowed = subset ? new Set(subset) : new Set(this.forward.keys())
    const inDegree = new Map<string, number>()
    for (const n of allowed) inDegree.set(n, 0)
    for (const n of allowed) {
      for (const dep of this.forward.get(n) ?? []) {
        if (allowed.has(dep)) {
          inDegree.set(n, (inDegree.get(n) ?? 0) + 1)
        }
      }
    }
    const ready = [...allowed].filter(n => (inDegree.get(n) ?? 0) === 0).sort()
    const ordered: string[] = []
    while (ready.length) {
      const cur = ready.shift()!
      ordered.push(cur)
      for (const downstream of this.reverse.get(cur) ?? []) {
        if (!allowed.has(downstream)) continue
        const next = (inDegree.get(downstream) ?? 1) - 1
        inDegree.set(downstream, next)
        if (next === 0) {
          ready.push(downstream)
          ready.sort()
        }
      }
    }
    if (ordered.length < allowed.size) {
      const seen = new Set(ordered)
      for (const n of [...allowed].sort()) {
        if (!seen.has(n)) ordered.push(n)
      }
    }
    return ordered
  }
}
