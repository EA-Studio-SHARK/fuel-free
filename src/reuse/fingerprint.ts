import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { FileFingerprint, IntelligenceArtifact } from './types.js'

const SECRET_PATTERN = /(?:sk-[a-zA-Z0-9_-]{16,}|ghp_[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]+ PRIVATE KEY-----)/

export function normalizeRepoPath(raw: string): string {
  const cleaned = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/').trim()
  if (!cleaned || cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned) || cleaned.split('/').includes('..')) {
    throw new Error('invalid_repo_path')
  }
  return cleaned
}

export function detectLanguage(repoPath: string): FileFingerprint['language'] {
  const lower = repoPath.toLowerCase()
  if (lower.endsWith('.ts') || lower.endsWith('.tsx') || lower.endsWith('.mts') || lower.endsWith('.cts')) return 'ts'
  if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'js'
  if (lower.endsWith('.py')) return 'py'
  if (lower.endsWith('.json')) return 'json'
  if (lower.endsWith('.md')) return 'md'
  return 'other'
}

export function sha256Hex(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function stripLineEndings(source: string): string {
  return source.replace(/\r\n/g, '\n')
}

// Extract stable exported API/symbol signatures so internal comments or private body refactors
// do not unnecessarily invalidate interface-only downstream artifacts.
export function extractExportSurface(source: string, language: FileFingerprint['language']): { symbols: string[]; canonical: string } {
  const text = stripLineEndings(source)
  const entries: string[] = []
  const symbols = new Set<string>()

  if (language === 'ts' || language === 'js') {
    // Strip block and line comments for surface stability
    const noComments = text
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
    const lines = noComments.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim()
      if (!line.startsWith('export ')) continue
      // Capture export declaration signature up to opening brace or semicolon
      let sig = line
      const braceIdx = sig.indexOf('{')
      const eqIdx = sig.indexOf('=')
      if (/^export\s+(?:default\s+)?(?:async\s+)?function\b/.test(sig) || /^export\s+(?:abstract\s+)?class\b/.test(sig)) {
        if (braceIdx !== -1) sig = sig.slice(0, braceIdx).trim()
      } else if (/^export\s+(?:interface|type|enum)\b/.test(sig)) {
        // For types/interfaces/enums, capture full block until balanced closing brace or semicolon
        let block = sig
        let depth = (block.match(/\{/g)?.length ?? 0) - (block.match(/\}/g)?.length ?? 0)
        let j = i
        while (depth > 0 && j + 1 < lines.length && j - i < 80) {
          j++
          const nextLine = lines[j].trim()
          block += ' ' + nextLine
          depth += (nextLine.match(/\{/g)?.length ?? 0) - (nextLine.match(/\}/g)?.length ?? 0)
        }
        sig = block.replace(/\s+/g, ' ').trim()
      } else if (/^export\s+(?:const|let|var)\b/.test(sig)) {
        // Preserve explicit type annotation & arrow/function signature; omit purely internal body after => {
        const arrowBody = sig.indexOf('=> {')
        if (arrowBody !== -1) sig = sig.slice(0, arrowBody + 2).trim()
        else if (eqIdx !== -1 && sig.includes(':')) {
          const colon = sig.indexOf(':')
          if (colon < eqIdx) sig = sig.slice(0, eqIdx).trim()
        }
      }
      const norm = sig.replace(/\s+/g, ' ').trim()
      entries.push(norm)
      const m = norm.match(/^export\s+(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/)
      if (m) symbols.add(m[1])
      const reexport = norm.match(/^export\s+(?:type\s+)?\{([^}]+)\}/)
      if (reexport) {
        for (const part of reexport[1].split(',')) {
          const name = part.trim().split(/\s+as\s+/).pop()?.trim()
          if (name) symbols.add(name)
        }
      }
    }
    // Fallback for plain browser/script JS files without ESM `export` keywords (e.g. app.js)
    if (symbols.size === 0) {
      for (const raw of lines) {
        if (/^\s/.test(raw)) continue
        const m = raw.match(/^(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/)
        if (m) symbols.add(m[1])
      }
    }
  } else if (language === 'py') {
    const lines = text.split('\n')
    for (const raw of lines) {
      if (/^\s/.test(raw)) continue // top-level public definitions only
      const line = raw.replace(/#.*$/, '').trim()
      const fn = line.match(/^(?:async\s+)?def\s+([A-Za-z][A-Za-z0-9_]*)\s*\(([^)]*)\)(?:\s*->\s*([^:]+))?:/)
      if (fn && !fn[1].startsWith('_')) {
        symbols.add(fn[1])
        entries.push(`def ${fn[1]}(${fn[2].replace(/\s+/g, ' ').trim()})${fn[3] ? ' -> ' + fn[3].trim() : ''}`)
        continue
      }
      const cls = line.match(/^class\s+([A-Za-z][A-Za-z0-9_]*)(?:\(([^)]*)\))?:/)
      if (cls && !cls[1].startsWith('_')) {
        symbols.add(cls[1])
        entries.push(`class ${cls[1]}(${(cls[2] ?? '').replace(/\s+/g, ' ').trim()})`)
      }
    }
  } else if (language === 'json') {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const keys = Object.keys(parsed).sort()
        for (const k of keys) symbols.add(k)
        entries.push('json:' + keys.join(','))
      }
    } catch {
      entries.push('raw:' + sha256Hex(text))
    }
  } else {
    // Lightweight structure extraction for HTML/CSS/SQL/Markdown so skeletons remain informative
    if (/<(?:html|head|body|main|section|div|script|link)\b/i.test(text)) {
      for (const m of text.matchAll(/\bid=["']([A-Za-z0-9_-]{2,40})["']/g)) {
        symbols.add('#' + m[1])
        if (symbols.size >= 30) break
      }
    } else if (/\{[^}]*:[^}]*\}/.test(text)) {
      for (const m of text.matchAll(/^([.#][A-Za-z_-][A-Za-z0-9_-]{1,36}|--[A-Za-z0-9_-]{2,36})\s*(?:[,{:])/gm)) {
        symbols.add(m[1])
        if (symbols.size >= 30) break
      }
    }
    entries.push('raw:' + sha256Hex(text))
  }

  const sortedSymbols = [...symbols].sort()
  const canonical = entries.length ? entries.sort().join('\n') : 'empty:' + sha256Hex(text)
  return { symbols: sortedSymbols, canonical }
}

export function fingerprintSource(repoPath: string, source: string): FileFingerprint {
  const path = normalizeRepoPath(repoPath)
  const language = detectLanguage(path)
  const normalized = stripLineEndings(source)
  const contentHash = sha256Hex(normalized)
  const { symbols, canonical } = extractExportSurface(normalized, language)
  const exportHash = sha256Hex(canonical)
  return {
    path,
    contentHash,
    exportHash,
    bytes: Buffer.byteLength(normalized, 'utf8'),
    language,
    symbols,
  }
}

export function assertNoSecrets(value: unknown): void {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  if (SECRET_PATTERN.test(text)) {
    throw new Error('secret_detected_in_artifact')
  }
}

export function canonicalArtifactBody(a: Omit<IntelligenceArtifact, 'digest' | 'signature'>): string {
  const sortedDeps = [...a.dependencies]
    .map(d => [d.kind, d.target, d.expectedHash])
    .sort((x, y) => (x[0] + ':' + x[1]).localeCompare(y[0] + ':' + y[1]))
  const sortedDepts = [...a.policy.departments].sort()
  return JSON.stringify({
    id: a.id,
    key: a.key,
    kind: a.kind,
    schemaVersion: a.schemaVersion,
    workspaceId: a.workspaceId,
    scopePath: a.scopePath,
    producerAgent: a.producerAgent,
    createdAt: a.createdAt,
    expiresAt: a.expiresAt,
    policy: {
      org: a.policy.org,
      workspaceId: a.policy.workspaceId,
      departments: sortedDepts,
      clearance: a.policy.clearance,
    },
    dependencies: sortedDeps,
    payload: a.payload,
    estimatedTokens: a.estimatedTokens,
    contentBytes: a.contentBytes,
  })
}

export function computeArtifactDigest(a: Omit<IntelligenceArtifact, 'digest' | 'signature'>): string {
  return sha256Hex(canonicalArtifactBody(a))
}

export function verifyArtifactDigest(a: IntelligenceArtifact): boolean {
  if (!/^[a-f0-9]{64}$/.test(a.digest)) return false
  const expected = computeArtifactDigest(a)
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(a.digest, 'hex'))
}

export function signArtifact(a: IntelligenceArtifact, secret: string): string {
  return createHmac('sha256', secret).update(a.digest, 'utf8').digest('hex')
}

export function verifyArtifactSignature(a: IntelligenceArtifact, secret: string): boolean {
  if (!secret || !a.signature || !/^[a-f0-9]{64}$/.test(a.signature)) return false
  const expected = signArtifact(a, secret)
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(a.signature, 'hex'))
}
