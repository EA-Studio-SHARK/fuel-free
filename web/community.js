const NOTICE_REVISION = '2027-01-02.2'
const NOTICE_KEY = 'fuel-notice-reviewed'
const make = (tag, text, className) => {
  const node = document.createElement(tag)
  if (text != null) node.textContent = text
  if (className) node.className = className
  return node
}
const append = (node, ...children) => { node.append(...children); return node }
const link = (text, href, className = 'fuel-community-link') => {
  const a = make('a', text, className)
  a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'
  return a
}
const RELEASES = 'https://github.com/EA-Studio-SHARK/fuel-free/releases/latest'
const GROUP = 'https://qm.qq.com/q/CSPSaYGIpi'
function enterprise(t) {
  const box = make('details', null, 'fuel-enterprise')
  const hint = make('p',t('Ask about team budgets, reports or private deployment. Collecting requirements only. No orders or payments.','团队预算、集中报表或私有部署。当前仅征集需求，不接单、不收款。'))
  const template = t('Team size range · platforms · need · expected outcome','团队人数范围 · 使用平台 · 需求场景 · 希望解决的问题')
  const copy = make('button',t('Copy outline','复制需求提纲'),'fuel-community-secondary')
  copy.type='button'
  const message=make('p',t('Use a general example. Never share keys, customer names, private code or logs.','请用脱敏示例，勿发客户名、密钥、私有代码或日志。'),'fuel-community-fine')
  message.setAttribute('role','status')
  copy.onclick=async()=>{try{await navigator.clipboard.writeText(template);message.textContent=t('Outline copied. Review before sharing.','已复制提纲，请脱敏后自行发送。')}catch{message.textContent=template}}
  box.append(make('summary',t('Enterprise · Share a requirement','企业版 · 需求咨询')),hint,
    append(make('div',null,'fuel-community-actions'),copy,link(t('Discuss on QQ ↗','进入 QQ 群咨询 ↗'),GROUP,'fuel-community-primary')),message)
  return box
}
function legalDocuments(t) {
  return [
    ['privacy', t('Privacy & data lifecycle', '隐私与数据说明')],
    ['boundaries', t('Usage boundaries & disclaimer', '使用边界与免责声明')],
    ['license', t('FUEL · MIT license', 'FUEL · MIT 开源许可证')],
    ['inventory', t('Bundled licenses & sources', '随包许可证与来源清单')],
    ['glass', t('Liquid Glass & bundled component licenses', 'Liquid Glass 与构建组件许可')],
    ['fingerprint', t('Model fingerprint · MIT license', '模型分词对比组件 · MIT 许可')],
    ['typescript', t('TypeScript · Apache 2.0 license', 'TypeScript · Apache 2.0 许可证')],
    ['third-party', t('Third-party notices', '第三方版权声明')],
  ].map(([id, title]) => {
    const details = make('details', null, 'fuel-legal-document')
    const body = make('pre')
    details.append(make('summary', title), body)
    let loaded = false, loading = false
    details.addEventListener('toggle', async () => {
      if (!details.open || loaded || loading) return
      loading = true; body.textContent = t('Loading local document…', '正在读取随包本地文档…')
      try {
        const res = await fetch('dsh-fuel/legal/' + id, {headers: {'X-DSH-Fuel': '1'}, cache: 'no-store', signal: AbortSignal.timeout(8000)})
        if (!res.ok) throw new Error('HTTP ' + res.status)
        body.textContent = await res.text(); loaded = true
      } catch {
        body.textContent = t('Could not load. Close and expand to retry. The same documents are in the installation package.', '未能读取。收起后展开可重试，安装包中也保留了同一份文档。')
      } finally { loading = false }
    })
    return details
  })
}
export function showWelcome({t, force = false}) {
  if (document.querySelector('#fuel-welcome')) return
  if (!force) {
    try { if (localStorage.getItem(NOTICE_KEY) === NOTICE_REVISION) return } catch {}
  }
  const previousFocus = document.activeElement
  const dialog = make('dialog', null, 'fuel-welcome')
  dialog.id = 'fuel-welcome'; dialog.setAttribute('aria-labelledby', 'fuel-welcome-title')
  const close = make('button', '×', 'fuel-notice-close')
  close.type = 'button'; close.autofocus = true; close.setAttribute('aria-label', t('Read later', '稍后阅读'))
  const dismiss = () => { dialog.close(); dialog.remove(); previousFocus?.focus?.() }
  close.onclick = dismiss
  const title = make('h2', t('Welcome to FUEL', '欢迎使用 FUEL'))
  title.id = 'fuel-welcome-title'
  const intro = append(make('div', null, 'fuel-notice-head'),
    close, title,
    make('p', t('Usage, privacy and community support.', '了解用量与隐私，获取使用帮助。')))
  const body = make('div', null, 'fuel-notice-body')
  const points = [
    [t('Free to use', '免费使用'), t('Personally maintained, MIT open source. No activation, payment or QQ membership required.', '个人维护，MIT 开源。无需激活、付费或加入QQ群。')],
    [t('Know where data goes', '了解数据去向'), t('Local usage records and optional REUSE excerpts are stored on this device while the plugin runs. Reused excerpts enter model context. Optional API requests go to your chosen provider. Public pricing checks may contact the fixed official pricing page.', '插件运行时会在本机留存用量记录及可选 REUSE 片段；复用片段会进入模型上下文。可选 API 请求发送至你配置的服务商，自动价格检查可能访问固定官方价格页。')],
    [t('Costs remain estimates', '费用以服务商账单为准'), t('Model calls may cost money. Missing usage or rates remain unknown. FUEL does not guarantee savings or a spending cap.', '模型调用可能收费。缺失用量或费率显示未知；FUEL 不保证节省，也不保证支出封顶。')],
    [t('Keep credentials private', '保护好密钥和备份'), t('Windows uses DPAPI and macOS uses Keychain for saved API keys; external client files, old backups and other platforms can retain plaintext. Never post keys or private logs in public.', 'Windows 使用 DPAPI，macOS 使用钥匙串保护数据库密钥；外部客户端文件、旧备份及其他系统可能保留明文。不要在群聊或公开反馈中上传密钥和私有日志。')],
  ]
  body.append(...points.map(([heading, text]) => append(make('section', null, 'fuel-notice-point'), make('h3', heading), make('p', text))))
  body.append(append(make('details', null, 'fuel-notice-docs'), make('summary', t('Full notices & licenses · 8 documents', '完整说明与开源许可 · 8 项')), ...legalDocuments(t)))
  const status = make('p', '', 'fuel-notice-status'); status.setAttribute('role', 'status')
  const primary = make('button', t('Got it, open FUEL', '知道了，进入 FUEL'), 'fuel-community-primary')
  primary.type = 'button'
  primary.onclick = () => {
    try { localStorage.setItem(NOTICE_KEY, NOTICE_REVISION) } catch {
      // Storage may be blocked. Dismiss without falsely claiming persistence.
    }
    dismiss()
  }
  const later = make('button', t('Read later', '稍后阅读'), 'fuel-community-secondary')
  later.type = 'button'; later.onclick = dismiss
  const footer = append(make('div', null, 'fuel-notice-footer'),
    make('p', t('This is an information notice, not marketing consent. Review it anytime in Services & community.', '这是说明提示，不代表同意营销。之后可在「服务与社区」随时重看。')),
    status, append(make('div', null, 'fuel-community-actions'), later, primary))
  const {qr,copy,qrStatus} = groupControls(t)
  const community = append(make('aside',null,'fuel-welcome-community'),
    make('h3',t('Services & community','服务与社区')),
    make('p',t('QQ group for setup help and feedback','安装答疑、使用交流与问题反馈')),
    append(make('div',null,'fuel-qr-frame'),qr),
    make('strong','QQ  1139782541'),
    append(make('div',null,'fuel-community-actions'),link(t('Join QQ ↗','加入交流群 ↗'),'https://qm.qq.com/q/CSPSaYGIpi','fuel-community-primary'),copy),
    qrStatus,enterprise(t),link(t('AnyAll website ↗','AnyAll 官网 ↗'),'https://anyall.cc/','fuel-welcome-site'))
  body.prepend(make('h3',t('Privacy & licenses','隐私与开源声明'),'fuel-privacy-heading'))
  dialog.append(intro, append(make('div',null,'fuel-first-grid'),community,body), footer)
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss() })
  document.body.append(dialog); dialog.showModal(); dialog.scrollTop = 0
}
export function communityPage(t) {
  const resource = (title, description, href, onClick) => {
    const row = href ? link('', href, 'fuel-help-row') : make('button', null, 'fuel-help-row')
    if (!href) { row.type = 'button'; row.onclick = onClick }
    row.append(append(make('span', null, 'fuel-help-row-copy'), make('strong', title), make('small', description)), make('span', href ? '↗' : '→', 'fuel-help-row-arrow'))
    return row
  }
  const resources = append(make('section', null, 'fuel-community-card fuel-community-resources'),
    make('h2', t('Help & resources', '使用帮助')),
    enterprise(t),
    resource(t('Check for updates · 1.1.7','查看更新 · 当前 1.1.7'),t('Open the latest GitHub release and compare versions.','在 GitHub 查看最新正式版和更新说明。'),RELEASES),
    resource(t('User guide', '使用指南'), t('Installation, rates, budgets and tool controls.', '安装、费率、预算和节流功能的使用方法。'), t('https://github.com/EA-Studio-SHARK/fuel-free/blob/codex/free-117/docs/guide.en.md','https://github.com/EA-Studio-SHARK/fuel-free/blob/main/docs/user-guide.zh.md')),
    resource(t('Optional feedback','自愿试用回访'),t('Share your experience publicly without private data.','公开反馈安装与使用体验，请勿提交私人信息。'),'https://github.com/EA-Studio-SHARK/fuel-free/issues/new/choose'),
    resource(t('Report a problem', '问题反馈'), t('Check existing issues or submit a reproducible example.', '查看已知问题，或提交可复现的问题与建议。'), 'https://github.com/EA-Studio-SHARK/fuel-free/issues'),
    resource(t('Privacy & open-source notices', '隐私与开源声明'), t('Local data, usage boundaries and bundled licenses.', '查看本机数据处理、使用边界与随包许可证。'), null, () => showWelcome({t, force: true})),
    resource(t('AnyAll website', 'AnyAll 官网'), t('Project updates and related tools.', '了解项目动态和相关工具。'), 'https://anyall.cc/'),
    resource(t('Source & contributions', '源码与贡献'), t('Browse the code and contribute improvements.', '查看源代码、提交改进或参与维护。'), 'https://github.com/EA-Studio-SHARK/fuel-free'))
  const uninstall = make('details', null, 'fuel-uninstall-help')
  uninstall.append(make('summary',t('How to uninstall FUEL','如何卸载 FUEL')),
    make('p',t('Save your work. Reopen the Windows EXE or Mac DMG installer and choose Uninstall FUEL at the bottom left. Confirm to remove the plugin. History, backups and Mac Keychain items remain.', '保存工作，重新打开 Windows EXE 或 Mac DMG 内的安装助手。点击左下角「卸载 FUEL」并确认。卸载后保留历史、备份和 Mac 钥匙串条目。')))
  resources.append(uninstall)
  const {qr,copy,qrStatus} = groupControls(t)
  const group = append(make('section', null, 'fuel-community-card fuel-community-group'),
    make('h2', t('Community', '交流社区')),
    make('p', t('AnyAll FUEL · QQ group', 'AnyAll FUEL 交流群'), 'fuel-community-subtitle'),
    append(make('div', null, 'fuel-qr-frame'), qr),
    make('p', '1139782541', 'fuel-community-number'),
    append(make('div', null, 'fuel-community-actions'), link(t('Join group ↗', '打开入群邀请 ↗'), 'https://qm.qq.com/q/CSPSaYGIpi', 'fuel-community-primary'), copy),
    qrStatus, make('p', t('Optional to join. Never share keys or private logs.', '加群自愿，请勿发送密钥或私有日志。'), 'fuel-community-fine'))
  return communityContent(t, resources, group)
}
function groupControls(t) {
  const qr = make('img', null, 'fuel-community-qr')
  qr.src = 'dsh-fuel/community-qq.jpg'; qr.width = 280; qr.height = 498
  qr.alt = t('AnyAll FUEL QQ group invitation, 1139782541', 'AnyAll FUEL交流群入群二维码，群号1139782541')
  qr.loading = 'eager'
  const qrStatus = make('p', '', 'fuel-notice-status'); qrStatus.setAttribute('role', 'status')
  qr.onerror = () => { qr.hidden = true; qrStatus.textContent = t('Image unavailable. Search QQ group 1139782541 instead.', '图片暂未加载，可在 QQ 搜索群号 1139782541。') }
  const copy = make('button', t('Copy number', '复制群号'), 'fuel-community-secondary'); copy.type = 'button'
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText('1139782541'); qrStatus.textContent = t('Copied: 1139782541', '已复制：1139782541') }
    catch { qrStatus.textContent = t('Copy unavailable. Select the group number above to copy manually.', '暂时无法自动复制，请选中上方群号手动复制。') }
  }
  return {qr,copy,qrStatus}
}
function communityContent(t, resources, group) {
  const about = append(make('section', null, 'fuel-community-about'),
    make('strong', 'FUEL Free'), make('span', t('Personally maintained · MIT open source', '个人维护 · MIT 开源')),
    make('p', t('Personal features are free. Model calls are billed by your provider; estimates do not guarantee savings. Replies depend on maintainer availability.', '个人功能免费，模型调用费由服务商收取。估算不代表账单或节省承诺；反馈按维护者实际时间处理。')))
  return [append(make('div', null, 'fuel-community-page'), append(make('div', null, 'fuel-community-grid'), append(make('div', null, 'fuel-community-main'), resources, about), group))]
}
