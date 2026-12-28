import {mountGlassTabs,mountGlassButton,mountGlassSelect} from './glass.js'
const desktopHost = location.protocol === 'dsh-app:' && location.hostname === 'app'
const $ = selector => document.querySelector(selector)
const TAB_OVERVIEW = 0, TAB_SESSIONS = 1, TAB_CACHE = 2, TAB_SETTINGS = 3, TAB_PRO = 4
const names = [
  ['Usage overview', '用量概览'], ['Session & diagnostics', '会话分析'],
  ['Cache analysis', '缓存分析'], ['Settings', '设置中心'], ['FUEL Plans', 'FUEL 方案与授权'],
]
let licenseState = null
let proKeyDraft = '', proActMsg = '', proActErr = false, proActBusy = false
async function fetchFuelJson(path, init = {}) {
  const headers = { 'X-DSH-Fuel': '1', ...(init.headers ?? {}) }
  const r = await fetch(path, { signal: AbortSignal.timeout(12000), cache: 'no-store', ...init, headers })
  let body = null
  try { body = await r.json() } catch {}
  return { ok: r.ok, status: r.status, body }
}
async function loadLicense(redraw = true) {
  try {
    const r = await fetchFuelJson('dsh-fuel/license')
    if (r.ok && r.body) {
      const prevUpgraded = Boolean(licenseState?.upgraded || licenseState?.pendingTicket?.tier)
      licenseState = r.body
      const nowUpgraded = Boolean(licenseState.upgraded || licenseState.pendingTicket?.tier)
      if (redraw && (prevUpgraded !== nowUpgraded || tab === TAB_PRO || tab === TAB_SETTINGS)) {
        chrome()
        render(true)
      }
    }
  } catch {}
}
const terms = {
  'reported':['Harness usage','Harness 已返回用量'], 'no-usage':['No usage in stream','未收到用量'],
  'empty-usage':['Empty counters','计数全零，待核实'], 'invalid-usage':['Invalid counters','用量字段不完整或冲突'],
  'cancelled':['Cancelled before finish','提前取消'], 'no-finish':['Stream ended early','缺少结束信号'],
  'stream-error':['Stream interrupted','数据流中断'], 'usage-gap':['Usage unavailable','缺少用量'],
  'cache-evidence-missing':['Cache evidence missing','缓存命中证据不足'],
  'usage_gap':['Usage unavailable in turn','本回合存在缺少用量的调用'],
  'workload_spike':['Sudden workload spike','单次负载尖峰'],
  'workload_step_up':['Sustained workload step-up','负载持续升档'],
  'workload_step_down':['Sustained workload step-down','负载持续降档'],
  'recent-reread':['Full reread last turn','上回合发生全文补读'], 'output-growth':['Output increased sharply','输出量突增'],
  'cache-drop':['Cache hit rate fell','缓存命中率下降'], 'route-change':['Model route changed','模型或推理配置变化'],
  observe: ['Observe', '观察模式'], suggest: ['Suggest', '建议模式'], balanced: ['Balanced', '均衡模式'],
  task: ['Turn', '回合'], session: ['Session', '会话'], day: ['Daily', '每日'], month: ['Monthly', '每月'],
  none: ['No breach detected', '未发现超支'], exceeded: ['Exceeded', '已超支'], at_risk: ['At risk', '有超支风险'],
  unknown: ['Risk unknown', '风险未知'],
  route_changed: ['Model route or reasoning changed', '模型路由或推理配置变化'], system_changed: ['System prompt changed', '系统提示变化'],
  tools_reordered: ['Tool definitions reordered', '工具定义顺序变化'], tools_changed: ['Tool definitions changed', '工具定义变化'],
  history_rewritten: ['An earlier history message changed', '历史消息被改写'], compaction_observed: ['Compaction observed', '观察到上下文压缩'],
  context_growth: ['Context growth', '上下文增长'], retries: ['Request failures', '请求失败'], tool_activity: ['High tool activity', '工具调用频繁'],
  completed: ['Completed', '已完成'], error: ['Error', '错误'], aborted: ['Aborted', '已终止'],
  stop: ['Stop', '结束'], 'tool-calls': ['Tool calls', '工具调用'], 'max-tokens': ['Output limit', '输出达到上限'],
}
let zh = (localStorage.getItem('dsh-fuel-language') ?? navigator.language).startsWith('zh')
let tab = 0
let period = 'day'
const scope = $('#scope')
let chosenSession = ''
let chosenTurn = ''
let state
let dirty = false
let busy = false
let refreshing = false
let refreshTimer, intervalMs=1200
function scheduleRefresh(){
  clearTimeout(refreshTimer)
  if(!document.hidden)refreshTimer=setTimeout(()=>void refresh(),intervalMs)
}
let lastSnapshot = ''
let lastRevision, revisionScope
let scrollEnd, scrolling=false, deferredRender=false
window.addEventListener('scroll',()=>{
  scrolling=true
  clearTimeout(scrollEnd)
  scrollEnd=setTimeout(()=>{
    scrolling=false
    if(deferredRender){deferredRender=false;render()}
  },140)
},{passive:true})
function refreshElapsed(){
  const elapsed=$('[data-elapsed]')
  if(elapsed)elapsed.textContent=sec(Math.max(0,Date.now()-Number(elapsed.dataset.elapsed)))
}
let connection = 'connecting'
const t = (english, chinese) => zh ? chinese : english
const term = value => terms[value] ? t(...terms[value]) : value
const numbers=['en-US','zh-CN'].map(locale=>new Intl.NumberFormat(locale,{maximumFractionDigits:1}))
const clocks=['en-US','zh-CN'].map(locale=>new Intl.DateTimeFormat(locale,{hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}))
const smallNumbers=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2})
const stamps=new Map()
const currencyKey='fuel-currency', fxRateKey='fuel-fx-rate'
let currencyPref=localStorage.getItem(currencyKey)==='cny'?'cny':'usd'
let fxRatePref=Number(localStorage.getItem(fxRateKey))||7.2
const fmt = n => n == null ? '—' : numbers[Number(zh)].format(n)
const usd = n => {
  if (n == null) return '—'
  const isCny = currencyPref === 'cny'
  const val = isCny ? Number(n) * fxRatePref : Number(n)
  const sym = isCny ? '¥' : '$'
  return val > 0 && val < 1e-6 ? `<${sym}0.000001` : sym + val.toFixed(val && val < 0.01 ? 6 : val && val < 0.1 ? 4 : 2)
}
const pct = n => n == null ? '—' : fmt(n * 100) + '%'
const time = n => n == null ? '—' : clocks[Number(zh)].format(n)
const sec = n => n == null ? '—' : n < 1000 ? fmt(n) + ' ms' : fmt(n / 1000) + ' s'

function el(tag, value, cls) {
  const node = document.createElement(tag)
  if (value != null) node.textContent = value
  if (cls) node.className = cls
  return node
}
function add(parent, ...children) {
  parent.append(...children)
  return parent
}
function metric(title, value, detail) {
  return add(el('div', null, 'metric'), el('span', title), el('strong', value), el('small', detail))
}
function grid(...children) { return add(el('div', null, 'grid'), ...children) }
function panel(title, ...children) { return add(el('section', null, 'panel'), el('h2', title), ...children) }
// IDs are independent of language; polling never resets the reader's open panels.
const islandState = new Map()
function island(id, title, ...children) {
  const details = el('details', null, 'island')
  details.dataset.island = id
  const icon = el('span', null, 'island-chevron')
  icon.setAttribute('aria-hidden', 'true')
  const summary = add(el('summary'), el('span', title, 'island-title'), icon)
  const inner = el('div',null,'island-content')
  const expand=()=>{if(!inner.childNodes.length)inner.append(...children.map(c=>typeof c==='function'?c():c))}
  if(!children.some(c=>typeof c==='function') || islandState.get(id))expand()
  details.open = islandState.get(id) ?? false
  summary.addEventListener('click', event => {
    event.preventDefault()
    if(!details.open)expand()
    details.open = !details.open
    islandState.set(id, details.open)
    if (details.open && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      inner.animate([{opacity:.25, transform:'translateY(-5px)'},{opacity:1, transform:'translateY(0)'}],
        {duration:210,easing:'cubic-bezier(.2,.75,.28,1)'})
    }
  })
  return add(details, summary, inner)
}
function empty(message = t('No measurements for this selection.', '此范围暂无测量数据。')) { return el('p', message, 'empty') }
function table(headers, data) {
  if (!data.length) return empty()
  const grid = add(el('table'), add(el('thead'), add(el('tr'), ...headers.map(header => el('th', header)))),
    add(el('tbody'), ...data.map(row => add(el('tr'), ...row.map(value => value instanceof Node ? add(el('td'), value) : el('td', value ?? '—'))))))
  const scroll = add(el('div', null, 'table-scroll'), grid)
  scroll.tabIndex = 0
  return scroll
}
function chart(series, { ceiling, unit = '' } = {}) {
  if (!series.some(item => item.values.some(value => value != null))) return empty()
  const css = getComputedStyle(document.documentElement)
  const colors = [0,1,2].map(i => css.getPropertyValue('--part'+i))
  const measure = value => value == null ? '—' : fmt(value) + unit
  if (Math.max(...series.map(item => item.values.length)) <= 1) {
    return add(el('div', null, 'single-point'), ...series.map((item, index) => {
      const marker = el('i', null, 'swatch')
      marker.style.backgroundColor = colors[index]
      return add(el('span'), marker, el('span', item.label), el('strong', measure(item.values[0])))
    }))
  }
  const canvas = el('canvas')
  canvas.setAttribute('role', 'img')
  canvas.setAttribute('aria-label', series.map(item => item.label).join(', '))
  const draw = () => {
    if (!canvas.isConnected) return
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    const dpr = window.devicePixelRatio || 1
    canvas.width = width * dpr
    canvas.height = height * dpr
    const ctx = canvas.getContext('2d')
    ctx.scale(dpr, dpr)
    const x1 = 48
    const x2 = Math.max(x1 + 1, width - 13)
    const y1 = 12
    const y2 = height - 20
    const peak = Math.max(1, ...series.flatMap(item => item.values.filter(value => value != null)))
    const magnitude = 10 ** Math.floor(Math.log10(peak / 4))
    const step = magnitude * [1, 2, 2.5, 5, 10].find(value => value * magnitude >= peak / 4)
    const max = ceiling ?? 4 * step
    const length = Math.max(...series.map(item => item.values.length))
    ctx.font = '11px ui-monospace, monospace'
    ctx.fillStyle = css.getPropertyValue('--muted')
    ctx.strokeStyle = css.getPropertyValue('--line')
    for (let i = 0; i <= 4; i++) {
      const y = y1 + i * (y2 - y1) / 4
      ctx.beginPath(); ctx.moveTo(x1, y); ctx.lineTo(x2, y); ctx.stroke()
      ctx.fillText(new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(max * (1 - i / 4)) + unit, 2, y + 4)
    }
    ctx.fillText('0', length === 1 ? (x1 + x2) / 2 : x1, height - 4)
    if (length > 1) ctx.fillText(String(length-1), x2 - 10, height - 4)
    series.forEach((item, index) => {
      let connect = false
      ctx.strokeStyle = ctx.fillStyle = colors[index]
      ctx.lineWidth = 2
      ctx.beginPath()
      const points = []
      item.values.forEach((value, i) => {
        if (value == null) { connect = false; return }
        const x = length === 1 ? (x1 + x2) / 2 : x1 + (x2 - x1) * i / (length - 1)
        const y = y2 - value / max * (y2 - y1)
        if (connect) ctx.lineTo(x, y)
        else ctx.moveTo(x, y)
        points.push([x, y])
        connect = true
      })
      ctx.stroke()
      for (const [x, y] of points) { ctx.beginPath(); ctx.arc(x, y, 2.8, 0, Math.PI * 2); ctx.fill() }
    })
  }
  requestAnimationFrame(draw)
  const legend = el('div', null, 'legend')
  series.forEach((item, index) => {
    const mark = el('i', null, 'swatch')
    mark.style.backgroundColor = colors[index]
    legend.append(add(el('span'), mark, document.createTextNode(item.label)))
  })
  return add(el('div', null, 'chart'), canvas, legend)
}
function stack(usage, max) {
  const bar = el('div', null, 'bar')
  if (usage && max > 0) for (const value of [usage.uncached, usage.read, usage.write, usage.output]) {
    const edge = el('i')
    edge.style.width = 100 * (value ?? 0) / max + '%'
    bar.append(edge)
  }
  return bar
}
function flame(calls) {
  const measured = calls.filter(call => call.usage?.total > 0)
  if (!measured.length) return empty()
  const total = measured.reduce((sum, call) => sum + call.usage.total, 0)
  const graph = el('div', null, 'flame')
  graph.setAttribute('role', 'img')
  graph.setAttribute('aria-label', t('Token flame graph', 'Token 火焰图'))
  const root = el('div', t('Displayed calls', '当前显示的调用') + ' · ' + fmt(total) + ' Token', 'flame-root')
  const row = el('div', null, 'flame-calls')
  const labels = [t('Uncached', '未缓存'), t('Cache read', '缓存读取'), t('Cache write', '缓存写入'), t('Output', '输出')]
  for (const call of measured) {
    const branch = el('div', null, 'flame-branch')
    branch.style.flexBasis = call.usage.total * 100 / total + '%'
    const title = call.model + ' · ' + fmt(call.usage.total) + ' Token'
    const name = el('div', title, 'flame-call')
    name.title = title
    const components = el('div', null, 'flame-components')
    const values = [call.usage.uncached, call.usage.read, call.usage.write, call.usage.output]
    values.forEach((value, index) => {
      if (!value) return
      const cell = el('div', labels[index] + ' ' + fmt(value), 'flame-cell part-' + index)
      cell.title = cell.textContent
      cell.style.flexBasis = value * 100 / call.usage.total + '%'
      components.append(cell)
    })
    row.append(add(branch, name, components))
  }
  return add(graph, root, row)
}
function cacheHit(call) {
  const usage = call.usage
  return usage?.read != null && usage.prompt > 0 ? usage.read / usage.prompt : null
}
function list(items) { return items.length ? add(el('ul'), ...items.map(item => el('li', item))) : empty() }
function linkButton(label, target) {
  const button = el('button', label, 'text-button')
  button.type = 'button'
  button.addEventListener('click', () => {
    if (target === TAB_SETTINGS && label === t('Set rates','配置费率')) islandState.set('rates',true)
    goTo(target)
    if (target === TAB_SETTINGS && label === t('Set rates','配置费率')) $('[data-island=rates]')?.scrollIntoView({block:'center'})
  })
  return button
}

function budgetStatusLabel(budget) {
  const status = budget?.limit
    ? (budget.risk === 'none' && (budget.incomplete || budget.forecastUncertain) ? 'unknown' : budget.risk)
    : 'unset'
  const legacyOnly = status === 'unknown' && budget?.legacyPricedCalls > 0 && !budget.unpricedCalls && !budget.missingUsage && !budget.partialPricedCalls && !budget.historyIncomplete
  const label = {
    none: t('Within limit', '预算内'),
    exceeded: t('Over limit', '已超限'),
    at_risk: t('At risk', '有超支风险'),
    unset: t('No limit', '未设限额'),
    unknown: legacyOnly ? t('Legacy estimates', '含旧版估算')
      : budget?.incomplete ? t('Incomplete data', '数据不完整') : t('Risk unknown', '风险未知'),
  }[status]
  return { status, label }
}
function budgetStatus(budget) {
  const { status, label } = budgetStatusLabel(budget)
  return el('span', label, 'badge ' + status)
}

function budgetTokens(b){
  // A missing report is not proof that the user spent zero tokens.
  return (b.missingUsage || b.partialPricedCalls) ? (b.tokens>0 ? fmt(b.tokens)+'+' : '—') : fmt(b.tokens)
}
function budgetUsd(b){
  if (b.usd != null) return usd(b.usd)
  return b.hasKnownUsd && b.knownUsd != null ? usd(b.knownUsd) + '+' : '—'
}
function headroom(b, key, limit) {
  if (limit == null) return t('No limit','未设限额')
  if (!b) return t('Usage unavailable','暂无用量')
  const tokens = key === 'tokens'
  const amount = tokens ? b.tokens : b.usd ?? (b.hasKnownUsd ? b.knownUsd : null)
  const legacyOnly = !tokens && b.legacyPricedCalls > 0 && !b.unpricedCalls && !(b.historyIncomplete ?? false)
  const incomplete = (b.historyIncomplete ?? b.incomplete) ||
    (tokens ? b.missingUsage || b.partialPricedCalls : b.usd == null || b.unpricedCalls || b.legacyPricedCalls > 0)
  if (amount == null || (incomplete && amount <= limit)) {
    return legacyOnly
      ? t('Legacy estimate · remaining unverified','含旧版估算，余量待核实')
      : t('Incomplete · remaining unknown','数据不全，余量未知')
  }
  const diff = Math.abs(amount-limit)
  const label = amount > limit
    ? incomplete ? t('Over by at least ','至少超出 ') : t('Over by ','超出 ')
    : t('Remaining ','剩余 ')
  return label + (tokens ? fmt(diff) : usd(diff))
}
function budgets(data) {
  const summary = (usage, limit, format, b, key) => limit == null ? usage :
    add(el('div',null,'budget-amount'),el('span',usage+' / '+format(limit)),el('small',headroom(b,key,limit)))
  const curCol = () => currencyPref === 'cny' ? 'CNY (¥)' : 'USD ($)'
  return panel(t('Budgets by scope', '各范围预算'), table(
    [t('Scope', '范围'), 'Token', curCol(), t('Status', '状态')],
    data.budget.map(b => [term(b.scope), summary(budgetTokens(b), b.limit?.tokens, fmt,b,'tokens'),
      summary(budgetUsd(b), b.limit?.usd, usd,b,'usd'), budgetStatus(b)]),
  ))
}

let chartMode = 'tokens'
let sortBy = 'at'
let pageIndex = 0
const compact = n => smallNumbers.format(n)
const icons = {
  home: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
  pulse: 'M2 12h5l3-9 4 18 3-9h5',
  trend: 'M3 18l7-7 4 4 7-10M15 5h6v6',
  cache: 'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0M4 6v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0',
  bolt: 'M13 2 4 14h7l-1 8 10-13h-8z',
  sliders: 'M3 7h3m5 0h10M3 17h10m5 0h3M6 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M13 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0',
  right: 'M9 5l7 7-7 7',
  chat: 'M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9l-5 4v-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM8 9h8M8 13h4',
  date: 'M4 5h16v16H4zM4 10h16M8 3v4m8-4v4',
}
function svg(tag, attrs) {
  if (tag==='svg') attrs['data-glass-skip']=''
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value))
  return node
}
function icon(name) {
  return add(svg('svg', { viewBox:'0 0 24 24', width:16, height:16, fill:'none', stroke:'currentColor',
    'stroke-width':1.7, 'stroke-linecap':'round', 'stroke-linejoin':'round', 'aria-hidden':true }), svg('path', {d:icons[name]}))
}
function action(text, key, fn, cls = 'text-button') {
  const button = el('button', text, cls)
  button.type = 'button'
  button.dataset.key = key
  button.addEventListener('click', fn)
  return button
}
// Keep native pressed-state semantics and keyboard focus on the sort buttons.
function switcher(entries, active, select, label) {
  const wrap = el('div', null, 'segments small sort-control')
  wrap.setAttribute('role','group')
  wrap.setAttribute('aria-label',label)
  for(const [id,name] of entries){
    const button=action(name,id,()=>select(id),'')
    button.setAttribute('aria-pressed',id===active)
    wrap.append(button)
  }
  return wrap
}
function stamp(a, at, kind) {
  const opt = kind === 'hour' ? { hour:'2-digit', minute:'2-digit', hourCycle:'h23' }
    : kind === 'full' ? { year:'numeric', month:'short', day:'numeric' } : { month:'numeric', day:'numeric' }
  const key=[zh,kind,a.timeZone].join('|')
  if(!stamps.has(key))stamps.set(key,new Intl.DateTimeFormat(zh?'zh-CN':'en-US',{...opt,timeZone:a.timeZone}))
  return stamps.get(key).format(at)
}
function bucketName(a, b) {
  return stamp(a, b.at, a.period === 'day' ? 'hour' : 'date')
}
function tokenLabel(row) {
  return row.reportedCalls ? fmt(row.total) + ((row.missingUsage || row.partialPricedCalls) ? '+' : '') : '—'
}
function priceLabel(row) {
  return row.estimatedUsd != null ? usd(row.estimatedUsd)
    : (row.unpricedCalls < row.callCount || row.partialPricedCalls > 0) ? usd(row.knownUsd) + '+' : '—'
}
function priceHint(row) {
  if (!row.callCount) return t('No calls yet', '暂无调用')
  if (!row.reportedCalls) return t('Usage not reported','缺少用量上报')
  const legacyNote = row.legacyPricedCalls > 0
    ? t(' · incl. ',' · 含 ') + fmt(row.legacyPricedCalls) + t(' legacy est.',' 次旧版估算')
    : ''
  if (row.partialPricedCalls > 0) return t('Partial subtotal (missing cache fields) · ','仅已知小计（缺少缓存字段）· ')
    + fmt(row.callCount - row.unpricedCalls) + ' / ' + fmt(row.callCount) + t(' complete',' 次完整') + legacyNote
  if (row.unpricedCalls===row.callCount) return t('Missing model rates','缺少模型费率')
  if (row.unpricedCalls) return fmt(row.callCount-row.unpricedCalls)+' / '+fmt(row.callCount)+t(' calls priced',' 次调用可计价') + legacyNote
  if (row.legacyPricedCalls > 0) return t('Includes ','含 ') + fmt(row.legacyPricedCalls) + t(' legacy estimate(s) · cache fields unverified',' 次旧版估算（未核实缺失缓存字段）')
  return t('Local estimate, not an invoice', '本地估算，非账单')
}
function callCostLabel(call) {
  if (call.usd != null && call.costStatus == null) return usd(call.usd) + t(' · legacy estimate',' · 旧版估算')
  if (call.usd != null) return usd(call.usd)
  if (call.costStatus === 'partial' && call.knownUsd != null) return usd(call.knownUsd) + '+'
  return '—'
}
const themePrefKey = 'dsh-fuel-theme'
const savedThemePref = localStorage.getItem(themePrefKey)
let themePref = ['auto', 'light', 'dark'].includes(savedThemePref) ? savedThemePref : 'auto'
let syncThemeFn = null
function setThemePref(next) {
  themePref = ['auto', 'light', 'dark'].includes(next) ? next : 'auto'
  localStorage.setItem(themePrefKey, themePref)
  syncThemeFn?.()
}
function adoptTheme() {
  const root = document.documentElement
  const media = matchMedia('(prefers-color-scheme: dark)')
  let host
  try { if (window.parent !== window) host = window.parent.document.body } catch {}
  function sync() {
    const styles = host && getComputedStyle(host)
    const native = styles?.getPropertyValue('--dsw-alias-bg-base')
    const tokens = { paper:'bg-base',ink:'label-primary',muted:'label-secondary',edge:'border-l3',line:'border-l4' }
    if (themePref === 'light' || themePref === 'dark') {
      root.dataset.theme = themePref
      for (const name of Object.keys(tokens)) root.style.removeProperty('--' + name)
    } else {
      root.dataset.theme = (native ? host.hasAttribute('data-ds-dark-theme') : media.matches) ? 'dark' : 'light'
      if (native) {
        for (const [name,key] of Object.entries(tokens)) {
          const c = styles.getPropertyValue('--dsw-alias-'+key).trim()
          if (CSS.supports('color',c)) root.style.setProperty('--'+name,c)
        }
      }
    }
    if (native) {
      root.style.setProperty('--font',styles.getPropertyValue('--dsw-font-family'))
      root.style.setProperty('--code',styles.getPropertyValue('--ds-font-family-code'))
    }
    if ($('#content .chart canvas')) render()
  }
  syncThemeFn = sync
  sync()
  media.addEventListener('change',sync)
  if (host) {
    const watcher = new MutationObserver(sync)
    watcher.observe(host,{attributes:true,attributeFilter:['data-ds-dark-theme','style','class']})
    window.addEventListener('pagehide',()=>watcher.disconnect(),{once:true})
  }
}
let modelFilter = ''
let bucketFilter = ''
let issuesOnly = false
let selectedId = ''
let selectedKind = 'all'
let whatIf = null
function filterPeriod(bucket = '') {
  bucketFilter = String(bucket)
  issuesOnly = false
  pageIndex = 0
  void refresh()
}
function syncFilter(a) {
  const select = $('#route')
  if (document.activeElement === select) return
  const routes = [...new Set([...a.routes,modelFilter].filter(Boolean))]
  const changed=options(select,[['',t('All models','全部模型')],...routes.map(route=>[route,route])],modelFilter)
  if(!changed && select.title===modelFilter)return
  select.setAttribute('aria-label',t('Filter by model','按模型筛选'))
  select.title = modelFilter
  mountGlassSelect($('#model-list'),select,select.getAttribute('aria-label'))
}
function periodMetric(key,label,value,detail) {
  const button = action('',key,()=>{chartMode=key;render()},'metric')
  button.setAttribute('aria-pressed',chartMode===key)
  add(button,el('span',label),el('strong',value),el('small',detail))
  return button
}

function trend(a) {
  const cost = chartMode === 'cost'
  const buckets = a.buckets
  const hit = chartMode === 'hit'
  const tokens = chartMode === 'tokens'
  const values = buckets.map(b => hit ? b.hit : !b.calls ? 0 : cost ? b.estimatedUsd : tokens ? (b.reportCount ? b.total : null) : b.calls)
  const amount = value => cost ? usd(value) : hit ? pct(value) : fmt(value)
  const section = el('div', null, 'trend')
  const title = {cost:t('Estimated cost','估算费用趋势'),tokens:t('Token usage','Token 消耗趋势'),hit:t('Cache hit rate','缓存命中率趋势'),calls:t('Model calls','模型调用趋势')}[chartMode]
  const pointAmount = i => amount(values[i]) + (tokens && buckets[i].reportCount && (buckets[i].reportCount < buckets[i].calls || buckets[i].partialPricedCalls > 0) ? '+' : '')
  const peakIndex = values.findIndex((v,i)=>buckets[i].calls && v!=null && v===Math.max(...values.filter(n=>n!=null)))
  const peakButton = peakIndex < 0 || !buckets[peakIndex]?.calls ? '' : action(
    t('Peak ','峰值 ')+bucketName(a,buckets[peakIndex])+' · '+pointAmount(peakIndex),'peak',()=>filterPeriod(buckets[peakIndex].at))
  section.append(add(el('div', null, 'section-head'), el('h2', title),peakButton))
  if (!a.totals.callCount || !buckets.some((b,i)=>b.calls && values[i]!=null)) {
    if (hit && a.totals.callCount) return add(section,empty(t('No cache read counts were reported.','当前范围没有上报缓存读取量。')))
    section.append(empty(!a.totals.callCount ? t('Run a task or try a different model or period.', '运行一次任务，或切换模型和时间范围。')
      : cost ? t('No fully priced intervals. Check rates and reported usage.', '暂无费用完整的时段，请检查费率与用量上报。')
        : t('No final usage was reported. Check the call details for missing usage.', '未收到最终用量，请到会话明细核对各次调用。')))
    if(!a.totals.callCount && (modelFilter || period!=='all')){
      section.append(action(modelFilter?t('Show all models','查看全部模型'):t('See retained history','查看保留期内的全部记录'),'reset-scope',()=>{
        if(modelFilter){
          $('#route').value=''
          $('#route').dispatchEvent(new Event('change',{bubbles:true}))
        }else $('#periods [data-period=all]')?.click()
      }))
    }else if(cost && a.totals.unpricedCalls>a.totals.missingUsage) section.append(linkButton(t('Set rates', '配置费率'), TAB_SETTINGS))
    return section
  }
  const graph = el('div', null, 'plot')
  const peak = Math.max(...values.filter(v => v != null)) || 1
  const scale = 10 ** Math.floor(Math.log10(peak / 4))
  const step = hit ? .25 : scale * [1,1.25,1.5,2,2.5,3,4,5,6,7.5,8,10].find(n => n * scale >= peak / 4)
  const axis = el('div', null, 'axis')
  for (let i = 4; i >= 0; i--) {
    const value = i * step
    const scaledCost = currencyPref === 'cny' ? value * fxRatePref : value
    const curSym = currencyPref === 'cny' ? '¥' : '$'
    axis.append(el('span', cost ? curSym + Number(scaledCost.toPrecision(4)) : hit ? pct(value) : compact(value)))
  }
  const surface = el('div', null, 'surface')
  const line = svg('svg', { viewBox:'0 0 1000 200', preserveAspectRatio:'none', 'aria-hidden':true })
  const gradient = add(svg('linearGradient', {id:'wash',x1:0,x2:0,y1:0,y2:1}),
    svg('stop',{offset:'0%', 'stop-color':'currentColor','stop-opacity':0.12}),
    svg('stop',{offset:'100%', 'stop-color':'currentColor','stop-opacity':0.015}))
  line.append(add(svg('defs', {}), gradient))
  const x = i => buckets.length === 1 ? 500 : 1000 * i / (buckets.length - 1)
  const y = v => 200 - v / (step * 4) * 200
  let points = []
  values.forEach((v,i) => {
    if (v == null) return
    points.push([x(i), y(v)])
    if (values[i+1] != null) return
    const path = 'M' + points.map(p => p.join(' ')).join(' L')
    line.append(svg('path',{d:path+' L'+x(i)+' 200 L'+points[0][0]+' 200 Z',fill:'url(#wash)'}),
      svg('path',{d:path,stroke:'currentColor','stroke-width':1.85,'stroke-linejoin':'round',fill:'none','vector-effect':'non-scaling-stroke'}))
    if (points.length === 1 || i === values.length-1) {
      const dot = el('i',null,'point')
      dot.style.left = x(i)/10 + '%'
      dot.style.top = y(v)/2 + '%'
      surface.append(dot)
    }
    points = []
  })
  const ticks = el('div', null, 'ticks')
  const stride = Math.max(1, Math.ceil((values.length - 1)/(innerWidth < 550 ? 3 : 5)))
  buckets.forEach((b,i) => {
    if (i !== values.length-1 && (i % stride || i && values.length-1-i < stride * 0.6)) return
    const mark = el('span', bucketName(a,b))
    mark.style.left = x(i)/10 + '%'
    ticks.append(mark)
  })
  const cursor = el('div', null, 'cursor')
  cursor.hidden = true
  const tip = el('div', null, 'tip')
  const pin = el('i',null,'point')
  add(cursor, tip, pin)
  surface.tabIndex = 0
  surface.dataset.key = 'chart'
  surface.setAttribute('role','slider')
  surface.setAttribute('aria-label',title)
  surface.setAttribute('aria-valuemin','1')
  surface.setAttribute('aria-valuemax',String(values.length))
  const chosen = buckets.findIndex(b=>b.at===a.bucket)
  if (chosen >= 0) {
    const marker = el('div', null, 'pinned')
    marker.style.left=x(chosen)/10+'%'
    surface.append(marker)
  }
  let active = chosen >= 0 ? chosen : values.length-1
  function inspect(i) {
    if(i===active&&!cursor.hidden)return
    active = Math.max(0,Math.min(i,values.length-1))
    const b = buckets[active]
    const value = pointAmount(active)
    const label = bucketName(a,b) + ' · ' + fmt(b.calls) + t(' calls',' 次调用')
    tip.replaceChildren(el('small',label),el('strong',value + (tokens ? ' Token' : '')))
    surface.setAttribute('aria-valuenow', String(active+1))
    surface.setAttribute('aria-valuetext', label + ' ' + value)
    cursor.style.left = x(active)/10+'%'
    tip.classList.toggle('before',x(active) > 500)
    pin.hidden = values[active] == null
    pin.style.top = y(values[active])/2+'%'
    cursor.hidden = false
  }
  inspect(active)
  cursor.hidden = true
  function choose(index) {
    const at=buckets[Math.min(buckets.length-1,Math.max(0,index))].at
    filterPeriod(a.bucket === at ? '' : at)
  }
  surface.addEventListener('click',e=>choose(Math.round((e.clientX-surface.getBoundingClientRect().left)/surface.clientWidth*(values.length-1))))
  let pointerFrame=0, pointerX=0
  surface.addEventListener('pointermove',e=>{
    pointerX=e.clientX
    if(!pointerFrame)pointerFrame=requestAnimationFrame(()=>{
      pointerFrame=0
      if(!surface.isConnected)return
      const box=surface.getBoundingClientRect()
      if(box.width)inspect(Math.round((pointerX-box.left)/box.width*(values.length-1)))
    })
  })
  surface.addEventListener('pointerleave', () => { cancelAnimationFrame(pointerFrame);pointerFrame=0;cursor.hidden = true })
  surface.addEventListener('focus', () => inspect(active))
  surface.addEventListener('blur', () => { cursor.hidden = true })
  surface.addEventListener('keydown', e => {
    if (e.key==='Enter' || e.key===' ') {e.preventDefault();choose(active);return}
    const index = {ArrowLeft:active-1,ArrowDown:active-1,ArrowRight:active+1,ArrowUp:active+1,End:values.length-1,Home:0}[e.key]
    if (index != null) { e.preventDefault(); inspect(index) }
  })
  section.append(add(graph, axis, add(surface, line, ticks, cursor)))
  const caption = a.bucketMs === 3600000 ? t('Hourly','按小时') : a.bucketMs === 86400000 ? t('Daily','按天') : t('Weekly','按周')
  section.append(add(el('div', null, 'chart-foot'), el('span', caption + ' · ' + a.timeZone),
    el('span', values.includes(null) ? t('Gaps indicate missing data','断点表示数据缺失') : t('Select a point to filter sessions','点击图表筛选会话'))))
  return section
}
function composition(a) {
  const b = a.totals
  const items = [[t('Uncached input','未缓存输入'), b.uncached], [t('Cache read','缓存读取'), b.cacheReportedCalls ? b.read : null],
    [t('Cache write','缓存写入'), b.writeReportedCalls ? b.write : null], [t('Output','输出'), b.output]]
  const section = add(el('div',null,'composition'), el('h2',t('Token breakdown','Token 构成')))
  if (!b.reportedCalls) return add(section, empty(t('Waiting for usage data.', '等待用量上报。')))
  const strip = el('div',null,'mix')
  const rows = el('div',null,'legend-rows')
  items.forEach(([name,n],i) => {
    const share = b.total ? (n ?? 0)/b.total*100 : 0
    if (share) {
      const range=el('i',null,'part-'+i)
      range.style.width=share+'%'
      strip.append(range)
    }
    rows.append(add(el('div'), el('i',null,'swatch part-'+i), el('span',name), el('b',fmt(n)),
      el('small',n == null || !b.total ? '—' : pct(share/100))))
  })
  return add(section,strip,rows)
}
function openSession(row) {
  selectedId=''
  chosenSession = row.session
  chosenTurn = String(row.turn)
  goTo(1)
  void refresh()
}
function sessionList(a) {
  const flagged = a.sessions.filter(row => row.growthTurn!=null || row.dropTurn!=null)
  const source = issuesOnly ? flagged : a.sessions
  const title = t('Sessions','会话明细')
  const header = add(el('div',null,'section-head'),add(el('div',null,'heading'), el('h2',title),el('span',fmt(source.length),'count')),
    switcher([['at',t('Recent','最近活跃')],['total',t('Most tokens','用量最高')],['estimatedUsd',t('Highest cost','费用最高')]],
      sortBy, key => { sortBy = key; pageIndex = 0; render() },title))
  const panel = add(el('section',null,'panel sessions'), header)
  const tools = el('div',null,'session-filters')
  const bucket = a.buckets.find(item=>item.at===a.bucket)
  if (bucket) tools.append(action(bucketName(a,bucket)+' – '+bucketName(a,{at:bucket.until-1})+'  ×','clear',()=>filterPeriod(),'chip active'))
  if (flagged.length || issuesOnly) tools.append(action(t('Cache or context alerts','缓存或上下文异常')+' '+flagged.length+(issuesOnly?'  ×':''),'issues',
    ()=>{issuesOnly=!issuesOnly;pageIndex=0;render()},'chip'+(issuesOnly?' active':'')))
  if (tools.children.length) {
    if(!bucket) header.firstElementChild.append(tools)
    else panel.append(tools)
  }
  if (!source.length) return add(panel,empty(t('No sessions in this period.', '此周期没有会话。')))
  const sorted = [...source].sort((x,y) => (y[sortBy] ?? -1) - (x[sortBy] ?? -1))
  const pageSize = 8
  const pages = Math.ceil(sorted.length/pageSize)
  pageIndex = Math.min(pageIndex,pages-1)
  const rows = sorted.slice(pageIndex*pageSize, (pageIndex+1)*pageSize)
  const listing = table([t('Session','会话'), t('Recent model','最近模型'),t('Calls','调用'),'Token', t('Cache hit','缓存命中率'),t('Est. cost','估算费用'), t('Active','活跃时间'),''],
    rows.map(row => {
      const name = row.session === 'unattributed' ? t('Unattributed','未归属') : row.session.slice(0,10)
      const button = action('',row.session,() => openSession(row),'session-link')
      button.append(icon('chat'),el('span',name))
      button.title = t('Open latest turn in period','打开周期内最近回合')
      const cost = el('span',priceLabel(row))
      cost.title = priceHint(row)
      const when = stamp(a,row.at,a.period === 'day' ? 'hour' : 'date')
      const signal = row.dropTurn != null ? t('Cache hit drop','命中率下降') : row.growthTurn != null ? t('Context growth','上下文增长') : ''
      const model = el('span',row.model,'model')
      model.title = row.model
      const modelCell = add(el('div',null,'model-cell'),model)
      if (signal) {
        const turn = row.dropTurn ?? row.growthTurn
        const flag = action(signal, 'signal-'+row.session, () => openSession({...row,turn}), 'signal')
        flag.title = t('Inspect turn ','查看回合 ') + '#' + turn
        modelCell.append(flag)
      }
      const usage = el('div',tokenLabel(row),'relative-usage')
      const share = a.totals.total ? row.total / a.totals.total : 0
      usage.style.setProperty('--share',pct(share))
      usage.title = pct(share)+t(' of period tokens',' 占周期用量')
      const sessionCell = add(el('div',null,'session-cell'),button)
      if (signal) {
        const mirror = modelCell.querySelector('button')
        const mobile = action(signal,'mobile-'+row.session,()=>mirror.click(),'signal mobile')
        sessionCell.append(mobile)
      }
      return [sessionCell, modelCell, fmt(row.callCount),usage,pct(row.cacheHitRate),cost,when,icon('right')]
    }))
  listing.querySelectorAll('tbody tr').forEach((tr,i) => tr.addEventListener('click', event => {
    if (!event.target.closest('button') && !window.getSelection()?.toString()) openSession(rows[i])
  }))
  panel.append(listing)
  if (pages > 1) {
    const prev = action(t('Previous','上一页'),'prev',() => { pageIndex--; render() })
    const next = action(t('Next','下一页'),'next',() => { pageIndex++; render() })
    prev.disabled = pageIndex === 0
    next.disabled = pageIndex === pages-1
    panel.append(add(el('div',null,'pager'),prev,el('span',(pageIndex+1)+' / '+pages),next))
  }
  return panel
}
let checkResult
async function runCheck() {
  checkResult = 'busy'
  render()
  try {
    const response = await fetch('dsh-fuel/api?check=replay', { headers:{'X-DSH-Fuel':'1'},signal:AbortSignal.timeout(5000) })
    if(!response.ok) throw new Error()
    const r = await response.json()
    checkResult = r.verified && r.unchanged && r.changeProtected && r.after < r.before && r.checks?.focus && r.checks?.reuse && r.checks?.edited ? r : 'failed'
  } catch { checkResult = 'failed' }
  if(tab === TAB_OVERVIEW || tab === TAB_SESSIONS) render()
}
function replayBars(result) {
  const comparison = el('div',null,'compare')
  for(const [title,n] of [[t('Original','原始消息'),result.before],[t('Local copy','压缩副本'),result.after]]){
    const bar=el('i')
    bar.style.width=(100*n/result.before)+'%'
    comparison.append(add(el('div'),el('span',title),add(el('div'),bar),el('b',fmt(n)+' B')))
  }
  return comparison
}
function checkPanel() {
  const r=checkResult
  const test=action(r==='busy'?t('Running…','校验中…'):r?t('Run again','重新校验'):t('Run local check','运行本机自检'),'check',runCheck)
  test.disabled=r==='busy'
  const block=add(el('section',null,'lab'),add(el('div',null,'section-head'),el('h2',t('Read optimization check','读取优化自检')),test),
    el('p',t('Checks targeted reads, duplicate reuse, rereading and edits on local samples. No API calls.','用内存样本验证精读、重复复用、重新读取和单字符修改保护，不调用模型。')))
  if(r==='failed') block.append(el('p',t('Check failed. Check the local connection and retry.','未通过校验，请检查本机连接后重试。'),'offline'))
  else if(r && r!=='busy') block.append(readTable([r.checks.focus,r.checks.reuse]),
    el('p',t('Passed · Target found · Full reread · Edits retained','自检通过 · 命中目标行 · 重新读取可取回原文 · 未丢弃修改'),'save-status'),
    el('small',t('Test bytes only. Not usage, billed tokens or savings.','仅为样本字节数，不计入用量，也不代表计费 Token 或费用节省。')))
  return block
}
function firstRun(data) {
  const [heading,body]=[
    [t('Waiting for the first model call','等待首次模型调用'),t('Run a task from New session in this Harness profile. Usage and forecasts appear after the first call. Model calls may incur charges; the local check below is free.', '从当前 Harness 的「新会话」发起任务。首次调用结束后，这里会显示用量与预测。模型调用可能收费，也可以先运行下方的免费本机自检。')],
    [t('No calls recorded','还没有会话记录'),t('After a task finishes, select a call to inspect its timeline, flame graph, diagnostics and optimization actions.','在 Harness 新建会话并运行任务，随后可以逐次检查调用时间线、火焰图、诊断建议与优化记录。')],
    [t('Waiting for cache usage','等待缓存数据'),t('Run consecutive calls in a conversation to compare prefix changes and reported cache reads.','在同一个会话中连续调用模型后，可以对照前缀变化和供应商上报的缓存读取量。')],
  ][tab] ?? [t('Waiting for the first model call','等待首次模型调用'), '']
  const notice = add(el('section',null,'first-run'),el('h2',heading),el('p',body),
    add(el('div',null,'inline'),el('small',(desktopHost ? t('Harness Desktop','Harness 桌面版') : 'Harness Web')+'  /  '+term(data.settings.mode)+t(' mode','模式')),linkButton(t('Set rates and limits','设置费率与预算'),TAB_SETTINGS)))
  return tab===TAB_OVERVIEW || tab===TAB_SESSIONS ? [notice,checkPanel()] : [notice]
}
function attribution(active) {
  if(!active.replay && !active.charges) return []
  const r=active.replay
  const units=active.usage
  const parts=[['uncached',t('Uncached input','未缓存输入')],['read',t('Cache read','缓存读取')],['write',t('Cache write','缓存写入')],['output',t('Output','输出')]]
  const panel=add(el('div',null,'attribution'))
  if(r){
    const sizes=r.sizes
    const groups=[['system',t('System & developer','系统与开发者消息')],['definitions',t('Tool definitions','工具定义')],['user',sizes.skills==null?t('User + context','用户及注入上下文'):t('User input','用户输入')],['skills',t('Skill catalog','技能目录')],['injected',t('Runtime context','运行环境等注入内容')],['assistant',t('Assistant history','模型历史回复')],['results',t('Tool results','工具结果')],['other',t('Other','其他')]]
      .filter(([k])=>sizes[k]>0).sort(([a],[b])=>sizes[b]-sizes[a])
    const total=groups.reduce((v,[k])=>v+sizes[k],0)
    const sources=add(el('div'),el('h2',t('Input by source','输入来源')),el('p',t('Serialized content bytes before provider encoding.','按内容序列化字节统计，未换算为 Token。')))
    for(const [k,label] of groups) {
      const line=el('i')
      line.style.width=100*sizes[k]/total+'%'
      sources.append(add(el('div',null,'source-line'),el('span',label),add(el('div'),line),el('b',fmt(sizes[k])+' B')))
    }
    panel.append(sources)
  }
  const fieldToken = key => {
    const st = active.fieldStates?.[key]
    if (units?.[key] != null) return fmt(units[key])
    if (st === 'not_applicable') return t('N/A', '不适用')
    if (st === 'unreported') return t('Unreported', '未上报')
    return '—'
  }
  const fieldCost = key => {
    const st = active.fieldStates?.[key]
    if (units?.[key] != null) return usd(active.charges?.[key])
    if (st === 'not_applicable') return t('N/A', '不适用')
    return '—'
  }
  const costFootnote = active.usd != null && active.costStatus == null
    ? t('Legacy estimate, unchanged. Cache coverage was not verified. Rate version: ','保留旧版估算，缓存数据完整性未经核实。费率版本：') + (active.priceVersion ?? '—')
    : active.costStatus === 'partial'
    ? t('Partial subtotal only (missing cache fields) · Rate metadata: ', '仅已知小计（缺少缓存计费字段，非完整费用）· 费率版本：') + (active.priceVersion ?? '—')
    : active.charges
      ? t('Estimated at request rates · ', '按请求开始时的费率估算 · ') + (active.priceVersion ?? '—')
      : t('No rate for this call', '本次调用没有可用费率')
  panel.append(add(el('div'),el('h2',t('Cost by type','分项费用')),table([t('Type','计费项'),'Token','USD'],
    parts.map(([key,label])=>[label,fieldToken(key),fieldCost(key)])),el('small',costFootnote)))
  return [island('sources',t('Input and cost for call #','输入来源与费用明细 · 调用 #')+callNumber(state,active),panel)]
}
function receiptEvidence(receipt) {
  const base = receipt.evidence === 'usage' ? t('Linked request reported usage','对应请求已上报用量') :
    receipt.evidence === 'request' ? t('Linked request observed','已核对对应请求') :
    t('Tool output recorded','已记录工具结果')
  const suffix = []
  if (receipt.requestCostStatus === 'partial') suffix.push(t('partial cost','费用不完整'))
  if (receipt.cacheEvidenceStatus === 'insufficient') suffix.push(t('cache evidence insufficient','缓存证据不足'))
  const label = suffix.length ? base + ' (' + suffix.join(' / ') + ')' : base
  return Number.isSafeInteger(receipt.rereadCount) && receipt.rereadCount>=0
    ? label+' · '+t('Rereads: ','补读 ')+fmt(receipt.rereadCount)+t('',' 次') : label
}

function readTable(entries) {
  return table([t('Action','处理方式'),t('Lines','保留范围'),t('Original','原始体积'),t('Delivered','处理后'),t('Removed','减少量'),t('Evidence','凭据')],
    entries.map(r=>[r.kind==='focus'?t('Focused read','按标识符精读'):t('Reuse','复用上次读取'),
      r.kind==='focus'?r.ranges.map(([a,b])=>a+'–'+b).join(', '):t('Previous full text','引用上一份全文'),
      fmt(r.before)+' B',fmt(r.after)+' B',fmt(r.before-r.after)+' B',receiptEvidence(r)]))
}
function ledger(data){
  const entries=data.receipts??[]
  const total=entries.reduce((sum,e)=>sum+e.before-e.after,0)
  const head=add(el('div',null,'section-head'),el('h2',t('Turn optimization log','本回合优化记录')),
    el('small',data.turnMode?term(data.turnMode):t('No mode recorded','未记录运行模式')))
  const body=add(el('section',null,'lab'),head)
  if(entries.length) {
    body.append(readTable(entries),el('p',t('Tool result size fell by ','工具结果合计减少 ')+fmt(total)+t(' B. Token and cost deltas need paired measurements.',' B。Token 与费用差额需要另做同任务对照。')))
  } else body.append(el('p',t('No tool result was shortened in this turn.','本回合没有缩短工具结果。')))
  for(const r of entries){
    if(!r.requestId)continue
    const c=data.calls.find(call=>call.id===r.requestId)
    if(!c)continue
    const summary=[t('Linked request','对应请求')+' #'+callNumber(data,c),
      t('Output','输出')+' '+fmt(c.usage?.output),t('Est. cost','估算费用')+' '+usd(c.usd),
      t('Hit rate change','命中率变化')+' '+(r.cacheDelta==null?'—':fmt(r.cacheDelta*100)+' pp')].join(' · ')
    body.append(action(summary,'proof-'+c.id,()=>focusCall(c.id,1),'text-button'))
  }
  if(data.heldReads?.length){
    const reasons=[...new Set(data.heldReads.map(item=>term(item.reason)))]
    body.append(el('p',t('Kept full text','保留全文')+' × '+data.heldReads.length+' · '+reasons.join(' / ')))
  }
  body.append(el('small',t('Cache pricing differences and simulated savings are excluded.','缓存读写价差和模拟压缩量不计入本回合优化记录。')))
  return body
}
function replayReport(data) {
  const candidates = data.calls.filter(c=>c.replay?.verified)
  if(!candidates.length) return checkPanel()
  const active=candidates.find(c=>c.id===selectedId) ?? candidates.at(-1)
  const r=active.replay
  const select=el('select')
  select.setAttribute('aria-label',t('Repeated reads by call','包含重复读取的调用'))
  options(select,candidates.map(c=>[c.id,'#'+callNumber(data,c)+' · '+time(c.start)]),active.id)
  select.onchange=()=>{selectedId=select.value;render()}
  return add(el('section',null,'lab'),add(el('div',null,'section-head'),el('h2',t('Repeated file reads','重复读取验证')),select),
    replayBars(r),el('p',fmt(r.duplicates)+t(' exact repeats · Verified recovery. Actual requests are unchanged.',' 份重复结果可逐字还原。仅试算消息内容大小，实际请求保持原样。')),
    action(t('Inspect call','查看对应调用'),'inspect-repeat',()=>focusCall(active.id,1)))
}

// Snapshot follows the session selector, not the overview's time/model filters.
// Never label this turn's receipts as a period sum or as metered savings.
function turnEvidence(data) {
  const entries = data.receipts ?? []
  const valid = entries.every(e=>Number.isSafeInteger(e.before) && Number.isSafeInteger(e.after) &&
    e.before >= e.after && e.after >= 0)
  const delta = valid ? entries.reduce((sum,e)=>sum+e.before-e.after,0) : null
  const changes = !entries.length ? t('No recorded edits','未记录改动') :
    delta == null ? t('Incomplete byte counts','字节数据不完整') :
    t('Tool output reduced by ','工具结果减少 ') + fmt(delta) + ' B'
  const turn = data.turn === 0 ? t('Auxiliary','辅助调用') : data.turn == null ? '—' : '#' + data.turn
  const scopeName = chosenSession || chosenTurn ? t('Selected turn','所选回合') : t('Latest turn','最近回合')
  const status = el('span', data.running ? t('Running','运行中') :
    term(data.outcome) ?? t('Status unknown','状态未知'), 'run-state')
  if (data.running) {
    if (connection === 'offline') status.textContent = t('Disconnected · last snapshot','已断开 · 上次快照')
    else status.dataset.live = 'true'
  }
  const details = island('turn-evidence',scopeName)
  const summary = details.querySelector('summary')
  const title = summary.querySelector('.island-title')
  title.prepend(icon('pulse'))
  const pointer = el('span', (data.session?.slice(0,10) ?? '—')+' / '+turn,'turn-ref')
  const top = add(el('span',null,'turn-ref-group'), title, pointer, status)
  const fact = el('span',changes,'recorded-change')
  summary.prepend(top)
  summary.insertBefore(fact,summary.lastElementChild)
  const body = details.querySelector('.island-content')
  const stats = el('dl',null,'evidence-list')
  const addStat = (label,value) => stats.append(add(el('div'),el('dt',label),el('dd',value)))
  addStat(t('Mode at turn start','回合开始时的模式'),data.turnMode ? term(data.turnMode) : t('Not recorded','未记录'))
  const tools = data.tools ?? []
  // Parallel tools need call IDs; missing/ambiguous matches must not inherit a neighbour's name.
  const names = new Map()
  let largest
  for (const event of tools) {
    if (event.kind === 'tool' && event.callId) names.set(event.callId,names.has(event.callId) ? null : event.name)
    if (event.kind === 'result' && Number.isSafeInteger(event.bytes) && event.bytes >= 0 &&
        (!largest || event.bytes > largest.bytes)) largest = {name:names.get(event.callId),bytes:event.bytes}
  }
  addStat(tools.length >= 160 ? t('Largest result · last 160 events','最大返回 · 最近 160 条事件') :
    t('Largest tool result','最大工具返回'),largest ? (largest.name || t('Unmatched tool','未匹配工具'))+' · '+fmt(largest.bytes)+' B' : '—')
  const kinds = new Set(entries.map(e=>e.kind))
  const actions = []
  if (kinds.delete('focus')) actions.push(t('Focused read','精读'))
  if (kinds.delete('reuse')) actions.push(t('Reuse','复用'))
  if (kinds.size) actions.push(t('Other','其他'))
  addStat(t('Recorded actions','已记录的处理'),entries.length ? actions.join(' / ')+' × '+fmt(entries.length) : '—')
  if(entries.length===1) addStat(t('Evidence','凭据'),receiptEvidence(entries[0]))
  addStat(t('Net billing savings','计费净节省'),t('Not verified','未验证'))
  const foot = add(el('div',null,'evidence-foot'),el('small',t(
    'This turn only, independent of period and model filters. Byte reductions are not billed tokens.',
    '仅此回合，不随周期和模型筛选变化。字节减少量不等于计费 Token 节省量。')))
  if (data.session && data.turn != null) foot.append(action(t('Inspect this turn','诊断此回合'),'inspect-turn',()=>{
    chosenSession=data.session
    chosenTurn=String(data.turn)
    selectedKind='all'
    goTo(TAB_SESSIONS)
    void refresh()
    requestAnimationFrame(()=>$('#diagnostics-section')?.scrollIntoView({block:'start'}))
  }))
  body.append(stats,foot)
  return details
}

function overview(data) {
  const a = data.activity
  if (a?.period !== period || (a?.model ?? '')!==modelFilter) return [empty(connection==='offline'?t('No connection. Waiting for this filter…','本机已断开，等待重新加载筛选数据…'):t('Loading usage…','正在加载用量…'))]
  const b = a.totals
  const date = stamp(a,a.today,'full')
  const range = period === 'day' ? date : stamp(a,a.buckets[0].at,'date') + ' – ' + date
  syncFilter(a)
  if(!b.callCount && !data.sessions.length && !modelFilter) return firstRun(data)
  const stats = add(el('div', null, 'metrics'),
    periodMetric('tokens',b.missingUsage?t('Known tokens','已知 Token'):t('Total tokens','Token 总量'),tokenLabel(b),b.missingUsage ? fmt(b.reportedCalls)+' / '+fmt(b.callCount)+t(' reported',' 次已上报') : range),
    periodMetric('cost',t('Estimated cost','估算费用'),priceLabel(b),priceHint(b)),
    periodMetric('hit',t('Cache hit rate','缓存命中率'),pct(b.cacheHitRate),b.cacheReportedCalls ? fmt(b.read)+t(' tokens read',' 已命中') : t('No cache reports','暂无缓存报告')),
    periodMetric('calls',t('Model calls','模型调用'),fmt(b.callCount),fmt(a.buckets.reduce((n,v)=>n+v.reportCount,0))+t(' with usage',' 次已上报')))
  stats.querySelector('[data-key=tokens]').title=t('Usage visible to Harness. Missing calls are excluded.','汇总 Harness 可见的用量，缺失的调用不计入小计。')
  const rows = a.buckets.filter(v => v.calls).map(v => [bucketName(a,v),fmt(v.calls),v.reportCount ? fmt(v.total)+((v.reportCount<v.calls || v.partialPricedCalls > 0)?'+':'') : '—',
    fmt(v.reportCount ? v.output : null),
    v.estimatedUsd != null ? usd(v.estimatedUsd) + (v.legacyPricedCalls > 0 ? t(' · legacy',' · 旧版估算') : '')
      : (v.unpricedCalls < v.calls || v.partialPricedCalls > 0) ? usd(v.knownUsd) + '+' : '—'])
  const budget = data.budget.find(b => b.scope === period && b.limit)
  const summary = add(el('section',null,'panel summary'),stats,add(el('div',null,'visuals'),trend(a),composition(a)))
  if (a.truncated || b.missingUsage || b.unpricedCalls || b.legacyPricedCalls) summary.append(add(el('p',[
    a.truncated ? t('Period limited by retention.','保留期限未覆盖整个周期。') : '',
    b.unpricedCalls || b.missingUsage ? t('“+” marks a partial sum. “—” means data unavailable.','“+” 表示仅汇总已知部分，“—” 表示缺少数据。') : '',
    b.legacyPricedCalls ? t('Historical legacy estimates retain prior totals without verifying omitted cache counters.','历史旧版估算保留原有金额，未核实当时缺失的缓存字段。') : '',
  ].filter(Boolean).join(' '),'note'), b.unpricedCalls > b.missingUsage + (b.partialPricedCalls ?? 0) && chartMode !== 'cost' ? linkButton(t('Set rates','配置费率'),TAB_SETTINGS) : ''))
  const budgetRow = add(el('div',null,'budget-line'),icon('sliders'),el('b',budget ? term(period)+t(' budget','预算') : t('Budget','预算')))
  if (budget) {
    for (const [key,format] of [['tokens',fmt],['usd',usd]]) {
      const limit = budget.limit[key]
      if (limit == null) continue
      const used = budget[key]
      if (limit && used != null && !(key==='tokens' && (budget.missingUsage || budget.partialPricedCalls)) && !(key==='usd' && budget.incomplete)) {
        const meter = el('progress')
        meter.max = limit
        meter.value = used
        meter.setAttribute('aria-label',term(period)+' '+key)
        budgetRow.append(meter)
      }
      budgetRow.append(el('span',(key==='tokens'?budgetTokens(budget):budgetUsd(budget))+' / '+format(limit)+(key === 'tokens'?' Token':'')))
    }
    budgetRow.append(budgetStatus(budget))
  } else budgetRow.append(el('span',period === 'all' ? t('See limits by period','按周期查看限额') : t('No limit for this period','本周期未设限额')))
  if (modelFilter) budgetRow.append(el('small',t('All models','全部模型')))
  budgetRow.append(linkButton(t('Budget settings','预算设置'),TAB_SETTINGS))
  summary.append(budgetRow)
  if (!islandState.has('forecast-overview')) islandState.set('forecast-overview', true)
  const forecastPanel = island('forecast-overview', t('Forecast & budget simulation', '用量预测与预算试算'), () => {
    const wrap = el('div', null, 'forecast-embed')
    wrap.append(...forecastView(data, true))
    return wrap
  })
  return [summary, forecastPanel, ...(data.session ? [turnEvidence(data)] : []), sessionList(a),
    island('activity',t('Interval breakdown','分时明细'),table([t('Start','起始时间'),t('Calls','调用'),'Token',t('Output','输出'),t('Est. cost','估算费用')],rows)),
    island('routes',t('Models in period','周期模型用量'),table([t('Route','模型路由'),t('Calls','调用'),'Token',t('Cache hit','缓存命中'),t('Est. cost','估算费用')],
      a.models.map(m => [m.model,fmt(m.callCount),tokenLabel(m),pct(m.cacheHitRate),priceLabel(m)]))),
    island('budgets',t('All budgets','所有预算'),budgets(data))]
}

function turnDetail(data) {
  const a = data.aggregate
  const values = [a.uncached, a.cacheReportedCalls ? a.read : null,
    a.writeReportedCalls ? a.write : null, a.output]
  const labels = [t('Uncached input', '未缓存输入'), t('Cache read', '缓存读取'),
    t('Cache write', '缓存写入'), t('Output', '输出')]
  const breakdown = el('dl', null, 'breakdown')
  const bar = el('div', null, 'token-bar')
  bar.setAttribute('aria-hidden', 'true')
  labels.forEach((label, index) => {
    const value = a.reportedCalls ? values[index] : null
    if (value > 0 && a.total > 0) {
      const part = el('i', null, 'part-' + index)
      part.style.flexGrow = value
      bar.append(part)
    }
    const key = add(el('dt'), el('i', null, 'swatch part-' + index), el('span', label))
    breakdown.append(add(el('div'), key, el('dd', fmt(value))))
  })
  const turnStatus = data.running ? t('Running', '运行中') : term(data.outcome) ?? t('No activity', '暂无活动')
  const statusLabel = data.turn === 0 ? t('Auxiliary','辅助调用') : data.turn == null ? turnStatus : '#' + data.turn + '  ' + turnStatus
  const main = add(el('section', null, 'usage-main'),
    add(el('div', null, 'usage-heading'), el('h2', t('Turn breakdown', '回合构成')), el('span', statusLabel, 'status-label')),
    bar, breakdown)
  const context = a.reasoningReportedCalls ? t('Reasoning within output ', '输出中含推理 ') + fmt(a.reasoning) : ''
  if (context) main.append(el('p', context, 'usage-footnote'))
  const elapsed=metric(t('Elapsed time','回合耗时'),sec(data.started && (data.ended || data.running)?(data.ended??Date.now())-data.started:null))
  if(data.running && data.started)elapsed.querySelector('strong').dataset.elapsed=String(data.started)
  const strip = add(el('div', null, 'usage-strip'),
    metric(t('Cache hit', '缓存命中率'), pct(a.cacheHitRate)),
    metric(t('Failed attempts', '未完成尝试'),fmt(data.failedAttempts)),
    data.running ? metric(t('Remaining estimate', '预计剩余 Token'), fmt(data.prediction?.remaining)) : metric(t('Output share','输出占比'),a.total ? pct(a.output/a.total) : '—'),
    elapsed)
  const models = island('models', t('Session usage by model', '会话模型用量'), table(
    [t('Route', '路由'), t('Calls', '调用'), 'Token', t('Cache hit', '缓存命中'), t('Est. USD', '估算 USD')],
    data.models.map(model => {
      const separator = model.model.lastIndexOf('/')
      const title = separator === -1 ? model.model : model.model.slice(separator + 1)
      const provider = separator === -1 ? '' : model.model.slice(0, separator)
      return [add(el('div', null, 'stacked-cell'), el('strong', title), el('small', provider)),
        model.callCount, tokenLabel(model), pct(model.cacheHitRate), priceLabel(model)]
    }),
  ))
  const turnView = add(el('section', null, 'panel turn-detail'), main, strip)
  const session = data.sessionTotals
  const caption = add(el('div', null, 'session-summary'),linkButton(t('Overview','用量概览'),0), icon('right'),
    el('b', data.session?.slice(0,10) ?? '—'), el('span',t('Retained session total','保留期内会话合计')),
    el('strong',tokenLabel(session)+' Token'),el('strong',priceLabel(session)))
  return [caption,turnView,models]
}

function profiler(data) {
  const [caption,turnView,models] = turnDetail(data)
  const max = Math.max(0, ...data.calls.map(call => call.usage?.total ?? 0))
  const claims = panel(t('Call timeline', '调用时间线'), table(
    [t('Start', '开始'), t('Model', '模型'), t('Usage', '分布'), 'Token', t('Duration', '耗时'), t('Est. USD', '估算 USD')],
    data.calls.map(call => [
      action('#'+callNumber(data,call)+' · '+time(call.start),'time-'+call.id,()=>focusCall(call.id,1)), add(el('div', null, 'stacked-cell'), el('strong', call.model),
        el('small', call.purpose ?? term(call.reason))), stack(call.usage, max), fmt(call.usage?.total),
      add(el('div', null, 'stacked-cell'), el('span', sec(call.durationMs)),
        el('small', call.durationMs && call.usage ? fmt(call.usage.output * 1000 / call.durationMs) + ' tok/s' : '')),
      callCostLabel(call),
    ])),
    el('p', t('Uncached input, cache read, cache write, output', '色带依次表示未缓存输入、缓存读取、缓存写入和输出'), 'table-note'))
  const tools = island('tools', t('Tool timeline', '工具时间线'), ()=>data.tools.length ? table(
    [t('Time', '时间'), t('Event', '事件'), t('Tool / bytes', '工具 / 字节')],
    data.tools.map(tool => [time(tool.at), tool.kind === 'tool' ? t('Call', '调用') : t('Result', '结果'), tool.name ?? fmt(tool.bytes)]),
  ) : empty(t('This turn has no tool events.', '本回合没有工具调用。')))
  const diagHead = add(el('div', null, 'diag-divider'), el('h2', t('Optimization & diagnostics', '优化诊断与主动节省')),
    linkButton(t('Switch optimization mode', '调整优化模式'), TAB_SETTINGS))
  diagHead.id = 'diagnostics-section'
  return [caption,overviewOfTurn(data),trace(data),...(data.receipts?.length ? [ledger(data)] : []),
    ...(data.aggregate.callCount > data.calls.length ? [el('p',t('Call charts and timelines cover the latest 160 calls.', '调用图表和时间线展示最近 160 次调用。'),'note')] : []),
    turnView,claims,models,island('flame', t('Token flame graph', 'Token 火焰图'), ()=>flame(data.calls)), tools,
    diagHead, ...optimization(data, true)]
}
function callNumber(data,call) {
  return data.aggregate.callCount - data.calls.length + data.calls.indexOf(call) + 1
}
function focusCall(id, page) {
  selectedId=id
  if (page === tab) render()
  else goTo(page)
  $('.trace')?.scrollIntoView({block:'nearest'})
}
function pair(label,value) {
  return add(el('div',null,'pair'),el('span',label),el('b',value))
}
function change(before,after) {
  if (before == null || after == null) return '—'
  const delta = (after-before)*100
  return (delta>0?'+':'')+fmt(delta)+t(' pp',' 个百分点')
}
function trace(data,cache=false) {
  const calls=data.calls
  const title=cache?t('Cache per call','逐次缓存表现'):t('Usage per call','逐次调用消耗')
  if(!calls.length) return panel(title,empty(t('Select a turn with model calls.','请选择包含模型调用的回合。')))
  const peak=Math.max(1,...calls.map(c=>c.usage?.total??0))
  const unit=10**Math.floor(Math.log10(peak/4))
  const max=4*unit*[1,1.25,1.5,2,2.5,3,4,5,6,7.5,8,10].find(v=>4*unit*v>=peak)
  const active=calls.find(c=>c.id===selectedId) ?? (cache ? calls.findLast(c=>c.hitDrop) : null)
    ?? calls.find(c=>c.usage?.total===peak) ?? calls.at(-1)
  const selected=calls.indexOf(active)
  const prep=el('div',null,'trace-chart')
  const flags=new Set(data.insights.findings.map(f=>f.callId))
  const head=add(el('div',null,'section-head'),el('h2',title),el('small',t('Select a bar to inspect','点选柱条查看调用')))
  const columns=el('div',null,'columns')
  const guide=el('div',null,'guide')
  const labels=cache?[t('Cache read','缓存读取'),t('Other input','其余输入')]:[t('Uncached','未缓存'),t('Cache read','缓存读取'),t('Cache write','缓存写入'),t('Output','输出')]
  const parts=cache?[1,4]:[0,1,2,3]
  for (const f of [1,.75,.5,.25,0]) guide.append(el('span',cache?pct(f):compact(f*max)))
  for(const [i,c] of calls.entries()) {
    const n=callNumber(data,c)
    const button=action('', 'call-'+c.id,()=>{selectedId=c.id;render()},'column')
    button.setAttribute('aria-pressed',String(i===selected))
    const usage=c.usage
    const label='#'+n+' · '+time(c.start)+' · '+(cache?pct(cacheHit(c)):fmt(usage?.total)+' Token')
    button.title=label
    button.setAttribute('aria-label',label)
    const height=cache?cacheHit(c)==null?null:1:usage?usage.total/max:null
    const bar=el('div',null,'stack')
    if(height==null) bar.classList.add('missing')
    else {
      bar.style.height=Math.max(.5,height*100)+'%'
      const values=cache?[usage.read,usage.prompt-usage.read]:[usage.uncached,usage.read,usage.write,usage.output]
      values.forEach((v,j)=>{
        if(!v) return
        const part=el('i',null,'part-'+parts[j])
        part.style.flexGrow=v
        bar.append(part)
      })
    }
    if (cache?c.hitDrop:flags.has(c.id)) button.append(el('i',null,'flag'))
    button.append(bar)
    if(i===0 || (i+1)%Math.ceil(calls.length/6)===0 || i===calls.length-1) button.append(el('small','#'+n))
    button.addEventListener('keydown',e=>{
      const to={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:calls.length-1}[e.key]
      if(calls[to]){e.preventDefault();selectedId=calls[to].id;render();$('.column[aria-pressed=true]').focus({preventScroll:true})}
    })
    columns.append(button)
  }
  const legend=add(el('div',null,'legend'),...labels.map((name,i)=>add(el('span'),el('i',null,'swatch part-'+parts[i]),el('span',name))))
  if (columns.querySelector('.flag')) legend.append(add(el('span'),el('i',null,'flag'),el('span',cache?t('Hit drop','命中下降'):t('Alert','异常'))))
  prep.append(head,add(el('div',null,'trace-plot'),guide,columns),legend)
  const info=el('aside',null,'call-info')
  const navigate=delta=>{selectedId=calls[selected+delta].id;render()}
  const back=action('‹','back',()=>navigate(-1),'step-button')
  const next=action('›','forward',()=>navigate(1),'step-button')
  back.disabled=selected===0
  next.disabled=selected===calls.length-1
  back.setAttribute('aria-label',t('Previous call','上次调用'))
  next.setAttribute('aria-label',t('Next call','下次调用'))
  info.append(add(el('div',null,'call-head'),el('h2',t('Call #','调用 #')+callNumber(data,active)),el('small',time(active.start)),back,next))
  const u=active.usage
  if(cache){
    info.append(el('strong',pct(cacheHit(active)),'reading'),
      pair(t('Change from previous','较上次调用'),change(active.previousHit,cacheHit(active))),
      pair(t('Read / input','读取 / 输入'),fmt(u?.read)+' / '+fmt(u?.prompt)),
      pair(t('Shared messages','共同前缀消息'),fmt(active.commonMessages)),
      pair(t('Idle interval','调用间隔'),sec(active.idleMs)),
      el('p',active.changes?.map(term).join(' · ') || (active.stable===true?t('Prefix unchanged','已比对的前缀保持稳定'):t('No comparable prefix','无可比前缀')),'trace-note'))
  } else {
    info.append(el('strong',fmt(u?.total)+' Token','reading'),
      pair(t('Prompt / output','输入 / 输出'),fmt(u?.prompt)+' / '+fmt(u?.output)),
      pair(t('Usage evidence','用量来源'),active.usageStatus?term(active.usageStatus):t('Legacy · unknown','旧记录 · 来源未知')),
      pair(t('Context change','上下文变化'),pct(active.contextGrowth)),
      pair(t('Cache hit','缓存命中率'),pct(cacheHit(active))),
      pair(t('Estimated cost','估算费用'),callCostLabel(active)),
      el('p',active.model+' · '+sec(active.durationMs)+' · '+term(active.reason),'trace-note'))
  }
  const signals=data.insights.findings.filter(f=>f.callId===active.id)
  if(signals.length) info.append(action(fmt(signals.length)+t(signals.length===1?' finding':' findings',' 项诊断'),'jump-finding',()=>{
    selectedId=active.id
    selectedKind='all'
    if (tab !== TAB_SESSIONS) goTo(TAB_SESSIONS)
    else render()
    requestAnimationFrame(()=>{
      const row=$('.finding.highlight') ?? $('#diagnostics-section')
      row?.scrollIntoView({block:'nearest'})
    })
  },'text-button inspect-signals'))
  info.append(action(cache?t('Open call details','查看这次调用'):t('Inspect cache','检查这次调用的缓存'),'cross',()=>focusCall(active.id,cache?TAB_SESSIONS:TAB_CACHE)))
  requestAnimationFrame(()=>{
    if (!columns.isConnected) return
    const current=columns.children[selected]
    columns.scrollLeft=current.offsetLeft-columns.clientWidth/2+current.clientWidth/2
  })
  return add(el('div',null,'call-block'),add(el('section',null,'panel trace'),prep,info),...(cache?[]:attribution(active)))
}
function findings(data,compact=false) {
  const alerts=data.insights.findings
  const labels={
    drop:t('Cache hit drop','缓存命中下降'),growth:t('Context growth','上下文增长'),
    repeat:t('Repeated tool request','工具参数重复'),duplicate:t('Repeated result','工具结果重复'),
    retry:t('Repeated model step','模型步骤重试'),large:t('Large tool result','工具输出过大'),compact:t('Repeated compaction','多次压缩上下文'),
  }
  const names=Object.keys(labels).filter(k=>alerts.some(f=>f.kind===k))
  if(!compact && !names.includes(selectedKind)) selectedKind='all'
  const box=el('section',null,'panel findings')
  const head=add(el('div',null,'section-head'),el('h2',t('Evidence','诊断记录')+' · '+fmt(data.insights.findingCount)))
  if(compact) head.append(action(t('All diagnostics','全部诊断'),'all-diag',()=>$('#diagnostics-section')?.scrollIntoView({block:'start'})))
  else if (names.length) {
    const filter=el('select')
    filter.dataset.key='kinds'
    filter.setAttribute('aria-label',t('Issue type','诊断类型'))
    options(filter,[['all',t('All issues','全部类型')],...names.map(k=>[k,labels[k]])],selectedKind)
    filter.addEventListener('change',()=>{selectedKind=filter.value;render()})
    head.append(filter)
  }
  box.append(head)
  if(!alerts.length) return add(box,empty(data.calls.length?t('No drops, spikes or repeats detected for this turn.','当前回合未检测到命中骤降、上下文突增或重复调用。'):t('No calls to inspect yet.','当前回合还没有可分析的调用。')))
  if (!compact && data.insights.findingCount>100) box.append(el('p',t('Showing the most recent 100 findings.','仅展示最近 100 条记录。')))
  const items=compact ? alerts.slice(0,2) : alerts.filter(f=>selectedKind==='all'||selectedKind===f.kind)
  for(const [i,f] of items.entries()){
    const call=data.calls.find(c=>c.id===f.callId)
    const changed=call?.changes?.length
    const evidence={
      growth:call?.previousPrompt!=null ? fmt(call.previousPrompt)+' → '+fmt(call.usage?.prompt)+' Token (+'+pct(f.value)+')' : '+'+pct(f.value),
      drop:call?.previousHit!=null
        ? (cacheHit(call)!=null ? pct(call.previousHit)+' → '+pct(cacheHit(call))+' · '+change(call.previousHit,cacheHit(call))
          : pct(call.previousHit)+' → '+t('Unreported (cache read missing)','未上报（缺少缓存读取字段）'))
        : t('At least 15 pp','至少 15 个百分点'),
      repeat:t('Identical arguments ×','相同参数 × ')+fmt(f.value),
      duplicate:t('Same result fingerprint','返回内容指纹相同')+' · '+fmt(f.value)+' B',
      large:fmt(f.value/1024)+' KiB',retry:t('Step ','步骤 ')+fmt(f.value),compact:t('Count ','累计 ')+fmt(f.value),
    }
    const advice={
      growth:t('Check the last tool result and narrow the next query to relevant lines.','对照前一条工具输出，下一次查询可限制到所需行。'),
      drop:changed?t('Review the prefix changes. Keep stable instructions and tool order consistent.','检查前缀变化，尽量固定系统指令和工具顺序。'):t('Check the request gap and model route. Provider eviction is not directly observable.','核对请求间隔和模型路由。无法直接观测供应商缓存是否过期。'),
      repeat:t('Check if the source changed before repeating this request.','再次调用前先确认数据源是否有更新。'),
      duplicate:t('Reuse the previous result if it is still valid.','如果内容仍然有效，可复用先前的结果。'),
      large:t('Limit output lines or filter the result at source.','可按范围读取或先过滤结果，减少后续输入。'),
      retry:t('Check the previous completion status and duration.','检查上次请求的结束状态与耗时。'),
      compact:t('Review what remains necessary for the next turn.','检查下一回合还需要保留哪些文件与输出。'),
    }
    const row = add(el('div',null,'finding'), add(el('div',null,'finding-type'),el('i',null,'flag'),el('b',labels[f.kind]),el('small',time(f.at))),
      add(el('div',null,'evidence'),el('span',(f.tool?f.tool+' · ':'')+evidence[f.kind])))
    if (!compact && data.settings.mode!=='observe') row.lastChild.append(el('p',advice[f.kind]))
    if (call) row.append(action(t('Call #','调用 #')+callNumber(data,call)+' ›','inspect-'+i,()=>focusCall(call.id,f.kind==='drop'?TAB_CACHE:TAB_SESSIONS)))
    else row.append(el('small',f.callId?t('Outside timeline','超出明细范围'):t('No subsequent call','无后续调用')))
    if(selectedId && f.callId===selectedId) row.classList.add('highlight')
    box.append(row)
  }
  return box
}
function overviewOfTurn(data) {
  const a=data.aggregate
  const pressure=data.contextWindow && data.context!=null ? pct(data.context/data.contextWindow) : '—'
  return grid(metric(t('Turn tokens','回合用量'),tokenLabel(a),a.reportedCalls+' / '+a.callCount+t(' reported',' 次上报')),
    metric(t('Est. cost','估算费用'),priceLabel(a),priceHint(a)),
    metric(t('Latest context','末次上下文'),fmt(data.context),t('Window used ','窗口占用 ')+pressure),
    metric(t('Tool calls','工具调用'),fmt(data.toolCount),t('Retries ','重试 ')+data.retries+t(' · Compactions ',' · 压缩 ')+data.compactions))
}
function forecastView(data, embedded = false) {
  const a=data.aggregate
  const p=data.prediction
  const {replay,peerMedian,peerCount}=data.insights
  const last=replay.at(-1)
  const estimate=data.running?p?.total:last?.estimate
  const observed=a.reportedCalls && !a.missingUsage?a.total:null
  const estimateDetail = data.running
    ? (p?.incomplete ? t('Incomplete usage · forecast withheld', '存在缺失用量 · 暂不给点预测')
      : p?.shift && estimate == null ? t('Regime shift · point forecast withheld', '样本失配 · 暂不给点预测')
      : p?.interval ? p.interval.map(fmt).join(' – ') + (p.calibrated ? '' : t(' (uncalibrated)', '（未校准）'))
      : t('No interval yet','暂无预测区间'))
    : last ? t('After calls ','已完成调用 ')+last.step : t('No recorded estimate','没有历史预测')
  const stats=grid(metric(t('Observed tokens','已消耗 Token'),tokenLabel(a),fmt(a.callCount)+t(' calls',' 次调用')),
    metric(data.running?t('Final estimate','预计最终用量'):t('Last forecast','最后一次预测'),fmt(estimate),estimateDetail),
    metric(data.running?t('Remaining tokens','预计剩余 Token'):t('Actual minus estimate','实际减预测'),fmt(data.running?p?.remaining:last?.error),
      data.running ? (p?.scenarios?.persistLatest && p?.shift ? t('Persist-latest scenario: ','按最新调用持续情景：') + fmt(p.scenarios.persistLatest.total) : usd(data.projectedUsd?.remaining)) : last && observed ? t('Absolute error ','绝对误差 ')+pct(Math.abs(last.error)/observed) : ''),
    metric(t('Peer median','同类回合中位数'),fmt(peerMedian),fmt(peerCount)+t(' earlier turns',' 个历史回合')))
  const warnings = []
  if (data.running && p?.incomplete) {
    warnings.push(add(el('div', null, 'method warning'),
      el('p', t('Interrupted or unmeasured call(s) detected (', '检测到中断或缺少用量的调用（') + fmt(p.missingCalls)
        + t('). Known consumption is retained, but point forecasting is withheld rather than counting missing calls as zero.', ' 次）。已保留已知消耗并暂不给出确定点预测，不会将未知调用当成零 Token。'))))
  } else if (data.running && p?.shift) {
    const kindLabel = p.shift.kind === 'spike' ? t('Sudden spike detected', '检测到单次负载尖峰')
      : p.shift.kind === 'step_up' ? t('Sustained workload step-up detected', '检测到负载持续升档')
      : t('Sustained workload step-down detected', '检测到负载持续降档')
    const scenarioNote = p.scenarios
      ? ' · ' + t('Baseline median: ', '中位数基线：') + fmt(p.baselineTotal)
        + ' · ' + t('If remaining calls match latest (', '若剩余调用维持最新单次（') + fmt(p.scenarios.persistLatest.perCall) + t('): ', '）：') + fmt(p.scenarios.persistLatest.total)
        + ' · ' + t('Recent pace: ', '近期均值情景：') + fmt(p.scenarios.recentPace.total)
      : ''
    warnings.push(add(el('div', null, 'method warning'),
      el('p', kindLabel + ' (' + fmt(p.shift.ratio) + '× ' + t('historical call median', '历史单次中位数') + ', '
        + t('uncalibrated · reduced confidence', '未校准 · 置信度降低') + ')' + scenarioNote
        + t('. Scenarios are not guaranteed bounds.', '。情景假设仅供参考，不保证防超支。'))))
  }
  let sum=0
  const series=data.calls.map(c=>{sum+=c.usage?.total??0;return c.usage?sum:null})
  const estimateLine=[...series.map(()=>null)]
  for (const point of replay) estimateLine[point.step]=point.estimate
  if (data.running && estimate!=null) estimateLine[series.length]=estimate
  const plot=panel(t('Forecast history','预测与实际用量'),a.callCount!==data.calls.length||a.missingUsage ? empty(t('Incomplete timeline. Cumulative values are hidden.','时间线不完整，已隐藏累计曲线。')) : chart([
    {label:t('Cumulative usage','累计实际用量'),values:series.length?[0,...series]:[]},
    {label:t('Predicted total','当时预测的最终用量'),values:estimateLine},
  ]))
  plot.append(el('p',estimate!=null ? t('By completed call count. Each estimate uses only earlier observations.','横轴为已完成调用数，每个预测点仅使用当时已知的记录。') :
    p?.incomplete ? t('Point forecasting is paused because one or more calls in this turn have unknown usage.','本回合存在用量未知的调用，已暂停点预测。') :
    p?.shift ? t('Current workload deviates sharply from historical samples. Review the scenarios above rather than relying on a single point estimate.','当前负载与历史样本明显失配，请结合上方情景区间评估风险，勿依赖单一均值。') :
    t('Forecasting needs at least three longer completed turns with the same model, reasoning and input size class.','预测至少需要 3 个同模型、同推理配置、相近输入规模且调用步数更多的已完成回合。')))
  plot.append(el('p',t('Estimates rely on past usage. Sudden workload changes can fall outside the range. This is not a hard limit or guarantee.', '历史估算仅供参考。负载突变时，用量可能超出预测区间。预测不是硬限额，也不保证不超支。')))
  const limit=data.settings.budgets.task?.tokens
  const fieldInput=inputNumber(whatIf??limit)
  fieldInput.placeholder=t('Enter a token limit','输入 Token 限额')
  fieldInput.dataset.key='whatif'
  const result=el('div',null,'scenario')
  result.setAttribute('aria-live','polite')
  const update=()=>{
    const n=fieldInput.valueAsNumber
    const target=data.running ? estimate : observed
    const validN=fieldInput.validity.valid&&Number.isFinite(n)
    const partialObserved = Boolean(a.reportedCalls && (a.missingUsage || a.partialPricedCalls))
    const actualHeadroom = !validN || !a.reportedCalls ? '—'
      : partialObserved
        ? (n < a.total ? t('Over by at least ','至少超出 ') + fmt(a.total - n) : t('Incomplete (known ≤ ','数据不全（已知余量 ≤ ') + fmt(n - a.total) + ')')
        : fmt(n - a.total)
    result.replaceChildren(pair(t('Actual headroom','按当前用量剩余'),actualHeadroom),
      pair(data.running?t('Estimated headroom','按预测剩余'):t('Headroom at peer median','按同类中位数剩余'),fmt((data.running?target:peerMedian)!=null&&validN?n-(data.running?target:peerMedian):null)))
    if(data.running && p?.shift && p.scenarios?.persistLatest && validN) {
      result.append(pair(t('Persist-latest scenario headroom','按最新调用持续情景剩余'),fmt(n-p.scenarios.persistLatest.total)))
    }
    if(data.running && n===limit) {
      const probLabel = p?.overBudgetProbability != null ? pct(p.overBudgetProbability)
        : p?.incomplete ? t('Unknown (incomplete usage)','未知（存在缺失用量）')
        : p?.outOfDistribution ? t('Unknown (shift · uncalibrated)','未知（负载突变 · 未校准）')
        : '—'
      result.append(pair(t('Overrun probability','超支概率'),probLabel))
    } else if(data.running && p?.interval && validN) {
      const band = n<p.interval[0]?t('Below range','低于下界'):n>=p.interval[1]?t('Covers range','覆盖区间'):t('Inside range','落在区间内')
      result.append(pair(t('Forecast range','与预测区间对比'), p.calibrated ? band : band + t(' (uncalibrated)','（未校准）')))
    }
  }
  fieldInput.oninput=()=>{whatIf=fieldInput.value;update()}
  update()
  const sim=panel(t('Test a budget','回合预算试算'),add(el('div',null,'sim'),field(t('Trial limit · Token','试算限额 · Token'),fieldInput),result,
    el('p',t('Negative means over limit. This does not change the saved budget.','负数表示超出限额。试算不会修改已保存的预算。')),linkButton(t('Edit budgets','配置预算'),TAB_SETTINGS)))
  return [...warnings,stats,add(el('div',null,'analysis-split'),plot,sim),
    ...(replay.length?[panel(t('Recorded estimates','预测记录'),table([t('Completed calls','已完成调用'),t('Estimate','预测值'),t('Actual','实际值'),t('Error','实际减预测')],replay.map(item=>[item.step,fmt(item.estimate),fmt(item.estimate+item.error),fmt(item.error)])))]:[]),
    ...(embedded ? [] : [budgets(data)]),
    island('calibration',t('Recent model errors','近期同路由校准误差'),table([t('Calls','已完成调用'),t('Error','实际减预测')],data.calibration.slice(-20).reverse().map(r=>[r.step,fmt(r.error)]))),
    ...(p?.drivers.length?[panel(t('Cost drivers','成本驱动因素'),list(p.drivers.map(term)))]:[])]
}
function cacheView(data) {
  const a=data.aggregate
  const s=data.insights
  const sim=data.cacheSimulation
  const delta=s.readDifferenceUsd
  const compared=delta==null?'—':(delta<0?'−':'')+usd(Math.abs(delta))
  const rows=data.calls.filter(c=>c.usage?.read!=null || c.hitDrop || c.changes.length)
  const stats=grid(metric(t('Weighted hit rate','加权命中率'),pct(a.cacheHitRate),a.cacheReportedCalls+' / '+a.callCount+t(' reported',' 次上报')),
    metric(t('Cache reads','缓存读取 Token'),fmt(a.cacheReportedCalls?a.read:null),t('Measured input ','可比输入 ')+fmt(a.cachePrompt)),
    metric(t('Read price difference','读取价差'),compared,fmt(s.pricedReads)+t(' priced tokens',' Token 有价差记录')),
    metric(t('Hit rate drops','命中骤降'),fmt(s.drops),t('At least 15 pp','下降至少 15 个百分点')))
  const notes=add(el('div',null,'method'),el('p',t('Read difference = read tokens × (uncached rate − read rate) at call time. Excludes writes and other charges. This is not savings from Fuel.',
    '读取价差按调用时的未缓存输入单价与读取单价之差计算，仅计已记录费率的读取量，不含写入费用，不能归为插件节省。')))
  const changes=panel(t('Prefix comparisons','请求前缀对比'),rows.length?table([t('Call','调用'),t('Previous hit','上次命中'),t('Current hit','本次命中'),t('Change','变化'),t('Shared messages','相同消息数'),t('Observed change','已确认变化')],
    rows.map(c=>[action('#'+callNumber(data,c),'prefix-'+c.id,()=>focusCall(c.id,TAB_CACHE)),pct(c.previousHit),pct(cacheHit(c)),change(c.previousHit,cacheHit(c)),fmt(c.commonMessages),
      c.changes.map(term).join(' / ') || (c.stable===true?t('Unchanged','前缀稳定'):t('No comparison','无可比记录'))])):empty(t('No comparable cache observations yet.','尚无可比较的缓存数据。')),
    el('p',t('Prefix differences and hit-rate changes may coincide. Provider eviction is not observable.','前缀变化与命中下降可能同时出现。仅凭本地请求无法确定供应商缓存是否失效。')))
  const scenarios=panel(t('Same-route comparison','同路由前缀对照'),sim?.stable||sim?.changed ? table(
    [t('Prefix','前缀'),t('Samples','样本'),t('Weighted hit','加权命中率'),t('Expected read','估算读取 Token')],
    [[t('Stable','稳定'),sim.stable],[t('Changed','变化'),sim.changed]].map(([label,row])=>[label,fmt(row?.count),pct(row?.hitRate),fmt(row?.estimatedRead)])) :
    el('p',t('At least three comparable calls per group are needed.','稳定和变化两组分别需要至少 3 次可比调用才显示结果。')),
    el('p',t('Uses up to 80 recent comparisons for this session and route, scaled to the latest input size.','按该会话同路由最近最多 80 条比较记录分组，使用该路由最近一次输入量试算。')))
  const cacheCharges = pair(t('Cache charges · priced calls','已计价调用的读写费'),usd(s.cacheUsd)+' · '+s.cachePricedCalls+' / '+a.callCount)
  notes.append(cacheCharges)
  return [stats,trace(data,true),notes,changes,scenarios]
}
function optimization(data, embedded = false) {
  const s=data.insights
  const count=kind=>s.findings.filter(f=>f.kind===kind).length
  const intro=add(el('div',null,'method'),el('p',data.settings.mode==='balanced' ?
    t('Balanced · Active AST focus & duplicate read reuse enabled. Read again for full output.','均衡模式 · 已开启代码精读与重复读复用，再读同一文件可自动取回全文。') : data.settings.mode==='suggest' ?
    t('Suggestions only. Tool events are linked to the next call by time.','建议模式 · 仅给建议，不改动发给模型的工具结果。'):
    t('Observe records evidence. Switch to Balanced or Suggest in Settings for active optimization.','观察模式仅记录证据。前往设置切至均衡或建议模式即可开启主动优化。')),linkButton(t('Change mode','切换模式'),TAB_SETTINGS))
  const affected = data.activity.sessions.filter(row=>row.session!==data.session && (row.dropTurn!=null || row.growthTurn!=null))
  const related = affected.length ? [panel(t('Other sessions with alerts','同一筛选范围内的其他异常会话'),
    table([t('Session','会话'),t('Signal','信号'),t('Turn','回合'),t('Session tokens','筛选内用量')],
      affected.slice(0,5).map(row=>{
        const turn=row.dropTurn??row.growthTurn
        return [action(row.session.slice(0,10),'related-'+row.session,()=>openSession({...row,turn})),
          row.dropTurn!=null?t('Cache drop','命中下降'):t('Context growth','上下文增长'),'#'+turn,tokenLabel(row)]
      })),linkButton(t('Adjust overview filters','调整概览筛选'),TAB_OVERVIEW))] : []
  const risk = data.budget.filter(item=>item.risk!=='none')
  const budgetNotice = risk.length ? [add(el('div',null,'method warning'),el('p',risk.map(item=>term(item.scope)+' · '+budgetStatusLabel(item).label).join(' / ')),action(t('Test a budget','试算预算'),'diag-test-budget',()=>{
    islandState.set('forecast-overview',true)
    goTo(TAB_OVERVIEW)
    requestAnimationFrame(()=>$('[data-island=forecast-overview]')?.scrollIntoView({block:'start'}))
  }))] : []
  return [grid(metric(t('Context jumps','上下文突增'),fmt(count('growth')),t('At least 35%','增长至少 35%')),
    metric(t('Cache drops','命中下降'),fmt(count('drop')),t('At least 15 pp','下降至少 15 个百分点')),
    metric(t('Repeated requests','工具参数重复'),fmt(count('repeat')),t('Last 20 tool calls','对比前 20 次工具调用')),
    metric(t('Large results','大型工具结果'),fmt(count('large')),t('Over 64,000 bytes','超过 64,000 字节'))),
    ...budgetNotice,intro,...(embedded ? [] : [ledger(data)]),...((data.receipts?.length || s.findings.length) ? [findings(data),replayReport(data)] : [replayReport(data)]),...related,island('modes',t('Detection limits','检测边界'),el('p',t('Up to 100 recent findings. Tool comparisons use keyed fingerprints. Only Balanced can shorten a read.','汇总最近 100 条诊断记录。工具比较仅使用带密钥的指纹。仅均衡模式允许缩短读取结果。')))]
}
function field(title, input) { return add(el('label'), el('span', title), input) }
function inputNumber(value, step = '1') {
  const input = el('input')
  input.type = 'number'; input.min = '0'; input.step = step; input.value = value ?? ''
  return input
}
const optionKeys=new WeakMap()
function options(select, pairs, chosen) {
  const key=JSON.stringify(pairs)
  if(optionKeys.get(select)===key){if(select.value!==chosen)select.value=chosen;return false}
  optionKeys.set(select,key)
  select.replaceChildren(...pairs.map(([value, label]) => {
    const option = el('option', label)
    option.value = value
    return option
  }))
  select.value = chosen
  return true
}
function rateEditor(data,markEdited) {
  const entries = Object.entries(data.settings.pricing.routes)
  const rows = el('div', null, 'rate-rows')
  const choices = el('datalist')
  choices.id = 'observed-routes'
  const observed = [...new Set([...data.activity.routes,...data.models.map(m=>m.model)])]
  for (const key of observed) {
    const item = el('option')
    item.value = key
    choices.append(item)
  }
  const labels = {uncached:t('Uncached','未缓存输入'),read:t('Cache read','缓存读取'),
    write:t('Cache write','缓存写入'),output:t('Output','输出')}
  const rowCaps = new WeakMap()
  function addRate(key, prices) {
    const name = el('input')
    name.value = key
    name.placeholder = 'provider/model'
    name.required = true
    name.setAttribute('list', choices.id)
    name.addEventListener('input', () => name.classList.remove('input-invalid'))
    const row = add(el('div', null, 'rate-row'),field(t('Provider/model','供应商/模型'),name))
    if (prices?.capabilities) rowCaps.set(row, prices.capabilities)
    for (const [id,title] of Object.entries(labels)) {
      const input = inputNumber(prices[id], 'any')
      input.required = true
      input.max = '1000000'
      input.name = id
      input.placeholder = '0'
      row.append(field(title,input))
    }
    row.append(action(t('Remove','移除'),'remove',() => {row.remove(); markEdited()}))
    rows.append(row)
    return { name, firstPrice: row.querySelector('input[name=uncached]') }
  }
  for (const [key, prices] of entries) addRate(key,prices)
  const insert = action(t('+ Add model','＋ 添加模型'),'add',() => {
    const existing = new Set([...rows.children].map(row => row.querySelector('input').value.trim()))
    const added = addRate(observed.find(model => !existing.has(model)) ?? '',{})
    ;(added.name.value ? added.firstPrice : added.name).focus()
    markEdited()
  })
  const element = add(el('div',null,'rate-editor'),choices,rows,insert)
  function quickAdd(modelKey, preset) {
    const existing = [...rows.children].find(row => row.querySelector('input').value.trim() === modelKey)
    if (existing) {
      if (preset) {
        for (const [k, v] of Object.entries(preset)) {
          const inp = existing.querySelector(`input[name="${k}"]`)
          if (inp) inp.value = String(v)
        }
        markEdited()
      } else existing.querySelector('input[name=uncached]')?.focus()
      return
    }
    const added = addRate(modelKey, preset ?? {})
    if (!preset) added.firstPrice.focus()
    markEdited()
  }
  function read() {
    rows.querySelectorAll('.input-invalid').forEach(node => node.classList.remove('input-invalid'))
    const routes = Object.create(null)
    for (const row of rows.children) {
      const [model,...rates] = row.querySelectorAll('input')
      const name = model.value.trim()
      if (Object.hasOwn(routes,name)) {
        model.classList.add('input-invalid')
        model.focus()
        throw new Error('duplicate', {cause:name})
      }
      if (!/^[a-zA-Z0-9_.:@-]+\/[a-zA-Z0-9_.:@/-]+$/.test(name)) {
        model.classList.add('input-invalid')
        model.focus()
        throw new Error('route')
      }
      const entry = Object.fromEntries(rates.map(input => [input.name,Number(input.value)]))
      const caps = rowCaps.get(row)
      if (caps) entry.capabilities = caps
      routes[name] = entry
    }
    return routes
  }
  return {element,read,quickAdd}
}

const modelSizeKey='dsh-fuel-model-size'
const savedSize=localStorage.getItem(modelSizeKey)
let modelSize=['regular','hidden'].includes(savedSize)?savedSize:'compact'
document.documentElement.dataset.modelSize=modelSize
$('#model-list').hidden=modelSize==='hidden'
const RATE_PRESETS = {
  deepseekAccount: {
    label: ['+ DeepSeek Harness account rates', '+ DeepSeek 官方账号参考价'],
    routes: {
      'deepseek-account/deepseek-flash': { uncached: 0.14, read: 0.0028, write: 0, output: 0.56 },
      'deepseek-account/deepseek-v4-pro': { uncached: 0.55, read: 0.14, write: 0, output: 2.19 },
      'deepseek-account/deepseek-chat': { uncached: 0.27, read: 0.07, write: 0, output: 1.1 },
      'deepseek-account/deepseek-reasoner': { uncached: 0.55, read: 0.14, write: 0, output: 2.19 },
    },
  },
  deepseek: {
    label: ['+ DeepSeek API rates', '+ DeepSeek API 参考价'],
    routes: {
      'deepseek-official/deepseek-chat': { uncached: 0.27, read: 0.07, write: 0, output: 1.1 },
      'deepseek-official/deepseek-reasoner': { uncached: 0.55, read: 0.14, write: 0, output: 2.19 },
      'deepseek-official/deepseek-flash': { uncached: 0.14, read: 0.035, write: 0, output: 0.55 },
    },
  },
  openai: {
    label: ['+ OpenAI ref rates', '+ OpenAI 常用参考价'],
    routes: {
      'openai/gpt-4o': { uncached: 2.5, read: 1.25, write: 0, output: 10 },
      'openai/gpt-4o-mini': { uncached: 0.15, read: 0.075, write: 0, output: 0.6 },
    },
  },
  anthropic: {
    label: ['+ Claude ref rates', '+ Claude 常用参考价'],
    routes: {
      'anthropic/claude-sonnet-4': { uncached: 3, read: 0.3, write: 3.75, output: 15 },
      'anthropic/claude-haiku-3.5': { uncached: 0.8, read: 0.08, write: 1, output: 4 },
    },
  },
}
function downloadFile(filename, content, type) {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url; a.download = filename
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
function buildAnonymizedReport(data) {
  return {
    exportedAt: new Date().toISOString(),
    edition: 'FUEL Free 1.0.1',
    note: 'Anonymized local telemetry summary only. Zero prompts, source code, or credentials included.',
    mode: data.settings.mode,
    retentionDays: data.settings.retentionDays,
    timeZone: data.activity?.timeZone ?? null,
    period: data.activity?.period ?? period,
    totals: data.activity?.totals ?? null,
    models: (data.activity?.models ?? []).map(m => ({
      route: m.model, calls: m.callCount, tokens: m.total, cacheHitRate: m.cacheHitRate,
      estimatedUsd: m.estimatedUsd, knownUsd: m.knownUsd, unpricedCalls: m.unpricedCalls,
    })),
    budgets: data.budget ?? [],
  }
}
function exportModelsCsv(data) {
  const esc = v => '"' + String(v ?? '').replace(/"/g, '""') + '"'
  const header = ['route', 'calls', 'tokens', 'cache_read_tokens', 'cache_hit_rate', 'estimated_usd', 'known_usd', 'unpriced_calls']
  const rows = (data.activity?.models ?? []).map(m => [
    m.model, m.callCount, m.total, m.read, m.cacheHitRate ?? '', m.estimatedUsd ?? '', m.knownUsd ?? '', m.unpricedCalls,
  ].map(esc).join(','))
  downloadFile(`fuel-models-${period}.csv`, [header.join(','), ...rows].join('\n'), 'text/csv;charset=utf-8')
}

function appearance(){
  const wrap = el('div', null, 'settings-side')
  const themeControls = el('div')
  const themeBlock = add(el('section', null, 'appearance'), add(el('div'),
    el('h2', t('Theme', '界面主题')),
    el('p', t('Applies immediately on this device.', '仅本机生效，立即切换深浅主题。'))), themeControls)
  themeControls.className = 'segments small'
  themeControls.setAttribute('role', 'group')
  themeControls.setAttribute('aria-label', t('Theme mode', '界面主题'))
  const themeItems = [['auto', t('System', '跟随宿主')], ['light', t('Light', '浅色')], ['dark', t('Dark', '深色')]]
  const syncThemeBtns = () => themeControls.querySelectorAll('[data-theme-opt]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.themeOpt === themePref)))
  for (const [value, label] of themeItems) {
    const button = el('button', label)
    button.type = 'button'; button.dataset.themeOpt = value
    button.addEventListener('click', () => { setThemePref(value); syncThemeBtns() })
    themeControls.append(button)
  }
  syncThemeBtns()

  const controls=el('div')
  const block=add(el('section',null,'appearance'),add(el('div'),
    el('h2',t('Model filter','模型筛选器')),
    el('p',t('Applies immediately on this device. Hiding resets the filter.','仅本机生效，自动保存。隐藏时恢复全部模型。'))),controls)
  controls.className='segments small'
  controls.setAttribute('role','group')
  controls.setAttribute('aria-label',t('Model filter size','模型筛选器大小'))
  const items=[['compact',t('Compact','紧凑')],['regular',t('Regular','标准')],['hidden',t('Hide','隐藏')]]
  const syncPressed=()=>controls.querySelectorAll('[data-size]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.size===modelSize)))
  for(const [value,name] of items){
    const button=el('button',name)
    button.type='button';button.dataset.size=value
    button.addEventListener('click',()=>{
      modelSize=value
      localStorage.setItem(modelSizeKey,value)
      document.documentElement.dataset.modelSize=value
      $('#model-list').hidden=value==='hidden'
      if(value==='hidden' && modelFilter){
        modelFilter=''
        $('#route').value=''
        filterPeriod()
      }
      syncPressed()
    })
    controls.append(button)
  }
  syncPressed()
  const curControls=el('div')
  const fxInput=el('input');fxInput.type='number';fxInput.min='0.1';fxInput.max='100';fxInput.step='0.1';fxInput.value=String(fxRatePref);fxInput.style.width='78px';fxInput.setAttribute('aria-label',t('USD to CNY FX rate','美元兑人民币汇率'))
  fxInput.addEventListener('change',()=>{
    const v=Number(fxInput.value)
    if(Number.isFinite(v)&&v>=0.1&&v<=100){fxRatePref=v;localStorage.setItem(fxRateKey,String(v));render(true)}
    else fxInput.value=String(fxRatePref)
  })
  const curRight=add(el('div',null,'inline'),curControls,add(el('label',null,'inline'),el('small',t('FX','汇率')),fxInput))
  const curBlock=add(el('section',null,'appearance'),add(el('div'),
    el('h2',t('Display currency','费用展示币种与汇率')),
    el('p',t('Converts local USD estimates using your FX rate (default 7.2). Official wallet settlement may differ.',
      '按自定义汇率把本机估算换算为人民币 ¥ 或美元 $（默认 1 USD = 7.2 CNY）。官方账号实际扣款以钱包结算为准。'))),curRight)
  curControls.className='segments small'
  curControls.setAttribute('role','group')
  curControls.setAttribute('aria-label',t('Display currency','费用展示币种'))
  const syncCur=()=>curControls.querySelectorAll('[data-cur]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.cur===currencyPref)))
  for(const [val,lbl] of [['usd','$ USD'],['cny','¥ 人民币']]){
    const b=el('button',lbl)
    b.type='button';b.dataset.cur=val
    b.addEventListener('click',()=>{
      currencyPref=val
      localStorage.setItem(currencyKey,val)
      syncCur()
      render(true)
    })
    curControls.append(b)
  }
  syncCur()
  wrap.append(themeBlock, curBlock, block)
  return wrap
}

function settingsView(data) {
  const config = data.settings
  let baseRevision=data.settingsRevision
  let savedDays=config.retentionDays
  const form = el('form', null, 'settings-form')

  const totalCalls = data.activity?.totals?.callCount ?? 0
  const totalSessions = data.sessions?.length ?? 0
  const editionLabel = (licenseState?.upgraded || licenseState?.pendingTicket?.tier)
    ? t('FUEL Pro Installed (Restart Harness) · 1.0.0', 'FUEL Pro 已安装（等待重启生效）· 1.0.0')
    : t('FUEL Free · 1.0.1', 'FUEL Free 免费版 · 1.0.1')
  const overviewBar = add(el('section', null, 'settings-hero'),
    add(el('div', null, 'settings-hero-left'),
      add(el('div', null, 'settings-hero-title'), el('strong', editionLabel)),
      add(el('div', null, 'settings-hero-meta'),
        el('span', t('Mode: ', '运行模式：') + term(config.mode)),
        el('span', t('Calls: ', '周期调用：') + fmt(totalCalls)),
        el('span', t('Sessions: ', '会话数：') + fmt(totalSessions)),
        el('span', t('Time zone: ', '本地时区：') + (data.activity?.timeZone ?? 'Local')),
        el('span', t('Storage: Local SQLite', '存储：本机 SQLite')))),
    add(el('div', null, 'settings-hero-actions'),
      action(t('Export JSON', '导出 JSON'), 'export-json', () => {
        downloadFile(`fuel-summary-${period}.json`, JSON.stringify(buildAnonymizedReport(data), null, 2), 'application/json;charset=utf-8')
      }, 'btn-secondary'),
      action(t('Export CSV', '导出 CSV'), 'export-csv', () => exportModelsCsv(data), 'btn-secondary')))

  const mode = el('select')
  options(mode, [['observe', term('observe')], ['suggest', term('suggest')],['balanced',term('balanced')]], config.mode)
  mode.dataset.key='mode'
  mode.hidden = true
  const modeHint=el('p')
  modeHint.id='fuel-mode-hint'
  modeHint.dataset.modeHint=''
  modeHint.setAttribute('role','status')
  mode.setAttribute('aria-describedby',modeHint.id)
  const detail=el('p',t('Tip: start a prompt with “Fuel focus engine.ts hitDrop” for targeted AST excerpts. Re-reading automatically returns the full file.', '提示：首行写「精读 engine.ts hitDrop」或「精读 price.py price」可按需精准截取；文件修改或二次读取自动取回全文。'))

  const modeSwitch = el('div', null, 'segments')
  modeSwitch.setAttribute('role', 'group')
  modeSwitch.setAttribute('aria-label', t('Optimization mode', '运行模式'))
  const modeButtons = []
  for (const [val, labelText] of [
    ['balanced', t('Balanced (Active)', '均衡主动')],
    ['suggest', t('Suggest only', '仅给建议')],
    ['observe', t('Observe only', '静默观察')],
  ]) {
    const btn = el('button', labelText)
    btn.type = 'button'
    btn.dataset.key = 'mode-card-' + val
    btn.addEventListener('click', () => {
      if (mode.value === val) return
      mode.value = val
      explainMode()
      markEdited()
    })
    modeButtons.push([val, btn])
    modeSwitch.append(btn)
  }
  const explainMode=()=>{
    for (const [val, btn] of modeButtons) btn.setAttribute('aria-pressed', String(mode.value === val))
    detail.hidden=mode.value!=='balanced'
    modeHint.textContent=mode.value==='balanced'
      ?t('Enables TS/Python targeted excerpts and single-turn duplicate read reuse with automatic full-file fallback.','自动启用 TS/Python 代码精读与同回合重复读复用，遇修改或追问自动取回全文。')
      :mode.value==='suggest'
        ?t('Suggestions only. Tool outputs sent to the model remain unchanged.','仅在会话诊断中提供建议，不改动发给模型的工具结果。')
        :t('Records usage and cache metrics silently without modifying inputs.','仅记录用量与缓存指标，不改动模型输入。')
  }
  mode.addEventListener('change',explainMode)
  explainMode()
  const modeWrap = add(el('div', null, 'mode-switch-wrap'), modeSwitch)

  const retention = inputNumber(config.retentionDays)
  retention.dataset.key='retention'
  retention.min = '1'; retention.max = '365'; retention.required = true
  const operation = add(el('div', null, 'form-fields inline'), mode,
    field(t('History retention (days)', '历史保留天数（1–365 天）'), retention))
  const budgets = el('div', null, 'form-fields budget-editor')
  budgets.append(el('p',t('Set either limit or both. Blank means unlimited. Alerts do not stop calls.',
    '可按 Token 或美元设置提醒，留空表示不限额。达到限额不会自动停止调用。')))
  const budgetInputs = []
  const applyBudgetPreset = (preset) => {
    for (const item of budgetInputs) {
      const p = preset[item.scope] ?? {}
      item.token.value = p.tokens ?? ''
      item.money.value = p.usd ?? ''
      item.token.dispatchEvent(new Event('input', { bubbles: true }))
      item.money.dispatchEvent(new Event('input', { bubbles: true }))
    }
  }
  const budgetPresetBar = add(el('div', null, 'preset-bar'),
    el('small', t('Quick presets:', '快捷预设：')),
    action(t('Personal ($2/d · $30/m)', '个人轻度（日 $2 / 月 $30）'), 'preset-personal', () => applyBudgetPreset({ day: { usd: 2 }, month: { usd: 30 } }), 'chip'),
    action(t('Daily dev ($10/d · $150/m)', '日常开发（日 $10 / 月 $150）'), 'preset-dev', () => applyBudgetPreset({ day: { usd: 10 }, month: { usd: 150 } }), 'chip'),
    action(t('Heavy ($30/d · $500/m)', '高强度（日 $30 / 月 $500）'), 'preset-heavy', () => applyBudgetPreset({ day: { usd: 30 }, month: { usd: 500 } }), 'chip'),
    action(t('Clear all', '清空限额'), 'preset-clear', () => applyBudgetPreset({}), 'chip'))
  budgets.append(budgetPresetBar)
  for (const scope of ['task', 'session', 'day', 'month']) {
    const token = inputNumber(config.budgets[scope]?.tokens)
    const money = inputNumber(config.budgets[scope]?.usd, 'any')
    budgetInputs.push({ scope, token, money })
    const line=el('div',null,'budget-edit-row')
    for (const [key,input,unit] of [['tokens',token,'Token'],['usd',money,'USD']]) {
      input.dataset.key=scope+'-'+key
      input.placeholder=t('No limit','不限')
      const label=field(term(scope)+' · '+unit,input)
      const note=el('small')
      const preview=()=>{
        const balance=state.budget.find(b=>b.scope===scope)
        note.textContent=input.validity.valid
          ? headroom(balance,key,input.value===''?null:input.valueAsNumber)
          : t('Check this limit','请检查限额')
      }
      input.addEventListener('input',preview)
      form.addEventListener('usage-refresh',preview)
      preview()
      label.append(note)
      line.append(label)
    }
    budgets.append(line)
  }
  const version = el('input')
  version.value = config.pricing.version; version.required = true
  const editor = rateEditor(data,markEdited)
  const status = el('span', '', 'save-status')
  status.setAttribute('role', 'status')
  const rates = add(el('div', null, 'form-fields'), el('p',t('Prices are USD per million tokens. Updated rates apply only to future calls.', '费率单位为美元 / 百万 Token。修改仅对后续调用生效。')),
    field(t('Price version', '费率版本'), version),editor.element)
  const save=el('button',t('Save settings','保存设置'),'save-button')
  save.type='submit'
  const reload=action(t('Reload saved settings','重新载入设置'),'reload-settings',async()=>{
    if(busy || (dirty && !confirm(t('Discard local edits and reload the saved settings?', '放弃本页草稿，重新读取本机已保存的设置？'))))return
    busy=true
    const requested=revision
    try{
      const q = new URLSearchParams({ period, session: chosenSession, turn: chosenTurn, model: modelFilter, bucket: bucketFilter })
      const r=await fetch('dsh-fuel/api?' + q,{headers:{'X-DSH-Fuel':'1'},signal:AbortSignal.timeout(10000),cache:'no-store'})
      if(!r.ok)throw Error()
      const next=await r.json()
      if(revision!==requested){
        status.textContent=t('New edits kept. Reload cancelled.','已保留新改动，取消重新载入。')
        return
      }
      state.settings=next.settings
      state.settingsRevision=next.settingsRevision
      if(next.budget) state.budget=next.budget
      if(next.activity) state.activity=next.activity
      lastRevision=null
      dirty=false
      render(true)
    }catch{
      status.classList.add('error')
      status.textContent=t('Reload failed. Draft retained.','重新读取失败，草稿已保留。')
    }finally{busy=false}
  }, 'btn-secondary')
  const warning=el('p',null,'retention-warning')
  const checkDays=()=>{
    warning.hidden=!retention.validity.valid || Number(retention.value)>=savedDays
    warning.textContent=t('Saving will permanently delete records older than ','保存后将永久清理 ')+retention.value+t(' days.',' 天前的历史记录。')
  }
  retention.addEventListener('input',checkDays)
  checkDays()
  const runtime=panel(t('Optimization engine & history','优化模式与历史保留'),modeWrap,operation,modeHint,detail,warning,
    el('p',t('History stays on this device. Daily and monthly budgets use ','历史记录保存在本机。日、月预算按以下时区计算：')+data.activity.timeZone))
  runtime.classList.add('runtime-settings')
  const presetChips = add(el('div', null, 'missing-routes'),
    el('small', t('Reference templates: ', '一键填充公开参考价：')),
    ...Object.entries(RATE_PRESETS).map(([key, spec]) => action(t(...spec.label), 'rate-preset-' + key, () => {
      const ratesEl = $('[data-island=rates]')
      if (ratesEl) { ratesEl.open = true; islandState.set('rates', true) }
      for (const [routeKey, priceObj] of Object.entries(spec.routes)) editor.quickAdd(routeKey, priceObj)
      if (!version.value || version.value === 'unconfigured') version.value = 'ref-template-v1'
      ratesEl?.scrollIntoView({ block: 'nearest' })
    }, 'chip')))
  const coveragePanel=panel(t('Model pricing','模型计价与费率库'),el('p',
    t('Rate changes apply to future calls only. Reference templates are editable starting points.',
      '修改仅对后续调用生效。公开参考价模板导入后可随时按实际账单微调。')))
  const editionCard = add(el('section', null, 'edition-card'),
    el('h2', (licenseState?.upgraded || licenseState?.pendingTicket?.tier)
      ? t('FUEL Pro Installed · Restart Required', 'FUEL Pro 已就绪 · 重启 Harness 生效')
      : t('FUEL Free · Permanent Open Core', 'FUEL Free · 永久开源免费版')),
    el('p', (licenseState?.upgraded || licenseState?.pendingTicket?.tier)
      ? t('Pro package and machine-bound ticket are installed. Restart DeepSeek Harness to enable all Pro features.', 'Pro 扩展包与本机授权凭证已安装。请重启 DeepSeek Harness 以启用全部 Pro 功能。')
      : t('Free focuses on clear visibility: real-time monitoring, forecasts, cache analytics and flame graphs. Upgrade to Pro with a one-time code for auto-download & install.','免费版专注看清消耗（监控、预测、缓存、火焰图与双币估算）；输入一次性激活码可联网核销并自动下载升级至 Pro。')),
    add(el('div', null, 'inline'),
      action(t('Upgrade / Activate Pro →', '升级 Pro / 输入激活码 →'), 'settings-open-pro', () => goTo(TAB_PRO), 'btn-primary')))
  form.append(overviewBar, add(el('div', null, 'split'),
      add(el('div', null, 'settings-col'), panel(t('Budget alerts', '预算风控与提醒'), budgets), appearance()),
      add(el('div', null, 'settings-side'), runtime, coveragePanel, editionCard)),
    island('rates', t('Rates', '费率明细表'), rates), add(el('div', null, 'form-actions'), save, reload, status))
  form.addEventListener('invalid', event => {
    const disclosure = event.target.closest('details[data-island]')
    if (disclosure) {
      disclosure.open = true
      islandState.set(disclosure.dataset.island, true)
    }
  }, true)

  // The submit acknowledgement covers only the revision serialized in that PUT.
  // A later edit must keep the navigation guard and never inherit “Saved”.
  let revision=0
  function markEdited(){
    revision++
    dirty=true
    status.classList.remove('error')
    status.textContent=t('Unsaved changes','尚未保存')
  }
  form.addEventListener('input',markEdited)
  form.addEventListener('submit', async event => {
    event.preventDefault()
    if (busy) return
    if (Number(retention.value) < savedDays &&
      !confirm(t('Saving will permanently delete records older than the new retention period. Continue?', '保存后将永久清理超出新保留期的记录。继续保存？'))) return
    busy = true
    const headers={'Content-Type':'application/json','X-DSH-Fuel':'1'}
    if(Number.isSafeInteger(baseRevision))headers['X-Fuel-Settings-Revision']=String(baseRevision)
    const submitted=revision
    save.setAttribute('aria-busy','true')
    status.classList.remove('error')
    status.textContent=t('Saving…','正在保存…')
    try {
      const budgets = Object.fromEntries(budgetInputs.map(({ scope, token, money }) => [scope, {
        tokens: token.value === '' ? undefined : Number(token.value),
        usd: money.value === '' ? undefined : Number(money.value),
      }]))
      const response = await fetch('dsh-fuel/api', { method: 'PUT', headers,
        signal:AbortSignal.timeout(10000),body: JSON.stringify({ mode: mode.value, retentionDays: Number(retention.value), budgets,
          pricing: { version: version.value, routes: editor.read() } }) })
      if(response.status===409){
        let detail = null
        try { detail = await response.json() } catch {}
        reload.classList.add('attention')
        status.classList.add('error')
        status.textContent = detail?.reason === 'retention_shorten_requires_revision'
          ? t('Reload required before shortening retention. Draft retained and history preserved.',
              '缩短保留天数前需先同步最新设置。本页草稿与历史记录均已保留，请点击「重新载入设置」。')
          : t('Settings changed elsewhere. Draft retained. Reload to review the latest settings.',
              '其他窗口已更改设置。本页草稿已保留，请重新载入后核对。')
        return
      }
      if (!response.ok) throw new Error('settings')
      reload.classList.remove('attention')
      state.settings = await response.json()
      savedDays=state.settings.retentionDays
      checkDays()
      if(response.headers.has('X-Fuel-Settings-Revision')){
        baseRevision=Number(response.headers.get('X-Fuel-Settings-Revision'))
        state.settingsRevision=baseRevision
      }
      status.classList.remove('error')
      updateCoverage()
      dirty = revision!==submitted
      status.textContent = dirty ? t('New edits not saved','新改动尚未保存') : t('Saved locally', '已保存在本机')
    } catch (error) {
      status.classList.add('error')
      const detail=form.querySelector('[data-island=rates]')
      if (['duplicate','route'].includes(error.message)) {
        detail.open=true
        islandState.set('rates',true)
      }
      status.textContent = error.message === 'duplicate' ? t('Duplicate model · ','模型重复 · ')+error.cause : error.message === 'route' ? t('Use a unique provider/model for each row.', '请检查供应商/模型格式，确保每行名称唯一。') : t('Save not confirmed. Edits are still here. Check the connection and retry.', '尚未确认保存成功，填写内容已保留。请检查本机连接后重试。')
    }
    finally { busy = false; save.removeAttribute('aria-busy') }
  })
  const observed = [...new Set([...data.activity.routes,...data.models.map(m=>m.model)])]
  const summary = el('p')
  const coverageFill = el('i')
  const coverageMeter = add(el('div', null, 'coverage-meter'), add(el('div', null, 'coverage-bar'), coverageFill))
  const missingChips = el('div', null, 'missing-routes')
  function updateCoverage(){
    const missing = observed.filter(name => !Object.hasOwn(state.settings.pricing.routes, name))
    const coverage = observed.length - missing.length
    const ratio = observed.length ? Math.round((coverage / observed.length) * 100) : 0
    coverageFill.style.width = ratio + '%'
    coverageMeter.hidden = !observed.length
    summary.textContent=observed.length
      ?t('Models priced: ','已配置费率模型：')+coverage+' / '+observed.length+' ('+ratio+'%)'
      :t('No models observed yet','尚未检测到模型调用')
    missingChips.replaceChildren()
    missingChips.hidden = !missing.length
    if (missing.length) {
      missingChips.append(el('small', t('Quick add unpriced: ', '一键补齐未配费率：')))
      for (const routeName of missing.slice(0, 6)) {
        missingChips.append(action('+ ' + routeName, 'quick-' + routeName, () => {
          const ratesEl = $('[data-island=rates]')
          if (ratesEl) { ratesEl.open = true; islandState.set('rates', true) }
          editor.quickAdd(routeName)
          ratesEl?.scrollIntoView({ block: 'nearest' })
        }, 'chip'))
      }
    }
  }
  updateCoverage()
  const description = add(el('div',null,'method'),summary,
    action(t('Manage rates','管理费率明细'),'manage-rates',()=>{
      const rates = $('[data-island=rates]')
      rates.open=true;islandState.set('rates',true);rates.scrollIntoView({block:'center'})
    }))
  coveragePanel.append(description, coverageMeter, missingChips, presetChips)
  return [form,
    island('privacy', t('Privacy and compatibility', '隐私与兼容性'), el('p',
      t('Metrics and fingerprints stay local by default. Optional task memory saves short excerpts of answers locally. Reused excerpts enter the model context. Original history stays in Harness.',
        '默认在本机存储统计和指纹。开启任务记忆后会在本机保存回答片段，复用的片段会进入模型上下文。原始历史保留在 Harness。')))]
}

let upgradePlan = 'pro'
let billingCycle = 'annual'
const SUB_ICONS = {
  sparkle: 'M12 3l1.8 4.9L18.7 9.7l-4.9 1.8L12 16.4l-1.8-4.9L5.3 9.7l4.9-1.8L12 3zM18.5 16l.8 1.9 1.9.8-1.9.8-.8 1.9-.8-1.9-1.9-.8 1.9-.8.8-1.9z',
  cube: 'M12 2l8.5 4.8v10.4L12 22l-8.5-4.8V6.8L12 2zm0 9.6l8.3-4.7M12 11.6V22m0-10.4L3.7 6.9',
  building: 'M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16M16 11h2a2 2 0 0 1 2 2v8M2 21h20M8 7h4M8 11h4M8 15h4',
  gauge: 'M12 14l3.8-3.8M3.4 18.8a10 10 0 1 1 17.2 0',
  chart: 'M3 17l6-6 4 4 8-8M17 7h4v4',
  flame: 'M12 2.5c.6 3.5-2 5.4-2 8.4a4 4 0 1 0 8 0c0-2-1-3.5-2-5-1 1.9-2.4 2.4-4-.5V2.5z',
  code: 'M16 18l6-6-6-6M8 6l-6 6 6 6',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 1 1 8 0v4',
  brain: 'M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zm0 5a4 4 0 1 0 0 8 4 4 0 0 0 0-8z',
  git: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
  users: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75',
  key: 'M21 2l-2 2m-7.6 7.6a5.5 5.5 0 1 1-7.8 7.8 5.5 5.5 0 0 1 7.8-7.8zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4',
  api: 'M9 3v5m6-5v5M5 8h14v3a7 7 0 0 1-14 0V8zm7 10v3',
  shield: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zm-3-10l2 2 4-4',
  cpu: 'M4 4h16v16H4zM9 9h6v6H9zM9 1v3m6-3v3M9 20v3m6-3v3M20 9h3m-3 6h3M1 9h3m-3 6h3',
  up: 'M12 19V5m-6 6l6-6 6 6',
}
function subIcon(name, size = 18) {
  return add(svg('svg', {
    viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true',
  }), svg('path', { d: SUB_ICONS[name] ?? SUB_ICONS.sparkle }))
}

function proView(data) {
  const upgraded = Boolean(licenseState?.upgraded || licenseState?.pendingTicket?.tier)
  const pendingInfo = licenseState?.upgradedInfo ?? licenseState?.pendingTicket

  const focusActivation = (plan) => {
    upgradePlan = plan
    if (plan === 'enterprise') islandState.set('pro-details', true)
    render(true)
    requestAnimationFrame(() => {
      const box = $('#license-activation-box')
      box?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      box?.querySelector('input')?.focus({ preventScroll: true })
    })
  }

  const subHead = add(el('section', null, 'sub-head'),
    el('h1', t('Choose your FUEL plan', '选择你的 FUEL 方案')),
    el('p', t('Independent third-party local efficiency & BYOK routing tool (not affiliated with DeepSeek). Open-source Free edition with 1-click online upgrade to Pro.', '独立第三方本地效率与 BYOK 路由工具（非 DeepSeek 官方出品）。当前为开源 Free 版，支持一次性激活码联网自动升级至 Pro。')))

  const buildCard = ({ cls, iconName, name, badge, price, unit, tagline, ctaLabel, ctaCls, ctaKey, onCta, features }) => {
    const featList = el('ul', null, 'sub-features')
    for (const [fIcon, boldText, restText] of features) {
      const textBox = el('div', null, 'sub-feat-text')
      textBox.append(el('b', boldText))
      if (restText) textBox.append(document.createTextNode(' ' + restText))
      featList.append(add(el('li', null, 'sub-feat'), add(el('span', null, 'sub-feat-icon'), subIcon(fIcon, 17)), textBox))
    }
    return add(el('section', null, 'sub-card' + (cls ? ' ' + cls : '')),
      add(el('div', null, 'sub-card-top'),
        add(el('div', null, 'sub-plan-title'), add(el('span', null, 'sub-plan-icon'), subIcon(iconName, 18)), el('span', name)),
        el('span', badge, 'sub-badge')),
      add(el('div', null, 'sub-price-row'),
        el('span', price, 'sub-price'),
        el('span', unit, 'sub-price-unit')),
      el('p', tagline, 'sub-tagline'),
      action(ctaLabel, ctaKey, onCta, 'sub-cta ' + ctaCls),
      el('div', null, 'sub-divider'),
      featList)
  }

  const buyUrl = typeof licenseState?.buyUrl === 'string' ? licenseState.buyUrl.trim() : ''
  const cards = add(el('div', null, 'sub-cards'),
    buildCard({
      cls: '',
      iconName: 'cube',
      name: 'Free',
      badge: upgraded ? t('Free Forever', '永久免费') : t('Current plan', '当前方案'),
      price: t('$0', '¥0'),
      unit: t('/ month · Open source', '/ 月 · 开源永久免费'),
      tagline: t('Clear visibility into every Token and cost — see where money goes at a glance.',
        '看到就好：实时看清每次调用、缓存命中、预算风险与双币费用估算。'),
      ctaLabel: t('Your current plan', '当前使用版本'),
      ctaCls: 'is-current',
      ctaKey: 'tier-cta-free',
      onCta: () => goTo(TAB_OVERVIEW),
      features: [
        ['gauge', t('Real-time Token & dual-currency cost', '实时 Token 与双币费用监控'), t('— CNY ¥ / USD $ + official presets', '· 人民币/美元切换与官方账号参考价')],
        ['chart', t('Forecast & budget risk alerts', '消耗预测与预算预警'), t('— spike detection & What-If', '· 尖峰检测与预算试算')],
        ['flame', t('Session timeline & cache diagnostics', '会话诊断与缓存分析'), t('— Token flame graph & drop alerts', '· 调用时间线与火焰图')],
        ['code', t('Local code focus & read reuse', '代码按需精读'), t('— TS/Python targeted excerpts', '· TS/Python 精准截取与同回合复用')],
        ['lock', t('100% local SQLite privacy', '100% 本机隐私存储'), t('— zero cloud prompt upload', '· 本地 SQLite，零对话上传')],
      ],
    }),
    buildCard({
      cls: 'is-popular',
      iconName: 'sparkle',
      name: 'Pro',
      badge: t('One-time buyout', '一次性买断'),
      price: t('$29', '¥199'),
      unit: t('one-time · perpetual license', '一次性买断 · 永久授权'),
      tagline: t('Built to save Tokens — RTK-grade log compactor, local BYOK API routing, 14-dim auto model router, full docs & 1-on-1 onboarding.', '三大核心省钱能力：省 Token 引擎 + 纯本地 API 路由 + 自动分配模型，附完整文档指导与 1 对 1 专属指导。'),
      ctaLabel: upgraded ? t('Pro Installed · Restart Harness', 'Pro 已安装 · 请重启生效')
        : buyUrl ? t('Buy Pro (One-time) →', '购买 Pro 激活码 →')
        : t('Buy Pro (One-time) / Enter Code', '购买 / 输入激活码升级 Pro'),
      ctaCls: 'is-primary',
      ctaKey: 'tier-cta-pro',
      onCta: () => {
        if (buyUrl) window.open(buyUrl, '_blank', 'noopener,noreferrer')
        else focusActivation('pro')
      },
      features: [
        ['brain', t('FUEL Token-Saving Engine', 'FUEL 省 Token 引擎'), t('Smart terminal/test/failure-log denoising (keeps full error stack), search compaction & loop guard', '终端/测试/失败日志智能降噪（保堆栈去冗余）、搜索结果精简与防空转')],
        ['api', t('Local BYOK API Routing & Model Manager', '纯本地 API 路由与模型管理'), t('19 domestic/global/local gateway presets, per-model chat test, 1-click Harness/Claude/Codex sync', '19 个国内外及开源本地预设、单模型实测，一键接入 Harness/Claude/Codex')],
        ['git', t('14-Dim Auto Model Router (fuel/auto)', '自动分配模型（14 维复杂度路由）'), t('Routes simple/background calls to cheap fast models & complex edits to coding/reasoning models (Eco/Balanced/Quality)', '按 6 档任务自动分配低价/编程/推理模型，支持省钱/均衡/质量三档与离线模拟')],
        ['users', t('Full Docs & 1-on-1 Personal Guidance', '完整文档指导 + 1 对 1 专属指导'), t('Step-by-step setup guides, rate & routing playbooks, plus 1-on-1 configuration assistance', '提供完整配置与调优文档指导，并包含 1 对 1 专属接入与排障指导')],
      ],
    }),
    buildCard({
      cls: 'is-enterprise',
      iconName: 'building',
      name: 'Enterprise',
      badge: t('TBD', '待定'),
      price: t('Contact us', '联系我们'),
      unit: t('Pricing TBD · Custom scope', '方案待定 · 按需定制'),
      tagline: t('Manage people, Tokens and security — org/dept/PC quotas, outbound DLP leak guard, signed policy push & custom 1-on-1 onboarding.', '管人、管 Token、管安全：组织部门与成员电脑配额分摊、出网敏感防泄漏、签名策略下发、防篡改审计与专属 1 对 1 部署指导。'),
      ctaLabel: t('Contact us / Activate key', '联系我们 / 激活企业密钥'),
      ctaCls: 'is-ent',
      ctaKey: 'tier-cta-ent',
      onCta: () => focusActivation('enterprise'),
      features: [
        ['building', t('Org directory, LAN pairing & CSV allocation', '管人管预算 · 组织并联与分摊'), t('Departments, member devices, quotas, LAN/offline sync & CSV cost export', '部门/项目/成员电脑配额、局域网与异地离线并联及成本表导出')],
        ['shield', t('Outbound DLP security guard', '管安全 · 出网防泄漏守卫'), t('Warn, redact or block API keys, PEM private keys, DB URLs & custom terms', '自动识别并告警/脱敏/拦截 API Key、私钥、数据库连接串与企业敏感词')],
        ['key', t('Signed central policy & SHA-256 audit chain', '签名策略下发与防篡改审计链'), t('HMAC-SHA256 signed allowlist/DLP policy bundles + tamper-evident audit log', '主控机一键签发模型白名单与安全策略包，SHA-256 链式防篡改校验')],
        ['users', t('Dedicated onboarding & 1-on-1 enterprise guidance', '企业文档与 1 对 1 专属部署指导'), t('Custom rollout documentation, quota planning & dedicated technical guidance', '提供企业级落地文档、配额规划与 1 对 1 专属技术指导')],
      ],
    }))

  const licBox = el('section', null, 'license-box' + (upgraded ? ' is-active' : ''))
  licBox.id = 'license-activation-box'
  if (upgraded) {
    licBox.append(
      add(el('div', null, 'license-head'),
        add(el('div'),
          el('h2', t('FUEL Pro Installed · Restart Harness', '✓ 激活成功！已自动下载校验并安装 FUEL Pro')),
          el('p', t('✓ Activated! FUEL Pro has been downloaded, SHA-256 verified, and installed. Please restart DeepSeek Harness to unlock all Pro features!', '✓ 激活成功！已自动下载校验并安装 FUEL Pro，请重启 DeepSeek Harness 即可使用全部 Pro 功能！')))),
      add(el('div', null, 'license-meta'),
        add(el('span'), document.createTextNode(t('Organization: ', '授权组织：')), el('strong', pendingInfo?.org ?? '—')),
        add(el('span'), document.createTextNode(t('Tier: ', '版本：')), el('strong', String(pendingInfo?.tier ?? 'pro').toUpperCase())),
        add(el('span'), document.createTextNode(t('Machine ID: ', '本机指纹：')), el('strong', licenseState?.machineHint ?? '—'))),
      el('small', proActMsg || t('✓ Activated! FUEL Pro downloaded, verified, and installed. Please restart DeepSeek Harness to unlock all Pro features!', '✓ 激活成功！已自动下载校验并安装 FUEL Pro，请重启 DeepSeek Harness 即可使用全部 Pro 功能！'), 'save-status'))
  } else {
    const keyInput = el('input')
    keyInput.type = 'text'
    keyInput.value = proKeyDraft
    keyInput.disabled = proActBusy
    keyInput.dataset.key = 'license-key-input'
    keyInput.placeholder = t('Paste your one-time activation code (FUEL-XXXX-XXXX-XXXX)', '粘贴一次性激活码（FUEL-XXXX-XXXX-XXXX）')
    keyInput.addEventListener('input', () => { proKeyDraft = keyInput.value })
    const actBtn = action(
      proActBusy ? t('Verifying online and fetching Pro bundle…', '正在联网核销并拉取 Pro 扩展包…') : t('Verify & Auto-Upgrade to Pro', '验证并自动下载升级 Pro'),
      'lic-activate-btn',
      async () => {
        if (proActBusy) return
        const key = keyInput.value.trim()
        if (!key) { proActMsg = t('Please enter an activation code.', '请输入一次性激活码。'); proActErr = true; render(true); return }
        proActBusy = true
        proActMsg = t('Verifying online and fetching Pro bundle…', '正在联网核销并拉取 Pro 扩展包…')
        proActErr = false
        render(true)
        try {
          const r = await fetchFuelJson('dsh-fuel/license', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ op: 'activate', key }) })
          if (r.ok && (r.body?.upgraded || r.body?.ok)) {
            proKeyDraft = ''
            proActMsg = t('✓ Activated! FUEL Pro downloaded, verified, and installed. Please restart DeepSeek Harness to unlock all Pro features!', '✓ 激活成功！已自动下载校验并安装 FUEL Pro，请重启 DeepSeek Harness 即可使用全部 Pro 功能！')
            proActErr = false
            await loadLicense(false)
            chrome()
            render(true)
          } else {
            const reasonMap = {
              invalid_code_format: t('Invalid code format (use FUEL-XXXX-XXXX-XXXX).', '一次性激活码格式应为 FUEL-XXXX-XXXX-XXXX。'),
              invalid_format: t('Invalid activation code format.', '激活码格式无效。'),
              code_not_found: t('Activation code not found. Please check for typos.', '激活码不存在，请核对是否输错字符。'),
              code_already_used: t('This activation code is already bound to another computer (1 device per code). Contact the seller to unbind.', '该激活码已被其他电脑使用（一码一台）。如需换机请联系卖家解绑。'),
              code_revoked: t('This activation code has been revoked.', '该激活码已被停用或拉黑。'),
              code_expired: t('This activation code has expired.', '该激活码已过有效期。'),
              sha256_mismatch: t('Downloaded Pro bundle SHA-256 verification failed. Installation aborted.', 'Pro 安装包完整性校验失败（SHA-256 不一致），已中止安装。'),
              network_error: t('Cannot reach activation server. Check your network and retry.', '无法连接云端激活服务器，请检查网络后重试。'),
              bundle_unavailable: t('Pro bundle is currently unavailable on the server.', '云端暂未上传 Pro 安装包，请联系卖家确认。'),
              download_failed: t('Failed to download Pro bundle. You can retry on this same PC.', '拉取 Pro 安装包超时，同一台电脑可重新点击激活重试。'),
              dsh_cli_not_found: t('Pro bundle downloaded and verified, but dsh CLI was not detected automatically.', '已校验并下载 Pro 安装包，但未自动检测到 dsh CLI。'),
              auto_install_failed: t('Pro bundle downloaded and verified, but automatic install failed. Close Harness and retry.', 'Pro 安装包已下载并校验，但自动覆盖安装失败，请关闭 Harness 后重试。'),
              machine_mismatch: t('This ticket is bound to another computer.', '该授权凭证已绑定其他电脑，无法在本机使用。'),
              invalid_signature: t('Signature verification failed.', '数字签名校验失败，凭证无效或被篡改。'),
              expired: t('This license has expired.', '该授权凭证已过期。'),
              invalid_claims: t('License payload claims are invalid.', '授权声明内容无效。'),
            }
            proActMsg = reasonMap[r.body?.error] || r.body?.message || t('Activation failed. Please verify your code and retry.', '激活失败，请检查激活码后重试。')
            proActErr = true
            render(true)
          }
        } finally {
          proActBusy = false
        }
      },
      'btn-primary'
    )
    actBtn.disabled = proActBusy
    licBox.append(
      add(el('div', null, 'license-head'),
        add(el('div'),
          el('h2', t('Activate One-Time Code & Auto-Upgrade to Pro', '输入一次性激活码 · 自动联网升级至 Pro')),
          el('p', t('Paste the one-time activation code you received after purchase (FUEL-XXXX-XXXX-XXXX). After online verification and machine binding, Pro will be downloaded, verified, and installed automatically.', '粘贴您购买后收到的一次性激活码（FUEL-XXXX-XXXX-XXXX），联网核销绑定本机后将自动下载校验并升级至 Pro')))),
      add(el('div', null, 'license-row'), keyInput, actBtn),
      el('small', proActMsg, 'save-status' + (proActErr ? ' error' : '')))
  }

  const yes = () => el('span', '✓', 'tier-yes')
  const no = () => el('span', '—', 'tier-no')
  const rows = [
    [t('Real-time Token metering, CNY/USD display & official rate presets', '实时 Token 监控、双币展示与官方账号参考价'), yes(), yes(), yes()],
    [t('Forecast, What-If & cache drop analysis', '消耗预测、试算与缓存掉点分析'), yes(), yes(), yes()],
    [t('Call timeline, Token flame graph & diagnostics', '调用时间线、Token 火焰图与会话诊断'), yes(), yes(), yes()],
    [t('Local code focus & repeat-read reuse', '代码按需精读与同回合重复读复用'), yes(), yes(), yes()],
    [t('RTK-grade Token-saving engine (test/failure log denoising, search trim & loop guard)','FUEL 省 Token 引擎（终端/失败日志智能降噪、搜索精简与防空转）'),no(),yes(),yes()],
    [t('Local BYOK API routing, model manager & multi-client 1-click sync','纯本地 API 路由、内联模型管理与多客户端一键切换'),no(),yes(),yes()],
    [t('14-dim automatic model router (Eco/Balanced/Quality) & offline simulator','自动分配模型（14 维复杂度路由、三档策略与离线模拟）'),no(),yes(),yes()],
    [t('Complete setup documentation & 1-on-1 personal guidance','完整配置调优文档指导 + 1 对 1 专属指导'),no(),yes(),yes()],
    [t('Optional REUSE Engine & model fingerprint comparison','可选 REUSE 引擎与模型指纹验真'),no(),yes(),yes()],
    [t('Department/member quotas, PC pairing & cost allocation CSV','部门/成员配额、电脑并联与开支分摊导出'),no(),no(),yes()],
    [t('Outbound DLP security guard (warn / redact / block)','企业出网安全守卫（敏感密钥告警/脱敏/拦截）'),no(),no(),yes()],
    [t('Signed central policy push & SHA-256 hash-chain audit','签名策略包集中下发与 SHA-256 防篡改审计链'),no(),no(),yes()],
  ]
  const tTotals = data.activity?.totals
  const copyFeedback = el('small', '', 'save-status')
  const installCmd = 'dsh plugin --profile desktop add ./dsh-fuel-free-1.0.1.tgz'
  const detailsIsland = island('pro-details', t('Compare features and review upgrade steps','功能对比与升级步骤'),
    add(el('div', null, 'pro-compare'), table([t('Capability', '功能维度'), 'Free', 'Pro', 'Enterprise'], rows)),
    add(el('div', null, 'upgrade-steps'),
      add(el('div', null, 'upgrade-step'),
        el('span','01 · BASELINE','pipe-num'),
        el('strong',t('Record usage','记录当前用量')),
        el('p',t('Keep a baseline from a completed task.','导出已完成任务的用量，留作对照。')),
        action(t('Optional: Export Usage Baseline', '可选：导出本机脱敏用量参考（' + fmt(tTotals?.callCount ?? 0) + ' 次）'), 'desk-export-eval', () => {
          downloadFile(`fuel-${upgradePlan}-baseline-${period}.json`, JSON.stringify({ targetPlan: upgradePlan, ...buildAnonymizedReport(data) }, null, 2), 'application/json;charset=utf-8')
          copyFeedback.textContent = t('Exported.', '已导出。')
        }, 'btn-secondary')),
      add(el('div', null, 'upgrade-step'),
        el('span','02 · INSTALL','pipe-num'),
        el('strong',t('Back up before installing','安装前备份')),
        el('p',t('Verify the package and profile before use.','先确认安装包版本和目标配置，备份现有配置与数据。')),
        el('div', installCmd, 'code-snippet'),
        action(t('Copy Install Command', '复制本地升级命令'), 'desk-copy-cmd', async () => {
          try { await navigator.clipboard.writeText(installCmd); copyFeedback.textContent = t('Copied.', '已复制。') } catch {}
        }, 'btn-secondary')),
      add(el('div', null, 'upgrade-step'),
        el('span','03 · COMPARE','pipe-num'),
        el('strong',t('Measure net change','比较净消耗')),
        el('p',t('Compare equal work including retries.','在相同起点用新会话执行同一任务。验收通过后，比较含重试在内的总 Token 和实际账单。命中次数不能换算成省下的钱。')),
        copyFeedback)))

  const qr = el('img', null, 'contact-qr')
  qr.src = 'dsh-fuel/contact-qr.png'
  qr.alt = t('Contact us QR code', '联系我们二维码')
  qr.loading = 'lazy'
  const contactBox = island('contact-qr', t('Contact us · Scan the QR code', '联系我们 · 扫描二维码'),
    add(el('div', null, 'contact-body'), qr,
      el('p', t('Questions about Free, Pro or Enterprise? Scan to contact us.', 'Free、Pro 或企业版咨询，请扫码联系我们。'))))
  contactBox.classList.add('contact-box')
  licBox.append(contactBox)
  return [subHead, cards, add(el('div', null, 'sub-bottom'), licBox, detailsIsland)]
}

const views = [overview, profiler, cacheView, settingsView, proView]
// Keep the last good view visible during a short outage. Never show a
// cached answer if the user has just changed the period, model or turn.
let lastReceived = null
function connectionNotice() {
  const old=$('#fuel-offline')
  if(connection!=='offline'){old?.remove();return}
  if(old && old.lang===(zh?'zh':'en'))return
  old?.remove()
  const box=el('div')
  box.lang=zh?'zh':'en'
  box.id='fuel-offline'
  const note=el('p',lastReceived
    ? t('Last update: ','上次更新：')+time(lastReceived)+t('. Automatic retry is on.','。正在自动重连。')
    : t('No local data received. Retrying automatically.','尚未收到本机数据，正在自动重连。'))
  note.setAttribute('role','status')
  const retry=action(t('Retry','重试'),'retry',async()=>{
    if(refreshing)return
    retry.setAttribute('aria-busy','true')
    try {await refresh()} finally {retry.removeAttribute('aria-busy')}
  })
  box.append(note,retry)
  $('#content').before(box)
}
function offlineHelp(){
  return el('p',desktopHost
    ? t('Reopen FUEL from the Harness sidebar. If that fails, restart the app.', '请从 Harness 侧栏重新打开 FUEL。如仍未连接，请重启桌面应用。')
    : t('Check that Harness Web is running. Open FUEL from its local sidebar.', '请确认 Harness Web 正在运行，从本机页面的侧栏重新打开 FUEL。'),'offline')
}


function setConnection(next) {
  connection = next
  connectionNotice()
  if (next === 'offline') {
    const live = $('.run-state[data-live]')
    if (live) {
      live.textContent = t('Disconnected · last snapshot','已断开 · 上次快照')
      delete live.dataset.live
    }
  }
  const label = {
    connecting: t('Connecting', '连接中'),
    online: t('Connected', '本机已连接'),
    offline: t('Local host unavailable', '无法连接本地主机'),
  }[next]
  const status = $('#status')
  if (status.textContent !== label) status.textContent = label
  status.classList.toggle('unavailable', next === 'offline')
}
function goTo(index) {
  if (tab === index || busy) return
  if (dirty && !confirm(t('Discard unsaved settings?', '放弃尚未保存的设置？'))) return
  tab = index
  dirty = false
  chrome()
  render(true)
  window.scrollTo(0,0)
  const focusTarget = tab === TAB_SETTINGS ? $('#settings-btn')
    : tab === TAB_PRO ? $('#pro-btn')
    : $('#tabs [aria-current]')
  focusTarget?.focus({preventScroll:true})
}
function periodControls() {
  $('#filters').hidden = tab !== TAB_OVERVIEW
  const entries = [['day',t('Today','今日')],['month',t('This month','本月')],['all',t('All retained','全部')]]
  mountGlassTabs($('#periods'),entries,period,value=>{
    if (period === value) return
    pageIndex = 0
    bucketFilter = ''; issuesOnly = false
    period = value
    periodControls()
    render()
    void refresh()
  },t('Usage period','统计周期'),'period')
}
function chrome() {
  document.documentElement.lang = zh ? 'zh-CN' : 'en'
  const narrow = matchMedia('(max-width:550px)').matches
  const upgraded = Boolean(licenseState?.upgraded || licenseState?.pendingTicket?.tier)
  const proLabel = upgraded
    ? (narrow ? t('Restart', '重启') : t('Pro Installed', 'Pro 已安装'))
    : (narrow ? t('Pro', '升级') : t('Upgrade', '升级方案'))
  const planHost=$('#pro-control')
  const planButton=planHost.querySelector('#pro-btn')??el('button')
  planButton.id='pro-btn'
  planButton.type='button'
  planButton.textContent=proLabel
  planButton.setAttribute('aria-label',upgraded?t('Pro installed, restart required','Pro 已安装，请重启生效'):t('Upgrade plan','升级套餐'))
  if(tab===TAB_PRO)planButton.setAttribute('aria-current','page')
  else planButton.removeAttribute('aria-current')
  planButton.onclick=()=>goTo(TAB_PRO)
  if(!planButton.parentNode)planHost.append(planButton)
  mountGlassButton($('#settings-control'), t('Settings', '设置'), {
    id: 'settings-btn',
    size: 'sm',
    className: 'glass-set-btn',
    'aria-current': tab === TAB_SETTINGS ? 'page' : undefined,
    'aria-label': t('Settings', '设置中心'),
    onClick: () => goTo(TAB_SETTINGS),
  })
  mountGlassButton($('#locale-control'),zh?'EN':'中文',{
    id:'language',size:'sm',onClick:changeLanguage,'aria-label':zh?'Switch to English':'切换到中文'
  })
  const baseTabs = [
    [String(TAB_OVERVIEW), zh && matchMedia('(max-width:700px)').matches ? '概览' : t('Overview', '概览'), t('Overview', '概览')],
    [String(TAB_SESSIONS), zh && matchMedia('(max-width:700px)').matches ? '会话' : t('Sessions', '会话分析'), t('Sessions', '会话分析')],
    [String(TAB_CACHE), zh && matchMedia('(max-width:700px)').matches ? '缓存' : t('Cache', '缓存分析'), t('Cache', '缓存分析')],
  ]
  const navActive = tab <= TAB_CACHE ? String(tab) : ''
  mountGlassTabs($('#tabs'), baseTabs, navActive, value => goTo(Number(value)), t('Fuel pages', 'Fuel 页面'), 'index')
  periodControls()
  const pageHead = $('.page-head')
  if (pageHead) pageHead.hidden = tab === TAB_PRO
  $('#title').textContent = t(...names[tab])
  scope.hidden = tab !== TAB_SESSIONS && tab !== TAB_CACHE
  setConnection(connection)
  requestAnimationFrame(()=>{
    const item=$('#tabs [aria-current="page"]')
    if(item && item.getBoundingClientRect().right>innerWidth)item.scrollIntoView({block:'nearest', inline:'nearest'})
  })
  $('#session-label').textContent = t('Session', '会话')
  $('#turn-label').textContent = t('Turn', '回合')
}
function render(force = false) {
  deferredRender=false
  $('#content').dataset.page = tab
  if (!state) {
    $('#content').replaceChildren(connection==='offline'?offlineHelp():empty(t('Connecting to Harness…','正在连接 Harness…')))
    return
  }
  $('#fixture').hidden = !state.fixture
  $('#fixture').textContent = t('Simulated usage', '模拟用量')
  const latestSession = t('Latest','最新') + (state.session && !chosenSession ? ' · '+state.session.slice(0,7) : '')
  const selectionKey = [state.session,state.turn].join(':')
  if (selectionKey !== scope.dataset.selection) {
    selectedId=''; selectedKind='all'; whatIf=null; scope.dataset.selection=selectionKey
  }
  if (document.activeElement !== $('#session')) {
    options($('#session'), [['', latestSession], ...[...new Set([chosenSession, ...state.sessions].filter(Boolean))].map(value => [value, value.slice(0, 10)])], chosenSession)
  }
  if (document.activeElement !== $('#turn')) {
    options($('#turn'), [['', t('Latest', '最新')+(state.turn && !chosenTurn ? ' #'+state.turn : '')], ...state.turns.map(value => [String(value), value === 0 ? t('Auxiliary','辅助调用') : '#' + value])], chosenTurn)
  }
  if (tab === TAB_SETTINGS && !force && $('#content').querySelector('form')) {
    $('#content form').dispatchEvent(new Event('usage-refresh'))
    return
  }
  const content = $('#content')
  const key = document.activeElement?.dataset.key
  const opened = document.activeElement?.closest('details')?.dataset.island
  const fresh=!state.sessions.length && !state.activity?.totals?.callCount && !modelFilter
  $('#filters').hidden = tab !== TAB_OVERVIEW || fresh
  scope.hidden = (tab !== TAB_SESSIONS && tab !== TAB_CACHE) || fresh
  const pending = (tab === TAB_SESSIONS || tab === TAB_CACHE) && ((chosenSession && state.session !== chosenSession) ||
    (chosenTurn && String(state.turn) !== chosenTurn))
  content.replaceChildren(...(pending ? [empty(t('Loading session…', '正在加载会话…'))] : fresh && tab <= TAB_CACHE ? firstRun(state) : views[tab](state)))
  const tips=[
    ['Select a period and inspect unpriced calls before reading cost.','选时间范围，先检查未定价调用，再看费用估算。'],
    ['Select a session and turn, then inspect large calls in the flame graph.','选会话和回合，点火焰图中的长条查大额调用。'],
    ['Inspect repeated reads and compare cache usage per turn.','逐回合检查重复读取与缓存用量。缓存命中仍可能收费。'],
    ['Set rates first, then configure budgets and save.','先设费率，再配置预算与优化模式并保存。'],
    ['Compare included tools and extra charges before activating.','激活前请核对包含的工具和需另付的模型费用。']]
  content.prepend(el('p',t(...tips[tab]),'method'))
  if (key) content.querySelector('[data-key="'+CSS.escape(key)+'"]')?.focus({preventScroll:true})
  else if (opened) content.querySelector('[data-island="'+opened+'"] > summary')?.focus({preventScroll:true})
}
async function refresh() {
  if (refreshing) return
  clearTimeout(refreshTimer)
  refreshing = true
  const query = new URLSearchParams({ session: chosenSession, turn: chosenTurn, period, model:modelFilter, bucket:bucketFilter })
  const scopeChanged = () => query.get('session') !== chosenSession || query.get('turn') !== chosenTurn || query.get('period') !== period || query.get('model') !== modelFilter || query.get('bucket') !== bucketFilter
  try {
    const headers={'X-DSH-Fuel':'1'}
    if(connection==='online' && state && revisionScope===query.toString() && lastRevision && !$('#content [data-loading]'))headers['X-Fuel-Revision']=lastRevision
    const response = await fetch('dsh-fuel/api?' + query, { signal: AbortSignal.timeout(10000), headers })
    if(scopeChanged())return
    if(response.status===204 && headers['X-Fuel-Revision'] && response.headers.get('X-Fuel-Revision')===lastRevision){
      intervalMs=state.running?1200:Math.min(4800,intervalMs*2)
      lastReceived=Date.now()
      refreshElapsed()
      return
    }
    if (!response.ok) throw new Error('unavailable')
    const next = await response.json()
    if (scopeChanged()) return
    // The rolling retention cutoff moves even when all reported values are unchanged.
    const signature = JSON.stringify(next, (key,value) => key === 'since' ? undefined : value)
    const sameScope=revisionScope===query.toString()
    revisionScope=query.toString()
    lastRevision=response.headers.get('X-Fuel-Revision')
    const unchanged = sameScope && connection === 'online' && signature === lastSnapshot
    intervalMs=next.running || !unchanged ? 1200 : Math.min(4800,intervalMs*2)
    lastReceived=Date.now()
    setConnection('online')
    if (bucketFilter && next.activity.bucket == null) bucketFilter=''
    if (unchanged && !$('#content [data-loading]')){refreshElapsed();return}
    state = next
    if(scrolling && sameScope && !$('#content [data-loading]'))deferredRender=true
    else render()
    lastSnapshot = signature
  } catch (error) {
    if (scopeChanged()) return
    intervalMs=!state && intervalMs===1200?800:Math.min(9600,intervalMs*2)
    setConnection('offline')
    if (tab===0 && state && (state.activity?.model ?? '') !== modelFilter) { render(); return }
    if (!state || state.activity?.period!==period || (chosenSession && chosenSession!==state.session) ||
        (chosenTurn && chosenTurn!==String(state.turn))) {
      if (!$('#content > .offline')) $('#content').replaceChildren(offlineHelp())
    }
  } finally {
    refreshing = false
    if (scopeChanged()) void refresh()
    else scheduleRefresh()
  }
}
function changeLanguage() {
  if (busy) return
  if (dirty && !confirm(t('Discard unsaved settings?', '放弃尚未保存的设置？'))) return
  dirty = false
  zh = !zh
  localStorage.setItem('dsh-fuel-language', zh ? 'zh' : 'en')
  chrome()
  render(true)
}
$('#session').addEventListener('change', event => { chosenSession = event.target.value; chosenTurn = ''; render(); void refresh() })
$('#turn').addEventListener('change', event => { chosenTurn = event.target.value; render(); void refresh() })
$('#route').addEventListener('change',e=>{
  modelFilter=e.target.value
  if(tab===0){
    const pending=empty(t('Loading usage…','正在加载用量…'))
    pending.dataset.loading=''
    pending.setAttribute('role','status')
    $('#content').replaceChildren(pending)
  }
  filterPeriod()
})
adoptTheme()
chrome()
void loadLicense(true)
void refresh()
document.addEventListener('visibilitychange', () => {
  clearTimeout(refreshTimer)
  if(!document.hidden){ intervalMs=1200;void refresh() }
})
window.addEventListener('online', () => {
  if(!document.hidden && connection==='offline'){ intervalMs=1200;void refresh() }
})
for (const select of ['#session', '#turn']) {
  $(select).addEventListener('blur', () => queueMicrotask(() => render()))
}
matchMedia('(max-width:700px)').addEventListener('change',chrome)
matchMedia('(max-width:550px)').addEventListener('change',chrome)
matchMedia('(max-width:500px)').addEventListener('change',chrome)
let resizeFrame
window.addEventListener('resize', () => {
  cancelAnimationFrame(resizeFrame)
  resizeFrame=requestAnimationFrame(()=>{if(tab<=TAB_CACHE && $('#content .chart canvas'))render()})
})
