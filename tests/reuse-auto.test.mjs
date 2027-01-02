import test from 'node:test'
import assert from 'node:assert/strict'
import { restoreRead } from '../dist/reads.js'
import { selectExportRead } from '../dist/reuse/auto.js'

const DEFAULT_PATH = '/virtual/nonexistent/foo.ts'
const DEFAULT_LINES = [
  'export const answer = 42',
  'const internal = answer + 1',
  'export function compute() { return internal }',
]

function makeMeta(path = DEFAULT_PATH, lines = DEFAULT_LINES, patch = {}) {
  return {
    path,
    offset: 1,
    totalLines: lines.length,
    lines: lines.map((text, index) => ({ number: index + 1, text })),
    ...patch,
  }
}

function formatRead(meta) {
  return [{
    type: 'text',
    text: '<path>' + meta.path + '</path>\n<type>file</type>\n<content>\n' +
      meta.lines.map(line => line.number + ': ' + line.text).join('\n') +
      '\n\n(End of file - total ' + meta.totalLines + ' lines)\n</content>',
  }]
}

function makeCase(overrides = {}) {
  const path = overrides.path ?? DEFAULT_PATH
  const lines = overrides.lines ?? DEFAULT_LINES
  const meta = 'meta' in overrides ? overrides.meta : makeMeta(path, lines)
  const content = 'content' in overrides ? overrides.content : restoreRead(meta)
  const exec = {
    name: 'read',
    callId: 'call-1',
    rootCallId: 'call-1',
    signal: new AbortController().signal,
    arguments: { file_path: path },
    ...overrides.exec,
  }
  const result = {
    content,
    isError: false,
    meta,
    ...overrides.result,
  }
  const decision = overrides.decision ?? { kind: 'accept' }
  const question = 'question' in overrides ? overrides.question : '列出 foo.ts 的显式导出名称'
  return { exec, result, decision, question }
}

test('accepts exact export-list question for clean root read without mutating inputs', () => {
  const base = makeCase()
  const before = {
    args: structuredClone(base.exec.arguments),
    result: structuredClone(base.result),
    decision: structuredClone(base.decision),
  }
  const got = selectExportRead(base.exec, base.result, base.decision, base.question)
  assert.equal(typeof got?.then, 'undefined')
  assert.deepEqual(got, { name: 'foo.ts', source: DEFAULT_LINES.join('\n') })
  assert.deepEqual(base.exec.arguments, before.args)
  assert.deepEqual(base.result, before.result)
  assert.deepEqual(base.decision, before.decision)

  const trimmed = makeCase({ question: '  \t列出 foo.ts 的显式导出名称\r\n  ' })
  assert.deepEqual(
    selectExportRead(trimmed.exec, trimmed.result, trimmed.decision, trimmed.question),
    { name: 'foo.ts', source: DEFAULT_LINES.join('\n') },
  )

  const dynamicLines = ['export type Id = string', '', 'export const id: Id = "a"']
  const dynamic = makeCase({
    path: '/virtual/nonexistent/nested/alpha-util.ts',
    lines: dynamicLines,
    question: '列出 alpha-util.ts 的显式导出名称',
  })
  assert.deepEqual(
    selectExportRead(dynamic.exec, dynamic.result, dynamic.decision, dynamic.question),
    { name: 'alpha-util.ts', source: dynamicLines.join('\n') },
  )

  const single = makeCase({
    path: '/virtual/nonexistent/solo.ts',
    lines: ['export default 1'],
    question: '列出 solo.ts 的显式导出名称',
  })
  assert.deepEqual(
    selectExportRead(single.exec, single.result, single.decision, single.question),
    { name: 'solo.ts', source: 'export default 1' },
  )
})

test('rejects altered, extra, mismatched, or empty questions', () => {
  const questions = [
    '请列出 foo.ts 的显式导出名称',
    '列出 foo.ts 的显式导出名称。',
    '列出 foo.ts 的显式导出名称？',
    '列出 foo.ts 的显式导出名称并解释',
    '列出 foo.ts 的显式导出名称\n顺便说明',
    '列出 foo.ts 的导出名称',
    '列出 foo.ts 的所有显式导出名称',
    '列出 bar.ts 的显式导出名称',
    '列出 /virtual/nonexistent/foo.ts 的显式导出名称',
    '列出 nonexistent/foo.ts 的显式导出名称',
    '',
    '   ',
  ]
  for (const question of questions) {
    const c = makeCase({ question })
    assert.equal(selectExportRead(c.exec, c.result, c.decision, c.question), undefined, question)
  }
})

test('rejects path mismatches, relative paths, and non-exclusive arguments', () => {
  const argCases = [
    ['different dir', { file_path: '/virtual/other/foo.ts' }],
    ['different file', { file_path: '/virtual/nonexistent/bar.ts' }],
    ['unnormalized traversal', { file_path: '/virtual/a/../nonexistent/foo.ts' }],
    ['bare relative', { file_path: 'foo.ts' }],
    ['dot relative', { file_path: './foo.ts' }],
    ['nested relative', { file_path: 'nonexistent/foo.ts' }],
    ['extra offset', { file_path: DEFAULT_PATH, offset: 1 }],
    ['extra limit', { file_path: DEFAULT_PATH, limit: 10 }],
    ['empty args', {}],
    ['null args', null],
    ['wrong key', { path: DEFAULT_PATH }],
    ['empty file_path', { file_path: '' }],
    ['non-string file_path', { file_path: 123 }],
  ]
  for (const [label, args] of argCases) {
    const c = makeCase({ exec: { arguments: args } })
    assert.equal(selectExportRead(c.exec, c.result, c.decision, c.question), undefined, label)
  }

  for (const relPath of ['foo.ts', 'nonexistent/foo.ts']) {
    const c = makeCase({ path: relPath })
    assert.equal(selectExportRead(c.exec, c.result, c.decision, c.question), undefined, relPath)
  }
})

test('rejects truncated, partial, or invalid restoreRead metadata', () => {
  const invalidMetas = [
    ['non-1 offset', makeMeta(DEFAULT_PATH, ['export const b = 2'], {
      offset: 2,
      totalLines: 3,
      lines: [{ number: 2, text: 'export const b = 2' }],
    })],
    ['totalLines mismatch', makeMeta(DEFAULT_PATH, DEFAULT_LINES, { totalLines: 10 })],
    ['truncated line text', makeMeta(DEFAULT_PATH, ['export const big = "x" (line truncated to 2000 chars)'])],
    ['non-sequential lines', makeMeta(DEFAULT_PATH, DEFAULT_LINES, {
      totalLines: 2,
      lines: [
        { number: 1, text: 'export const a = 1' },
        { number: 3, text: 'export const c = 3' },
      ],
    })],
    ['empty lines', makeMeta(DEFAULT_PATH, [], { totalLines: 0, lines: [] })],
  ]
  for (const [label, meta] of invalidMetas) {
    assert.equal(restoreRead(meta), null, label)
    const c = makeCase({ meta, content: formatRead(meta) })
    assert.equal(selectExportRead(c.exec, c.result, c.decision, c.question), undefined, label)
  }

  for (const missing of [undefined, null]) {
    const c = makeCase({ meta: missing, content: restoreRead(makeMeta()) })
    assert.equal(selectExportRead(c.exec, c.result, c.decision, c.question), undefined, String(missing))
  }
})

test('rejects content mismatch, multi-block, non-text, error, and extra context outcomes', () => {
  const full = restoreRead(makeMeta())
  const tamperedMeta = makeMeta(DEFAULT_PATH, ['export const tampered = 0'])
  const patches = [
    ['extra trailing newline', { content: [{ type: 'text', text: full[0].text + '\n' }] }],
    ['altered body text', { content: [{ type: 'text', text: full[0].text.replace('42', '43') }] }],
    ['meta differs from content', { meta: tamperedMeta, content: full }],
    ['multiple content blocks', { content: [...full, { type: 'text', text: 'extra' }] }],
    ['empty content', { content: [] }],
    ['non-text block', { content: [{ type: 'image', text: full[0].text }] }],
    ['error outcome', { isError: true }],
    ['result additionalContexts', { additionalContexts: ['extra context'] }],
  ]
  for (const [label, patch] of patches) {
    const c = makeCase({ result: patch })
    assert.equal(selectExportRead(c.exec, c.result, c.decision, c.question), undefined, label)
  }
})

test('rejects cancelled, nested, and non-read executions', () => {
  const aborted = new AbortController()
  aborted.abort()

  const execPatches = [
    ['cancelled signal', { signal: aborted.signal }],
    ['nested parent', { parent: { callId: 'parent-1' } }],
    ['callId differs from rootCallId', { callId: 'child-1', rootCallId: 'root-1' }],
    ['non-read tool grep', { name: 'grep' }],
    ['non-read tool write', { name: 'write' }],
  ]
  for (const [label, patch] of execPatches) {
    const c = makeCase({ exec: patch })
    assert.equal(selectExportRead(c.exec, c.result, c.decision, c.question), undefined, label)
  }
})

test('rejects transformed and blocked decisions without mutating inputs', () => {
  const base = makeCase()
  const decisions = [
    ['rewritten content', { kind: 'accept', content: [{ type: 'text', text: '[DSH Fuel: excerpt only]' }] }],
    ['explicit identical content', { kind: 'accept', content: structuredClone(base.result.content) }],
    ['empty content transform', { kind: 'accept', content: [] }],
    ['value transform', { kind: 'accept', value: { exports: ['answer'] } }],
    ['decision additionalContexts', { kind: 'accept', additionalContexts: ['note'] }],
    ['blocked', { kind: 'block' }],
    ['blocked with content', { kind: 'block', content: [{ type: 'text', text: 'blocked' }] }],
  ]
  for (const [label, decision] of decisions) {
    const c = makeCase({ decision })
    const before = {
      args: structuredClone(c.exec.arguments),
      result: structuredClone(c.result),
      decision: structuredClone(c.decision),
    }
    assert.equal(selectExportRead(c.exec, c.result, c.decision, c.question), undefined, label)
    assert.deepEqual(c.exec.arguments, before.args, label)
    assert.deepEqual(c.result, before.result, label)
    assert.deepEqual(c.decision, before.decision, label)
  }
})
