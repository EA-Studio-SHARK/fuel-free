import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync, chmodSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { applyClientConfig, restoreClientBackup, clientPaths } from '../dist/client-switch.js'

const target={mode:'direct',name:'Synthetic provider',baseUrl:'https://synthetic.invalid/v1',apiKey:'synthetic-test-key-only',model:'synthetic-model'}
function home(t){const dir=mkdtempSync(join(tmpdir(),'fuel-privacy-qa-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir}
function put(file,text){mkdirSync(dirname(file),{recursive:true});writeFileSync(file,text)}
function backups(file){return readdirSync(dirname(file)).filter(n=>n.startsWith(file.split(/[\\/]/).pop()+'.fuel-backup-')).map(n=>join(dirname(file),n))}

test('external client writes retain unrelated settings and keep the original synthetic secret only in the expected config backup',t=>{
 const dir=home(t),file=clientPaths(dir).claude
 const before=JSON.stringify({other:'retain',env:{UNRELATED:'keep',ANTHROPIC_AUTH_TOKEN:'synthetic-old-key'}})
 put(file,before)
 const applied=applyClientConfig('claude',target,dir),saved=JSON.parse(readFileSync(file,'utf8'))
 assert.equal(applied.configPath,file);assert.equal(saved.other,'retain');assert.equal(saved.env.UNRELATED,'keep')
 assert.equal(saved.env.ANTHROPIC_AUTH_TOKEN,target.apiKey)
 assert.equal(readFileSync(applied.backupPath,'utf8'),before)
 const restored=restoreClientBackup('claude',dir)
 assert.equal(restored.restored,true);assert.equal(readFileSync(file,'utf8'),before)
})

test('Codex writes and restores both config and auth files without discarding unrelated synthetic auth entries',t=>{
 const dir=home(t),file=clientPaths(dir).codex,auth=join(dirname(file),'auth.json')
 const original='model = "old"\n# synthetic unrelated setting\n'
 const authBefore=JSON.stringify({OPENAI_API_KEY:'synthetic-old-key',unrelated:'keep'})
 put(file,original);put(auth,authBefore)
 applyClientConfig('codex',target,dir)
 const saved=JSON.parse(readFileSync(auth,'utf8'))
 assert.equal(saved.OPENAI_API_KEY,target.apiKey);assert.equal(saved.unrelated,'keep')
 assert.equal(backups(auth).length,1);assert.equal(readFileSync(backups(auth)[0],'utf8'),authBefore)
 assert.equal(restoreClientBackup('codex',dir).restored,true)
 assert.equal(readFileSync(file,'utf8'),original);assert.equal(readFileSync(auth,'utf8'),authBefore)
})

test('POSIX config, auth, backups and restored files restrict group and other access', {skip:process.platform==='win32'},t=>{
 const dir=home(t),files=clientPaths(dir)
 for(const client of ['claude','codex','gemini']){
  const file=files[client]
  put(file,client==='claude'?'{}':client==='codex'?'model = "old"\n':'UNCHANGED=1\n');chmodSync(file,0o644)
  if(client==='codex'){const auth=join(dirname(file),'auth.json');put(auth,'{}');chmodSync(auth,0o644)}
  applyClientConfig(client,target,dir)
  const affected=[file,...backups(file)]
  if(client==='codex'){const auth=join(dirname(file),'auth.json');affected.push(auth,...backups(auth))}
  for(const entry of affected)assert.equal(statSync(entry).mode&0o077,0,entry)
  restoreClientBackup(client,dir)
  for(const entry of affected)assert.equal(statSync(entry).mode&0o077,0,entry)
 }
})

test('hard-linked client targets are rejected before writing either synthetic copy', async t=>{
 const {linkSync}=await import('node:fs')
 const dir=home(t),file=clientPaths(dir).claude,outside=join(dir,'synthetic-other.json')
 put(outside,'{"private":"synthetic-original"}');mkdirSync(dirname(file),{recursive:true});linkSync(outside,file)
 assert.throws(()=>applyClientConfig('claude',target,dir),/unsafe_client_file/)
 assert.equal(readFileSync(file,'utf8'),'{"private":"synthetic-original"}')
 assert.equal(readFileSync(outside,'utf8'),'{"private":"synthetic-original"}')
 assert.equal(backups(file).length,0)
})

test('unsafe Codex auth hard link is rejected before the separate config is rewritten', async t=>{
 const {linkSync}=await import('node:fs')
 const dir=home(t),file=clientPaths(dir).codex,auth=join(dirname(file),'auth.json'),other=join(dir,'synthetic-auth.json')
 put(file,'model = "old"\n');put(other,'{"private":"synthetic-auth-original"}');linkSync(other,auth)
 assert.throws(()=>applyClientConfig('codex',target,dir),/unsafe_client_file/)
 assert.equal(readFileSync(file,'utf8'),'model = "old"\n')
 assert.equal(readFileSync(auth,'utf8'),'{"private":"synthetic-auth-original"}')
 assert.equal(backups(file).length,0)
})

test('Codex restore preflights unsafe auth before replacing the separate config', async t=>{
 const {linkSync,unlinkSync}=await import('node:fs')
 const dir=home(t),file=clientPaths(dir).codex,auth=join(dirname(file),'auth.json'),other=join(dir,'synthetic-new-auth.json')
 put(file,'model = "before"\n');put(auth,'{"OPENAI_API_KEY":"synthetic-before"}')
 applyClientConfig('codex',target,dir)
 const configAfter=readFileSync(file,'utf8')
 unlinkSync(auth);put(other,'{"OPENAI_API_KEY":"synthetic-after"}');linkSync(other,auth)
 assert.throws(()=>restoreClientBackup('codex',dir),/unsafe_client_file/)
 assert.equal(readFileSync(file,'utf8'),configAfter)
 assert.equal(readFileSync(auth,'utf8'),'{"OPENAI_API_KEY":"synthetic-after"}')
})
