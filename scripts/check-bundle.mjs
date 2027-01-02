import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {posix} from 'node:path'
const pkg=JSON.parse(readFileSync('package.json'))
const tgz=process.argv[2]
const tar=(...args)=>execFileSync('tar',args,{encoding:'utf8',maxBuffer:16*1024*1024})
const files=tar('-tf',tgz).trim().split(/\r?\n/).map(x=>x.replace(/^package\//,''))
const packed=f=>tar('-xOf',tgz,'package/'+f)
assert.equal(JSON.parse(packed('package.json')).version,pkg.version)
assert.equal(files.includes('dist/fuel-keychain'),process.platform==='darwin')
for(const file of ['web/community.js','web/panel.js','bin/fuel-mcp.mjs']) assert.ok(packed(file).includes(pkg.version),file)
for(const file of ['docs/TypeScript-LICENSE.txt','docs/TypeScript-ThirdPartyNoticeText.txt']){
  assert.equal(packed(file),packed('dist/parser/'+file.replace('docs/TypeScript-','')))
}
for(const file of files.filter(s=>s.endsWith('.md'))){
  for(const match of packed(file).matchAll(/(?:\]\(|(?:src|href)=")([^")\n]+)/g)){
    const path=match[1].split('#')[0]
    if(!path||/^(https?:|mailto:)/.test(path))continue
    const target=posix.normalize(posix.join(posix.dirname(file),path))
    assert.ok(files.includes(target),file+' -> '+target)
  }
}
for(const file of files)assert.match(file,/^[\x20-\x7e]+$/,file)
for(const file of files)assert.ok(!/(^|\/)(runs|node_modules|\.env|\.git)(\/|$)|\.sqlite|\.pem$/i.test(file),file)
console.log('Checked',files.length,'files, packaged links, notices and versions.')
