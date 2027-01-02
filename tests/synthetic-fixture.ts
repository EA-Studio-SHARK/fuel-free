import type { Proposal, Snapshot } from '../src/net-benefit.ts';

// Illustrative constants for local tests. Not actual rates, thresholds or user data.
export function eligibleFixture(): Proposal {
  const previous: Snapshot = {
    session:'s',task:'t',model:'m',reasoningLevel:'r',resource:'f',scope:'all',
    args:'a',fileState:'v',toolState:'u',resultDigest:'d',contextEpoch:'e',
    atMs:100,success:true,original:true,
  };
  return {
    proof: {
      operation:'read-file',experimentalOptIn:true,priorGuardsPassed:true,
      withinTurnCap:true,priorVisibleInFull:true,reversible:true,criticalEvidence:true,
      trustedProvenance:true,isolated:true,exactReadIntent:true,explicitFullRead:false,
      crossModule:false,complexRefactor:false,editing:false,maxAgeMs:60_000,
      checkedAtMs:205,previous,current:{...previous,atMs:200},
    },
    quality: {
      correct:true,completed:true,evidenceRetained:true,noCriticalRegression:true,rereadGatePassed:true,
    },
    boundsVerified:true,inDistribution:true,prices:{hit:0.1,miss:1,write:1.2,output:4,reasoning:null,reasoningMode:'included'},
    baseline:{hit:10_000,miss:5000,write:0,output:100,reasoning:20,toolCalls:1,
      toolCost:0,overhead:0,latencyMs:300},
    candidate:{hit:10_000,miss:500,write:0,output:100,reasoning:20,toolCalls:1,
      toolCost:0,overhead:0.0001,latencyMs:320},
    recovery:{hit:0,miss:5000,write:0,output:150,reasoning:30,toolCalls:1,
      toolCost:0,overhead:0,latencyMs:400},
    recoveryProbability:0.1,prefix:{known:true,lostHitTokens:0},
    limits:{minUsd:0.0001,minFraction:0.05,extraMs:500,extraCalls:1},
  };
}
