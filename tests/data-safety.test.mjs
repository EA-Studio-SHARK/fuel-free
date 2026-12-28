import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,statSync,chmodSync,existsSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {FuelStore} from '../dist/store.js'
import {FuelEngine} from '../dist/engine.js'
import {account} from '../dist/accounting.js'
const privateDb=t=>{
  const dir=mkdtempSync(join(tmpdir(),'fuel-protection-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return join(dir,'dsh-fuel','telemetry.sqlite')
}
const event=(id,age=0)=>({id,session:'synthetic',turn:1,at:Date.now()-age,kind:'result',data:{bytes:30}})
const days=86400000

test('POSIX: new and restored sqlite main, WAL and SHM inherit owner-only modes', {skip:process.platform==='win32'},t=>{
  const file=privateDb(t), folder=dirname(file)
  const mode=p=>statSync(p).mode & 0o777
  const previous=process.umask(0o022)
  try{
    for(const restored of [false,true]){
      if(restored){chmodSync(file,0o644);chmodSync(folder,0o755)}
      const db=new FuelStore(file)
      try{
        db.put(event(restored?'after':'before'))
        assert.equal(mode(folder),0o700)
        for(const suffix of ['','-wal','-shm'])assert.equal(mode(file+suffix),0o600,'permissions for sqlite'+suffix)
        assert.equal(db.all().length,restored?2:1)
      }finally{db.close()}
    }
  }finally{process.umask(previous)}
})
test('read-only restoration never grants itself write access or loses previously committed observations',{skip:process.platform==='win32'||process.getuid?.()===0},t=>{
  const file=privateDb(t),db=new FuelStore(file)
  const prior=event('prior')
  db.put(prior);db.close()
  chmodSync(file,0o400)
  let reader
  try{
    assert.throws(()=>{reader=new FuelStore(file);reader.put(event('second'))})
    assert.equal(statSync(file).mode & 0o777,0o400)
  }finally{reader?.close();chmodSync(file,0o600)}
  const check=new FuelStore(file)
  try{assert.deepEqual(check.all(),[prior])}finally{check.close()}
})
test('storage error during retention pruning rolls back settings and records together',t=>{
  const file=privateDb(t),db=new FuelStore(file)
  const engine=new FuelEngine(db)
  engine.configure({...engine.settings,mode:'balanced'})
  const prior=event('old',4*days)
  db.put(prior)
  const config=engine.settings,prune=db.prune.bind(db)
  db.prune=before=>{prune(before);throw Error('simulated storage failure')}
  assert.throws(()=>engine.configure({...config,retentionDays:1,mode:'observe'}))
  db.close()
  const fresh=new FuelStore(file)
  try{
    assert.deepEqual(fresh.all(),[prior])
    assert.equal(fresh.setting('config').retentionDays,30)
    assert.equal(fresh.setting('config').mode,'balanced')
    const reboot=new FuelEngine(fresh)
    reboot.configure({...reboot.settings,retentionDays:1})
    assert.deepEqual(fresh.all(),[])
    assert.equal(reboot.settings.retentionDays,1)
  }finally{fresh.close()}
})
test('invalid persisted retention cannot erase history at startup',t=>{
  const file=privateDb(t),db=new FuelStore(file)
  try{
    const engine=new FuelEngine(db),prior=event('protected',days)
    db.put(prior)
    db.setting('config',{...engine.settings,retentionDays:0})
    let error
    try{new FuelEngine(db)}catch(e){error=e}
    assert.deepEqual(db.all(),[prior])
    assert.ok(error,'invalid stored configuration must be surfaced')
  }finally{db.close()}
})
test('privacy: synthetic messages, tool content, paths, IDs and adapter diagnostics stay out of Fuel disk and snapshot',t=>{
  const file=privateDb(t),db=new FuelStore(file)
  const engine=new FuelEngine(db)
  const marker='SAMPLE_REDACT_1772'
  const fileName='/sample/'+marker+'/notes.txt'
  const send=(type,seq,data)=>engine.event(marker,{type,seq,time:Date.now(),data})
  send('turn/start',1,{turn:1})
  send('user/message',2,{source:{kind:'user'},content:[{type:'text',text:marker}]})
  send('tool/call',3,{callId:marker,name:'read',arguments:JSON.stringify({file_path:fileName})})
  send('tool/result',4,{message:{toolCallId:marker,content:[{type:'text',text:marker}]}})
  const done=engine.begin({provider:'local',model:fileName,sessionId:marker,system:marker,tools:[{name:'fixture',description:marker}],
    messages:[{role:'user',content:marker},{role:'tool',content:marker}]})
  done(account({inputTokens:4,outputTokens:2}),'stopped by adapter: '+marker)
  try{
    for(const suffix of ['','-wal','-shm'])if(existsSync(file+suffix))assert.equal(readFileSync(file+suffix).includes(marker),false,'sqlite'+suffix)
    assert.equal(JSON.stringify(db.all()).includes(marker),false)
    assert.equal(JSON.stringify(engine.snapshot()).includes(marker),false)
    assert.equal(engine.snapshot().aggregate.total,6)
  }finally{db.close()}
  assert.equal(readFileSync(file).includes(marker),false)
})
test('WAL reader sees last commit; interrupted writer cannot leave partial rows, lock or corrupt history',t=>{
  const file=privateDb(t),db=new FuelStore(file),prior=event('before')
  db.put(prior)
  const writer=new DatabaseSync(file)
  writer.exec('BEGIN IMMEDIATE')
  writer.prepare('DELETE FROM events WHERE id=?').run(prior.id)
  assert.deepEqual(db.all(),[prior])
  writer.exec('ROLLBACK');writer.close();db.close()
  // Exit this isolated synthetic child with a pending transaction, no signal to any other process.
  const child=spawnSync(process.execPath,['--input-type=module','-e',
    'import {DatabaseSync} from "node:sqlite"; const db=new DatabaseSync(process.argv[1]);db.exec("BEGIN IMMEDIATE; DELETE FROM events");process.exit(17)',file],
    {cwd:dirname(file),env:{HOME:dirname(file),PATH:process.env.PATH},timeout:10000})
  assert.equal(child.status,17)
  const check=new DatabaseSync(file,{readOnly:true})
  try{assert.equal(check.prepare('PRAGMA quick_check').get().quick_check,'ok')}finally{check.close()}
  const reopened=new FuelStore(file)
  try{
    assert.deepEqual(reopened.all(),[prior])
    assert.equal(reopened.put(prior),false)
    assert.equal(reopened.put(event('next')),true)
    assert.equal(reopened.all().length,2)
  }finally{reopened.close()}
})
test('missing required event data cannot be mistaken for deduplication or recorded zero',()=>{
  const db=new FuelStore(':memory:')
  try{
    const good=event('fixture')
    db.put(good)
    assert.equal(db.put(good),false)
    assert.throws(()=>db.put({...event('missing'),session:null}))
    assert.deepEqual(db.all(),[good])
  }finally{db.close()}
})
