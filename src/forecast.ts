export interface Sample {
  horizon: number
  total: number
  calls: number
  medianCall: number
  calibrationError?: number
}

export interface ForecastInput {
  samples: readonly Sample[]
  consumed: number
  calls: readonly (number | null)[]
  missingCalls?: number
  limit?: number
  growth?: number
  retries?: number
  toolCalls?: number
}

export type ForecastShiftKind = 'spike' | 'step_up' | 'step_down'
export type ForecastConfidence = 'normal' | 'low' | 'none'

export interface ForecastShift {
  kind: ForecastShiftKind
  severe: boolean
  ratio: number
  baselineCall: number
  latestCall: number
  priorCall: number | null
  recentPaceCall: number
}

export interface ForecastScenario {
  total: number
  remaining: number
  perCall: number
  remainingCalls: number
}

export interface ForecastScenarios {
  persistLatest: ForecastScenario
  recentPace: ForecastScenario
}

export interface ForecastResult {
  total: number | null
  remaining: number | null
  interval: [number, number] | null
  overBudgetProbability: number | null
  samples: number
  calibrated: boolean
  drivers: string[]
  incomplete: boolean
  missingCalls: number
  confidence: ForecastConfidence
  outOfDistribution: boolean
  shift: ForecastShift | null
  baselineTotal: number | null
  scenarios: ForecastScenarios | null
  reason: 'ok' | 'cold_start' | 'incomplete_usage' | 'regime_shift'
}

export function quantile(numbers: readonly number[], p: number): number {
  const sorted = [...numbers].sort((a, b) => a - b)
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1))
  return sorted[index] ?? 0
}

function isMeasuredCall(value: number | null): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

export function forecast({ samples, consumed, calls, missingCalls = 0, limit, growth = 0, retries = 0, toolCalls = 0 }: ForecastInput): ForecastResult {
  const unknownInCalls = calls.filter(value => !isMeasuredCall(value)).length
  const unknownCalls = Math.max(Number.isSafeInteger(missingCalls) && missingCalls > 0 ? missingCalls : 0, unknownInCalls)
  const measuredCalls = calls.filter(isMeasuredCall)
  const drivers = [
    ...(unknownCalls > 0 ? ['usage_gap'] : []),
    ...(growth >= 0.2 ? ['context_growth'] : []),
    ...(retries > 0 ? ['retries'] : []),
    ...(toolCalls >= 4 ? ['tool_activity'] : []),
  ]
  const horizon = calls.length
  const candidates = samples.filter(s => s.horizon > horizon).slice(-60)

  // Interrupted or unmeasured calls must never be coerced to zero or used to lower a forecast.
  if (unknownCalls > 0) {
    return {
      total: null,
      remaining: null,
      interval: null,
      overBudgetProbability: limit !== undefined && consumed > limit ? 1 : null,
      samples: candidates.length,
      calibrated: false,
      drivers,
      incomplete: true,
      missingCalls: unknownCalls,
      confidence: 'none',
      outOfDistribution: false,
      shift: null,
      baselineTotal: null,
      scenarios: null,
      reason: 'incomplete_usage',
    }
  }

  if (candidates.length < 3) {
    return {
      total: null,
      remaining: null,
      interval: null,
      overBudgetProbability: limit !== undefined && consumed > limit ? 1 : null,
      samples: candidates.length,
      calibrated: false,
      drivers,
      incomplete: false,
      missingCalls: 0,
      confidence: 'none',
      outOfDistribution: false,
      shift: null,
      baselineTotal: null,
      scenarios: null,
      reason: 'cold_start',
    }
  }

  const recent = measuredCalls.slice(-4)
  const current = quantile(recent, 0.5)
  const predictions = candidates.map(s => {
    if (!horizon) return Math.max(consumed, s.total)
    const scale = current && s.medianCall ? Math.max(0.5, Math.min(3, current / s.medianCall)) : 1
    const remainingCalls = s.calls - horizon
    return consumed + Math.max(0, remainingCalls) * s.medianCall * scale
  })
  const baselinePrediction = Math.round(quantile(predictions, 0.5))

  const remainingCallCounts = candidates.map(s => Math.max(0, s.calls - horizon))
  const medianRemainingCalls = quantile(remainingCallCounts, 0.5)
  const latestCall = measuredCalls.at(-1) ?? 0
  const tailCalls = measuredCalls.slice(-2)
  const recentPaceCall = tailCalls.length >= 2
    ? Math.round((tailCalls[0] + tailCalls[1]) / 2)
    : latestCall

  const scenarios: ForecastScenarios | null = horizon > 0 ? {
    persistLatest: {
      total: Math.round(consumed + medianRemainingCalls * latestCall),
      remaining: Math.round(medianRemainingCalls * latestCall),
      perCall: latestCall,
      remainingCalls: medianRemainingCalls,
    },
    recentPace: {
      total: Math.round(consumed + medianRemainingCalls * recentPaceCall),
      remaining: Math.round(medianRemainingCalls * recentPaceCall),
      perCall: recentPaceCall,
      remainingCalls: medianRemainingCalls,
    },
  } : null

  const histMedians = candidates.map(s => s.medianCall).filter(v => v > 0)
  const baselineCall = histMedians.length ? quantile(histMedians, 0.5) : 0
  const histP95 = histMedians.length ? quantile(histMedians, 0.95) : 0
  const histP05 = histMedians.length ? quantile(histMedians, 0.05) : 0
  const priorCalls = measuredCalls.slice(0, -1)
  const priorCall = priorCalls.length ? quantile(priorCalls, 0.5) : null
  const prevCall = measuredCalls.length >= 2 ? measuredCalls[measuredCalls.length - 2] : null

  let shift: ForecastShift | null = null
  if (horizon > 0 && baselineCall > 0) {
    const latestRatio = latestCall / baselineCall
    const paceRatio = recentPaceCall / baselineCall
    const histHigh = Math.max(histP95, baselineCall * 1.5)
    const histLow = Math.min(histP05, baselineCall * 0.65)

    const isElevated = (value: number) => value >= baselineCall * 2 && value > histHigh * 1.25 && value - baselineCall >= 200
    const isHighSpike = latestCall >= baselineCall * 2.5 && latestCall > histHigh * 1.5 && latestCall - baselineCall >= 200
    const isIntraTurnSpike = priorCall !== null && priorCall > 0
      && latestCall >= priorCall * 2.5 && latestCall - priorCall >= 200
      && latestCall > histHigh * 1.25
    const isSustainedUp = measuredCalls.length >= 2 && isElevated(latestCall) && isElevated(prevCall!)

    const isDepressed = (value: number) => baselineCall >= 200 && value <= baselineCall * 0.45 && value <= histLow && baselineCall - value >= 150
    const isSustainedDown = measuredCalls.length >= 2 && isDepressed(latestCall) && isDepressed(prevCall!)

    if (isSustainedUp) {
      shift = {
        kind: 'step_up',
        severe: paceRatio > 3,
        ratio: Number(paceRatio.toFixed(3)),
        baselineCall,
        latestCall,
        priorCall,
        recentPaceCall,
      }
    } else if (isHighSpike || isIntraTurnSpike) {
      shift = {
        kind: 'spike',
        severe: latestRatio > 3,
        ratio: Number(latestRatio.toFixed(3)),
        baselineCall,
        latestCall,
        priorCall,
        recentPaceCall,
      }
    } else if (isSustainedDown) {
      shift = {
        kind: 'step_down',
        severe: paceRatio < 0.35,
        ratio: Number(paceRatio.toFixed(3)),
        baselineCall,
        latestCall,
        priorCall,
        recentPaceCall,
      }
    }
  }

  if (shift) {
    drivers.push(
      shift.kind === 'spike' ? 'workload_spike'
      : shift.kind === 'step_up' ? 'workload_step_up'
      : 'workload_step_down',
    )
  }

  const errors = candidates.flatMap(s => s.calibrationError === undefined ? [] : [s.calibrationError])
  const calibrated = !shift && errors.length >= 9
  // Split/forward empirical residual interval (90% target, measured in benchmark).
  const radius = calibrated ? quantile(errors.map(Math.abs), Math.ceil((errors.length + 1) * 0.9) / errors.length) : 0
  const baseInterval: [number, number] | null = candidates.length >= 5 ? [
    Math.max(consumed, Math.floor(Math.min(baselinePrediction - radius, quantile(predictions, 0.05)))),
    Math.ceil(Math.max(baselinePrediction + radius, quantile(predictions, 0.95))),
  ] : null

  let interval: [number, number] | null = baseInterval
  if (shift && scenarios) {
    const lows = [baselinePrediction, scenarios.persistLatest.total, scenarios.recentPace.total]
    const highs = [baselinePrediction, scenarios.persistLatest.total, scenarios.recentPace.total]
    if (baseInterval) {
      lows.push(baseInterval[0])
      highs.push(baseInterval[1])
    }
    interval = [
      Math.max(consumed, Math.floor(Math.min(...lows))),
      Math.ceil(Math.max(...highs)),
    ]
  }

  // Suppress historical point forecast on severe sustained regime mismatch where
  // historical scaling is out of distribution; expose baselineTotal and scenarios explicitly.
  const suppressPoint = Boolean(shift && shift.severe && (shift.kind === 'step_up' || shift.kind === 'step_down'))
  const total = suppressPoint ? null : baselinePrediction
  const remaining = total === null ? null : total - consumed

  const riskDistribution = calibrated ? errors.map(error => Math.max(consumed, baselinePrediction + error)) : predictions
  let overBudgetProbability: number | null = null
  if (limit !== undefined && consumed > limit) overBudgetProbability = 1
  else if (!shift && limit !== undefined && riskDistribution.length >= 10) {
    overBudgetProbability = (1 + riskDistribution.filter(value => value > limit).length) / (riskDistribution.length + 2)
  }

  const confidence: ForecastConfidence = shift
    ? (suppressPoint ? 'none' : 'low')
    : (calibrated ? 'normal' : 'low')

  return {
    total,
    remaining,
    interval,
    samples: candidates.length,
    calibrated,
    overBudgetProbability,
    drivers,
    incomplete: false,
    missingCalls: 0,
    confidence,
    outOfDistribution: Boolean(shift),
    shift,
    baselineTotal: baselinePrediction,
    scenarios,
    reason: shift ? 'regime_shift' : 'ok',
  }
}
