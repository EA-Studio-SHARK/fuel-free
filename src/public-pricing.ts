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

export type Calendar = { year: number; holidays: string[] }
export function calendarFor(year: number, dates: unknown): Calendar {
  if (!Number.isInteger(year) || year<2028 || year>2099 || !Array.isArray(dates) || !dates.length || dates.length>100) throw Error('invalid_calendar')
  for(const d of dates) {
    if(typeof d!=='string' || !/^\d{4}-\d{2}-\d{2}$/.test(d) || !d.startsWith(year+'-') ||
        !Number.isFinite(Date.parse(d)) || new Date(d).toISOString().slice(0,10)!==d) throw Error('invalid_calendar')
  }
  return {year,holidays:[...new Set<string>(dates)].sort()}
}
type Cache = {setting<T>(key:string):T|undefined;setting<T>(key:string,value:T):T}
export function resolvePublicPrice(provider: string, model: string, at: number, prices: PublicPrices = bundled, calendar?: Calendar): Rate | undefined {
  if(provider !== 'deepseek-official' || !['deepseek-flash','deepseek-v4-pro'].includes(model) ||
      !Number.isFinite(at) || at < prices.verifiedAt || at-prices.verifiedAt > 30*day) return
  // Holiday dates use China civil dates. Weekend policy remains Mon–Fri,
  // including weekends designated as make-up workdays by the civil calendar.
  const china = new Date(at+8*3600000).toISOString().slice(0,10)
  const year = Number(china.slice(0,4))
  if(year!==2027 && calendar?.year!==year) return
  const mmdd = china.slice(5)
  const holiday = year!==2027 ? calendar!.holidays.includes(china) : holidayRanges.some(([a,b])=>mmdd>=a&&mmdd<=b)
  const utc = new Date(at), hour = utc.getUTCHours(), weekday = utc.getUTCDay()
  const peak = weekday>=1&&weekday<=5&&!holiday&&((hour>=1&&hour<4)||(hour>=6&&hour<10))
  const v = model==='deepseek-flash'?prices.flash:prices.pro
  const i = peak?1:0
  return { uncached:v[2+i],read:v[i],output:v[4+i],write:0,
    reference:{ source:PRICE_SOURCE,verifiedAt:new Date(prices.verifiedAt).toISOString().slice(0,10),applicability:year!==2027?(peak?'local-calendar-peak':'local-calendar-offpeak'):(peak?'public-api-auto-peak':'public-api-auto-offpeak') } }
}

export class PublicPricing {
  private prices = bundled
  private lastAttempt = 0
  private pending?: Promise<void>
  private failed = false
  constructor(private fetcher: typeof fetch = fetch,private cache?:Cache) {
    const saved=cache?.setting<{prices:PublicPrices;lastAttempt:number;failed:boolean}>('publicPrice.v1')
    const p=saved?.prices
    if(p && Number.isSafeInteger(p.verifiedAt) && p.verifiedAt>=bundled.verifiedAt && p.verifiedAt<=Date.now() &&
      [p.flash,p.pro].every(a=>Array.isArray(a)&&a.length===6&&a.every(v=>Number.isFinite(v)&&v>0&&v<=1000))) {
      this.prices=p
      if(saved && saved.lastAttempt<=Date.now() && Number.isSafeInteger(saved.lastAttempt)){
        this.lastAttempt=saved.lastAttempt
        this.failed=saved.failed===true
      }
    }
  }
  private calendar(year:number) {
    const raw=this.cache?.setting<Calendar>('price.calendar.'+year)
    if(raw)try{return calendarFor(year,raw.holidays)}catch{}
  }
  setCalendar(year:number,dates:unknown) {
    if(!this.cache)throw Error('storage_unavailable')
    if(dates===null && Number.isInteger(year) && year>=2028 && year<=2099) this.cache.setting('price.calendar.'+year,null)
    else this.cache.setting('price.calendar.'+year,calendarFor(year,dates))
  }
  status(now=Date.now()) {
    const year=new Date(now+8*3600000).getUTCFullYear()
    const calendar=this.calendar(year)
    const next=this.calendar(year+1)
    return {verifiedAt:this.prices.verifiedAt,expiresAt:this.prices.verifiedAt+30*day,
      expired:now>this.prices.verifiedAt+30*day||now<this.prices.verifiedAt,failed:this.failed,
      lastAttempt:this.lastAttempt,year,covered:year===2027||!!calendar,calendar,next}
  }
  resolve(provider: string, model: string, at: number) {
    if(provider !== 'deepseek-official' || !['deepseek-flash','deepseek-v4-pro'].includes(model)) return undefined
    const result = resolvePublicPrice(provider,model,at,this.prices,this.calendar(new Date(at+8*3600000).getUTCFullYear()))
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
        this.failed=false
      } catch { this.failed=true; await Promise.resolve() }
      finally {
        try { this.cache?.setting('publicPrice.v1',{prices:this.prices,lastAttempt:at,failed:this.failed}) } catch {this.failed=true}
        this.pending=undefined
      }
    })()
    return this.pending
  }
}
