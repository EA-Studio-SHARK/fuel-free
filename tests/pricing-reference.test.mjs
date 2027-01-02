import test from 'node:test'
import assert from 'node:assert/strict'
import { FuelStore } from '../dist/store.js'
import { FuelEngine } from '../dist/engine.js'
import { account } from '../dist/accounting.js'

const reference={source:'https://api-docs.deepseek.com/quick_start/pricing/',verifiedAt:'2027-01-01',applicability:'public-api-offpeak'}
const route='deepseek-official/deepseek-flash'
const price={uncached:.15,output:.6,read:.003,write:0,reference}
const usage=account({inputTokens:100,outputTokens:10,cacheReadTokens:200,cacheWriteTokens:0})
function scope(t){const db=new FuelStore(':memory:');t.after(()=>db.close());const engine=new FuelEngine(db);return {db,engine}}
function configure(engine,rate=price,version='verified-v1'){engine.configure({...engine.settings,pricing:{version,routes:{[route]:rate}}})}
const request={provider:'deepseek-official',model:'deepseek-flash',sessionId:'synthetic',messages:[]}

test('pricing provenance survives persistence and is frozen at request start, not repriced on edit',t=>{
 const {db,engine}=scope(t);configure(engine)
 const done=engine.begin(request)
 configure(engine,{...price,uncached:99,reference:{...reference,verifiedAt:'2027-01-02'}},'new-version')
 done(usage,'stop')
 const first=db.all({kind:'call'})[0].data
 assert.deepEqual(first.priceReference,reference)
 assert.equal(first.priceVersion,'verified-v1')
 assert.ok(Math.abs(first.usd-.0000216)<1e-12)
 engine.begin(request)(usage,'stop')
 assert.equal(db.all({kind:'call'}).length,2)
 assert.equal(db.all({kind:'call'})[0].data.usd,first.usd)
 assert.deepEqual(new FuelEngine(db).settings.pricing.routes[route].reference,{...reference,verifiedAt:'2027-01-02'})
})

test('unknown account and custom provider do not inherit API price or provenance',t=>{
 const {db,engine}=scope(t);configure(engine)
 for(const provider of ['deepseek-account','custom'])engine.begin({...request,provider})(usage,'stop')
 for(const row of db.all({kind:'call'})){assert.equal(row.data.usd,null);assert.equal(row.data.priceVersion,null);assert.equal(row.data.priceReference,undefined)}
})

test('malformed date and unsafe provenance URLs are rejected without changing prices',t=>{
 const {engine}=scope(t);configure(engine);const prior=JSON.stringify(engine.settings)
 for(const verifiedAt of ['2027-02-30','2027-13-01','2027-1-01','garbage'])assert.throws(()=>configure(engine,{...price,reference:{...reference,verifiedAt}}))
 for(const source of ['http://example.com','https://user:secret@example.com/','https://example.com/?key=secret','https://example.com/#secret'])assert.throws(()=>configure(engine,{...price,reference:{...reference,source}}))
 assert.equal(JSON.stringify(engine.settings),prior)
})

test('legacy custom prices without provenance retain their exact value',t=>{
 const {engine}=scope(t);configure(engine,{uncached:9.9,output:1,read:.2,write:0})
 assert.equal(engine.settings.pricing.routes[route].uncached,9.9)
 assert.equal(engine.settings.pricing.routes[route].reference,undefined)
})
