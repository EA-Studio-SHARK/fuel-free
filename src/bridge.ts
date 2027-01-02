import { AsyncLocalStorage } from 'node:async_hooks'
import { channel } from 'node:diagnostics_channel'
import type { IncomingMessage } from 'node:http'
import type { FuelEngine } from './engine.js'

type Request=Parameters<FuelEngine['begin']>[0]
const native=new AsyncLocalStorage<Request>()

// The host adapter uses fetch. Keep the request context in-process, never in provider headers.
export async function* nativeStream<T>(request:Request,next:()=>AsyncIterable<T>){
  const it=native.run(request,()=>next()[Symbol.asyncIterator]())
  let completed=false
  try{
    while(true){
      const result=await native.run(request,()=>it.next())
      if(result.done){completed=true;return}
      yield result.value
    }
  }finally{
    if(!completed&&it.return)await native.run(request,()=>it.return!())
  }
}

// Link only this gateway's loopback POSTs. Bind on creation, since pooled sockets
// may be reused by a different async context. Never guess by model or arrival time.
export class NativeLink{
  private requests=new WeakMap<object,Request>()
  private sockets=new Map<number,{at:number;request:Request}>()
  private sweep?:NodeJS.Timeout
  private create=channel('undici:request:create')
  private send=channel('undici:client:sendHeaders')
  constructor(private port:()=>number){}
  private created=(event:unknown)=>{
    const ctx=native.getStore()
    if(!ctx)return
    const {request:r}=event as any
    if(r?.method==='POST'&&r.origin==='http://127.0.0.1:'+this.port()&&r.path==='/v1/chat/completions')
      this.requests.set(r,ctx)
  }
  private sent=(event:unknown)=>{
    const {request:r,socket}=event as any
    if(socket?.remotePort!==this.port()||socket.remoteAddress!=='127.0.0.1')return
    const ctx=this.requests.get(r)
    this.sockets.delete(socket.localPort)
    if(!ctx||this.sockets.size>=256)return
    const port=socket.localPort
    const entry={at:Date.now(),request:ctx}
    this.sockets.set(port,entry)
  }
  start(){
    this.sweep=setInterval(()=>{
      const cutoff=Date.now()-30000
      for(const [port,entry] of this.sockets)if(entry.at<cutoff)this.sockets.delete(port)
    },30000)
    this.sweep.unref()
    this.create.subscribe(this.created)
    this.send.subscribe(this.sent)
  }
  stop(){
    clearInterval(this.sweep)
    this.create.unsubscribe(this.created)
    this.send.unsubscribe(this.sent)
    this.sockets.clear()
  }
  take(req:IncomingMessage){
    const port=req.socket.remotePort
    if(!port)return
    const value=this.sockets.get(port)
    this.sockets.delete(port)
    if(value&&Date.now()-value.at<30000)return value.request
  }
}
