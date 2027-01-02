/**
 * Experimental, pure, post-execution decision. Never executes or skips a tool,
 * never changes model/reasoning settings and never reports realized savings.
 * All prices in USD per million tokens. The adapter must supply conservative
 * whole-task bounds on a common horizon, including marker & optimizer work.
 * Baseline = lower bound. Candidate = upper bound without recovery. Recovery =
 * upper bound on the INCREMENTAL work if recovery occurs (all later reads).
 * One common currency, model/rate table and billing semantics per decision.
 * If production proof/calibration is missing, stale or out of distribution,
 * the adapter must not set boundsVerified/inDistribution; keep the original.
 * No rc.11 wiring or effect; no execution privileges.
 */
export type Envelope = {
  hit: number; miss: number; write: number; // disjoint; write price is all-in
  output: number; reasoning: number; // output includes reasoning iff "included"
  toolCalls: number; toolCost: number; overhead: number; latencyMs: number;
};
export type Pricing = {
  hit: number; miss: number; write: number; output: number; reasoning: number | null;
  reasoningMode: 'included' | 'separate';
};
export type Snapshot = {
  session: string; task: string; model: string; reasoningLevel: string;
  resource: string; scope: string; args: string; fileState: string;
  toolState: string; resultDigest: string; contextEpoch: string;
  atMs: number; success: boolean; original: boolean;
};
export type Proposal = {
  proof: {
    operation: string; experimentalOptIn: boolean; priorGuardsPassed: boolean;
    withinTurnCap: boolean; priorVisibleInFull: boolean; reversible: boolean;
    /** True only when ALL critical evidence remains available, not merely detected. */
    criticalEvidence: boolean; trustedProvenance: boolean; isolated: boolean;
    exactReadIntent: boolean; explicitFullRead: boolean; crossModule: boolean;
    complexRefactor: boolean; editing: boolean; maxAgeMs: number;
    checkedAtMs: number; previous: Snapshot; current: Snapshot;
  };
  quality: {
    correct: boolean; completed: boolean; evidenceRetained: boolean;
    noCriticalRegression: boolean; rereadGatePassed: boolean;
  };
  boundsVerified: boolean; inDistribution: boolean; prices: Pricing;
  baseline: Envelope; candidate: Envelope; recovery: Envelope;
  recoveryProbability: number; // upper probability, conditional envelope includes all follow-up costs
  prefix: { known: boolean; lostHitTokens: number;
    repricedAsMiss?: number; repricedAsWrite?: number }; // candidate already repriced
  limits: { minUsd: number; minFraction: number; extraMs: number; extraCalls: number };
};
type Projection = {
  baseline: number; candidate: number; recovery: number;
  expectedNet: number; margin: number;
};
export type Decision = {
  decision: 'keep' | 'eligible'; reasons: string[];
  evidence: 'projection-only'; projection: Projection | null;
};

const count = (x: number) => Number.isSafeInteger(x) && x >= 0;
const rate = (x: number) => Number.isFinite(x) && x >= 0;
const fraction = (x: number) => rate(x) && x <= 1;
const equalKey = (a: unknown, b: unknown) =>
  typeof a === 'string' && a.trim().length > 0 && a === b;
const keys = ['session','task','model','reasoningLevel','resource','scope','args',
  'fileState','toolState','resultDigest','contextEpoch'] as const;

function checkSafety(p: Proposal, reasons: string[]) {
  const g = p.proof, q = p.quality;
  if (g.experimentalOptIn !== true) reasons.push('disabled');
  if (g.priorGuardsPassed !== true || g.withinTurnCap !== true) reasons.push('existing-guard');
  if (g.operation !== 'read-file' || g.exactReadIntent !== true) reasons.push('not-exact-read');
  if (g.explicitFullRead !== false) reasons.push('full-read');
  if (g.editing !== false || g.complexRefactor !== false || g.crossModule !== false)
    reasons.push('complex-or-write');
  if (g.trustedProvenance !== true || g.isolated !== true) reasons.push('untrusted-or-concurrent');
  if (g.priorVisibleInFull !== true || g.reversible !== true || g.criticalEvidence !== true)
    reasons.push('missing-context');
  const a = g.previous, b = g.current;
  if (a.success !== true || b.success !== true || a.original !== true || b.original !== true)
    reasons.push('non-original-or-failed');
  for (const k of keys) if (!equalKey(a[k], b[k])) reasons.push('mismatch-' + k);
  if (!count(a.atMs) || !count(b.atMs) || !count(g.maxAgeMs) || g.maxAgeMs === 0 ||
      !count(g.checkedAtMs) || g.checkedAtMs < b.atMs || b.atMs < a.atMs ||
      g.checkedAtMs - a.atMs > g.maxAgeMs) reasons.push('stale');
  if (q.correct !== true || q.completed !== true || q.evidenceRetained !== true ||
      q.noCriticalRegression !== true || q.rereadGatePassed !== true) reasons.push('quality-veto');
}

function cost(v: Envelope, p: Pricing): number {
  if (![v.hit,v.miss,v.write,v.output,v.reasoning,v.toolCalls,v.latencyMs].every(count) ||
      !rate(v.overhead) || !rate(v.toolCost)) return NaN;
  if (p.reasoningMode === 'included' && v.reasoning > v.output) return NaN;
  const reasoning = p.reasoningMode === 'included' ? 0 :
    (v.reasoning === 0 ? 0 : v.reasoning * (p.reasoning ?? NaN));
  const fee = (v.hit*p.hit + v.miss*p.miss + v.write*p.write + v.output*p.output + reasoning) / 1e6;
  return fee + v.toolCost + v.overhead;
}

function result(reasons: string[], projection: Projection | null = null): Decision {
  return { decision: reasons.length ? 'keep' : 'eligible',
    evidence: 'projection-only', reasons, projection };
}

export function decideNetBenefit(input: Proposal): Decision {
  try {
    const reasons: string[] = [];
    checkSafety(input, reasons);
    if (reasons.length) return result(reasons);
    const { baseline: b, candidate: c, recovery: r, prices: p, prefix, limits: l,
      recoveryProbability: probability } = input;
    if (input.boundsVerified !== true || input.inDistribution !== true || !fraction(probability)) return result(['unknown-bounds']);
    if (!rate(l.minUsd) || !fraction(l.minFraction) || !count(l.extraMs) || !count(l.extraCalls))
      return result(['invalid-limits']);
    if (![p.hit,p.miss,p.write,p.output].every(rate) ||
        !['included','separate'].includes(p.reasoningMode) ||
        (p.reasoning !== null && !rate(p.reasoning))) return result(['unknown-pricing']);
    const baseline = cost(b,p), candidate = cost(c,p), recovery = cost(r,p);
    if (![baseline,candidate,recovery].every(rate)) return result(['unpriced-or-invalid-usage']);
    // A lost prefix must be explicitly covered by hot-to-cold migration in the candidate.
    // No extra cache credit is granted. Ambiguous (e.g. concurrent) changes are not modeled.
    const lost = prefix.lostHitTokens;
    // Gross repricing must not be inferred from net cold-count changes:
    // removing a repeated cold block can mask an unrelated prefix loss.
    const asMiss = prefix.repricedAsMiss === undefined ? 0 : prefix.repricedAsMiss;
    const asWrite = prefix.repricedAsWrite === undefined ? 0 : prefix.repricedAsWrite;
    if (prefix.known !== true || !count(lost) || b.hit - c.hit !== lost ||
        !count(asMiss) || !count(asWrite) || asMiss + asWrite !== lost ||
        c.miss < asMiss || c.write < asWrite)
      return result(['ambiguous-prefix']);
    const expectedNet = baseline - candidate - probability * recovery;
    const margin = Math.max(l.minUsd, l.minFraction * baseline);
    if (!Number.isFinite(expectedNet)) return result(['invalid-projection']);
    const guard = 16 * Number.EPSILON * Math.max(1,baseline,candidate,recovery*probability);
    if (expectedNet <= margin + guard) reasons.push('insufficient-net');
    const possible = probability > 0;
    // These are hard service limits on either attainable path, not average limits.
    if (c.latencyMs - b.latencyMs + (possible ? r.latencyMs : 0) > l.extraMs)
      reasons.push('latency-limit');
    if (c.toolCalls - b.toolCalls + (possible ? r.toolCalls : 0) > l.extraCalls)
      reasons.push('tool-limit');
    return result(reasons,{baseline,candidate,recovery,expectedNet,margin});
  } catch {
    return result(['malformed-proposal']);
  }
}

export type FollowUp = {
  session: string; task: string; resource: string; symbol: string; fileState: string;
  from: number; to: number; atMs: number;
};
export type FollowUpKind = 'unknown' | 'unrelated' | 'changed' | 'continuation' |
  'possible-reread' | 'explicit-restore';
/** Opaque ids only. Uses no path, source text or content. No causal attribution. */
export function classifyFollowUp(omitted: FollowUp, next: FollowUp, restoreRequested: boolean): FollowUpKind {
  if (!omitted || !next || typeof restoreRequested !== 'boolean') return 'unknown';
  for (const record of [omitted,next]) {
    for (const key of ['session','task','resource','symbol','fileState'] as const)
      if (!equalKey(record[key],record[key])) return 'unknown';
    if (![record.from,record.to,record.atMs].every(count) || record.from > record.to)
      return 'unknown';
  }
  if (omitted.atMs > next.atMs) return 'unknown';
  if (omitted.session !== next.session || omitted.task !== next.task ||
      omitted.resource !== next.resource) return 'unrelated';
  if (omitted.fileState !== next.fileState) return 'changed';
  if (omitted.symbol !== next.symbol || next.to < omitted.from || next.from > omitted.to)
    return 'continuation';
  if (restoreRequested) return 'explicit-restore';
  return next.from >= omitted.from && next.to <= omitted.to ? 'possible-reread' : 'continuation';
}

// This string must be included in the measured candidate bound by the future adapter.
export const repeatMarker = '仅省略本次重复结果。前文有相同完整结果；如需恢复，请明确要求完整重读。';

// Independent veto for experimental reads. No counterfactual is available
// from ordinary host data. Absence of a veto is NOT evidence of savings.
export type Risk = 'usage-gap'|'cache-evidence-missing'|'cache-drop'|'recent-reread'|'route-change'|'output-growth'
export function readRisk(signal:{
  missing:boolean; cacheMissing?:boolean; hitDrop:boolean; recovered:boolean; routeChanged:boolean;
  output:number|null; previousOutput:number|null
}): Risk | undefined {
  if(signal.missing) return 'usage-gap'
  if(signal.recovered) return 'recent-reread'
  if(signal.routeChanged) return 'route-change'
  if(signal.cacheMissing) return 'cache-evidence-missing'
  if(signal.hitDrop) return 'cache-drop'
  if(signal.output!=null && signal.previousOutput!=null &&
      signal.output>=2*signal.previousOutput && signal.output-signal.previousOutput>=256)return 'output-growth'
}

// Retrospective attribution for a *paired* experiment with one price sheet.
// Uses metered disjoint components, including output, over all calls on each
// arm. Never impute a price for missing rows or add a second reread charge.
export function pairedCost(a:Envelope,b:Envelope,p:Pricing){
  if(![p.hit,p.miss,p.write,p.output].every(rate)||p.reasoningMode!=='included')return null
  const base=cost(a,p), candidate=cost(b,p)
  if(!rate(base)||!rate(candidate)||!base)return null
  const outputDelta=(b.output-a.output)*p.output/1e6
  const headroom=base-candidate+outputDelta
  return {estimatedDelta:candidate-base, outputDelta, extraOutputBreakEven:p.output>0?headroom*1e6/p.output:null,
    extraOutput:b.output-a.output, reduction:(base-candidate)/base, invoiceVerified:false}
}
