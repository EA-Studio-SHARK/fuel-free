import { createRequire } from 'node:module'
import type * as TS from 'typescript'

const require = createRequire(import.meta.url)
type Unit = { first:number; last:number; imports:boolean; refs:Set<string> }
type Range = [number,number]

// Parse exactly the verified host result. Deliberately no ts.Program, workspace,
// module resolution or user compiler plugins. Code in the result is never run.
export function symbolClosure(filename:string, source:string, symbol:string) {
  try {
    const ts = require('./parser/typescript.cjs') as typeof TS
    const file = ts.createSourceFile(filename,source,ts.ScriptTarget.Latest,false)
    if ((file as TS.SourceFile & { parseDiagnostics:unknown[] }).parseDiagnostics.length) return
    if(file.referencedFiles.length || file.typeReferenceDirectives.length || file.libReferenceDirectives.length ||
        /@(?:ts-|jsx|typedef|import|type\b)/.test(source)) return
    const indexes = new Map<string,Set<Unit>>()
    const hits = new Set<Unit>()
    const line = (pos:number) => file.getLineAndCharacterOfPosition(pos).line+1
    // An omitted initializer can mutate a binding far from its declaration.
    // Only skip obviously inert declarations. Do not evaluate an expression.
    function inert(n:TS.Expression, depth=0):boolean{
      if(depth>20)return false
      if(ts.isLiteralExpression(n)||ts.isIdentifier(n)||ts.isFunctionExpression(n)||ts.isArrowFunction(n)||
        [ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.NullKeyword].includes(n.kind))return true
      if(ts.isParenthesizedExpression(n)||ts.isAsExpression(n)||ts.isTypeAssertionExpression(n)||
         ts.isSatisfiesExpression(n)||ts.isNonNullExpression(n))return inert(n.expression,depth+1)
      if(ts.isArrayLiteralExpression(n))return n.elements.every(e=>inert(e,depth+1))
      if(ts.isObjectLiteralExpression(n))return n.properties.every(p=>ts.isShorthandPropertyAssignment(p)||
        (ts.isPropertyAssignment(p)&&!ts.isComputedPropertyName(p.name)&&inert(p.initializer,depth+1)))
      if(ts.isPrefixUnaryExpression(n))return (n.operator===ts.SyntaxKind.MinusToken||n.operator===ts.SyntaxKind.PlusToken)&&ts.isNumericLiteral(n.operand)
      return false
    }
    let visited=0
    for (const statement of file.statements) {
      const unit:Unit={first:line(statement.getStart(file)),last:line(statement.getEnd()),
        // Only an external import terminates the local dependency walk.
        // "import f = ns.member" still needs the declaration of ns.
        imports:ts.isImportDeclaration(statement)||(ts.isImportEqualsDeclaration(statement)&&
          ts.isExternalModuleReference(statement.moduleReference)),refs:new Set()}
      const add=(node?:TS.Node) => {
        if(!node || !ts.isIdentifier(node)) return
        const id=node.text
        let values=indexes.get(id)
        if (!values) indexes.set(id,values=new Set())
        values.add(unit)
      }
      if(ts.isVariableStatement(statement)){
        for (const decl of statement.declarationList.declarations) {
          if(!ts.isIdentifier(decl.name)) return // ambiguous destructured dependencies
          if(decl.initializer&&!inert(decl.initializer))return
          add(decl.name)
        }
      } else if(ts.isImportDeclaration(statement)){
        const clause=statement.importClause
        if(!clause) return // side-effect import
        add(clause.name)
        const named=clause.namedBindings
        if(named && ts.isNamespaceImport(named)) add(named.name)
        else if(named) for(const item of named.elements) add(item.name)
      } else if(ts.isFunctionDeclaration(statement)||ts.isClassDeclaration(statement)||
          ts.isInterfaceDeclaration(statement)||ts.isTypeAliasDeclaration(statement)||
          ts.isEnumDeclaration(statement)||ts.isModuleDeclaration(statement)||ts.isImportEqualsDeclaration(statement)) {
        if(ts.isClassDeclaration(statement) && (statement.heritageClauses?.length ||
          statement.members.some(m=>ts.isClassStaticBlockDeclaration(m)||
            (m.name&&ts.isComputedPropertyName(m.name))||
            (ts.isPropertyDeclaration(m)&&m.initializer&&!inert(m.initializer)))))return
        if(ts.isModuleDeclaration(statement) || ts.isEnumDeclaration(statement) &&
          statement.members.some(m=>m.initializer&&!inert(m.initializer)))return
        add(statement.name)
      } else if(ts.isExportDeclaration(statement)){
        if(statement.moduleSpecifier)return // does not verify another module
        const clause=statement.exportClause
        if(clause&&ts.isNamedExports(clause))for(const item of clause.elements) add(item.name)
      } else if(!ts.isEmptyStatement(statement) &&
         !(ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression))) {
        // Top-level mutations, dynamic setup or export assignment can affect a
        // binding far from its declaration. Don't present an isolated fragment.
        return
      }
      function visit(node:TS.Node) {
        if(ts.isElementAccessExpression(node) || ts.isComputedPropertyName(node) || ts.isWithStatement(node) ||
           ts.isImportTypeNode(node) || node.kind===ts.SyntaxKind.ImportKeyword ||
           (ts.isIdentifier(node) && /^(eval|Function|Reflect|Proxy|globalThis|window|global|require|module|exports)$/.test(node.text)))
          throw new Error('unresolved dynamic dependency')
        if(ts.isDecorator(node))throw new Error('Decorator is executable')
        if(++visited>24000) throw new Error('AST budget')
        if(ts.isIdentifier(node)){
          unit.refs.add(node.text)
          if(node.text===symbol) hits.add(unit)
        }
        ts.forEachChild(node,visit)
      }
      visit(statement)
    }
    if (!indexes.has(symbol) || !hits.size || hits.size>8) return
    const keep=new Set(hits)
    for(const unit of keep){
      if(keep.size>32) return
      if(unit.imports) continue
      for(const id of unit.refs) for(const def of indexes.get(id)??[]) keep.add(def)
    }
    const ranges:Range[]=[]
    let imports=0
    for(const unit of keep) {
      ranges.push([unit.first,unit.last])
      if (unit.imports) imports++
    }
    return {ranges,imports}
  } catch {
    // Missing parser, depth limit, unsupported syntax: leave the read intact.
    return
  }
}
