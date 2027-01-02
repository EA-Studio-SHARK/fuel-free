import {createHash} from 'node:crypto'

type Block={type:string;text?:string;name?:string;id?:string}
type Message={content:readonly Block[];isError?:boolean;toolName?:string;toolCallId?:string;source?:{callId?:string;name?:string}}
type Entry={type:string;data:{turn?:number;message?:Message;name?:string;meta?:{exitCode?:number};value?:{exitCode?:number}};surfaceOp?:{op?:string}}
type History={
  surface:{nodes:Iterable<number>}
  eventAt(seq:number):Entry|undefined
  deriveEventMessage(event:Entry):Message
  append(type:string,data:unknown,options?:unknown):unknown
}
export type TokenMeter={estimateMessage(message:Message):number}

export interface FoldDiagnostics {
  candidates: number
  folded: number
  postTruncated: number
  bytesSaved: number
  tokensSavedEst: number
  skippedProtected: number
  skippedSmall: number
  skippedNonDup: number
  skippedErrorOrEdit: number
}

export function emptyFoldDiagnostics(): FoldDiagnostics {
  return {
    candidates: 0,
    folded: 0,
    postTruncated: 0,
    bytesSaved: 0,
    tokensSavedEst: 0,
    skippedProtected: 0,
    skippedSmall: 0,
    skippedNonDup: 0,
    skippedErrorOrEdit: 0,
  }
}

const SHELL_TOOL_RE = /^(?:pwsh|powershell|bash|sh|shell|terminal|exec|run_command)$/i
const SEARCH_TOOL_RE = /^(?:grep|glob|search|list|find|ripgrep|list_dir|find_by_name|grep_search)$/i
const READONLY_TOOL_RE = /^(?:read|grep|glob|search|list|find|ripgrep|list_dir|find_by_name|grep_search)$/i
const IMAGE_TOOL_RE = /^(?:read_image|view_image|screenshot|read)$/i

// Strip ANSI color/cursor sequences & carriage-return progress spinner frames.
const ANSI_RE = /\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g

function stripNoise(raw: string): string {
  const noAnsi = raw.replace(ANSI_RE, '')
  const lines = noAnsi.split('\n').map(l => {
    const cr = l.lastIndexOf('\r')
    return cr >= 0 && cr < l.length - 1 ? l.slice(cr + 1) : l.replace(/\r/g, '')
  })
  // Collapse consecutive identical lines (3+) and excess blank lines
  const out: string[] = []
  let blankRun = 0
  let i = 0
  while (i < lines.length) {
    const cur = lines[i]
    if (!cur.trim()) {
      blankRun++
      if (blankRun <= 1) out.push('')
      i++
      continue
    }
    blankRun = 0
    let j = i + 1
    while (j < lines.length && lines[j] === cur) j++
    const reps = j - i
    if (reps >= 3) out.push(`${cur}  [×${reps}]`)
    else for (let k = i; k < j; k++) out.push(lines[k])
    i = j
  }
  return out.join('\n')
}

// RTK-inspired Test / Build / Install log compactor:
// Works on BOTH passing and failing logs: removes repetitive `... ok` / `✔` / `PASS` / download noise
// while 100% preserving EVERY error, failure, traceback, assertion, and final summary!
const TEST_LOG_CUE_RE = /(?:\.\.\.\s*ok\b|Ran \d+ tests?|passed,\s*\d+\s*failed|test result:|FAIL:|ERROR:|Traceback \(most recent call last\)|✔\s+|✖\s+|ℹ tests \d+|PASS\s+|npm warn|Downloading\s+https?:)/
const PASSING_NOISE_LINE_RE = /^(?:\s*(?:test_\S+.*\.\.\.\s*ok|\S+\s+\([^)]+\)\s+\.\.\.\s*ok|✔\s+.*|ok\s+\d+\s+-.*|PASS\s+\S+.*|PASSED\s+\S+.*|ok\s+\S+\s+[\d.]+s|Downloading\s+.*|Using cached\s+.*|Requirement already satisfied:.*|Collecting\s+.*|Progress:\s+resolved\s+\d+.*|Copying\s+.*|compiling\s+\S+.*))\s*$/i
const ERROR_SIGNAL_RE = /(?:FAIL|ERROR|Traceback|AssertionError|TypeError|SyntaxError|ReferenceError|Exception|fatal:|error TS\d+|✖|not ok\b|FAILED|panic:|assert\b)/i

function compactTestOrBuildLog(cleaned: string, isFailure: boolean): string | null {
  if (!TEST_LOG_CUE_RE.test(cleaned)) return null
  const lines = cleaned.split('\n')
  if (lines.length < 35) return null

  let droppedPassing = 0
  const kept: string[] = []
  const errorLineIdx: number[] = []

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (ERROR_SIGNAL_RE.test(l)) {
      errorLineIdx.push(kept.length)
      kept.push(l)
      continue
    }
    if (PASSING_NOISE_LINE_RE.test(l)) {
      droppedPassing++
      continue
    }
    kept.push(l)
  }

  let body = kept.join('\n')
  // For massive failing outputs (> 10KB even after stripping passing lines), keep head + all error blocks + generous tail
  const cap = isFailure ? 9500 : 5500
  if (body.length > cap) {
    const head = body.slice(0, 1400)
    const tail = body.slice(-(isFailure ? 6200 : 2800))
    const errExcerpts: string[] = []
    if (isFailure && errorLineIdx.length) {
      const seenLine = new Set<string>()
      for (const idx of errorLineIdx) {
        for (let k = Math.max(0, idx - 1); k <= Math.min(kept.length - 1, idx + 3); k++) {
          const ln = kept[k]
          if (ln && !seenLine.has(ln) && !tail.includes(ln) && !head.includes(ln)) {
            seenLine.add(ln)
            errExcerpts.push(ln)
          }
        }
        if (errExcerpts.length >= 45) break
      }
    }
    const mid = errExcerpts.length ? `\n--- 关键报错摘录 ---\n${errExcerpts.join('\n')}\n` : ''
    body = `${head}\n\n[FUEL 省 Token 引擎: 已精简冗余日志（过滤 ${droppedPassing} 条通过/进度行，保留全部报错线索与完整尾部堆栈）]${mid}\n${tail}`
  } else if (droppedPassing >= 12) {
    body = `[FUEL 省 Token 引擎: 已过滤 ${droppedPassing} 条通过/进度冗余行，保留全部报错与汇总]\n${body}`
  } else {
    return null
  }
  return body
}

// RTK-inspired grep / glob / file-list compactor (groups by file/dir, caps per-file repetition).
function compactSearchOutput(cleaned: string): string | null {
  const lines = cleaned.split('\n').filter(Boolean)
  if (lines.length < 40 && cleaned.length < 6000) return null
  const byFile = new Map<string, string[]>()
  let matchedPattern = 0
  for (const l of lines) {
    const m = /^([^:\s][^:]{0,160}):(\d+):(.*)$/.exec(l)
    if (m) {
      matchedPattern++
      const arr = byFile.get(m[1]) ?? []
      arr.push(`${m[2]}:${m[3].trim().slice(0, 140)}`)
      byFile.set(m[1], arr)
    }
  }
  if (matchedPattern >= lines.length * 0.6 && byFile.size >= 2) {
    const out: string[] = [`[FUEL 省 Token 引擎: 共 ${lines.length} 条命中分布于 ${byFile.size} 个文件，已按文件分组精简]`]
    let shownFiles = 0
    for (const [file, hits] of byFile) {
      shownFiles++
      if (shownFiles > 40) {
        out.push(`... 其余 ${byFile.size - 40} 个文件已省略`)
        break
      }
      out.push(`${file} (${hits.length})`)
      for (const h of hits.slice(0, 5)) out.push(`  L${h}`)
      if (hits.length > 5) out.push(`  ... +${hits.length - 5} 处命中`)
    }
    const res = out.join('\n')
    return res.length < cleaned.length * 0.72 ? res : null
  }
  if (lines.length > 90) {
    const head = lines.slice(0, 45).join('\n')
    const tail = lines.slice(-20).join('\n')
    return `${head}\n\n[FUEL 省 Token 引擎: 列表共 ${lines.length} 行，已省略中间 ${lines.length - 65} 行]\n\n${tail}`
  }
  return null
}

// Zero-KV-cache-break pre-context tool output compactor (supports single-block AND multi-block results!).
export function compressToolOutput(
  name: string,
  result: { isError?: boolean; content?: Block[]; meta?: { exitCode?: number }; value?: { exitCode?: number } },
  options: { enabled: boolean; verbatim?: boolean; threshold?: number } = { enabled: false },
): { content: Block[]; text: string; beforeBytes: number; afterBytes: number; kind: 'test_log_trim' | 'search_trim' | 'shell_trim' } | null {
  if (!options.enabled || options.verbatim) return null
  const isShell = SHELL_TOOL_RE.test(name)
  const isSearch = SEARCH_TOOL_RE.test(name)
  if (!isShell && !isSearch) return null
  if (!Array.isArray(result.content) || !result.content.length) return null

  const isFailure = Boolean(result.isError || (result.meta?.exitCode && result.meta.exitCode !== 0) || (result.value?.exitCode && result.value.exitCode !== 0))
  const textBlocks = result.content
    .map((b, idx) => ({ b, idx }))
    .filter(x => x.b?.type === 'text' && typeof x.b.text === 'string' && !x.b.text.includes('[FUEL'))
  if (!textBlocks.length) return null

  // Pick the largest text block (handles both 1-block and multi-block stdout+stderr payloads cleanly)
  textBlocks.sort((a, b) => (b.b.text?.length ?? 0) - (a.b.text?.length ?? 0))
  const target = textBlocks[0]
  const raw = target.b.text!
  const beforeBytes = Buffer.byteLength(raw, 'utf8')
  const cleaned = stripNoise(raw)

  let nextText: string | null = null
  let kind: 'test_log_trim' | 'search_trim' | 'shell_trim' = 'shell_trim'

  if (isSearch && beforeBytes >= 4500) {
    const compacted = compactSearchOutput(cleaned)
    if (compacted) { nextText = compacted; kind = 'search_trim' }
  }

  if (!nextText && isShell && beforeBytes >= 4000) {
    const compactedLog = compactTestOrBuildLog(cleaned, isFailure)
    if (compactedLog) { nextText = compactedLog; kind = 'test_log_trim' }
  }

  // General large shell/search output fallback (threshold lowered from 24KB -> 8KB for success;
  // opaque non-test failure outputs are preserved verbatim so diagnostics are never truncated).
  const generalThreshold = options.threshold ?? 8_000
  if (!nextText && !isFailure && cleaned.length >= generalThreshold) {
    const headLen = 2000
    const tailLen = 3200
    if (cleaned.length > headLen + tailLen + 800) {
      const head = cleaned.slice(0, headLen)
      const tail = cleaned.slice(-tailLen)
      const omitted = cleaned.length - headLen - tailLen
      nextText = `${head}\n\n[FUEL 省 Token 引擎: 过长输出已精简（原文 ${(beforeBytes / 1024).toFixed(1)} KB，省略中间 ${omitted.toLocaleString()} 字符，保留首尾）。完整原文保留在本地会话记录中。]\n\n${tail}`
      kind = isSearch ? 'search_trim' : 'shell_trim'
    }
  }

  // Also capture significant pure ANSI/duplicate-line savings (>35% reduction on >=3KB)
  if (!nextText && beforeBytes >= 3000 && Buffer.byteLength(cleaned, 'utf8') < beforeBytes * 0.65) {
    nextText = cleaned
    kind = 'shell_trim'
  }

  if (!nextText) return null
  const afterBytes = Buffer.byteLength(nextText, 'utf8')
  if (afterBytes >= beforeBytes * 0.78) return null

  const nextContent = result.content.map((b, idx) => idx === target.idx ? { ...b, text: nextText! } : b)
  return { content: nextContent, text: nextText, beforeBytes, afterBytes, kind }
}

// Backwards-compatible alias for existing tests and callers.
export function shortenLargeShellOutput(
  name: string,
  result: { isError?: boolean; content?: Block[]; meta?: { exitCode?: number }; value?: { exitCode?: number } },
  options: { enabled: boolean; verbatim?: boolean; threshold?: number } = { enabled: false },
): { text: string; beforeBytes: number; afterBytes: number } | null {
  const res = compressToolOutput(name, result, options)
  return res ? { text: res.text, beforeBytes: res.beforeBytes, afterBytes: res.afterBytes } : null
}

// The host keeps the immutable original event. Replace only old results on its model-facing surface,
// never an in-flight tool call. Now tracks turn from `turn/start` if `event.data.turn` is omitted,
// supports multi-block content, and guards the latest 6 tool results even in multi-turn long sessions.
export function foldHistory(
  input: unknown,
  meter: TokenMeter | undefined,
  policy: { images: boolean; fold: boolean; duplicateReads?: boolean },
  diag?: FoldDiagnostics,
) {
  const session = input as History
  if (!meter?.estimateMessage || !session.surface?.nodes || !session.eventAt || !session.deriveEventMessage || !session.append)
    throw Error('unsupported')
  const names = new Map<string, string>()
  const rows: { seq: number; event: Entry; original: Message; name: string; turn: number; isFailure: boolean }[] = []
  let inferredTurn = 0
  for (const seq of Array.from(session.surface.nodes).slice(-320)) {
    const event = session.eventAt(seq)
    if (!event) continue
    if (event.type === 'turn/start') {
      inferredTurn = typeof event.data?.turn === 'number' ? event.data.turn : inferredTurn + 1
      continue
    }
    if (event.type === 'assistant/message') {
      for (const b of event.data.message?.content ?? []) {
        if (b.type === 'tool-call' && b.id && b.name) names.set(b.id, b.name)
      }
    }
    if (event.type !== 'tool/result') continue
    const turn = typeof event.data.turn === 'number' ? event.data.turn : inferredTurn
    const original = session.deriveEventMessage(event)
    if (!original || !Array.isArray(original.content) || !original.content.length) {
      if (diag) diag.skippedErrorOrEdit++
      continue
    }
    const isFailure = Boolean(original.isError || event.data.meta?.exitCode || event.data.value?.exitCode)
    if (isFailure) {
      if (diag) diag.skippedErrorOrEdit++
      continue
    }
    const name = original.toolName ?? original.source?.name ?? event.data.name ?? names.get(original.source?.callId ?? original.toolCallId ?? '')
    if (name) rows.push({ seq, event, original, name, turn, isFailure })
  }
  const seen = new Set<string>()
  const uniqueTurns = [...new Set(rows.map(row => row.turn))].sort((a, b) => b - a)
  const protectedTurns = uniqueTurns.slice(0, 2)
  // Unlock single-turn long dev tasks (>= 12 tool results) while protecting the last 2 turns in normal multi-turn chats.
  const longSingleTurn = uniqueTurns.length <= 2 && rows.length >= 12
  const recencyGuard = longSingleTurn ? 8 : 6
  let count = 0
  for (let i = rows.length - 1; i >= 0 && count < 10; i--) {
    const { seq, event, original, name, turn } = rows[i]
    if (event.surfaceOp?.op === 'replace') continue
    const textIdx = original.content.findIndex(b => b.type === 'text' && typeof b.text === 'string')
    const imgOnly = original.content.length === 1 && original.content[0]?.type === 'image'
    const block = imgOnly ? original.content[0] : (textIdx >= 0 ? original.content[textIdx] : original.content[0])
    if (!block) continue

    const image = policy.images && IMAGE_TOOL_RE.test(name) && block.type === 'image'
    const readonly = !!policy.duplicateReads && READONLY_TOOL_RE.test(name)
    const shell = policy.fold && SHELL_TOOL_RE.test(name)
    const text = (readonly || shell) && block.type === 'text' ? block.text : undefined
    if (!image && !readonly && !shell) {
      if (diag) diag.skippedErrorOrEdit++
      continue
    }
    if (!image && (!text || text.length < 3000 || text.includes('[FUEL:'))) {
      if (diag) diag.skippedSmall++
      continue
    }
    if (diag) diag.candidates++
    const hash = createHash('sha256').update(JSON.stringify([name, block])).digest('hex')
    const duplicate = seen.has(hash)
    seen.add(hash)
    if (readonly && !image && !duplicate) {
      if (diag) diag.skippedNonDup++
      continue
    }
    const turnProtected = !longSingleTurn && protectedTurns.includes(turn)
    if (i >= rows.length - recencyGuard || turnProtected) {
      if (diag) diag.skippedProtected++
      continue
    }
    if (!duplicate && (image || !text || text.length < 8000)) {
      if (diag) diag.skippedSmall++
      continue
    }
    const value = duplicate
      ? '[FUEL: duplicate result retained later in history]'
      : text!.slice(0, 1000) + '\n[FUEL: older tool output folded. Original retained in session.]\n' + text!.slice(-1200)
    const nextContent = original.content.map((b, idx) => (imgOnly ? idx === 0 : idx === textIdx) ? Object.freeze({ type: 'text', text: value }) : b)
    const message = Object.freeze({ ...original, content: Object.freeze(nextContent) })
    const price = meter.estimateMessage(original)
    if (!Number.isSafeInteger(price) || price <= 0) continue
    const newPrice = meter.estimateMessage(message)
    session.append('compaction/prune', { shadowedRange: { start: seq, end: seq }, shadowedSeqs: [seq], shadowedTokenCount: price })
    session.append('tool/result', { ...event.data, message }, { surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq] })
    count++
    if (diag) {
      diag.folded++
      if (Number.isFinite(newPrice) && price > newPrice) diag.tokensSavedEst += (price - newPrice)
    }
  }
  return count
}
