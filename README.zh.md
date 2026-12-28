<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="assets/banner-light.svg" />
  <img src="assets/banner-light.svg" alt="FUEL — 面向 AI 编程智能体的本地实时 Token 监控与省费基础设施" width="100%" />
</picture>

<br />

### 让 AI 少读重复日志，把预算留给写代码

**FUEL 是 DeepSeek Harness 的成本管理插件。** 免费版帮你找出最贵的那一轮，Pro 在工具输出进入上下文前精简冗余内容。

一次 MkDocs 真实开发对照中，开启 Pro 节流后少用 **835,774 Token（20.30%）**，按当时空闲费率估算费用降低 **5.30%**。两组均通过 7 项独立验收。[查看测试条件](#benchmark)

[English](README.md) · [简体中文](README.zh.md) · [免费下载](https://github.com/EA-Studio-SHARK/fuel-free/releases/latest) · [安装指南](#install) · [版本对比](#editions)

[![License: MIT](https://img.shields.io/badge/License-MIT-111827?style=flat-square)](LICENSE)
[![Release](https://img.shields.io/github/v/release/EA-Studio-SHARK/fuel-free?style=flat-square&color=2563eb)](https://github.com/EA-Studio-SHARK/fuel-free/releases)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524.9-059669?style=flat-square)](https://nodejs.org/)
[![Privacy](https://img.shields.io/badge/%E9%9A%90%E7%A7%81-100%25%20%E6%9C%AC%E6%9C%BA%20SQLite-0f766e?style=flat-square)](#privacy)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-0.2.2%20%7C%200.3.0-4f46e5?style=flat-square)](#install)

</div>

---

## 为什么改了几行代码，却用了这么多 Token？

你让 AI 修一个测试。终端返回了几百行通过记录，真正有用的可能只有最后一段报错。如果整份日志留在对话里，后续请求还会带上它。即使命中缓存，读取也可能计费。

**先用 Free 查清消耗。** 在会话时间线上找到用量突增的回合，点开火焰图，看是新输入多、缓存读多，还是模型回答太长。

**再决定 Pro 值不值。** 如果你经常让 AI 跑测试、查日志、反复构建，Pro 能在模型读到结果前缩短冗长输出。如果主要用来短问短答，建议先用免费版观察自己的用量。

## 🔍 免费版能帮你查什么？

| 你想知道 | 在 FUEL Free 里怎么看 |
| --- | --- |
| 这个月大概花了多少？ | 在用量概览切换统计周期和币种，查看人民币或美元估算。缺少价格的调用单独标记。 |
| 哪一步最贵？ | 选择会话与回合，在火焰图里查看每次请求的未缓存输入、缓存读写和输出。 |
| 为什么缓存命中率突然下降？ | 查看命中率下降的回合，检查模型路由、工具顺序或历史上下文是否改变。 |
| 这项任务会不会超预算？ | 设置回合、会话、每日或每月预算，查看预警和后续用量预测。 |
| 找一个函数需要读完整个文件吗？ | 均衡模式可对符合条件的 JS、TS、Python 查询提取代码片段，并处理同回合重复读取。 |

<a id="benchmark"></a>

## 📊 同一个开发任务，开关各跑一次

在含 **390 个文件**的 MkDocs 1.6.1 工程里，让 DeepSeek Harness 完成同一项功能开发。两组使用相同文件基线、提示词和 `deepseek-flash / low`，分开新建会话，关闭自动重试，不额外预热。受测版本为 **FUEL Pro 0.7.0-pro.24**。

| 指标 | 节流关闭 | 节流开启 | 开启后变化 |
| --- | ---: | ---: | ---: |
| **总 Token** | 4,116,604 | 3,280,830 | **少 835,774（20.30%）** |
| 缓存读取 | 4,000,384 | 3,170,560 | 少 829,824 |
| 未缓存输入 | 83,528 | 75,260 | 少 8,268 |
| 模型输出 | 32,692 | 35,010 | 多 2,318 |
| 模型调用 | 42 次 | 39 次 | 少 3 次 |
| **参考费用** | ¥0.2943 | ¥0.2787 | **约省 ¥0.0156（5.30%）** |
| 独立验收 / 整站严格构建 | 7/7 通过 / 通过 | 7/7 通过 / 通过 | 两组均通过 |

**为什么 Token 少了两成，费用只少了约 5%？** 差额主要来自单价较低的缓存读取，输出反而多了 2,318 Token。开启组共精简了 3 次测试日志和 2 次终端输出，合计约 140.3 KB，未观察到全文重读。

> 这是一次配对实测，两次执行路径存在差异，不能把全部差额归因于插件。按实验当天 [DeepSeek Flash 空闲时段公开费率](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)估算，每百万 Token 的未缓存输入、缓存读、输出分别为 ¥1、¥0.02、¥4，缓存写入均为 0。金额仅供参考，实际扣费以服务商账单为准。

<a id="install"></a>

## ⚡ 先用免费版看一笔自己的账

当前 [package.json](package.json) 声明支持的 Harness 版本为 `0.2.2-rc.5`、`0.3.0-rc.1` 和 `0.3.0-rc.4`。

1. 从 [GitHub Releases](https://github.com/EA-Studio-SHARK/fuel-free/releases/latest) 下载 `dsh-fuel-free-1.0.1.tgz`。如果下载的是其他版本，请替换下方文件名。
2. 关闭 DeepSeek Harness，在安装包所在目录打开 PowerShell，执行以下命令。

```powershell
dsh plugin --profile desktop add ./dsh-fuel-free-1.0.1.tgz
```

3. 重启 DeepSeek Harness，打开左侧 **FUEL**。在设置中核对模型费率，照常完成一次开发，再看会话分析里的用量和费用。

<details>
<summary>从源码构建（Node.js ≥ 24.9.0）</summary>

```bash
git clone https://github.com/EA-Studio-SHARK/fuel-free.git
cd fuel-free
npm ci
npm test
npm pack
```

从源码打包时，文件名使用 npm 包名。关闭 Harness 后运行 `dsh plugin --profile desktop add ./dsh-fuel-1.0.0.tgz`。

</details>

<a id="editions"></a>

## 💎 什么时候值得升级？

| 功能 | Free · MIT 开源 | Pro · ¥199 永久买断 |
| --- | :---: | :---: |
| 用量、费用估算、火焰图、缓存诊断和预算预警 | ✓ | ✓ |
| 按需精读代码、同回合重复读优化 | ✓ | ✓ |
| 精简测试日志、终端输出和搜索结果，限制重复空转 | — | ✓ |
| 19 种服务商与本地接口预设，集中管理自有 API Key | — | ✓ |
| `fuel/auto` 自动选模型，提供省钱、均衡、质量三档及离线模拟 | — | ✓ |
| 中文配置手册与一对一接入指导 | — | ✓ |

**[购买 FUEL Pro（¥199 永久买断）](https://wzyp.cn/item/ndxawq)。** 自动发货，一码一台。

**Pro 一码一台，软件一次付费。** 模型调用另行计费。可先在离线模拟器查看模型选择结果，再决定是否启用自动路由。

已有激活码？打开 FUEL 右上角 **升级方案**，粘贴激活码，点击 **验证并自动下载升级 Pro**。联网绑定设备并校验安装包后，重启 Harness 生效。

**企业版按需咨询。** 按部门、项目和设备查看成本与配额，支持局域网及离线汇总、出网敏感信息提醒与拦截、签名策略包和审计记录。

<a id="privacy"></a>

## 🏗️ 架构与数据边界

```mermaid
flowchart LR
    A[DeepSeek Harness 智能体] --> B[FUEL 本地插件<br/>MIT 开源核心]
    B --> C[(本机 SQLite<br/>零对话上传)]
    B --> D[原生侧栏界面<br/>概览 · 火焰图 · 缓存 · 预测]
    B -. 可选：输入一次性码自动升级<br/>一码一台绑定 .-> E[FUEL Pro 扩展<br/>省 Token 引擎 · BYOK 路由 · 自动选模型]
```

- 本仓库只包含 [MIT 许可](LICENSE)的 Free 版。Pro 与 Enterprise 为独立商业扩展。
- 用量统计保存在本机 SQLite。FUEL Free 不会把原始提示词、源代码或工具结果上传到分析服务。
- 激活 Pro 时需要联网核销激活码并绑定设备。使用外接模型时，请求会发往你选择的服务商。
- FUEL 是独立第三方插件，与 DeepSeek 无隶属关系，也未获其官方背书。

欢迎提交 [Issue](https://github.com/EA-Studio-SHARK/fuel-free/issues) 或 Pull Request。分享用量截图前，请遮盖密钥、项目路径和私人信息。
