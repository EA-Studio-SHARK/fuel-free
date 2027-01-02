import { win32, posix } from 'node:path'
import { normalizeRepoPath, sha256Hex } from './fingerprint.js'
import { restoreRead, type Outcome } from '../reads.js'

const absolute = (p: string) => /^(?:[A-Za-z]:[\\/]|\\\\[^\\]+\\[^\\]+|\/)/.test(p)
const record = (v:unknown) => (typeof v==='object' && v ? v : {}) as Record<string,unknown>

// The host resolves tool arguments before execution. Never use the plugin
// process directory, or a common bucket for unresolved relative paths.
export function liveFile(raw:string, cwd:unknown, result:Outcome, rendered?:string) {
  const meta=record(result.meta), value=record(result.value)
  const envelope=rendered?.match(/^<path>([^\r\n]+)<\/path>\r?\n<type>file<\/type>/)
  const resolved=[value.path,meta.path,envelope?.[1]].find((v):v is string=>typeof v==='string' && absolute(v))
  const target=resolved ?? raw
  const root=typeof cwd==='string' && absolute(cwd) ? cwd : undefined
  if(!target || /[\x00-\x1f]/.test(target) || (!absolute(target) && !root)) return
  const path=/^(?:[a-z]:[\\/]|\\\\)/i.test(root ?? target) ? win32 : posix
  if(path===posix && target.includes('\\')) return
  if(!absolute(target) && (/^[A-Za-z]:|^\\/.test(target) || target.split(/[\\/]/).includes('..'))) return
  const full=absolute(target) ? path.normalize(target) : path.resolve(root!, target)
  const dir=path.normalize(root ?? path.dirname(full))
  const relative=path.relative(dir,full)
  if(!relative || path.isAbsolute(relative) || relative.split(path.sep).includes('..')) return
  const fold=(p:string)=>path===win32 ? p.toLowerCase() : p
  const relPath=normalizeRepoPath(fold(relative))
  const wsName='live-'+sha256Hex(fold(path.resolve(dir))).slice(0,32)
  let source=rendered
  if(envelope){
    // Only full, untruncated windows are evidence for a whole file.
    const window=Array.isArray(value.lines) ? value : meta
    if(restoreRead(window)?.[0]?.text!==rendered) return
    source=(window.lines as {text:string}[]).map(l=>l.text).join('\n')
  } else if(rendered!==undefined && (rendered.startsWith('<path>') || meta.offset!==undefined || value.offset!==undefined)) return
  return {wsName,relPath,source}
}
