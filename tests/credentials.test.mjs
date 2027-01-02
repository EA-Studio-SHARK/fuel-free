import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {protectCredential, openCredential} from '../dist/credentials.js'
import {FuelStore} from '../dist/store.js'
import {RelayStore} from '../dist/provider.js'

const win = process.platform === 'win32'
const supported = win || process.platform === 'darwin'
const scheme = win ? 'dpapi:v1:' : 'keychain:v1:'
const plain = 'sk-synthetic-credential-qa-only-1257'
function freshOpen(value) {
  return execFileSync(process.execPath, ['--input-type=module', '-e',
    "import {openCredential} from './dist/credentials.js';let s='';for await(const c of process.stdin)s+=c;process.stdout.write(openCredential(s))"],
    {cwd:process.cwd(),input:value,encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']})
}
test('credential protection round trip works in a fresh process and does not store the original secret', {skip:!supported}, () => {
  const value=protectCredential(plain)
  assert.ok(value.startsWith(scheme))
  assert.ok(!value.includes(plain))
  assert.equal(freshOpen(value),plain)
  assert.equal(openCredential(value),plain)
})
test('corrupted protected credential fails closed', {skip:!supported}, () => {
  assert.throws(()=>freshOpen(scheme+'AAAA'))
})
test('legacy plaintext is migrated and subsequent relay writes preserve encryption', {skip:!supported}, () => {
  const db=new FuelStore(':memory:')
  try {
    const relays=new RelayStore(db)
    const first=relays.save({id:'synthetic',name:'Synthetic QA',baseUrl:'https://example.com/v1',apiKey:plain,defaultModel:'qa-model',models:['qa-model','second-model']})
    const assertProtected=()=>{
      const stored=db.setting('provider.relays.v1')
      assert.ok(stored.every(r=>r.apiKey.startsWith(scheme)))
      assert.ok(!JSON.stringify(stored).includes(plain))
      assert.equal(relays.get(first.id).apiKey,plain)
    }
    assertProtected()
    const legacy=relays.all();db.setting('provider.relays.v1',legacy)
    assert.equal(db.setting('provider.relays.v1')[0].apiKey,plain)
    relays.all();assertProtected()
    relays.setInPool(first.id,false);assertProtected()
    relays.setActive(first.id);assertProtected()
    relays.recordPing(first.id,true,10);assertProtected()
    relays.setEnabledModels(first.id,['qa-model']);assertProtected()
    relays.addCustomModel(first.id,'third-model');assertProtected()
    relays.save({id:first.id,name:'Renamed QA',baseUrl:'https://example.com/v1'});assertProtected()
    assert.ok(!JSON.stringify(relays.publicList()).includes(plain))
    assert.ok(!JSON.stringify(relays.publicList()).includes(scheme))
  } finally {db.close()}
})

test('a foreign protected value is never treated as an API key', () => {
  assert.throws(()=>openCredential((win ? 'keychain:' : 'dpapi:')+'v1:AAAA'))
})
test('a failed legacy migration leaves the old rows untouched', {skip:!supported}, () => {
  const db = new FuelStore(':memory:')
  try {
    const rows = [{id:'one',chatUrl:'https://example.com',apiKey:plain},
      {id:'two',chatUrl:'https://example.com',apiKey:scheme+'AAAA'}]
    db.setting('provider.relays.v1',rows)
    assert.throws(()=>new RelayStore(db).all())
    assert.deepEqual(db.setting('provider.relays.v1'),rows)
  } finally { db.close() }
})
