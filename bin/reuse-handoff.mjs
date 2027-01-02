#!/usr/bin/env node
// Local Cross-Agent CLI Bridge for Codex / Claude Code / DeepSeek Harness
// Usage:
//   node bin/reuse-handoff.mjs --profile desktop --target codex [--workspace my-repo] [--json]

import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { buildSmartHandoff, ReuseEngine, ReuseStore } from '../dist/reuse/index.js'

const args = process.argv.slice(2)
const getArg = (flag, fallback = '') => {
  const idx = args.indexOf(flag)
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback
}
const hasFlag = (flag) => args.includes(flag)

const profile = getArg('--profile', 'desktop')
const dshHome = process.env.DSH_HOME || join(homedir(), '.dsh')
if(!/^[\w-]{1,80}$/.test(profile)||hasFlag('--db'))throw Error('invalid_personal_profile')
const dbPath = join(dshHome,'profiles',profile,'dsh-fuel','personal-reuse.sqlite')
const workspaceId = getArg('--workspace', '') || undefined
const targetRaw = getArg('--target', 'codex')
const targetAgent = ['codex', 'claude-code', 'deepseek-harness', 'generic'].includes(targetRaw) ? targetRaw : 'generic'

if (!existsSync(dbPath)) {
  console.error(`FUEL REUSE store not found at: ${dbPath}`)
  process.exit(1)
}

const store = new ReuseStore(dbPath)
try {
  const engine = new ReuseEngine(store)
  const brief = buildSmartHandoff(engine, { workspaceId, targetAgent })
  if (hasFlag('--json')) {
    console.log(JSON.stringify(brief, null, 2))
  } else {
    console.log(brief.markdown)
  }
} finally {
  store.close()
}
