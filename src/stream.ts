import { account } from './accounting.js'
import type { Usage } from './accounting.js'

export interface Chunk {
  type: string
  usage?: unknown
  reason?: { kind: string }
}
export type Gap = 'cancelled' | 'stream-error' | 'no-finish'
export type UsageStatus = Gap | 'reported' | 'no-usage' | 'empty-usage' | 'invalid-usage'

// One invocation of the host waterfall = one local attempt. The durable
// assistant event is a second view of the same request, never a new charge.
export async function* tapStream<T extends Chunk>(
  stream: () => AsyncIterable<T>,
  complete: (usage: Usage | null, reason: string, status: UsageStatus, frames:number) => void,
  interrupted?: (reason: Gap, frames:number) => void,
): AsyncGenerator<T> {
  let usage: Usage | null = null
  let frames = 0, done = false
  let gap: Gap = 'cancelled'
  try {
    for await (const chunk of stream()) {
      if (!done && chunk.type === 'usage') {
        frames++
        try { usage = account(chunk.usage) } catch { usage = null }
      }
      if (!done && chunk.type === 'finish') {
        done = true
        // Some adapters initialize missing input/output counters to zero.
        const status = !frames ? 'no-usage' : !usage ? 'invalid-usage' :
          usage.total === 0 ? 'empty-usage' : 'reported'
        try { complete(status==='reported' ? usage : null, chunk.reason?.kind ?? 'unknown', status, frames) }
        catch { /* A telemetry failure cannot alter the provider stream. */ }
      }
      yield chunk
    }
    gap = 'no-finish'
  } catch (error) {
    gap = 'stream-error'
    throw error
  } finally {
    if (!done) {
      try { interrupted?.(gap, frames) } catch { /* Leave the original outcome intact. */ }
    }
  }
}
