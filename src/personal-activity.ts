import type {FuelStore} from './store.js'
export type ReuseLiveLogEntry={at:number;path:string;action:'reused'|'observed'|'indexed'|'updated'|'fallback_edit'|'fallback_reread';beforeBytes:number;afterBytes:number;savedTokens:number;session?:string;task?:boolean;rolledBack?:number;localOnly?:boolean}
export type ReuseLiveStats={savedBytes:number;savedTokens:number;hits:number;fallbacks:number;indexed:number}
export class PersonalStateUnavailable extends Error {constructor(){super('personal_state_unavailable')}}
export function stateRead<T>(store:FuelStore,key:string):T|undefined{try{return store.setting<T>(key)}catch{throw new PersonalStateUnavailable()}}
export function readStats(store:FuelStore):ReuseLiveStats{const zero={savedBytes:0,savedTokens:0,hits:0,fallbacks:0,indexed:0};const s=stateRead<Partial<ReuseLiveStats>>(store,'reuse_live_stats');if(s===undefined)return zero;if(!s||typeof s!=='object'||Array.isArray(s))throw new PersonalStateUnavailable();for(const k of Object.keys(zero) as (keyof ReuseLiveStats)[]){const n=s[k];if(n!==undefined){if(!Number.isSafeInteger(n)||n<0)throw new PersonalStateUnavailable();zero[k]=n}}return zero}
export function readLog(store:FuelStore):ReuseLiveLogEntry[]{const a=stateRead<ReuseLiveLogEntry[]>(store,'reuse_live_log');if(a===undefined)return [];if(!Array.isArray(a))throw new PersonalStateUnavailable();return a}
export function recordActivity(store:FuelStore,entry:ReuseLiveLogEntry,rollback?:{bytes:number;tokens:number}){
    store.writeTransaction(()=>{
      const stats=readStats(store)
      const before=readLog(store)
      if(entry.action==='reused'){
        if(!entry.localOnly)stats.hits++
        stats.savedBytes+=Math.max(0,entry.beforeBytes-entry.afterBytes)
        stats.savedTokens+=Math.max(0,entry.savedTokens)
      }else if(entry.action==='fallback_edit'||entry.action==='fallback_reread'){
        stats.fallbacks++
        if(rollback){
          entry.rolledBack=rollback.tokens
          stats.savedBytes=Math.max(0,stats.savedBytes-rollback.bytes)
          stats.savedTokens=Math.max(0,stats.savedTokens-rollback.tokens)
        }
      }else if(entry.action==='indexed'||entry.action==='updated'){
        stats.indexed++
      }
      store.setting('reuse_live_stats',stats)
      const log=[entry,...before].slice(0,60)
      store.setting('reuse_live_log',log)
    })
}
