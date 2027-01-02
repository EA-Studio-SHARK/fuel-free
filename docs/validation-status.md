# 1.1.7 双平台验证范围

Windows x64 与 Apple 芯片 Mac 使用隔离配置验证安装和卸载。新增官方 CLI 0.4.0-rc.2 兼容检查。使用模拟数据验证界面，不代表实际节省。Windows 未签名，Mac 未公证，未验证 Intel 实机及登录后的桌面流程。请核对 [1.1.7 发布文件和校验值](https://github.com/EA-Studio-SHARK/fuel-free/releases/tag/v1.1.7)。

# 1.1.6 双平台验证范围

Windows x64 与 macOS Apple 芯片分别使用独立测试配置。Mac 安装助手和钥匙串组件含 arm64、x86_64 两种架构。未验证 Intel 实机、Apple 公证和真实登录状态下的 Mac 桌面端自动退出及重开。安装包校验值及验证结果见 [1.1.6 发布记录](https://github.com/EA-Studio-SHARK/fuel-free/releases/tag/v1.1.6)。

# 1.1.5 验证范围与历史索引

1.1.5 在官方隔离 Web 界面使用模拟数据检查四个主要页面、首次提示、声明文件和社区入口。中英文各四种窗口宽度下，顶部三个按钮静止时均高 32 CSS 像素、字号 14 CSS 像素。未新增付费调用，历史任务不能预测其他项目的节省比例。

## 历史验证记录

历史候选1.1.1-rc.5，隐私和企业发布材料整改中，尚未上线。rc.4已有全量162项160通过2环境跳过、社群隔离Web15项及官网新群区14项通过。rc.5的独立检查另行记录，不能将历史测试计作当前全新测试。

2027-01-01后续rc.1两组真实开发均完成，关闭2138632 Token、开启2485731 Token（+16.23%），43/43调用有用量。开启实际精简2次，共5217字节、估算1305输入Token，未观察到对应全文补读。双方功能验收与严格构建通过，上游完整测试有4项既有Windows符号链接权限错误与1跳过。逐组实际费用未知，不能以API参考价充当账号实付，也未证明整体净节省。

更早的环境污染和零精简实验保留在下方历史部分，不再称为最新。rc.2至rc.5未因文档或功能修改而自动重复付费会话。截图含合成用量时保留标记，不能作真实账单。

# 1.1.1-rc.1 verification update

2027-01-01. Runtime source 7524cc0. Independent final suite 149 tests, 147 passed, 2 platform skips, zero failures. Installer mock 23 passed. Official isolated Web GUI 62 checks passed with labelled synthetic data. Windows DPAPI migration, cross-process decryption, damaged-ciphertext rejection, CSV formula defense and pseudonymous export verified. Public package contents and documentation links independently checked.

A single anonymous Pollinations Classic endpoint compatibility request succeeded, 274 provider-reported tokens. This is not paid-account billing verification or model identity authentication. Two official development sessions are separately authorized and reported outside the public package after completion. No savings guarantee. The following sections retain historical evidence and are not the current candidate test count.

# 验证范围与效果说明

## 历史版本（1.1.0，非当前候选）

1.1.0发布准备基于1.1.0-free.2冻结代码，主要变更为版本号与文档。free.2已有142项单测通过、2项环境跳过，官方隔离Web GUI54项通过（合成数据）。Windows原生客户端在已有真实账号下的主要页面、历史图表、零API节流档位、预算保存重读与恢复、中英和主题检查通过。没有人为登出后重新认证。原生635宽服务页和导航有实际检查，其余窄屏使用独立Web证据，不扩大为所有设备已认证。1.1.0本身的离线回归和包校验结果另行核对。

## 较早真实开发（受环境污染的历史实验）

2027-01-01用同一公开MkDocs基线和同模型Flash/Low运行节流关闭及开启两会话，不预热。两组代码均通过同一外部功能验收和严格构建，完整上游测试只有原基线4项Windows符号链接权限错误及1项跳过，无新增失败。

关闭组包含操作员临时目录配置错误及Windows沙箱排障，开启组多次遇到官方传输失败，两组都有未上报用量的尝试。没有精简触发记录，所以组间Token或估价差异不能证明插件节省。官方钱包变化无法完整对应逐笔请求，未确认每组实际扣款。当前不提供固定节省比例或回本承诺。

原始会话和本机余额不随软件包公开。企业历史数据亦不随普通包公开。

## 历史实验

以下为旧版本个案的完整条件，不是当前版本收益保证。

# 一次历史配对试验，不是本候选实付结果

受测软件：0.7.0-pro.24，不是当前免费整合候选。2026-12-27，两个隔离的新会话在 MkDocs 1.6.1 的同一份 390 文件基线、同一提示词上用 deepseek-flash / low 执行同一开发任务。关闭自动重试，不另行预热。开启组使用均衡与输出精简；对照组为观察档。REUSE 均关闭。每组仅执行一次；两组均通过相同的 7 项独立验收和严格整站构建。

| 量 | 对照组 | 开启组 |
|---|---:|---:|
| 未缓存输入 | 83,528 | 75,260 |
| 缓存读取 | 4,000,384 | 3,170,560 |
| 缓存写入 | 0 | 0 |
| 输出 | 32,692 | 35,010 |
| 总 Token | 4,116,604 | 3,280,830 |
| 模型调用 | 42 | 39 |

总 Token 减少 835,774（20.30%），主要是缓存读取减少 829,824；输出增加 2,318。表中的 0 仅指该实验已记录的值，不代表上报缺失。五次精简约 140.3 KB，不等价于同等 Token 或金额。

| 当时参考单价（元/百万 Token：未缓存输入 / 缓存读 / 输出） | 关闭估价 | 开启估价 | 差额比例 |
|---|---:|---:|---:|
| 空闲 1 / 0.02 / 4 | ¥0.29430368 | ¥0.27871120 | −5.30% |
| 标准 2 / 0.2 / 8 | ¥1.22866880 | ¥1.06471200 | −13.34% |

这两行是对同一组 Token 应用两套历史费率，不是两轮实测，更不是已付账单。两个会话的执行路径不同，不能把全部差额归因于插件。本候选未做新增付费模型调用，真实任务质量、当前费率/逐笔扣费均未验证。旧证据位于项目归档 dsh-fuel-pro-v2/docs/validation-status.md 与 runs/pro-009/live24-bench/REPORT.md；不随普通软件包分发原始会话。
