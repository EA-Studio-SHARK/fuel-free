// 07. Reuse Decision Engine
// Net-benefit formula:
//   netBenefitUsd = recomputeCostUsd - retrievalCostUsd - verifyCostUsd - incrementalCostUsd - storageOverheadUsd - riskExpectedLossUsd
// Safety, correctness, and permissions ALWAYS take strict priority over theoretical savings.

export interface ReuseDecisionInput {
  originalBytes: number
  compactedBytes: number
  // Safety gates (any true value immediately vetoes reuse)
  editIntent?: boolean
  rereadRequested?: boolean
  hashMatched?: boolean
  authorized?: boolean
  // Optional economic parameters
  inputUsdPerMillion?: number // defaults to 0.27 (DeepSeek uncached input)
  verifyCostUsd?: number
  retrievalCostUsd?: number
  storageOverheadUsd?: number
  errorRiskProbability?: number // 0..1 conservative estimate of wrong-reuse fallback probability
  minOriginalBytes?: number // default 2048
  maxCompactedRatio?: number // default 0.65 (>= 35% net reduction)
  minSavedTokens?: number // default 220
}

export interface ReuseDecisionResult {
  reuse: boolean
  action: 'reuse' | 'recompute' | 'fallback_edit' | 'fallback_reread'
  reason: string
  recomputeTokens: number
  compactedTokens: number
  netSavedTokens: number
  recomputeCostUsd: number
  reuseTotalCostUsd: number
  netBenefitUsd: number
}

const DEFAULT_USD_PER_M = 0.27
const bytesToTokens = (bytes: number) => Math.max(0, Math.round(bytes / 3.6))

export function evaluateReuseDecision(input: ReuseDecisionInput): ReuseDecisionResult {
  const rate = input.inputUsdPerMillion ?? DEFAULT_USD_PER_M
  const recomputeTokens = bytesToTokens(input.originalBytes)
  const compactedTokens = bytesToTokens(input.compactedBytes)
  const recomputeCostUsd = (recomputeTokens / 1_000_000) * rate

  // 1. Ironclad safety gates first (correctness > savings)
  if (input.authorized === false) {
    return {
      reuse: false, action: 'recompute', reason: 'permission_denied',
      recomputeTokens, compactedTokens, netSavedTokens: 0,
      recomputeCostUsd, reuseTotalCostUsd: recomputeCostUsd, netBenefitUsd: 0,
    }
  }
  if (input.hashMatched === false) {
    return {
      reuse: false, action: 'recompute', reason: 'stale_hash',
      recomputeTokens, compactedTokens, netSavedTokens: 0,
      recomputeCostUsd, reuseTotalCostUsd: recomputeCostUsd, netBenefitUsd: 0,
    }
  }
  if (input.rereadRequested) {
    return {
      reuse: false, action: 'fallback_reread', reason: 'reread_full_text',
      recomputeTokens, compactedTokens, netSavedTokens: 0,
      recomputeCostUsd, reuseTotalCostUsd: recomputeCostUsd, netBenefitUsd: 0,
    }
  }
  if (input.editIntent) {
    return {
      reuse: false, action: 'fallback_edit', reason: 'edit_or_full_intent',
      recomputeTokens, compactedTokens, netSavedTokens: 0,
      recomputeCostUsd, reuseTotalCostUsd: recomputeCostUsd, netBenefitUsd: 0,
    }
  }

  // 2. Size & compression floor (avoid negative optimization on small files)
  const minBytes = input.minOriginalBytes ?? 2048
  const maxRatio = input.maxCompactedRatio ?? 0.65
  const minSavedTokens = input.minSavedTokens ?? 220
  if (input.originalBytes < minBytes) {
    return {
      reuse: false, action: 'recompute', reason: 'below_size_threshold',
      recomputeTokens, compactedTokens, netSavedTokens: 0,
      recomputeCostUsd, reuseTotalCostUsd: recomputeCostUsd, netBenefitUsd: 0,
    }
  }
  if (input.compactedBytes > input.originalBytes * maxRatio) {
    return {
      reuse: false, action: 'recompute', reason: 'insufficient_reduction',
      recomputeTokens, compactedTokens, netSavedTokens: 0,
      recomputeCostUsd, reuseTotalCostUsd: recomputeCostUsd, netBenefitUsd: 0,
    }
  }

  // 3. Explicit net-benefit economic equation
  const incrementalCostUsd = (compactedTokens / 1_000_000) * rate
  const retrievalCostUsd = input.retrievalCostUsd ?? 0.000002
  const verifyCostUsd = input.verifyCostUsd ?? 0.000003
  const storageOverheadUsd = input.storageOverheadUsd ?? 0.000001
  // Conservative expected fallback cost if the model decides to re-read full text
  const riskProb = Math.min(1, Math.max(0, input.errorRiskProbability ?? 0.08))
  const riskExpectedLossUsd = riskProb * recomputeCostUsd

  const reuseTotalCostUsd = incrementalCostUsd + retrievalCostUsd + verifyCostUsd + storageOverheadUsd + riskExpectedLossUsd
  const netBenefitUsd = recomputeCostUsd - reuseTotalCostUsd
  const netSavedTokens = Math.max(0, recomputeTokens - compactedTokens)

  if (netBenefitUsd <= 0 || netSavedTokens < minSavedTokens) {
    return {
      reuse: false, action: 'recompute', reason: 'negative_net_benefit',
      recomputeTokens, compactedTokens, netSavedTokens: 0,
      recomputeCostUsd, reuseTotalCostUsd, netBenefitUsd,
    }
  }

  return {
    reuse: true,
    action: 'reuse',
    reason: 'positive_net_benefit',
    recomputeTokens,
    compactedTokens,
    netSavedTokens,
    recomputeCostUsd,
    reuseTotalCostUsd,
    netBenefitUsd,
  }
}
