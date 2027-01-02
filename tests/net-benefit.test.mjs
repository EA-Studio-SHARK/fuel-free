import test from 'node:test';
import assert from 'node:assert/strict';
import { decideNetBenefit, classifyFollowUp, repeatMarker } from '../dist/net-benefit.js';
import { eligibleFixture } from './synthetic-fixture.ts';

function checkKeep(mutator, reason) {
  const p=eligibleFixture();
  mutator(p);
  const d=decideNetBenefit(p);
  assert.equal(d.decision,'keep');
  if(reason) assert.ok(d.reasons.includes(reason), JSON.stringify(d));
  return d;
}
function close(n,k){assert.ok(Math.abs(n-k)<1e-12,n+' != '+k)}

test('projected bounds & conditional recovery: no measured saving, no mutation',()=>{
  const p=eligibleFixture(), save=structuredClone(p), d=decideNetBenefit(p);
  assert.equal(d.decision,'eligible');
  assert.equal(d.evidence,'projection-only');
  assert.deepEqual(p,save);
  assert.deepEqual(Object.keys(d.projection).sort(),['baseline','candidate','expectedNet','margin','recovery']);
  close(d.projection.baseline,0.0064); close(d.projection.candidate,0.002);
  close(d.projection.recovery,0.0056); close(d.projection.expectedNet,0.00384);
  close(d.projection.margin,0.00032);
});

test('lower input but more generated output is cost-negative',()=>{
  const d=checkKeep(p=>p.candidate.output=1300,'insufficient-net');
  close(d.projection.expectedNet,-0.00096);
});
test('known write cost and optimizer, tool, follow-up expenses can each veto',()=>{
  for (const mutate of [
    p=>p.candidate.write=4200,p=>p.candidate.overhead=0.005,p=>p.candidate.toolCost=0.005,
    p=>p.recovery.toolCost=0.04,p=>p.recoveryProbability=1,
  ]) checkKeep(mutate,'insufficient-net');
});
test('loss of stable prefix is costed once; uncertain prefix does not get credit',()=>{
  const d=checkKeep(p=>{
    p.candidate.hit-=5000; p.candidate.miss+=5000; p.prefix.lostHitTokens=5000; p.prefix.repricedAsMiss=5000;
  },'insufficient-net');
  close(d.projection.candidate,0.0065);
  for(const mutate of [p=>p.candidate.hit++,p=>p.prefix.known=false,p=>p.prefix.lostHitTokens=1,
    p=>{p.prefix.lostHitTokens=5000;p.candidate.hit-=5000;}])
    checkKeep(mutate,'ambiguous-prefix');
});
test('included reasoning not billed twice; separate reasoning counted even on recovery',()=>{
  const p=eligibleFixture(); p.prices.reasoning=10;
  close(decideNetBenefit(p).projection.expectedNet,0.00384);
  p.prices.reasoningMode='separate';
  const d=decideNetBenefit(p);
  close(d.projection.baseline,0.0066); close(d.projection.candidate,0.0022);
  close(d.projection.recovery,0.0059);
  close(d.projection.expectedNet,0.00381);
  p.candidate.reasoning=500;
  assert.equal(decideNetBenefit(p).decision,'keep');
  checkKeep(a=>a.prices.reasoningMode='separate','unpriced-or-invalid-usage');
  checkKeep(a=>a.candidate.reasoning=101,'unpriced-or-invalid-usage');
});
test('positive but below margin or exactly at threshold retains original',()=>{
  checkKeep(p=>p.limits.minUsd=0.00384,'insufficient-net');
  checkKeep(p=>p.limits.minFraction=0.61,'insufficient-net');
});
test('rare but possible extra tools and latency obey hard path limits',()=>{
  checkKeep(p=>{p.recoveryProbability=0.00001;p.limits.extraMs=419},'latency-limit');
  checkKeep(p=>{p.recoveryProbability=0.00001;p.limits.extraCalls=0},'tool-limit');
  const p=eligibleFixture(); p.recoveryProbability=0; p.limits.extraCalls=0; p.limits.extraMs=20;
  assert.equal(decideNetBenefit(p).decision,'eligible');
});
test('unverified, nonfinite, negative, incomplete, fractional and overflowing data fail closed',()=>{
  for (const x of [null,{},undefined,{proof:null}])
    assert.equal(decideNetBenefit(x).decision,'keep');
  for (const mutate of [p=>p.inDistribution=false,p=>p.boundsVerified=false,p=>p.prices.reasoningMode='unknown',
    p=>p.recoveryProbability=1.1,p=>p.limits.extraMs=-1,p=>p.limits.minFraction=NaN,
    p=>p.candidate.miss=0.5,p=>p.prices.miss=Number.MAX_VALUE,p=>p.baseline.output=2**53,
    p=>p.candidate.overhead=Infinity,p=>p.recovery.write=null,p=>p.prices.hit=null,
    p=>p.baseline.toolCost=-10,p=>p.recovery.toolCalls=NaN,p=>p.proof.previous.atMs=undefined])
    checkKeep(mutate);
});
test('every single changed or unverified repeat identity field rejects',()=>{
  for(const k of Object.keys(eligibleFixture().proof.previous)) {
    if (['atMs','success','original'].includes(k)) continue;
    checkKeep(p=>p.proof.current[k]+='!', 'mismatch-'+k);
    checkKeep(p=>{p.proof.current[k]=' '; p.proof.previous[k]=' '}, 'mismatch-'+k);
  }
});
test('stale, reordered, failed and already abbreviated execution cannot be reused',()=>{
  checkKeep(p=>p.proof.current.atMs=60_101,'stale');
  checkKeep(p=>p.proof.current.atMs=99,'stale');
  checkKeep(p=>p.proof.checkedAtMs=70_000,'stale');
  for (const which of ['previous','current'])
    for (const k of ['original','success'])
      checkKeep(p=>p.proof[which][k]=false,'non-original-or-failed');
});
test('all guard flips or missing gates and all non-read operations veto',()=>{
  for (const [k,v] of Object.entries(eligibleFixture().proof)) {
    if (typeof v !== 'boolean') continue;
    checkKeep(p=>p.proof[k]=!v);
    checkKeep(p=>delete p.proof[k]);
  }
  for(const op of ['edit','write','delete','shell','search','read-file '])
    checkKeep(p=>p.proof.operation=op,'not-exact-read');
  for (const k of Object.keys(eligibleFixture().quality))
    checkKeep(p=>p.quality[k]=false,'quality-veto');
});
test('result and marker do not leak synthetic opaque identifiers',()=>{
  const p=eligibleFixture();
  p.proof.previous.resource=p.proof.current.resource='private-synthetic-id';
  assert.ok(!JSON.stringify(decideNetBenefit(p)).includes('private-synthetic-id'));
  assert.ok(!repeatMarker.includes('private-synthetic-id'));
  assert.match(repeatMarker,/完整重读/);
});
test('same task, exact range/symbol with changed material does not imply reread causality',()=>{
  const a={session:'s',task:'t',resource:'f',symbol:'k',fileState:'v',from:20,to:30,atMs:1};
  const classify=(delta,restore=false)=>classifyFollowUp(a,{...a,...delta},restore);
  assert.equal(classify({atMs:2}),'possible-reread');
  assert.equal(classify({from:22,to:25},true),'explicit-restore');
  for (const v of [{from:31,to:40},{from:29,to:40},{symbol:'next'}])
    assert.equal(classify(v),'continuation');
  for (const v of [{task:'other'},{session:'other'},{resource:'other'}])
    assert.equal(classify(v),'unrelated');
  assert.equal(classify({fileState:'next'}),'changed');
  for(const v of [{symbol:''},{atMs:0},{from:31},{to:NaN}])
    assert.equal(classify(v),'unknown');
});
test('raising generated or recovery costs never turns a rejected task eligible (2100 cases)',()=>{
  for (let i=0;i<=20;i++) {
    let prior=Infinity;
    for(let j=0;j<100;j++) {
      const p=eligibleFixture();
      p.recoveryProbability=i/20;
      p.candidate.output+=j*23;
      p.recovery.toolCost=j/1e5;
      const d=decideNetBenefit(p);
      assert.ok(d.projection.expectedNet<=prior);
      if(prior<=d.projection.margin) assert.equal(d.decision,'keep');
      prior=d.projection.expectedNet;
    }
  }
});
