// 06. Cross-Agent Smart Handoff Center
// Generates verified, structured handoff briefs so Codex, Claude Code, and DeepSeek Harness
// can inherit validated Intelligence Units without repeating codebase analysis.

import type { ReuseEngine } from './engine.js'
import type { IntelligenceArtifact, ValidityStatus, WorkspaceState } from './types.js'

export type TargetAgentKind = 'codex' | 'claude-code' | 'deepseek-harness' | 'generic'

export interface HandoffUnitEntry {
  id: string
  key: string
  kind: IntelligenceArtifact['kind']
  workspaceId: string
  scopePath: string
  producerAgent: string
  status: ValidityStatus
  objective: string
  summary: string
  exports: string[]
  imports: string[]
  evidence: string[]
  estimatedTokens: number
  reasons: string[]
}

export interface SmartHandoffBrief {
  format: 'dsh-reuse-handoff/1'
  generatedAt: number
  targetAgent: TargetAgentKind
  workspaceId: string
  counts: {
    total: number
    inherited: number
    partial: number
    recompute: number
    estimatedAvoidedTokens: number
  }
  inherited: HandoffUnitEntry[]
  partial: HandoffUnitEntry[]
  recompute: HandoffUnitEntry[]
  markdown: string
}

const TARGET_LABEL: Record<TargetAgentKind, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  'deepseek-harness': 'DeepSeek Harness',
  generic: '通用智能体',
}

const KIND_LABEL: Record<string, string> = {
  module_summary: '代码骨架',
  architecture_analysis: '架构分析',
  architecture_map: '架构图谱',
  bug_investigation: '故障调查',
  test_evidence: '测试证据',
  decision_record: '技术决策',
  handoff_brief: '交接纪要',
  symbol_contract: '符号契约',
  risk_audit: '风险审计',
  dependency_digest: '依赖摘要',
}

function summarizeArtifact(a: IntelligenceArtifact, status: ValidityStatus, reasons: string[]): HandoffUnitEntry {
  const p = a.payload ?? {}
  const exports = Array.isArray(p.exports) ? p.exports.map(String) : []
  const imports = Array.isArray(p.imports) ? p.imports.map(String) : []
  const evidence = Array.isArray(p.evidence) ? p.evidence.map(String) : []
  const objective = typeof p.objective === 'string' && p.objective.trim() ? p.objective.trim() : a.scopePath
  const summary = typeof p.summary === 'string' && p.summary.trim()
    ? p.summary.trim()
    : exports.length
      ? `导出 ${exports.slice(0, 12).join(', ')}${exports.length > 12 ? ` 等 ${exports.length} 项` : ''}`
      : '内部模块（已记录指纹与依赖）'
  return {
    id: a.id,
    key: a.key,
    kind: a.kind,
    workspaceId: a.workspaceId,
    scopePath: a.scopePath,
    producerAgent: a.producerAgent,
    status,
    objective,
    summary,
    exports: exports.slice(0, 20),
    imports: imports.slice(0, 15),
    evidence: evidence.slice(0, 10),
    estimatedTokens: a.estimatedTokens,
    reasons,
  }
}

export function buildSmartHandoff(
  engine: ReuseEngine,
  options: {
    workspaceId?: string
    targetAgent?: TargetAgentKind
    workspaceState?: WorkspaceState
    now?: number
  } = {},
): SmartHandoffBrief {
  const now = options.now ?? Date.now()
  const targetAgent: TargetAgentKind = options.targetAgent ?? 'codex'
  const artifacts = engine.listArtifacts(options.workspaceId)
    .filter(a=>a.payload.source!=='local_task'&&a.payload.source!=='approved_task')
  const wsLabel = options.workspaceId || (artifacts[0]?.workspaceId ?? 'all')

  const inherited: HandoffUnitEntry[] = []
  const partial: HandoffUnitEntry[] = []
  const recompute: HandoffUnitEntry[] = []

  for (const a of artifacts) {
    let status: ValidityStatus = 'valid'
    let reasons: string[] = []
    if (options.workspaceState) {
      const report = engine.verifyArtifact(a, options.workspaceState, { now })
      status = report.status
      reasons = report.reasons.map(r => `${r.target}: ${r.detail}`)
    } else if (a.expiresAt !== null && now >= a.expiresAt) {
      status = 'expired'
      reasons = ['ttl_expired']
    }
    const entry = summarizeArtifact(a, status, reasons)
    if (status === 'valid') inherited.push(entry)
    else if (status === 'partial_valid' || status === 'pending_verify') partial.push(entry)
    else recompute.push(entry)
  }

  const estimatedAvoidedTokens = inherited.reduce((sum, u) => sum + u.estimatedTokens, 0)
  const lines: string[] = [
    `# FUEL REUSE 智能交接简报（目标：${TARGET_LABEL[targetAgent]}）`,
    '',
    `- **项目空间**：\`${wsLabel}\``,
    `- **生成时间**：${new Date(now).toISOString()}`,
    `- **单元统计**：可直接继承 **${inherited.length}** 项 ｜ 需局部核验 **${partial.length}** 项 ｜ 已失效需重算 **${recompute.length}** 项`,
    `- **预计避免重复分析**：约 **${estimatedAvoidedTokens.toLocaleString()} Tokens**`,
    '',
  ]

  if (inherited.length > 0) {
    lines.push('## 一、可直接继承的已验证成果（无需重新全量阅读）', '')
    for (const u of inherited.slice(0, 40)) {
      const kindTag = KIND_LABEL[u.kind] ?? u.kind
      lines.push(`- **[${kindTag}] \`${u.scopePath}\`**（来源：\`${u.producerAgent}\`）`)
      if (u.objective !== u.scopePath) lines.push(`  - 目标：${u.objective}`)
      lines.push(`  - 结论/骨架：${u.summary}`)
      if (u.imports.length) lines.push(`  - 本地依赖：\`${u.imports.join('`, `')}\``)
      if (u.evidence.length) lines.push(`  - 验证证据：${u.evidence.join('；')}`)
    }
    if (inherited.length > 40) lines.push(`- *（其余 ${inherited.length - 40} 项已省略）*`)
    lines.push('')
  }

  if (partial.length > 0) {
    lines.push('## 二、部分有效 / 待环境核验（仅核对以下变更点）', '')
    for (const u of partial.slice(0, 20)) {
      lines.push(`- **\`${u.scopePath}\`**（${u.status}）：${u.reasons.join('；') || '需确认环境配置'}`)
    }
    lines.push('')
  }

  if (recompute.length > 0) {
    lines.push('## 三、已失效需重新分析（上游文件或依赖已改动）', '')
    for (const u of recompute.slice(0, 20)) {
      lines.push(`- **\`${u.scopePath}\`**（${u.status}）：${u.reasons.join('；') || '依赖已失效'}`)
    }
    lines.push('')
  }

  lines.push('> 以上由 FUEL REUSE Engine 基于 SHA-256 指纹与依赖图谱自动生成。如需修改某个文件，请直接读取该文件全文后再编辑。')

  return {
    format: 'dsh-reuse-handoff/1',
    generatedAt: now,
    targetAgent,
    workspaceId: wsLabel,
    counts: {
      total: artifacts.length,
      inherited: inherited.length,
      partial: partial.length,
      recompute: recompute.length,
      estimatedAvoidedTokens,
    },
    inherited,
    partial,
    recompute,
    markdown: lines.join('\n'),
  }
}
