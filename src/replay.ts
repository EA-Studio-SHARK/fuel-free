import { Buffer } from 'node:buffer'

type Message = { role: string; content?: unknown; toolCallId?: string; isError?: boolean; source?: { kind?: string; callId?: string } }
type Input = { messages: readonly Message[]; system?: string; tools?: readonly unknown[] }
type Ref = { index: number; original: number }
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? '')
const marker = (original: number) => [{ type: 'text', text: '[Exact repeat of read result in message ' + (original + 1) + ']' }]

// A sidecar plan for a local copy only. No provider request or session object is mutated.
export function replay(input: Input) {
  const sizes = { system: bytes(input.system), definitions: bytes(input.tools), user: 0, skills: 0, injected: 0, assistant: 0, results: 0, other: 0 }
  const messages = input.messages
  const copy = messages.slice()
  const refs: Ref[] = []
  const calls = new Map<string, string>()
  const seenIds = new Set<string>()
  const reads = new Map<string, number>()
  let before = 0, removed = 0
  let valid = true
  for (const [index, msg] of messages.entries()) {
    const size = bytes(msg.content)
    before += size
    const key = msg.role === 'system' || msg.role === 'developer' ? 'system' :
      msg.role === 'tool' ? 'results' : msg.role === 'assistant' ? 'assistant' :
      msg.role !== 'user' ? 'other' : msg.source?.kind === 'skill-catalog' ? 'skills' :
      msg.source?.kind && msg.source.kind !== 'user' ? 'injected' : 'user'
    sizes[key] += size
    if (msg.role !== 'assistant' && msg.role !== 'tool') {
      calls.clear()
      reads.clear()
      continue
    }
    if (msg.role === 'assistant') {
      if (!Array.isArray(msg.content) || calls.size) { reads.clear(); calls.clear(); continue }
      const operations = msg.content.filter(block => block?.type === 'tool-call')
      for (const op of operations) {
        if (!op.id || typeof op.id !== 'string' || seenIds.has(op.id)) valid = false
        seenIds.add(op.id)
      }
      const op = operations[0]
      if (operations.length !== 1 || op.name !== 'read' || typeof op.arguments !== 'string') { reads.clear(); continue }
      try {
        const args = JSON.parse(op.arguments)
        if (typeof args?.file_path !== 'string' || !args.file_path) { reads.clear(); continue }
      } catch { reads.clear(); continue }
      calls.set(op.id, op.arguments)
      continue
    }
    const id = msg.toolCallId
    const args = id && calls.get(id)
    calls.clear()
    const content = msg.content
    if (!args || msg.source?.kind !== 'tool' || msg.source.callId !== id || msg.isError ||
        !Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text' ||
        typeof content[0].text !== 'string' || size < 4096) { reads.clear(); continue }
    const original = reads.get(args)
    if (original === undefined || JSON.stringify(messages[original].content) !== JSON.stringify(content)) {
      reads.set(args, index)
      continue
    }
    const replacement = marker(original)
    copy[index] = { ...msg, content: replacement }
    refs.push({ index, original })
    removed += size - bytes(replacement)
  }
  if (!valid) { refs.length = 0; removed = 0 }
  const projected = valid ? copy : messages.slice()
  const restored = projected.slice()
  for (const { index, original } of refs) restored[index] = { ...projected[index], content: projected[original].content }
  const verified = refs.every(({ index }) => JSON.stringify(restored[index]) === JSON.stringify(messages[index]))
  return { projected, restored, summary: { sizes, before, after: verified ? before - removed : before,
    duplicates: verified ? refs.length : 0, verified: verified && refs.length > 0 } }
}

export function localCheck() {
  const read = (id: string, text: string): Message[] => [
    { role: 'assistant', content: [{ type: 'tool-call', id, name: 'read', arguments: '{"file_path":"sample.txt"}' }] },
    { role: 'tool', source: { kind: 'tool', callId: id }, toolCallId: id, content: [{ type: 'text', text }] },
  ]
  const text = 'sample line 0123456789\n'.repeat(512)
  const messages = [...read('a', text), ...read('b', text)]
  const original = JSON.stringify(messages)
  const { summary, restored } = replay({ messages })
  const changed = replay({ messages: [...read('a', text), ...read('b', text + 'x')] })
  return { ...summary, unchanged: JSON.stringify(messages) === original && JSON.stringify(restored) === original,
    changeProtected: changed.summary.duplicates === 0 }
}
