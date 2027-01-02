const NOTICE_REVISION = '2027-01-02.1'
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
    make('span', 'FUEL / OPEN SOURCE', 'fuel-community-eyebrow'), close, title,
    make('p', t('Your usage. Your costs. Your choice.', '看清用量与成本，选择由你掌握。')))
  const body = make('div', null, 'fuel-notice-body')
  const points = [
    [t('Free to use', '免费使用'), t('Personally maintained, MIT open source. No activation, payment or QQ membership required.', '个人维护，MIT 开源。无需激活、付费或加入QQ群。')],
    [t('Know where data goes', '了解数据去向'), t('Local usage records and optional REUSE excerpts are stored on this device while the plugin runs. Reused excerpts enter model context. Optional API requests go to your chosen provider. Public pricing checks may contact the fixed official pricing page.', '插件运行时会在本机留存用量记录及可选 REUSE 片段；复用片段会进入模型上下文。可选 API 请求发送至你配置的服务商，自动价格检查可能访问固定官方价格页。')],
    [t('Costs remain estimates', '费用以服务商账单为准'), t('Model calls may cost money. Missing usage or rates remain unknown. FUEL does not guarantee savings or a spending cap.', '模型调用可能收费。缺失用量或费率显示未知；FUEL 不保证节省，也不保证支出封顶。')],
    [t('Keep credentials private', '保护好密钥和备份'), t('Windows database keys use current-user protection; external client files, old backups and other platforms can retain plaintext. Never post keys or private logs in public.', 'Windows 数据库密钥由当前系统用户保护；外部客户端文件、旧备份及其他系统可能保留明文。不要在群聊或公开反馈中上传密钥和私有日志。')],
  ]
  body.append(...points.map(([heading, text]) => append(make('section', null, 'fuel-notice-point'), make('h3', heading), make('p', text))))
  body.append(append(make('div', null, 'fuel-notice-docs'), make('h3', t('Included notices & licenses', '随包说明与开源许可')), ...legalDocuments(t)))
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
    make('p', t('This is an information notice, not marketing consent. Review it anytime in Community & help.', '这是说明提示，不代表同意营销。之后可在「社区与帮助」随时重看。')),
    status, append(make('div', null, 'fuel-community-actions'), later, primary))
  dialog.append(intro, body, footer)
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss() })
  document.body.append(dialog); dialog.showModal(); dialog.scrollTop = 0
}
export function communityPage(t) {
  const hero = make('section', null, 'fuel-community-hero')
  hero.append(make('span', 'ANYALL × FUEL', 'fuel-community-eyebrow'),
    make('h2', t('Build better. Spend with clarity.', '一起把 AI 用得更明白。')),
    make('p', t('Free and open source. Ask questions, share workflows, and help shape what comes next.', '免费开源，持续改进。交流用法、反馈问题，一起打磨更好用的 FUEL。')),
    append(make('div', null, 'fuel-community-actions'),
      link(t('Explore AnyAll ↗', '探索 AnyAll 官网 ↗'), 'https://anyall.cc/', 'fuel-community-primary'),
      link(t('View source ↗', '查看开源项目 ↗'), 'https://github.com/EA-Studio-SHARK/fuel-free', 'fuel-community-secondary')))
  const qr = make('img', null, 'fuel-community-qr')
  qr.src = 'dsh-fuel/community-qq.jpg'; qr.width = 280; qr.height = 498
  qr.alt = t('AnyAll FUEL QQ group invitation, 1139782541', 'AnyAll FUEL交流群入群二维码，群号1139782541')
  qr.loading = 'eager'
  const qrFrame = append(make('div', null, 'fuel-qr-frame'), qr)
  const qrStatus = make('p', '', 'fuel-notice-status'); qrStatus.setAttribute('role', 'status')
  qr.onerror = () => { qr.hidden = true; qrStatus.textContent = t('Image unavailable. Search QQ group 1139782541 instead.', '图片暂未加载，可在 QQ 搜索群号 1139782541。') }
  const copy = make('button', t('Copy group number', '复制群号'), 'fuel-community-primary'); copy.type = 'button'
  copy.onclick = async () => {
    try { await navigator.clipboard.writeText('1139782541'); qrStatus.textContent = t('Copied: 1139782541', '已复制：1139782541') }
    catch { qrStatus.textContent = t('Copy unavailable. Select the group number above to copy manually.', '暂时无法自动复制，请选中上方群号手动复制。') }
  }
  const group = append(make('section', null, 'fuel-community-card fuel-community-group'),
    append(make('div', null, 'fuel-community-card-head'), make('span', t('THE COMMUNITY', '交流与共创'), 'fuel-community-eyebrow'), make('h3', t('AnyAll FUEL community', 'AnyAll FUEL 交流群')), make('p', t('Scan with QQ, or search the group number.', '打开 QQ 扫码，或搜索群号加入。'))),
    qrFrame, make('p', '1139782541', 'fuel-community-number'), append(make('div', null, 'fuel-community-actions'), link(t('Open QQ invitation ↗', '打开QQ群邀请 ↗'), 'https://qm.qq.com/q/CSPSaYGIpi', 'fuel-community-secondary'), copy), qrStatus,
    make('p', t('Optional to join. No API keys, passwords, databases or private logs in the group.', '加群自愿，不影响免费使用。请勿在群内发送密钥、密码、数据库或私有日志。'), 'fuel-community-fine'))
  const notice = make('button', t('Privacy & open-source notices', '隐私与开源声明'), 'fuel-community-secondary'); notice.type = 'button'; notice.onclick = () => showWelcome({t, force: true})
  const resources = append(make('section', null, 'fuel-community-card fuel-community-resources'),
    make('span', t('START HERE', '使用与反馈'), 'fuel-community-eyebrow'), make('h3', t('Find the right next step', '需要帮助，从这里开始。')),
    link(t('Read the guide ↗', '查看使用文档 ↗'), 'https://github.com/EA-Studio-SHARK/fuel-free/blob/main/docs/user-guide.zh.md'),
    link(t('Report an issue ↗', '反馈问题或建议 ↗'), 'https://github.com/EA-Studio-SHARK/fuel-free/issues'),
    notice,
    make('hr'), make('h3', t('Independent & open', '个人维护，开放共建。')),
    make('p', t('MIT licensed personal features. No paid service or formal support is currently offered. Replies depend on maintainer availability.', '个人功能免费 MIT 开源。目前不提供收费服务或正式客服，按维护者实际时间回复。')),
    make('p', t('Estimates are not provider invoices. Savings depend on the task and are not guaranteed.', '费用估算不等于实际账单，节省效果取决于任务，不作固定承诺。')))
  return [append(make('div', null, 'fuel-community-page'), hero, append(make('div', null, 'fuel-community-grid'), group, resources))]
}
