import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

// Exercise the shipped browser functions with hostile route names, without UI or user data.
const text=readFileSync(new URL('../web/panel.js',import.meta.url),'utf8')
function exported(name,next,context) {
  const source=text.slice(text.indexOf('function '+name+'('),text.indexOf('function '+next+'('))
  return vm.runInNewContext(source+';'+name,context)
}
const sample={settings:{mode:'observe',retentionDays:30},activity:{period:'day',timeZone:'Asia/Shanghai',totals:{total:10},models:[{model:'private-provider/private-model',callCount:1,total:10}]},budget:[{session:'private-session',provider:'private-provider',limit:20}]}
test('share report omits route and budget identities while retaining aggregate values',()=>{
  const fn=exported('buildAnonymizedReport','exportModelsCsv',{period:'day'})
  const report=fn(sample),json=JSON.stringify(report)
  assert.ok(!json.includes('private-'))
  assert.equal(report.models[0].route,'model-1')
  assert.equal(report.models[0].tokens,10)
  assert.equal(report.budgetCount,1)
})
test('CSV neutralizes formula cells and preserves quoted route text',()=>{
  let output
  const fn=exported('exportModelsCsv','appearance',{period:'day',downloadFile:(_name,contents)=>{output=contents}})
  const models=['=HYPERLINK("https://example.com")',' +SUM(1,2)','-42','@cmd','safe,"quoted"'].map(model=>({model,callCount:1,total:10}))
  fn({...sample,activity:{...sample.activity,models}})
  assert.ok(output.includes('"\'=HYPERLINK(""https://example.com"")"'))
  assert.ok(output.includes('"\' +SUM(1,2)"'))
  assert.ok(output.includes('"\'-42"'))
  assert.ok(output.includes('"\'@cmd"'))
  assert.ok(output.includes('"safe,""quoted"""'))
})
