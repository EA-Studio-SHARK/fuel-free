import { test } from 'node:test'
import assert from 'node:assert/strict'
import { localCheck,replay } from '../dist/replay.js'
import { FuelEngine } from '../dist/engine.js'
import { FuelStore } from '../dist/store.js'
import { account } from '../dist/accounting.js'

const file='样本abcdefg'.repeat(700)
const read=(id,text=file,path='a',name='read')=>[
  {role:'assistant',content:[{type:'reasoning',text:'preserve',signature:'opaque'},{type:'tool-call',id,name,arguments:JSON.stringify({file_path:path})}]},
  {role:'tool',toolCallId:id,source:{kind:'tool',callId:id},content:[{type:'text',text}]}
]
test('compression is reversible with exact raw arguments and matching UTF-8; prior prefix is retained',()=>{
  const messages=[...read('a'),...read('b'),...read('c')]
  const initial=structuredClone(messages)
  const r=replay({messages})
  assert.deepEqual(r.restored,initial)
  assert.deepEqual(messages,initial)
  assert.deepEqual(r.projected.slice(0,3),initial.slice(0,3))
  assert.equal(r.summary.duplicates,2)
  assert.equal(r.summary.verified,true)
  assert.equal(r.summary.before-r.summary.after,Buffer.byteLength(JSON.stringify(messages))-Buffer.byteLength(JSON.stringify(r.projected)))
  assert.ok(!JSON.stringify(r.summary).includes('abcdefg'))
})
test('no matches across edits, untrusted protocol, calls, errors, blocks or user boundaries',()=>{
  const second=read('b')
  const change=overrides=>[second[0],{...second[1],...overrides}]
  for(const tail of [read('b',file+'x'), read('b',file,'other'), read('b',file,'a','write'), read('a'),
    change({isError:true}),change({source:{kind:'tool',callId:'wrong'}}),change({toolCallId:'bad'}),
    change({content:[...second[1].content,{type:'image'}]}),[{role:'user',content:'retry'},...second],
    [...read('other',file,'foo','edit'),...second], [{...second[0],content:[...second[0].content,...read('parallel')[0].content]},second[1]]]){
    const messages=[...read('a'),...tail]
    const r=replay({messages})
    assert.deepEqual(r.projected,messages)
    assert.equal(r.summary.duplicates,0)
  }
  assert.equal(replay({messages:[...read('a','ok'),...read('b','ok')]}).summary.duplicates,0)
})
test('local check exercises changed and identical input',()=>{
  const r=localCheck()
  assert.ok(r.verified && r.unchanged && r.changeProtected && r.after<r.before)
})
test('request rates stay fixed in flight, sum to estimate without extra reasoning, only byte counts retained',()=>{
  const db=new FuelStore(':memory:')
  try{
    const engine=new FuelEngine(db)
    const pricing={version:'old',routes:{'local/test':{uncached:1,read:2,write:3,output:4}}}
    engine.configure({...engine.settings,pricing})
    const request={provider:'local',model:'test',messages:[...read('one'),...read('two')],sessionId:'example'}
    const finish=engine.begin(request)
    engine.configure({...engine.settings,pricing:{version:'new',routes:{}}})
    const usage=account({inputTokens:10,cacheReadTokens:20,cacheWriteTokens:30,outputTokens:40,reasoningTokens:15})
    finish(usage,'stop')
    const call=engine.snapshot().calls[0]
    assert.equal(call.priceVersion,'old')
    assert.deepEqual(call.charges,{uncached:0.00001,read:0.00004,write:0.00009,output:0.00016})
    assert.equal(call.usd,0.0003)
    assert.ok(call.replay.verified)
    assert.ok(!JSON.stringify(db.all({kind:'call'})).includes('abcdefg'))
    engine.begin(request)(usage,'stop')
    assert.equal(engine.snapshot().calls.at(-1).charges,null)
  } finally{db.close()}
})
