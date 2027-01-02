import test from 'node:test'
import assert from 'node:assert/strict'
import { PublicPricing, parsePublicPrices, resolvePublicPrice, PRICE_SOURCE } from '../dist/public-pricing.js'
import { FuelStore } from '../dist/store.js'
import { FuelEngine } from '../dist/engine.js'
import { account } from '../dist/accounting.js'

// A standalone synthetic table with reviewed public numeric facts. The captured
// official HTML is separately replayed in the local QA evidence, never required
// from an external workspace by tests in a source checkout.
const html='<table><tr><td>MODEL</td><td>deepseek-flash (1)</td><td>deepseek-v4-pro</td></tr><tr><td>PRICING</td></tr>'+
  [['CACHE HIT',.003,.022,.006,.044],['CACHE MISS',.15,.66,.3,1.32],['OUTPUT',.6,1.98,1.2,3.96]]
    .map(([name,a,b,c,d])=>`<tr><td>${name}</td><td>OFF-PEAK</td><td>$${a}</td><td>$${b}</td></tr><tr><td>PEAK</td><td>$${c}</td><td>$${d}</td></tr>`).join('')+
  '</table>Concurrency tariff: UTC 01:00 - 04:00 and 06:00 - 10:00, Monday through Friday, excluding Chinese public holidays.'
const date=s=>Date.parse(s)
const sourceAt=date('2027-01-01T00:00:00Z')
const prices=at=>({...parsePublicPrices(html,at)})
function rate(iso,model='deepseek-flash'){
  const at=date(iso)
  return resolvePublicPrice('deepseek-official',model,at,prices(at-1000))
}

test('reviewed official table parses to documented model buckets',()=>{
  const parsed=parsePublicPrices(html,sourceAt)
  assert.deepEqual(parsed.flash,[.003,.006,.15,.3,.6,1.2])
  assert.deepEqual(parsed.pro,[.022,.044,.66,1.32,1.98,3.96])
  assert.equal(parsed.verifiedAt,sourceAt)
})

test('automatic tariff follows UTC boundaries and distinguishes Pro',()=>{
  for(const [time,peak] of [['00:59:59',false],['01:00:00',true],['03:59:59',true],['04:00:00',false],['05:59:59',false],['06:00:00',true],['09:59:59',true],['10:00:00',false]]){
    const r=rate('2027-01-04T'+time+'Z')
    assert.equal(r.read,peak?.006:.003,time)
    assert.equal(r.reference.applicability,peak?'public-api-auto-peak':'public-api-auto-offpeak')
  }
  assert.equal(rate('2027-01-04T01:00:00Z','deepseek-v4-pro').output,3.96)
})

test('weekends including civil make-up workdays remain off peak',()=>{
  for(const iso of ['2027-01-30T01:00:00Z','2027-01-31T01:00:00Z','2027-02-14T06:00:00Z','2027-05-08T01:00:00Z'])
    assert.equal(rate(iso).read,.003,iso)
})

test('reviewed China holiday dates and coverage boundaries fail closed',()=>{
  for(const iso of ['2027-01-01T01:00:00Z','2027-02-05T06:00:00Z','2027-04-05T01:00:00Z','2027-05-05T06:00:00Z','2027-06-09T01:00:00Z','2027-09-15T01:00:00Z','2027-10-07T06:00:00Z'])
    assert.equal(rate(iso).read,.003,iso)
  assert.equal(rate('2027-02-04T06:00:00Z').read,.006)
  assert.equal(rate('2027-10-08T01:00:00Z').read,.006)
  assert.ok(rate('2027-12-31T15:59:59Z'))
  assert.equal(rate('2027-12-31T16:00:00Z'),undefined)
  assert.equal(resolvePublicPrice('deepseek-official','deepseek-flash',date('2026-12-31T23:00:00Z'),prices(date('2026-12-31T00:00:00Z')))?.read,.003)
})

test('unknown account, custom provider, stale snapshot and future snapshot stay unpriced',()=>{
  for(const provider of ['deepseek-account','custom'])assert.equal(resolvePublicPrice(provider,'deepseek-flash',sourceAt),undefined)
  assert.equal(resolvePublicPrice('deepseek-official','unknown',sourceAt),undefined)
  assert.ok(resolvePublicPrice('deepseek-official','deepseek-flash',sourceAt+30*86400000))
  assert.equal(resolvePublicPrice('deepseek-official','deepseek-flash',sourceAt+30*86400000+1),undefined)
  assert.equal(resolvePublicPrice('deepseek-official','deepseek-flash',sourceAt-1),undefined)
  assert.equal(resolvePublicPrice('deepseek-official','deepseek-flash',NaN),undefined)
  let network=0
  const pricing=new PublicPricing(async()=>{network++;throw Error('network must stay unused')})
  assert.equal(pricing.resolve('deepseek-account','deepseek-flash',sourceAt),undefined)
  assert.equal(pricing.resolve('custom','deepseek-flash',sourceAt),undefined)
  assert.equal(pricing.resolve('deepseek-official','unknown',sourceAt),undefined)
  assert.equal(network,0)
})

test('changed official price layout or tariff rules are rejected',()=>{
  assert.throws(()=>parsePublicPrices(html.replaceAll('OFF-PEAK','OFFPEAK'),sourceAt))
  assert.throws(()=>parsePublicPrices(html.replaceAll('excluding Chinese public holidays','including holidays'),sourceAt))
  assert.throws(()=>parsePublicPrices(html.replaceAll('01:00','02:00'),sourceAt))
  assert.throws(()=>parsePublicPrices(html.replace('deepseek-flash (1)','PLACEHOLDER').replace('deepseek-v4-pro','deepseek-flash').replace('PLACEHOLDER','deepseek-v4-pro'),sourceAt))
  assert.throws(()=>parsePublicPrices(html.replaceAll('CACHE HIT','CACHE WRITE'),sourceAt))
})

test('refresh requests fixed official URL without credentials and throttles a running refresh',async()=>{
  let calls=0,release
  const gate=new Promise(resolve=>release=resolve)
  const pricing=new PublicPricing(async(url,opts)=>{
    calls++;assert.equal(url,PRICE_SOURCE);assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit')
    assert.deepEqual(Object.keys(opts.headers),['Accept'])
    await gate
    return new Response(html,{status:200,headers:{'content-type':'text/html'}})
  })
  const at=date('2027-01-04T01:00:00Z')
  assert.equal(pricing.resolve('deepseek-official','deepseek-flash',at).read,.006)
  pricing.resolve('deepseek-official','deepseek-flash',at+1000)
  assert.equal(calls,1)
  release();await pricing.refresh(at)
  pricing.resolve('deepseek-official','deepseek-flash',at+2000)
  assert.equal(calls,1)
  await pricing.refresh(at+86400000)
  assert.equal(calls,2)
})

test('HTTP, malformed and oversized refresh failures preserve old snapshot until expiration',async()=>{
  for(const response of [()=>new Response('no',{status:503}),()=>new Response('bad html'),()=>new Response(html,{headers:{'content-length':'1000001'}}),()=>new Response('x'.repeat(1000001))]){
    const pricing=new PublicPricing(async()=>response())
    await pricing.refresh(sourceAt+86400000)
    assert.equal(pricing.resolve('deepseek-official','deepseek-flash',sourceAt+86400000).read,.003)
    assert.equal(pricing.resolve('deepseek-official','deepseek-flash',sourceAt+31*86400000),undefined)
  }
})

test('auto tariff is frozen at request start across a time boundary and exposed in snapshot',async t=>{
  let now=date('2027-01-04T03:59:59Z'),calls=0
  t.mock.method(Date,'now',()=>now)
  t.mock.method(globalThis,'fetch',async()=>{calls++;return new Response(html)})
  const db=new FuelStore(':memory:');t.after(()=>db.close())
  const engine=new FuelEngine(db)
  const route='deepseek-official/deepseek-flash'
  engine.configure({...engine.settings,pricing:{version:'automatic',routes:{[route]:{uncached:.15,output:.6,read:.003,write:0,reference:{source:PRICE_SOURCE,verifiedAt:'2027-01-01',applicability:'public-api-auto'}}}}})
  const request={provider:'deepseek-official',model:'deepseek-flash',sessionId:'synthetic-auto',messages:[]}
  const usage=account({inputTokens:100,outputTokens:10,cacheReadTokens:200,cacheWriteTokens:0})
  const first=engine.begin(request)
  now=date('2027-01-04T04:00:01Z')
  first(usage,'stop')
  const rows=db.all({kind:'call'})
  assert.equal(rows[0].data.priceReference.applicability,'public-api-auto-peak')
  assert.ok(Math.abs(rows[0].data.usd-.0000432)<1e-12)
  await new Promise(resolve=>setImmediate(resolve))
  engine.begin(request)(usage,'stop')
  const next=db.all({kind:'call'})[1]
  assert.equal(next.data.priceReference.applicability,'public-api-auto-offpeak')
  assert.ok(Math.abs(next.data.usd-.0000216)<1e-12)
  assert.equal(calls,1)
  now=date('2028-01-01T04:00:01Z')
  engine.begin(request)(usage,'stop')
  const unavailable=db.all({kind:'call'})[2].data
  assert.equal(unavailable.usd,null)
  assert.equal(unavailable.pricingStatus,'auto_unavailable')
  assert.equal(unavailable.priceReference,undefined)
})

test('saved verification survives restart, failure and expiry without silent fallback',async t=>{
  const db=new FuelStore(':memory:');t.after(()=>db.close())
  const now = date('2027-04-10T12:00:00Z')
  t.mock.method(Date,'now',()=>now)
  const service=new PublicPricing(async()=>new Response(html),db)
  await service.refresh(now-1000)
  let calls=0
  const fresh=new PublicPricing(async()=>{calls++;throw Error('offline')},db)
  assert.equal(fresh.status().verifiedAt,now-1000)
  assert.equal(fresh.resolve('deepseek-official','deepseek-flash',now).read,.003)
  assert.equal(calls,0)
  await fresh.refresh(now)
  assert.equal(fresh.status().failed,true)
  assert.equal(fresh.status().expired,false)
  assert.equal(fresh.status(now+31*86400000).expired,true)
})
test('holiday calendar is year-scoped, validated and reversible',async t=>{
  const db=new FuelStore(':memory:');t.after(()=>db.close())
  const now=date('2028-01-03T01:01:00Z')
  t.mock.method(Date,'now',()=>now)
  const service=new PublicPricing(async()=>new Response(html),db)
  await service.refresh(now)
  const resolve=()=>service.resolve('deepseek-official','deepseek-flash',now)
  assert.equal(resolve(),undefined)
  for(const bad of [[],['2027-12-31'],['2028-02-30'],['2028-01-01',123]])assert.throws(()=>service.setCalendar(2028,bad))
  service.setCalendar(2028,['2028-01-01'])
  assert.equal(resolve().read,.006)
  service.setCalendar(2028,['2028-01-03'])
  assert.equal(resolve().read,.003)
  assert.equal(service.status().covered,true)
  service.setCalendar(2028,null)
  assert.equal(resolve(),undefined)
})
