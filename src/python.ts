import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

// Never use a project's PATH, Python modules, cwd, startup files or user settings.
// Skip the macOS /usr/bin launcher and Windows Store WindowsApps stub, which may prompt.
export function findWindowsPython(execPath = process.execPath, env = process.env): string {
  const bundledCandidates = [
    join(dirname(execPath), 'resources', 'runtime', 'primary-runtime', 'dependencies', 'python', 'python.exe'),
    join(dirname(dirname(dirname(execPath))), 'python', 'python.exe'),
  ]
  // The CLI may use system Node even when the official desktop host supplies Python.
  if(env.LOCALAPPDATA)bundledCandidates.push(join(env.LOCALAPPDATA,'Programs','DeepSeek Harness','resources','runtime','primary-runtime','dependencies','python','python.exe'))
  for (const bundled of bundledCandidates) {
    if (existsSync(bundled)) return bundled
  }
  const roots = [env.ProgramFiles, env.LOCALAPPDATA && join(env.LOCALAPPDATA, 'Programs', 'Python')]
  for (const root of roots) {
    if (!root || !existsSync(root)) continue
    try {
      for (const dir of readdirSync(root).filter(d => /^Python3\d+$/i.test(d)).sort().reverse()) {
        const candidate = join(root, dir, 'python.exe')
        if (existsSync(candidate)) return candidate
      }
    } catch {}
  }
  return ''
}
const binary = process.platform==='darwin'
  ? '/Library/Developer/CommandLineTools/usr/bin/python3'
  : process.platform==='win32'
    ? findWindowsPython()
    : '/usr/bin/python3'
let active=0
export async function pythonClosure(source:string, target:string, signal:AbortSignal){
  if(signal.aborted || active>=2 || !binary || !existsSync(binary) || Buffer.byteLength(source)>100000 ||
     !/^[a-zA-Z_]\w{2,79}$/.test(target))return
  active++
  try {
    const options = process.platform==='win32'
      ? {
          cwd:(process.env.SystemDrive||'C:')+'\\',
          env:{
            ...(process.env.SystemRoot?{SYSTEMROOT:process.env.SystemRoot}:{}),
            ...(process.env.WINDIR?{WINDIR:process.env.WINDIR}:{}),
          },
          signal,timeout:450,killSignal:'SIGKILL' as const,maxBuffer:8192,encoding:'utf8' as const,
        }
      : {cwd:'/',env:{},signal,timeout:450,killSignal:'SIGKILL' as const,maxBuffer:8192,encoding:'utf8' as const}
    const raw=await new Promise<string>((resolve,reject)=>{
      const proc=execFile(binary,['-ISB',fileURLToPath(new URL('./python_ast.py',import.meta.url))],
        options,
        (error,out)=>error?reject(error):resolve(out))
      proc.stdin?.on('error',reject)
      proc.stdin?.end(JSON.stringify({source,target}))
    })
    const ranges:unknown=JSON.parse(raw)
    const lines=source.split('\n').length
    if(!Array.isArray(ranges) || !ranges.length || ranges.length>32 || signal.aborted)return
    let prior=0
    for(const r of ranges){
      if(!Array.isArray(r)||r.length!==2||!r.every(Number.isSafeInteger)||r[0]<=prior||r[1]<r[0]||r[1]>lines)return
      prior=r[1]
    }
    return {ranges:ranges as number[][], imports:0}
  } catch {return} finally {active--}
}
