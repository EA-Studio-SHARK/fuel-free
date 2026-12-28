import { createHmac } from 'node:crypto'

type Request = {
  provider: string; model: string; reasoningEffort?: string; system?: string
  tools?: readonly unknown[]; messages: readonly { role: string; content?: unknown }[]
}

export interface Prefix {
  route: string
  system: string
  tools: string[]
  messages: string[]
  messageCount: number
}

export function digest(key: Buffer, value: unknown): string {
  return createHmac('sha256', key).update(JSON.stringify(value) ?? 'undefined').digest('hex')
}

export function fingerprint(key: Buffer, request: Request): Prefix {
  const system = request.messages.filter(message => message.role === 'system').map(message => message.content)
  return {
    route: digest(key, [request.provider, request.model, request.reasoningEffort]),
    system: digest(key, [request.system, system]),
    tools: (request.tools ?? []).map(tool => digest(key, tool)),
    messages: request.messages.slice(0, 2048).map(message => digest(key, [message.role, message.content])),
    messageCount: request.messages.length,
  }
}

function prefixLength(a: readonly string[], b: readonly string[]): number {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  return i
}

export function compare(previous: Prefix, next: Prefix) {
  const changes: string[] = []
  if (previous.route !== next.route) changes.push('route_changed')
  if (previous.system !== next.system) changes.push('system_changed')
  if (prefixLength(previous.tools, next.tools) !== Math.max(previous.tools.length, next.tools.length)) {
    const same = [...previous.tools].sort().join(',') === [...next.tools].sort().join(',')
    changes.push(same ? 'tools_reordered' : 'tools_changed')
  }
  const commonMessages = prefixLength(previous.messages, next.messages)
  if (commonMessages < previous.messages.length || next.messageCount < previous.messageCount) changes.push('history_rewritten')
  const identical = commonMessages === previous.messageCount && commonMessages === next.messageCount && !changes.length
  return { changes, commonMessages, identical, truncated: Math.max(previous.messageCount, next.messageCount) > 2048 }
}

export interface CacheSample {
  read: number | null
  prompt: number
  stable: boolean
}

export function simulate(samples: readonly CacheSample[], nextPrompt: number) {
  const measured = samples.filter(s => s.read !== null && s.prompt > 0)
  if (!measured.length || nextPrompt <= 0) return null
  const scenario = (stable: boolean) => {
    const group = measured.filter(s => s.stable === stable)
    if (group.length < 3) return null
    const weight = group.reduce((sum, s) => sum + s.prompt, 0)
    const hitRate = group.reduce((sum, s) => sum + (s.read ?? 0), 0) / weight
    return { count: group.length, hitRate, estimatedRead: Math.round(nextPrompt * hitRate) }
  }
  return { stable: scenario(true), changed: scenario(false) }
}
