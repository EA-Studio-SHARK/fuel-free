import type { Rate } from './accounting.js'

export const PRICE_SOURCE = 'https://api-docs.deepseek.com/quick_start/pricing/'
export const CALENDAR_SOURCE = 'https://chinajob.mohrss.gov.cn/h5/c/2026-11-09/635850.shtml'
const day = 86400000
const holidayRanges = [['01-01','01-03'],['02-05','02-13'],['04-03','04-05'],['05-01','05-05'],['06-09','06-09'],['09-15','09-15'],['10-01','10-07']]
export interface PublicPrices { verifiedAt: number; flash: number[]; pro: number[] }
const bundled: PublicPrices = { verifiedAt: Date.UTC(2027,0,1), flash: [.003,.006,.15,.3,.6,1.2], pro: [.022,.044,.66,1.32,1.98,3.96] }

// Accept only the documented two-column pricing table and tariff rule.
// A changed layout or rule requires a reviewed update, never guessed columns.
export function parsePublicPrices(html: string, at: number): PublicPrices {
  const text = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/\s+/g,' ')
  const start = text.indexOf('PRICING'), end = text.indexOf('Concurrency', start)
  const section = text.slice(start, end)
  if (!/\bMODEL\s+deepseek-flash\s*(?:\(1\)|1)?\s+deepseek-v4-pro\b/.test(text) ||
      !/CACHE HIT[\s\S]*OFF-PEAK[\s\S]*PEAK[\s\S]*CACHE MISS[\s\S]*OFF-PEAK[\s\S]*PEAK[\s\S]*OUTPUT[\s\S]*OFF-PEAK[\s\S]*PEAK/.test(section) ||
      !/Monday through Friday/.test(text) || !/UTC/.test(text) ||
      !/01:00\s*-\s*04:00/.test(text) || !/06:00\s*-\s*10:00/.test(text) ||
      !/excluding Chinese public holidays/.test(text) ||
      (section.match(/OFF-PEAK/g)||[]).length !== 3) throw Error('pricing_format_changed')
  const values = [...section.matchAll(/\$\s*(\d+(?:\.\d+)?)/g)].map(m=>Number(m[1]))
  if(values.length !== 12 || values.some(v=>!Number.isFinite(v)||v<=0||v>1000)) throw Error('pricing_values_invalid')
  return { verifiedAt: at, flash: values.filter((_,i)=>i%2===0), pro: values.filter((_,i)=>i%2===1) }
}

export function resolvePublicPrice(provider: string, model: string, at: number, prices: PublicPrices = bundled): Rate | undefined {
  if(provider !== 'deepseek-official' || !['deepseek-flash','deepseek-v4-pro'].includes(model) ||
      !Number.isFinite(at) || at < prices.verifiedAt || at-prices.verifiedAt > 30*day) return
  // Holiday dates use China civil dates. Weekend policy remains Mon–Fri,
  // including weekends designated as make-up workdays by the civil calendar.
  const china = new Date(at+8*3600000).toISOString().slice(0,10)
  if(!china.startsWith('2027-')) return
  const mmdd = china.slice(5)
  const holiday = holidayRanges.some(([a,b])=>mmdd>=a&&mmdd<=b)
  const utc = new Date(at), hour = utc.getUTCHours(), weekday = utc.getUTCDay()
  const peak = weekday>=1&&weekday<=5&&!holiday&&((hour>=1&&hour<4)||(hour>=6&&hour<10))
  const v = model==='deepseek-flash'?prices.flash:prices.pro
  const i = peak?1:0
  return { uncached:v[2+i],read:v[i],output:v[4+i],write:0,
    reference:{ source:PRICE_SOURCE,verifiedAt:new Date(prices.verifiedAt).toISOString().slice(0,10),applicability:peak?'public-api-auto-peak':'public-api-auto-offpeak' } }
}

export class PublicPricing {
  private prices = bundled
  private lastAttempt = 0
  private pending?: Promise<void>
  constructor(private fetcher: typeof fetch = fetch) {}
  resolve(provider: string, model: string, at: number) {
    if(provider !== 'deepseek-official' || !['deepseek-flash','deepseek-v4-pro'].includes(model)) return undefined
    const result = resolvePublicPrice(provider,model,at,this.prices)
    // Network refresh is enabled only by an explicitly selected auto tariff.
    // It never changes a custom rate and never blocks a model request.
    if(at-this.lastAttempt>=day) void this.refresh(at)
    return result
  }
  async refresh(at = Date.now()) {
    if(this.pending) return this.pending
    this.lastAttempt=at
    this.pending=(async()=>{
      try {
        const res=await this.fetcher(PRICE_SOURCE,{redirect:'error',signal:AbortSignal.timeout(8000),credentials:'omit',headers:{Accept:'text/html'}})
        if(!res.ok) throw Error('pricing_http')
        if(Number(res.headers.get('content-length')||0)>1000000) throw Error('pricing_too_large')
        const reader=res.body?.getReader()
        if(!reader) throw Error('pricing_empty')
        let bytes=0,html=''
        const decoder=new TextDecoder()
        try {
          while(true){const r=await reader.read();if(r.done)break;bytes+=r.value.length;if(bytes>1000000)throw Error('pricing_too_large');html+=decoder.decode(r.value,{stream:true})}
        } finally {await reader.cancel().catch(()=>{})}
        this.prices=parsePublicPrices(html,at)
      } catch { /* Last verified snapshot expires rather than becoming a zero price. */ }
      finally {this.pending=undefined}
    })()
    return this.pending
  }
}
