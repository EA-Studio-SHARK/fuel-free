// CC Switch-inspired safe multi-client configuration manager for Claude Code, Codex & Gemini CLI.
// Never writes files automatically — only on explicit user click, always creating a timestamped backup first.

import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export type TargetClientId = 'harness' | 'claude' | 'codex' | 'gemini'

export interface SwitchTarget {
  mode: 'gateway' | 'direct'
  name: string
  baseUrl: string
  apiKey: string
  model: string
}

export interface ClientInspection {
  id: TargetClientId
  label: string
  configPath: string
  exists: boolean
  activeBaseUrl: string
  activeModel: string
  usesFuelGateway: boolean
  hasBackup: boolean
}

function latestBackup(filePath: string): string | null {
  const dir = dirname(filePath)
  const base = filePath.split(/[\\/]/).pop() ?? ''
  if (!base || !existsSync(dir)) return null
  const prefix = base + '.fuel-backup-'
  const matches = readdirSync(dir)
    .filter(name => name.startsWith(prefix))
    .sort()
  return matches.length ? join(dir, matches[matches.length - 1]) : null
}

function restrictPrivateFile(file: string) {
  if (!existsSync(file)) return
  const info = lstatSync(file)
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw Error('unsafe_client_file')
  if (process.platform !== 'win32') chmodSync(file, 0o600)
}
function writePrivateFile(file: string, text: string) {
  restrictPrivateFile(file)
  writeFileSync(file, text, { encoding: 'utf8', mode: 0o600 })
  restrictPrivateFile(file)
}
function createBackup(filePath: string): string | null {
  if (!existsSync(filePath)) return null
  restrictPrivateFile(filePath)
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = `${filePath}.fuel-backup-${stamp}`
  copyFileSync(filePath, backupPath)
  restrictPrivateFile(backupPath)
  return backupPath
}

function stripV1(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, '').replace(/\/v1$/i, '')
}

function ensureV1(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '')
  return /\/v1$/i.test(clean) ? clean : clean + '/v1'
}

export function clientPaths(home = homedir()): Record<Exclude<TargetClientId, 'harness'>, string> {
  return {
    claude: join(home, '.claude', 'settings.json'),
    codex: join(home, '.codex', 'config.toml'),
    gemini: join(home, '.gemini', '.env'),
  }
}

export function inspectClients(gatewayOrigin: string, home = homedir()): ClientInspection[] {
  const paths = clientPaths(home)
  const out: ClientInspection[] = []

  // Claude Code (~/.claude/settings.json)
  {
    const p = paths.claude
    const exists = existsSync(p)
    let activeBaseUrl = '', activeModel = ''
    if (exists) {
      try {
        const j = JSON.parse(readFileSync(p, 'utf8'))
        activeBaseUrl = String(j?.env?.ANTHROPIC_BASE_URL ?? '')
        activeModel = String(j?.env?.ANTHROPIC_MODEL ?? '')
      } catch {}
    }
    out.push({
      id: 'claude',
      label: 'Claude Code',
      configPath: p,
      exists,
      activeBaseUrl,
      activeModel,
      usesFuelGateway: Boolean(gatewayOrigin && activeBaseUrl.startsWith(gatewayOrigin)),
      hasBackup: Boolean(latestBackup(p)),
    })
  }

  // Codex (~/.codex/config.toml)
  {
    const p = paths.codex
    const exists = existsSync(p)
    let activeBaseUrl = '', activeModel = ''
    if (exists) {
      try {
        const raw = readFileSync(p, 'utf8')
        activeBaseUrl = raw.match(/^\s*base_url\s*=\s*"([^"]+)"/m)?.[1] ?? ''
        activeModel = raw.match(/^\s*model\s*=\s*"([^"]+)"/m)?.[1] ?? ''
      } catch {}
    }
    out.push({
      id: 'codex',
      label: 'Codex CLI',
      configPath: p,
      exists,
      activeBaseUrl,
      activeModel,
      usesFuelGateway: Boolean(gatewayOrigin && activeBaseUrl.startsWith(gatewayOrigin)),
      hasBackup: Boolean(latestBackup(p)),
    })
  }

  // Gemini CLI (~/.gemini/.env)
  {
    const p = paths.gemini
    const exists = existsSync(p)
    let activeBaseUrl = '', activeModel = ''
    if (exists) {
      try {
        const raw = readFileSync(p, 'utf8')
        activeBaseUrl = raw.match(/^\s*OPENAI_BASE_URL\s*=\s*(.+)$/m)?.[1]?.trim() ?? ''
        activeModel = raw.match(/^\s*GEMINI_MODEL\s*=\s*(.+)$/m)?.[1]?.trim() ?? ''
      } catch {}
    }
    out.push({
      id: 'gemini',
      label: 'Gemini CLI',
      configPath: p,
      exists,
      activeBaseUrl,
      activeModel,
      usesFuelGateway: Boolean(gatewayOrigin && activeBaseUrl.startsWith(gatewayOrigin)),
      hasBackup: Boolean(latestBackup(p)),
    })
  }

  return out
}

export function buildClientSnippet(client: TargetClientId, target: SwitchTarget, maskKey = true): { path: string; snippet: string } {
  const key = maskKey ? '<YOUR_API_KEY>' : target.apiKey
  if (client === 'claude') {
    const base = target.mode === 'gateway' ? stripV1(target.baseUrl) : stripV1(target.baseUrl)
    return {
      path: '~/.claude/settings.json',
      snippet: JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: base,
          ANTHROPIC_AUTH_TOKEN: key,
          ANTHROPIC_MODEL: target.model || 'fuel/auto',
        },
      }, null, 2),
    }
  }
  if (client === 'codex') {
    const base = ensureV1(target.baseUrl)
    return {
      path: '~/.codex/config.toml',
      snippet: [
        `model_provider = "fuel"`,
        `model = "${target.model || 'fuel/auto'}"`,
        ``,
        `[model_providers.fuel]`,
        `name = "${target.name.replace(/"/g, '') || 'FUEL'}"`,
        `base_url = "${base}"`,
        `wire_api = "chat"`,
        `env_key = "OPENAI_API_KEY"`,
        ``,
        `# 终端环境变量: $env:OPENAI_API_KEY = "${key}"`,
      ].join('\n'),
    }
  }
  if (client === 'gemini') {
    return {
      path: '~/.gemini/.env',
      snippet: [
        `OPENAI_BASE_URL=${ensureV1(target.baseUrl)}`,
        `OPENAI_API_KEY=${key}`,
        `GEMINI_MODEL=${target.model || 'fuel/auto'}`,
      ].join('\n'),
    }
  }
  return {
    path: 'DeepSeek Harness (piAiProviders)',
    snippet: JSON.stringify({
      provider: 'fuel-router',
      api: 'openai-completions',
      baseURL: ensureV1(target.baseUrl),
      model: target.model || 'fuel/auto',
    }, null, 2),
  }
}

export function applyClientConfig(
  client: Exclude<TargetClientId, 'harness'>,
  target: SwitchTarget,
  home = homedir(),
): { configPath: string; backupPath: string | null } {
  const paths = clientPaths(home)
  const filePath = paths[client]
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 })
  if (client === 'codex') restrictPrivateFile(join(dirname(filePath), 'auth.json'))
  const backupPath = createBackup(filePath)

  if (client === 'claude') {
    let existing: Record<string, any> = {}
    if (existsSync(filePath)) {
      try { existing = JSON.parse(readFileSync(filePath, 'utf8')) } catch {}
    }
    const env = existing.env && typeof existing.env === 'object' ? { ...existing.env } : {}
    env.ANTHROPIC_BASE_URL = stripV1(target.baseUrl)
    env.ANTHROPIC_AUTH_TOKEN = target.apiKey
    if (target.model) env.ANTHROPIC_MODEL = target.model
    writePrivateFile(filePath, JSON.stringify({ ...existing, env }, null, 2) + '\n')
    return { configPath: filePath, backupPath }
  }

  if (client === 'codex') {
    const base = ensureV1(target.baseUrl)
    const model = target.model || 'fuel/auto'
    const safeName = (target.name || 'FUEL').replace(/["\r\n]/g, '')
    let raw = existsSync(filePath) ? readFileSync(filePath, 'utf8') : ''
    // Strip previous managed [model_providers.fuel] block if present
    raw = raw.replace(/\r?\n?# --- FUEL managed start ---[\s\S]*?# --- FUEL managed end ---\r?\n?/g, '\n').trim()
    // Update or prepend top-level model_provider & model
    if (/^\s*model_provider\s*=/m.test(raw)) raw = raw.replace(/^\s*model_provider\s*=\s*"[^"]*"/m, 'model_provider = "fuel"')
    else raw = `model_provider = "fuel"\n` + raw
    if (/^\s*model\s*=/m.test(raw)) raw = raw.replace(/^\s*model\s*=\s*"[^"]*"/m, `model = "${model}"`)
    else raw = `model = "${model}"\n` + raw
    const block = [
      '# --- FUEL managed start ---',
      '[model_providers.fuel]',
      `name = "${safeName}"`,
      `base_url = "${base}"`,
      'wire_api = "chat"',
      'env_key = "OPENAI_API_KEY"',
      '# --- FUEL managed end ---',
    ].join('\n')
    writePrivateFile(filePath, raw.trim() + '\n\n' + block + '\n')
    // Also update ~/.codex/auth.json safely (with backup)
    const authPath = join(dirname(filePath), 'auth.json')
    createBackup(authPath)
    let auth: Record<string, any> = {}
    if (existsSync(authPath)) {
      try { auth = JSON.parse(readFileSync(authPath, 'utf8')) } catch {}
    }
    auth.OPENAI_API_KEY = target.apiKey
    writePrivateFile(authPath, JSON.stringify(auth, null, 2) + '\n')
    return { configPath: filePath, backupPath }
  }

  // Gemini CLI (~/.gemini/.env)
  const lines = existsSync(filePath)
    ? readFileSync(filePath, 'utf8').split(/\r?\n/).filter(l => !/^\s*(?:OPENAI_BASE_URL|OPENAI_API_KEY|GEMINI_MODEL)\s*=/.test(l))
    : []
  lines.push(`OPENAI_BASE_URL=${ensureV1(target.baseUrl)}`)
  lines.push(`OPENAI_API_KEY=${target.apiKey}`)
  if (target.model) lines.push(`GEMINI_MODEL=${target.model}`)
  writePrivateFile(filePath, lines.filter(Boolean).join('\n') + '\n')
  return { configPath: filePath, backupPath }
}

export function restoreClientBackup(
  client: Exclude<TargetClientId, 'harness'>,
  home = homedir(),
): { restored: boolean; configPath: string; fromBackup: string | null } {
  const filePath = clientPaths(home)[client]
  const bak = latestBackup(filePath)
  if (!bak) return { restored: false, configPath: filePath, fromBackup: null }
  restrictPrivateFile(bak)
  restrictPrivateFile(filePath)
  if (client === 'codex') {
    const authPath = join(dirname(filePath), 'auth.json')
    const authBak = latestBackup(authPath)
    if (authBak) { restrictPrivateFile(authBak); restrictPrivateFile(authPath) }
  }
  copyFileSync(bak, filePath)
  restrictPrivateFile(filePath)
  if (client === 'codex') {
    const authPath = join(dirname(filePath), 'auth.json')
    const authBak = latestBackup(authPath)
    if (authBak) { restrictPrivateFile(authBak); restrictPrivateFile(authPath); copyFileSync(authBak, authPath); restrictPrivateFile(authPath) }
  }
  return { restored: true, configPath: filePath, fromBackup: bak }
}
