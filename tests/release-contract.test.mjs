import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const read=file=>readFileSync(file,'utf8')
const pkg=JSON.parse(read('package.json'))
test('desktop installers and scripts enforce the same compatibility list',()=>{
  const versions=pkg.engines.dsh.split(' || ')
  for(const file of ['scripts/macos/manage.sh','scripts/macos/Setup.swift','scripts/windows-installer/install-fuel.ps1','scripts/windows-installer/Setup.cs']){
    const found=[...new Set(read(file).match(/0\.\d+\.\d+-rc\.\d+/g))]
    assert.deepEqual(found,versions,file)
  }
  for(const f of ['scripts/windows-installer/Setup.cs','scripts/windows-installer/build-setup.ps1','scripts/windows-installer/fuel-installer-common.ps1','scripts/windows-installer/setup.manifest','web/panel.js','web/community.js','bin/fuel-mcp.mjs'])assert.ok(read(f).includes(pkg.version),f)
})
test('enterprise inquiry and voluntary review remain separate from paid activation',()=>{
  const s=read('web/community.js')
  assert.equal(s.split('enterprise(t)').length,4)
  for(const word of ['需求咨询','Enterprise','1139782541','查看更新','试用回访','不收款'])assert.ok(s.includes(word),word)
  assert.ok(!s.includes('/activate'))
  for(const f of ['README.md','README.zh.md'])assert.ok(read(f).includes('docs/enterprise.md'))
})

test('narrow onboarding keeps the enterprise and website controls out of the QR column',()=>{
  const css=read('web/community.css').split('@media(max-width:730px)')[1].split('@media')[0]
  for(const el of ['fuel-enterprise','fuel-welcome-site'])assert.ok(css.split('\n').some(line=>line.includes(el)&&line.includes('grid-column:1/-1')))
})
