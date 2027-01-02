## 1.1.7

- 安装前检查宿主版本，补齐中英文帮助和安装提示。
- 恢复企业需求咨询，增加自愿反馈、查看更新和跨年核价管理。
- 自动检查打包内容、升级路径和密钥状态。修复 Windows 安装 Git 后可能无法校验插件包的问题。

## 1.1.6

- Windows x64 与 macOS 13+ 通用安装器同步发布。支持安装、升级、卸载和备份。
- macOS 使用系统钥匙串保护自填 API 密钥，首次成功读取后迁移旧配置。旧备份和外部客户端仍可能包含明文。
- Windows 安装器未签名。Mac 安装器未经 Apple Developer ID 签名及公证。

## 1.1.5

- Windows x64 图形安装器支持升级、备份和卸载，成功后可自动打开 Harness。未签名。
- 首次打开同时展示隐私、开源声明、社区和官网。增大界面文字，统一顶部操作按钮尺寸。
- 支持从公开版 1.1.3 和本地候选 1.1.4 升级。

## 1.1.3

- Align Community & help with the existing product typography, spacing and Liquid Glass controls.
- Replace the promotional hero with task-oriented help links and a visible QQ invitation.
- Keep first-use actions visible while notices scroll, with all eight local document groups available.
- Update screenshots, installers and verified GitHub private vulnerability reporting instructions.

## 1.1.2

- First-use privacy, cost and local open-source license notices with versioned review state.
- Refined Community & help page, visible QQ invitation and prominent AnyAll/community entry.
- Existing analytics navigation and Liquid Glass assets preserved.

# 1.1.1 release preparation

Unify the personal free open-source positioning, confirmed QQ community, privacy boundaries, documentation and stable artifact names. No UI layout changes. Public GitHub release and website deployment remain pending.

# 1.1.1-rc.5 local candidate

Correct privacy and benchmark facts, clarify data lifecycle and external client plaintext boundaries, confirm before changing client files, restrict POSIX client files/backups and reject unsafe linked targets. Add reporting and service scope documentation. Preserve enterprise material outside the prepared public tree. Operator/contact/hosting/rights facts remain pending and are not invented.

# 1.1.1-rc.4 local candidate

Connect the user-confirmed AnyAll FUEL QQ community (1139782541) with an original invitation image, copyable number, optional expandable QR, and consistent community information in the product and English/Chinese documentation. Preserve the existing layout and styles. Personal features remain free without joining the group. Paid services remain unavailable.

# 1.1.1-rc.3 local candidate

Add opt-in official API peak/off-peak resolution at request start, reviewed 2027 China holiday calendar, bounded fixed-origin daily refresh, stale/calendar-unknown fail-closed estimates. Custom/account routes remain separate. No guarantee of net savings. Existing UI layout and styles preserved.

# 1.1.1-rc.2 local candidate

Persist per-rate source/date/applicability and request-start provenance, clear reference metadata after manual edits, restrict API templates to observed exact routes, preserve custom rates and avoid version changes on no-op imports. Remove unverified Harness account template. Pricing remains a user-confirmed dated snapshot with manual peak/off-peak selection. No automatic remote updates or account billing inference. Existing UI layout and styles retained.

# 1.1.1-rc.1 local candidate

Windows DPAPI provider credential protection and legacy migration, safer exports, clearer period/turn labels and usage coverage, direct official tool-control access, verified API peak/off-peak templates, community feedback documentation and removal of obsolete QR source asset. Original layout, styling and navigation retained. Pending independent live acceptance, no release deployed.

# FUEL Free 1.1.0（发布准备，尚未上线）

基于已冻结并验收的1.1.0-free.2整理正式版本号、GitHub中英文说明和安装文档。个人功能免费开源，企业源码保留，QQ群和收费服务仍未开放。原UI保持，功能实现与free.2相同。

本轮无新的付费调用，未采用历史或本轮组间差额承诺节省。最新真实开发存在排障/网络干扰且没有精简触发，不能作净节费证明。原生客户端与隔离Web的验收范围见docs/validation-status.md。

# FUEL Free 1.1.0-free.2（内部候选，未发布）

本次内部增量：承接 28d414d 的冻结免费候选和 159ff1e 的免费期事实文档，在独立 dot/free-closeout-20261231 分支中统一当前官网与社区/服务状态，移除旧客服码的展示、请求与分发入口。保留原历史材料和旧候选证据，不覆盖；不代表发布。

来源：普通版 main 2ed3a82、旧版本 antigravity/pro-reuse-009 bdd5f37，以及这两个工作区在本轮交接的未提交修复。独立分支 dot/free-personal-integration-20261231。原源码、旧包和旧企业数据不覆盖。详细逐文件 SHA-256 在本地验收档案 backend/source-provenance.json。

| 免费能力 | 来源与候选实现 | 边界 |
|---|---|---|
| 用量、缓存、费用、预算、留存 | Free 既有 telemetry.SQLite schema 和设置；src/store.ts、accounting.ts、engine.ts 等，叠加旧版本真实适配器记账等修复 | 未报告不等于零；有定价、有计量才算完整估价。不是供应商账单 |
| 官方模型本地节流、重复读取、循环保护 | 旧版 controls、fresh-output、history、economy；接入普通版 src/plugin.ts 的宿主钩子 | 不需要 relay、激活或联网；初次保守，需要明确打开。请求完整原文时保持原始结果 |
| 自配 API、模型路由、计量 | 旧版 provider、router-gateway、bridge、auto-router、client-switch；本轮修复未知计量、失败重试和凭据绑定 | 只能用自行配置的连接；本次没有用真实凭据或推理服务测试 |
| 个人 REUSE、交接、MCP 查询 | 旧版 src/reuse 与 bin；候选改为新个人命名空间，统计写入事务化 | 采集默认关；个人库 dsh-fuel/personal-reuse.sqlite。不会自动打开、解锁或搬运企业库。MCP 写入另需显式选项 |
| 安全与社区 | 原顶部导航、Glass、owner/同源校验；许可资料随包；仅官网；QQ群、正式客服、收费服务未开放 | 企业治理、组织配对、LAN 同步未接入个人包；/enterprise 拒绝。旧授权和原企业部署材料保留，非伪造激活 |

本版不发行个人收费解锁、不运行旧下载器。先做本地候选与隔离回归；处理真实项目、额外模型调用、真实节费效果和正式上架不在本轮结果中。历史交易和企业数据未迁移。旧企业实现保留在源代码材料内，不列入免费包运行文件。恢复普通版 1.0.1 及备份范围详见 docs/user-guide.zh.md、随包安装器及对应备份清单。

许可与隐私：见 docs/third-party-notices.md、docs/privacy-and-services.zh.md；兼容版本以 package.json 的 engines.dsh 为准。当前源码和实际测量边界见 docs/validation-status.md。
