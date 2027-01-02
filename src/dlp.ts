// Enterprise Outbound DLP Security Guard (src/dlp.ts)
// Scans outgoing text/messages for API keys, private keys, DB credentials, and custom enterprise keywords.
// Never logs, stores, or echoes raw matched secrets.

import { audit } from './economy.js'
import type { FuelStore } from './store.js'

export type DlpMode = 'off' | 'warn' | 'redact' | 'block'

export interface DlpPolicy {
  mode: DlpMode
  builtinRules: boolean
  customKeywords: string[]
}

export const defaultDlpPolicy = (): DlpPolicy => ({
  mode: 'off',
  builtinRules: true,
  customKeywords: [],
})

const DLP_KEY = 'enterprise.dlp.v1'

const BUILTIN_PATTERNS: { id: string; re: RegExp }[] = [
  { id: 'private_key_pem', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]{16,4096}?-----END (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g },
  { id: 'aws_access_key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { id: 'github_token', re: /\bgh[pousr]_[A-Za-z0-9_]{30,255}\b/g },
  { id: 'api_secret_key', re: /\b(?:sk-(?:proj-|ant-api\d+-|live-|test-)?[A-Za-z0-9_-]{20,200})\b/g },
  { id: 'db_connection_url', re: /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/'"]+:[^@\s/'"]+@[^\s'"]+/gi },
]

export function validateDlpPolicy(raw: unknown): DlpPolicy {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('invalid_dlp')
  const v = raw as Record<string, unknown>
  const mode = v.mode
  if (mode !== 'off' && mode !== 'warn' && mode !== 'redact' && mode !== 'block') throw Error('invalid_dlp')
  const builtinRules = v.builtinRules !== false
  const rawKw = Array.isArray(v.customKeywords) ? v.customKeywords : []
  const customKeywords = [...new Set(
    rawKw
      .filter((k): k is string => typeof k === 'string')
      .map(k => k.trim())
      .filter(k => k.length >= 2 && k.length <= 64 && !/[\r\n\x00-\x1f]/.test(k)),
  )].slice(0, 32)
  return { mode, builtinRules, customKeywords }
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export interface DlpInspection {
  matched: boolean
  rules: string[]
  redacted: string
}

export function inspectDlp(text: string, policy: DlpPolicy): DlpInspection {
  if (!text || policy.mode === 'off') return { matched: false, rules: [], redacted: text }
  const rules = new Set<string>()
  let out = text
  if (policy.builtinRules) {
    for (const pat of BUILTIN_PATTERNS) {
      pat.re.lastIndex = 0
      if (pat.re.test(out)) {
        rules.add(pat.id)
        pat.re.lastIndex = 0
        if (policy.mode === 'redact') out = out.replace(pat.re, `[REDACTED:${pat.id}]`)
      }
    }
  }
  if (policy.customKeywords.length) {
    for (const kw of policy.customKeywords) {
      const re = new RegExp(escapeRegExp(kw), 'gi')
      if (re.test(out)) {
        rules.add('custom_keyword')
        if (policy.mode === 'redact') out = out.replace(re, '[REDACTED:custom_keyword]')
      }
    }
  }
  return { matched: rules.size > 0, rules: [...rules], redacted: out }
}

export function inspectMessagesDlp(
  messages: unknown,
  policy: DlpPolicy,
): { matched: boolean; rules: string[]; messages: unknown } {
  if (!Array.isArray(messages) || policy.mode === 'off') {
    return { matched: false, rules: [], messages }
  }
  const rules = new Set<string>()
  const next = messages.map((m: any) => {
    if (!m || typeof m !== 'object') return m
    if (typeof m.content === 'string') {
      const r = inspectDlp(m.content, policy)
      for (const id of r.rules) rules.add(id)
      return policy.mode === 'redact' && r.matched ? { ...m, content: r.redacted } : m
    }
    if (Array.isArray(m.content)) {
      let changed = false
      const parts = m.content.map((p: any) => {
        if (p && typeof p.text === 'string') {
          const r = inspectDlp(p.text, policy)
          for (const id of r.rules) rules.add(id)
          if (policy.mode === 'redact' && r.matched) {
            changed = true
            return { ...p, text: r.redacted }
          }
        }
        return p
      })
      return changed ? { ...m, content: parts } : m
    }
    return m
  })
  return { matched: rules.size > 0, rules: [...rules], messages: next }
}

export class DlpStore {
  constructor(private store: FuelStore) {}

  get(): DlpPolicy {
    const raw = this.store.setting<Partial<DlpPolicy>>(DLP_KEY)
    try {
      return raw ? validateDlpPolicy(raw) : defaultDlpPolicy()
    } catch {
      return defaultDlpPolicy()
    }
  }

  save(input: unknown, actor = 'owner'): DlpPolicy {
    const clean = validateDlpPolicy(input)
    this.store.setting(DLP_KEY, clean)
    audit(this.store, 'dlp_policy', JSON.stringify({ mode: clean.mode, builtinRules: clean.builtinRules, keywordCount: clean.customKeywords.length }), actor)
    return clean
  }
}
