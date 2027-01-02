// Sub-millisecond 14-dimension deterministic complexity scorer & automatic model router.
// Architecture inspired by MIT/Apache-2.0 open-source routers (ClawRouter, RouteLLM,
// musistudio/claude-code-router). Zero network calls, zero third-party dependencies.

export type AutoRouteTier = 'background' | 'fast' | 'coding' | 'reasoning' | 'long' | 'vision'
export type RoutingProfile = 'eco' | 'balanced' | 'quality'

export interface ComplexityInput {
  messages: any[]
  tools?: any[]
  maxTokens?: number
  profile?: RoutingProfile
}

export interface ComplexityResult {
  score: number
  tier: AutoRouteTier
  profile: RoutingProfile
  signals: string[]
  reason: string
  totalChars: number
  toolCount: number
  turns: number
}

export interface RouteTraceEntry {
  at: number
  score: number
  tier: AutoRouteTier
  profile: RoutingProfile
  model: string
  relayName: string
  reason: string
}

const CODE_SYNTAX_RE = /```|(?:\b(?:function|const|let|var|class|interface|type|export|import|async|await|return|def|struct|impl|SELECT|CREATE TABLE)\b)/
const FILE_PATH_RE = /(?:^|[\s`"'(])(?:[\w.-]+\/)+[\w.-]+\.(?:[cm]?[jt]sx?|py|go|rs|java|cpp|c|h|cs|rb|php|sql|ya?ml|json|md|css|html|sh|ps1)\b/
const ERROR_STACK_RE = /(?:Traceback \(most recent call last\)|AssertionError|TypeError|SyntaxError|ReferenceError|ERR_[A-Z_]+|error TS\d+|FAILED|Exception:|stack trace|exit code [1-9])/i
const REASONING_RE = /(?:架构设计|系统设计|根因分析|深度分析|严格证明|数学证明|算法复杂度|并发安全|竞态条件|死锁|安全审计|性能优化方案|分布式事务|高并发|trade-?off|architecture|root cause|prove|theorem|distributed|concurrency|race condition|security audit|step by step|一步步推导)/ig
const EDIT_CODE_RE = /(?:修复|调试|重构|实现|编写|补全|单测|单元测试|脚本|部署|排查|报错|异常|bug|fix|debug|refactor|implement|patch|write test|unit test|compile|build)/i
const SIMPLE_TASK_RE = /(?:^(?:你好|您好|在吗|hi|hello|hey|ok|好的|谢谢|测试|test)[!！。.?？\s]*$|翻译|润色|改写|摘要|总结|提炼|起标题|拼写|解释一下|translate|summari[sz]e|proofread|rephrase|title|explain briefly)/i
const BACKGROUND_RE = /(?:generate a (?:short |concise )?title|summarize this conversation into a title|生成.*标题|会话标题|提取标签|extract keywords)/i

export function normalizeRoutingProfile(v: unknown): RoutingProfile {
  return v === 'eco' || v === 'quality' ? v : 'balanced'
}

export function scoreRequestComplexity(input: ComplexityInput): ComplexityResult {
  const messages = Array.isArray(input.messages) ? input.messages : []
  const tools = Array.isArray(input.tools) ? input.tools : []
  const profile = normalizeRoutingProfile(input.profile)
  const maxTokens = typeof input.maxTokens === 'number' && Number.isFinite(input.maxTokens) ? input.maxTokens : 0

  let totalChars = 0
  let hasImage = false
  let lastUser = ''
  let systemText = ''
  let toolMessages = 0

  for (const m of messages) {
    if (!m) continue
    if (m.role === 'tool') toolMessages++
    const c = m.content
    if (typeof c === 'string') {
      totalChars += c.length
      if (m.role === 'user') lastUser = c
      if (m.role === 'system') systemText += '\n' + c
    } else if (Array.isArray(c)) {
      let userChunk = ''
      for (const p of c) {
        if (p?.type === 'image_url' || p?.type === 'image') hasImage = true
        if (p?.type === 'tool_result' || p?.type === 'tool_use') toolMessages++
        if (typeof p?.text === 'string') {
          totalChars += p.text.length
          if (m.role === 'user') userChunk += p.text
          if (m.role === 'system') systemText += '\n' + p.text
        }
      }
      if (m.role === 'user' && userChunk) lastUser = userChunk
    }
  }

  const trimmedUser = lastUser.trim()
  const signals: string[] = []
  let score = 20

  // Dimension 1: Vision fast-path
  if (hasImage) {
    return {
      score: 65,
      tier: 'vision',
      profile,
      signals: ['image_attachment'],
      reason: '检测到图片输入，优先路由至视觉理解模型',
      totalChars,
      toolCount: tools.length,
      turns: messages.length,
    }
  }

  // Dimension 2: Background / auxiliary task fast-path (titles, short extraction)
  if ((maxTokens > 0 && maxTokens <= 160 && totalChars < 4000 && !tools.length) || BACKGROUND_RE.test(systemText + '\n' + trimmedUser)) {
    return {
      score: 8,
      tier: 'background',
      profile,
      signals: ['background_auxiliary'],
      reason: '后台辅助/标题生成等轻量任务，路由至最低价极速模型',
      totalChars,
      toolCount: tools.length,
      turns: messages.length,
    }
  }

  // Dimension 3: Long context fast-path
  if (totalChars >= 24_000) {
    return {
      score: 74,
      tier: 'long',
      profile,
      signals: ['long_context_24k+'],
      reason: `上下文达 ${(totalChars / 1000).toFixed(1)}K 字符，路由至长上下文/高缓存性价比模型`,
      totalChars,
      toolCount: tools.length,
      turns: messages.length,
    }
  }

  // Dimensions 4–14: Weighted additive scoring (0–100)
  const hasCode = CODE_SYNTAX_RE.test(trimmedUser)
  const hasPaths = FILE_PATH_RE.test(trimmedUser)
  const hasErr = ERROR_STACK_RE.test(trimmedUser)
  const reasonHits = (trimmedUser.match(REASONING_RE) ?? []).length
  const hasEdit = EDIT_CODE_RE.test(trimmedUser)
  if (hasCode) { score += 22; signals.push('code_syntax') }
  if (hasPaths) { score += 16; signals.push('file_paths') }
  if (hasErr) { score += 22; signals.push('error_traceback') }
  if (reasonHits > 0) {
    score += reasonHits >= 3 ? 56 : reasonHits === 2 ? 48 : 38
    signals.push('deep_reasoning')
  }
  if (hasEdit) { score += 20; signals.push('coding_intent') }
  if (tools.length >= 4) { score += 14; signals.push('agent_tools') }
  if (toolMessages >= 2) { score += 12; signals.push('tool_loop') }
  if (messages.length >= 8) { score += 10; signals.push('multi_turn') }
  if (trimmedUser.length >= 800) { score += 12; signals.push('long_prompt') }
  else if (trimmedUser.length <= 120 && messages.length <= 3 && !reasonHits && !hasErr && !hasCode) { score -= 10; signals.push('short_prompt') }
  const bulletCount = (trimmedUser.match(/(?:^|\n)\s*(?:\d+[.、)]|[-*•])\s+/g) ?? []).length
  if (bulletCount >= 3) { score += 12; signals.push('multi_constraints') }
  if (SIMPLE_TASK_RE.test(trimmedUser) && !hasEdit && !reasonHits && !hasErr) {
    score -= 22
    signals.push('simple_text_task')
  }

  score = Math.max(0, Math.min(100, Math.round(score)))

  // Profile thresholds (eco pushes more into fast; quality upgrades earlier)
  const thresholds = profile === 'eco'
    ? { fastMax: 44, reasoningMin: 78 }
    : profile === 'quality'
      ? { fastMax: 18, reasoningMin: 56 }
      : { fastMax: 30, reasoningMin: 68 }

  let tier: AutoRouteTier
  let reason: string
  if (score <= thresholds.fastMax) {
    tier = 'fast'
    reason = `复杂度 ${score}/100（${profile === 'eco' ? '省钱策略' : profile === 'quality' ? '质量策略' : '均衡策略'}阈值 ≤${thresholds.fastMax}），路由至低价快答模型`
  } else if (score >= thresholds.reasoningMin) {
    tier = 'reasoning'
    reason = `复杂度 ${score}/100（含深度推理/排错/架构特征），路由至深度推理旗舰模型`
  } else {
    tier = 'coding'
    reason = `复杂度 ${score}/100（标准编码与工具任务），路由至主力编程模型`
  }

  return { score, tier, profile, signals, reason, totalChars, toolCount: tools.length, turns: messages.length }
}

export const TIER_META: Record<AutoRouteTier, { title: string; enTitle: string; desc: string; enDesc: string }> = {
  background: { title: '后台辅助 / 标题', enTitle: 'Background / Titles', desc: '会话命名、摘要标签等后台小调用，优先最低价模型', enDesc: 'Auto-titles and tiny background calls -> cheapest model' },
  fast: { title: '快答与低价节流', enTitle: 'Fast & Low-Cost', desc: '问候、翻译、润色、短问答自动切低价模型压降账单', enDesc: 'Simple Q&A, translation & summaries -> low-cost fast model' },
  coding: { title: '主力编程与改码', enTitle: 'Primary Coding', desc: '多文件读写、修 Bug、写测试等常规研发任务', enDesc: 'Standard multi-file edits, fixes & test authoring' },
  reasoning: { title: '深度推理与架构', enTitle: 'Deep Reasoning', desc: '复杂架构设计、根因定位、算法与安全审计', enDesc: 'Architecture, root-cause debugging, proofs & audits' },
  long: { title: '长文档与大仓库', enTitle: 'Long Context', desc: '超 24K 字符长上下文与大仓阅读', enDesc: '24K+ char context and large repository inspection' },
  vision: { title: '视觉与 UI 核对', enTitle: 'Vision & UI', desc: '含截图或设计稿的多模态请求', enDesc: 'Requests containing screenshots or visual inputs' },
}
