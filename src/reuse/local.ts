import {lstatSync,readFileSync,realpathSync,opendirSync} from 'node:fs'
import {isAbsolute,resolve,join,relative,sep,parse} from 'node:path'
import {homedir} from 'node:os'
import {assertNoSecrets,fingerprintSource,sha256Hex} from './fingerprint.js'
import {extractLocalImports} from './graph.js'
import type {FileFingerprint} from './types.js'

const fold=(s:string)=>process.platform==='win32'?s.toLowerCase():s
const config=/^(?:package\.json|tsconfig(?:\.[\w-]+)?\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|go\.mod|cargo\.lock|pyproject\.toml)$/i
const ignored=/^(?:\.|node_modules$|coverage$|dist$|build$|target$|vendor$|__pycache__|secrets?|credentials?|private|auth\.|id_rsa|tokens?\.)/i
const allowed=/\.(?:[cm]?[jt]sx?|py|go|rs|java|vue|c|cpp|h|cs|html?|css|scss|md|sql)$/i
export function localRoot(cwd?:string){
  if(!cwd||!isAbsolute(cwd)||/^(?:\\\\|\/\/)/.test(cwd))return
  const root=resolve(cwd)
  if(root===parse(root).root||fold(root)===fold(homedir())||fold(realpathSync(root))!==fold(root))return
  return root
}
export const workspaceKey=(root:string)=>'live-'+sha256Hex(fold(resolve(root))).slice(0,32)
// The numbered host window drops a final line delimiter. Only promote it
// to a disk fingerprint after checking both the live file and the index.
export function verifiedWindow(cwd:string|undefined,fp:FileFingerprint,index:LocalIndex){
  const root=localRoot(cwd)
  if(!root||workspaceKey(root)!==index.workspace)return
  const {text}=source(root,fp.path)
  const disk=fingerprintSource(fp.path,text)
  if(index.files.get(fp.path)?.contentHash!==disk.contentHash)return
  if(disk.contentHash===fp.contentHash||fingerprintSource(fp.path,text.replace(/\r?\n$/,'')).contentHash===fp.contentHash)return disk
}
export function referenceScope(text:string){
  // Exclusive output instructions protect only references. Named outputs
  // and conflicting edit or verbatim requests still get full context.
  if(!/只(?:交付|生成|创建|新增|写入)[^。\n]{0,32}文件[，,。 ]*(?:其他|其余|其它)文件保持(?:原样|不变)/.test(text))return
  const names=[...text.matchAll(/(?:^|[\s"'（(])([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]{1,10})(?=$|[\s"'，。、）)])/g)].map(m=>fold(m[1].split('/').at(-1)!))
  if(!names.length)return
  const rest=text.replace(/(?:其他|其余|其它)文件保持(?:原样|不变)/g,'')
    .replace(/不修改输入(?:数组|对象|参数)?(?=[。，、\s]|$)|继续开发|(?:简述|说明|概括)实现(?:方式|思路)?/g,'')
    .replace(/(换行符?|空白符?|空格|制表符|标点|字符)替换(?=成|为)/g,'$1转换')
    .replace(/只(?:生成|创建|新增|写入)/g,'只交付')
  return {rest,names:new Set(names)}
}
function source(root:string,name:string){
  const path=fold(relative(root,resolve(root,name)).split(sep).join('/'))
  if(!path||isAbsolute(path)||/[:\x00-\x1f\\]/.test(path)||path.split('/').some(x=>ignored.test(x))||
     !allowed.test(path)&&!config.test(path))throw Error('unsupported_path')
  const full=join(root,path)
  if(fold(realpathSync(full))!==fold(full))throw Error('linked_path')
  const st=lstatSync(full)
  if(!st.isFile()||st.nlink!==1||st.size>120000)throw Error('unsupported_file')
  const text=readFileSync(full,'utf8')
  if(text.includes('\0'))throw Error('binary')
  assertNoSecrets(text)
  return {path,text}
}
export function patchFiles(cwd:string|undefined,input:unknown){
  const root=localRoot(cwd)
  const args=input as Record<string,unknown>
  const raw=typeof input==='string'?input:args?.patchText??args?.patch??args?.patch_text??args?.input
  if(!root||typeof raw!=='string'||raw.length>500000||!raw.trim().startsWith('*** Begin Patch')||
     !raw.trim().endsWith('*** End Patch')||/^\*\*\* (?:Delete File|Move to):/m.test(raw))throw Error('unsupported_patch')
  const names=[...raw.matchAll(/^\*\*\* (?:Add|Update) File: (.+)$/gm)].map(m=>m[1].trim())
  if(!names.length||names.length>24)throw Error('missing_files')
  return {workspace:workspaceKey(root),files:names.map(n=>{
    const {path,text}=source(root,n)
    return fingerprintSource(path,text)
  })}
}
export type LocalIndex={workspace:string;branch:string;files:Map<string,FileFingerprint>;edges:Map<string,string[]>;changed:string[];affected:string[];partial:boolean}
export function branchKey(root:string){
  let branch='none'
  try{
    const head=join(root,'.git','HEAD')
    if(fold(realpathSync(head))===fold(head)&&lstatSync(head).size<1024)
      branch=sha256Hex(readFileSync(head,'utf8')).slice(0,16)
  }catch{}
  return branch
}
export function scanLocal(cwd:string,previous?:LocalIndex):LocalIndex|undefined{
  const root=localRoot(cwd)
  if(!root)return
  const workspace=workspaceKey(root),branch=branchKey(root)
  const sources=new Map<string,string>(),files=new Map<string,FileFingerprint>(),edges=new Map<string,string[]>()
  const dirs=['']
  let bytes=0,visited=0,partial=false
  outer:while(dirs.length){
    const dir=dirs.shift()!
    const folder=join(root,dir)
    if(fold(realpathSync(folder))!==fold(folder)){partial=true;continue}
    const handle=opendirSync(folder)
    try{
      for(let e;(e=handle.readSync());){
        if(++visited>500||bytes>=1000000||files.size>=80){partial=true;break outer}
        const name=join(dir,e.name)
        if(ignored.test(e.name)||e.isSymbolicLink())continue
        if(e.isDirectory()){if(name.split(sep).length<=4)dirs.push(name);else partial=true;continue}
        if(!e.isFile()||!allowed.test(name)&&!config.test(name))continue
        try{
          const {path,text}=source(root,name)
          bytes+=Buffer.byteLength(text)
          if(bytes>1000000){partial=true;break outer}
          sources.set(path,text)
          files.set(path,fingerprintSource(path,text))
        }catch{partial=true}
      }
    }finally{handle.closeSync()}
  }
  const known=new Set(files.keys()),configs=[...known].filter(p=>config.test(p))
  for(const [path,text] of sources){
    const deps=extractLocalImports(path,text,known)
    if(!config.test(path))deps.push(...configs)
    edges.set(path,[...new Set(deps)])
  }
  const changed=previous?[...new Set([...previous.files.keys(),...known])].filter(p=>previous.files.get(p)?.contentHash!==files.get(p)?.contentHash):[]
  const affected=new Set(changed)
  if(previous?.branch!==branch&&previous)for(const path of known)affected.add(path)
  for(let n=-1;n!==affected.size;){
    n=affected.size
    for(const [path,deps] of [...previous?.edges??[],...edges])if(deps.some(d=>affected.has(d)))affected.add(path)
  }
  return {workspace,branch,files,edges,changed,affected:[...affected],partial}
}
export type Feedback={hits:number;rereads:number;streak:number;until:number;at:number}
export function reaction(prior:Feedback|undefined,reread:boolean,now=Date.now()):Feedback{
  const row=prior&&now-prior.at<30*86400000?prior:{hits:0,rereads:0,streak:0,until:0,at:now}
  const streak=reread?row.streak+1:0
  return {hits:row.hits+1,rereads:row.rereads+Number(reread),streak,until:streak>=2?now+7*86400000:0,at:now}
}
