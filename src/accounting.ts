export type UsageFieldState = 'reported' | 'unreported' | 'not_applicable'

export interface FieldCapabilities {
  cacheRead?: boolean
  cacheWrite?: boolean
  reasoning?: boolean
}

export interface UsageFieldStates {
  read?: UsageFieldState
  write?: UsageFieldState
  reasoning?: UsageFieldState
}

export interface Usage {
  uncached: number
  output: number
  read: number | null
  write: number | null
  reasoning: number | null
  prompt: number
  total: number
  fieldStates?: UsageFieldStates
}

export interface Rate {
  reference?: { source: string; verifiedAt: string; applicability: string }
  uncached: number
  output: number
  read: number
  write: number
  capabilities?: Pick<FieldCapabilities, 'cacheRead' | 'cacheWrite'>
}

export interface CallCharges {
  uncached: number
  output: number
  read: number | null
  write: number | null
}

export type CostStatus = 'complete' | 'partial' | 'unpriced'

export interface ResolvedFieldStates {
  uncached: 'reported'
  output: 'reported'
  read: UsageFieldState
  write: UsageFieldState
}

export interface CostBreakdown {
  status: CostStatus
  usd: number | null
  knownUsd: number | null
  charges: CallCharges | null
  missingFields: ('read' | 'write')[]
  fieldStates: ResolvedFieldStates
}

export function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function parseCapabilities(raw: unknown): FieldCapabilities | null | undefined {
  if (raw === undefined) return undefined
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const out: FieldCapabilities = {}
  for (const key of ['cacheRead', 'cacheWrite', 'reasoning'] as const) {
    if (input[key] !== undefined) {
      if (typeof input[key] !== 'boolean') return null
      out[key] = input[key] as boolean
    }
  }
  return out
}

export function account(raw: unknown, capabilities?: FieldCapabilities): Usage | null {
  if (!raw || typeof raw !== 'object') return null
  const usage = raw as Record<string, unknown>
  const uncached = count(usage.inputTokens)
  const output = count(usage.outputTokens)
  if (uncached === null || output === null) return null
  for (const key of ['cacheReadTokens','cacheWriteTokens','reasoningTokens','totalTokens']) {
    if (usage[key] != null && count(usage[key]) === null) return null
  }
  const rawCaps = parseCapabilities(usage.capabilities)
  if (rawCaps === null) return null
  const argCaps = parseCapabilities(capabilities)
  if (argCaps === null) return null
  const mergedCaps = rawCaps || argCaps ? { ...rawCaps, ...argCaps } : undefined
  const read = count(usage.cacheReadTokens)
  const write = count(usage.cacheWriteTokens)
  const reasoning = count(usage.reasoningTokens)
  if (reasoning !== null && reasoning > output) return null
  const prompt = uncached + (read ?? 0) + (write ?? 0)
  const total = prompt + output
  if (!Number.isSafeInteger(total)) return null
  const reported = count(usage.totalTokens)
  if (reported !== null && reported !== total) return null
  const result: Usage = { uncached, output, read, write, reasoning, prompt, total }
  if (mergedCaps) {
    const fieldStates: UsageFieldStates = {}
    if (read !== null) fieldStates.read = 'reported'
    else if (mergedCaps.cacheRead === false) fieldStates.read = 'not_applicable'
    else if (mergedCaps.cacheRead === true) fieldStates.read = 'unreported'
    if (write !== null) fieldStates.write = 'reported'
    else if (mergedCaps.cacheWrite === false) fieldStates.write = 'not_applicable'
    else if (mergedCaps.cacheWrite === true) fieldStates.write = 'unreported'
    if (reasoning !== null) fieldStates.reasoning = 'reported'
    else if (mergedCaps.reasoning === false) fieldStates.reasoning = 'not_applicable'
    else if (mergedCaps.reasoning === true) fieldStates.reasoning = 'unreported'
    if (Object.keys(fieldStates).length) result.fieldStates = fieldStates
  }
  return result
}

export function resolveCacheFieldState(
  value: number | null,
  usageState: UsageFieldState | undefined,
  capability: boolean | undefined,
  rateCapability: boolean | undefined,
  rateValue?: number,
): UsageFieldState {
  if (value !== null) return 'reported'
  if (usageState === 'not_applicable' || capability === false || rateCapability === false) return 'not_applicable'
  if (usageState === 'unreported' || capability === true || rateCapability === true) return 'unreported'
  if (rateValue !== undefined) return rateValue > 0 ? 'unreported' : 'not_applicable'
  return 'unreported'
}

export function usageFieldStates(
  usage: Usage,
  rate?: Rate,
  capabilities?: Pick<FieldCapabilities, 'cacheRead' | 'cacheWrite'>,
): ResolvedFieldStates {
  return {
    uncached: 'reported',
    output: 'reported',
    read: resolveCacheFieldState(usage.read, usage.fieldStates?.read, capabilities?.cacheRead, rate?.capabilities?.cacheRead, rate?.read),
    write: resolveCacheFieldState(usage.write, usage.fieldStates?.write, capabilities?.cacheWrite, rate?.capabilities?.cacheWrite, rate?.write),
  }
}

export function estimateCostDetail(
  usage: Usage,
  rate: Rate | undefined,
  capabilities?: Pick<FieldCapabilities, 'cacheRead' | 'cacheWrite'>,
): CostBreakdown {
  const fieldStates = usageFieldStates(usage, rate, capabilities)
  if (!rate) {
    return { status: 'unpriced', usd: null, knownUsd: null, charges: null, missingFields: [], fieldStates }
  }
  const missingFields: ('read' | 'write')[] = []
  if (fieldStates.read === 'unreported') missingFields.push('read')
  if (fieldStates.write === 'unreported') missingFields.push('write')
  const uncachedCharge = usage.uncached * rate.uncached / 1e6
  const outputCharge = usage.output * rate.output / 1e6
  const readCharge = usage.read !== null ? usage.read * rate.read / 1e6 : null
  const writeCharge = usage.write !== null ? usage.write * rate.write / 1e6 : null
  const knownUsd = (usage.uncached * rate.uncached + usage.output * rate.output
    + (usage.read ?? 0) * rate.read + (usage.write ?? 0) * rate.write) / 1e6
  const charges: CallCharges = {
    uncached: uncachedCharge,
    read: readCharge,
    write: writeCharge,
    output: outputCharge,
  }
  if (missingFields.length) {
    return { status: 'partial', usd: null, knownUsd, charges, missingFields, fieldStates }
  }
  return { status: 'complete', usd: knownUsd, knownUsd, charges, missingFields, fieldStates }
}

export function estimateCost(
  usage: Usage,
  rate: Rate | undefined,
  capabilities?: Pick<FieldCapabilities, 'cacheRead' | 'cacheWrite'>,
): number | null {
  return estimateCostDetail(usage, rate, capabilities).usd
}

export function totals(calls: readonly { usage: Usage | null; usd: number | null; knownUsd?: number | null; costStatus?: CostStatus }[]) {
  const sums = {
    callCount: calls.length, reportedCalls: 0, missingUsage: 0, unpricedCalls: 0, partialPricedCalls: 0, legacyPricedCalls: 0,
    uncached: 0, output: 0, read: 0, write: 0, reasoning: 0, total: 0,
    writeReportedCalls: 0, cacheReportedCalls: 0, cachePrompt: 0, cacheHitRate: null as number | null,
    reasoningReportedCalls: 0, knownUsd: 0, estimatedUsd: null as number | null,
  }
  for (const { usage, usd, knownUsd, costStatus } of calls) {
    if (usd === null) {
      sums.unpricedCalls++
      if (costStatus === 'partial' || (costStatus === undefined && typeof knownUsd === 'number' && Number.isFinite(knownUsd) && knownUsd >= 0)) {
        sums.partialPricedCalls++
        if (typeof knownUsd === 'number' && Number.isFinite(knownUsd) && knownUsd >= 0) sums.knownUsd += knownUsd
      }
    } else {
      sums.knownUsd += usd
      if (costStatus === undefined) sums.legacyPricedCalls++
    }
    if (!usage) { sums.missingUsage++; continue }
    sums.reportedCalls++
    sums.uncached += usage.uncached
    sums.output += usage.output
    sums.total += usage.total
    if (usage.write !== null) sums.writeReportedCalls++
    sums.write += usage.write ?? 0
    if (usage.read !== null) {
      sums.cacheReportedCalls++
      sums.cachePrompt += usage.prompt
      sums.read += usage.read
    }
    if (usage.reasoning !== null) {
      sums.reasoning += usage.reasoning
      sums.reasoningReportedCalls++
    }
  }
  if (sums.cachePrompt) sums.cacheHitRate = sums.read / sums.cachePrompt
  if (calls.length && sums.unpricedCalls === 0) sums.estimatedUsd = sums.knownUsd
  return sums
}
