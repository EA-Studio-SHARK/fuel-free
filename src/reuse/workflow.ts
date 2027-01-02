import { createRequire } from 'node:module'
import type * as TS from 'typescript'
import { executeAnalysis } from './execute.js'
import { assertNoSecrets, sha256Hex } from './fingerprint.js'
import type { ReuseStore } from './store.js'

const require = createRequire(import.meta.url)

// Parse only on misses. No module loading, evaluation or filesystem resolution.
function declarations(path:string, source:string) {
  const ts = require('../parser/typescript.cjs') as typeof TS
  const file = ts.createSourceFile(path,source,ts.ScriptTarget.Latest,false)
  if ((file as TS.SourceFile & {parseDiagnostics:unknown[]}).parseDiagnostics.length)
    throw Error('invalid_syntax')
  const names = new Set<string>()
  for (const node of file.statements) {
    if (ts.isExportDeclaration(node)) {
      if (!node.exportClause) throw Error('unresolved_star_export')
      if (ts.isNamedExports(node.exportClause)) {
        for (const item of node.exportClause.elements) names.add(item.name.text)
      } else names.add(node.exportClause.name.text)
      continue
    }
    if (ts.isExportAssignment(node)) {
      if (node.isExportEquals) throw Error('unsupported_export')
      names.add('default')
      continue
    }
    if (!ts.canHaveModifiers(node)) continue
    const mods = ts.getModifiers(node)
    if (!mods?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) continue
    if (mods.some(m => m.kind === ts.SyntaxKind.DefaultKeyword)) names.add('default')
    else if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name)) throw Error('unsupported_binding')
        names.add(decl.name.text)
      }
    } else if ('name' in node && node.name && ts.isIdentifier(node.name as TS.Node)) {
      names.add((node.name as TS.Identifier).text)
    } else throw Error('unsupported_declaration')
  }
  const symbols = [...names].sort()
  if (symbols.some(name => !/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name))) throw Error('unsupported_name')
  return { symbols }
}

// Only called after the host has authenticated the local profile owner and
// checked the reuse entitlement. No paths are opened on behalf of the client.
export function indexSelection(store: ReuseStore, org: string, files: unknown) {
  if (!org.trim() || !Array.isArray(files) || !files.length || files.length > 16) throw Error('invalid_selection')
  const names = new Set<string>()
  let bytes = 0
  const selected = files.map(item => {
    const path: unknown = item?.name
    const source: unknown = item?.source
    if (typeof path !== 'string' || !/^[\p{L}\p{N}_. -]{1,100}\.[cm]?[jt]s$/u.test(path)
      || path.trim() !== path || names.has(path) || typeof source !== 'string'
      || source.includes('\0') || source.includes('\uFFFD')) throw Error('invalid_module')
    bytes += Buffer.byteLength(source)
    if (bytes > 192 * 1024 || source.length > 64000) throw Error('selection_too_large')
    assertNoSecrets([path, source])
    names.add(path)
    return { path, source }
  })
  // The output covers declarations and local edges within this selection only.
  const ts = require('../parser/typescript.cjs') as typeof TS
  const modules = selected.map(m => {
    const requires = new Set<string>()
    for (const {fileName} of ts.preProcessFile(m.source,true,true).importedFiles) {
      if (!fileName.startsWith('./')) continue
      const name = fileName.slice(2)
      const stem = name.replace(/\.[cm]?[jt]s$/, '')
      const target = [name, ...['ts','mts','cts','js','mjs','cjs'].map(ext=>stem+'.'+ext)]
        .find(candidate=>names.has(candidate))
      if (target && target !== m.path) requires.add(target)
    }
    return { ...m, requires:[...requires].sort() }
  })
  const workspaceId = 'local-owner:' + sha256Hex(org)
  const { computed, reused, results } = executeAnalysis(store, {
    revision: 'ts-5.9.3/named-exports/1', analyze:declarations,
    modules, ttlMs: 3600000,
    policy: { org, workspaceId, departments: ['owner'], clearance: 'restricted' },
    agent: { org, workspaceId, department: 'owner', agentId: 'profile-owner', clearance: 'restricted' },
  })
  const index = Array.from(results, ([file, a]) => ({
    file, symbols: a.payload.symbols, imports: modules.find(m => m.path === file)!.requires,
  }))
  return { computed, reused, index }
}
