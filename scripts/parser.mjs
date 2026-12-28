// Prepare an offline, version-locked parser alongside the emitted JS.
// No source files are compiled or executed at runtime.
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
const require = createRequire(import.meta.url)
const source = dirname(require.resolve('typescript/package.json'))
const version = JSON.parse(readFileSync(join(source,'package.json'),'utf8')).version
if (version !== '5.9.3') throw new Error('Install pinned dependencies with npm ci')
const dest = new URL('../dist/parser/', import.meta.url)
mkdirSync(dest,{recursive:true})
for (const name of ['LICENSE.txt','ThirdPartyNoticeText.txt','lib/typescript.js']) {
  copyFileSync(join(source,name), new URL(name.startsWith('lib/')?'typescript.cjs':name,dest))
}
copyFileSync(new URL('../src/python_ast.py',import.meta.url),new URL('../dist/python_ast.py',import.meta.url))
