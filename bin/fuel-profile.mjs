import {existsSync,realpathSync,statSync} from 'node:fs'
import {join,isAbsolute} from 'node:path'
import {FuelStore} from '../dist/store.js'

export function directory(value){
  if(!value||!isAbsolute(value)||!statSync(value).isDirectory())throw Error('invalid_directory')
  return realpathSync(value)
}
export function openProfile(){
  const dir=directory(process.env.DSH_FUEL_PROFILE_DIR)
  const file=join(dir,'dsh-fuel','telemetry.sqlite')
  if(!existsSync(file))throw Error('existing_profile_required')
  const local=new FuelStore(file)
  return {dir,local,close(){local.close()}}
}

// A single bounded JSON value per line. Never log input, keys, or exception text.
export async function serve(handler,invalid){
  let line='',overflow=false
  process.stdin.setEncoding('utf8')
  for await(const chunk of process.stdin){
    const parts=chunk.split('\n')
    for(let i=0;i<parts.length;i++){
      if(line.length+parts[i].length>524288)overflow=true
      if(!overflow)line+=parts[i]
      if(i===parts.length-1)break
      let result
      try{
        if(overflow)throw Error()
        if(line.trim())result=await handler(JSON.parse(line))
      }catch{result=invalid}
      if(result!==undefined)process.stdout.write(JSON.stringify(result)+'\n')
      line=''
      overflow=false
    }
  }
}
