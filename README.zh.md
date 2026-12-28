<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="assets/banner-light.svg" />
  <img src="assets/banner-light.svg" alt="FUEL — 面向 AI 编程智能体的本地实时 Token 监控与省费基础设施" width="100%" />
</picture>

<br />

### 面向 AI 编程智能体的本地实时 Token 监控、成本分析与上下文省费基础设施

**看清每一分 Token 花在哪，告别盲烧 API 账单。100% 纯本机存储，零对话上传。**

[English](README.md) · [简体中文](README.zh.md) · [下载安装包](https://github.com/EA-Studio-SHARK/fuel-free/releases) · [60 秒上手](#-60-秒快速上手) · [真实省钱实测](#-真实工程对照实测fuel-pro) · [免费版 vs Pro](#-free-开源免费版-vs-pro-买断版)

[![License: MIT](https://img.shields.io/badge/License-MIT-111827?style=flat-square)](LICENSE)
[![Release](https://img.shields.io/github/v/release/EA-Studio-SHARK/fuel-free?style=flat-square&color=2563eb)](https://github.com/EA-Studio-SHARK/fuel-free/releases)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524.9-059669?style=flat-square)](https://nodejs.org/)
[![Privacy](https://img.shields.io/badge/%E9%9A%90%E7%A7%81-100%25%20%E6%9C%AC%E6%9C%BA%20SQLite-0f766e?style=flat-square)](#-隐私与安全底线)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-0.2.2%20%7C%200.3.0-4f46e5?style=flat-square)](#)

</div>

---

## 为什么需要 FUEL？

现代 AI 编程 Agent 完成一个完整需求，往往要连续调用 30–60 次工具。仅仅跑两次单测（`pytest`、`unittest`、`vitest`、`cargo test`），就会往上下文里灌入 **50 KB+ 的海量通过日志和噪音**——接下来几十轮对话，模型每一轮都要反复把这些垃圾再读一遍。

绝大多数开发者直到月底看账单，才发现一半预算都烧在了无效上下文和缓存掉点上。

**FUEL** 原生嵌入 **DeepSeek Harness** 侧边栏，让你毫秒级看清每一次模型调用、缓存命中率、上下文膨胀与人民币/美元估算成本——**全部数据 100% 留在本机 SQLite，零云端上报**。

- 🔍 **免费开源·一眼看清（`FUEL Free` · MIT 协议）**：今日/本月/全部双币趋势图（`¥ CNY` / `$ USD`）、逐回合调用时间线、Token 火焰图、缓存掉点根因诊断、预算预警与预测。
- 🚀 **买断进阶·真正省钱（`FUEL Pro` · ¥199 一次性买断）**：无需重装，在免费版内粘贴一次性激活码 5 秒自动升级——解锁 RTK 级实时日志降噪引擎、19 家国内外/本地中转 API 路由与模型管理、14 维自动分配模型（`fuel/auto`），并附完整中文文档与 1 对 1 专属指导。
- 🔒 **隐私零妥协**：你的对话内容、源码文件、工具输出和 API Key **绝不离开你的电脑**。

---

## ✨ FUEL Free（永久免费 · MIT 开源）包含什么？

| 核心模块 | 你能直接用到什么 |
| :--- | :--- |
| **📊 用量概览** | 今日 / 本月 / 全部保留期交互式趋势图（Token、估算费用、缓存命中率、调用次数），支持 **人民币（¥）/ 美元（$）双币与自定义汇率**，诚实标注缺价调用。 |
| **🔥 会话分析与火焰图** | 深入任意会话与回合，拆解每一次请求的未缓存输入、缓存读写、输出构成与上下文增幅，直观展示 Token 火焰图。 |
| **🧊 缓存掉点诊断** | 精准定位缓存命中率骤降的回合，自动识别掉点原因（路由变化、系统提示变更、工具重排、历史改写、上下文压缩）。 |
| **📈 预算风控与预测** | 自定义回合 / 会话 / 每日 / 每月 Token 与金额预算，支持尖峰预警与 What-If 预算试算。 |
| **🎯 代码按需精读** | 支持 TS/JS/Python 单标识符定向精读（语法树校验保留行号）与同回合安全重复读复用。 |

---

## 🏗️ 架构与开源边界

```mermaid
flowchart LR
    A[DeepSeek Harness 智能体] --> B[FUEL 本地插件<br/>MIT 开源核心]
    B --> C[(本机 SQLite<br/>零对话上传)]
    B --> D[原生侧栏界面<br/>概览 · 火焰图 · 缓存 · 预测]
    B -. 可选：输入一次性码自动升级<br/>一码一台绑定 .-> E[FUEL Pro 扩展<br/>省 Token 引擎 · BYOK 路由 · 自动选模型]
```

> **清晰干净的 Open-Core 边界**：本公开仓库仅包含 **100% 纯净开源的 `FUEL Free`**，不含任何闭源 Pro/企业版代码，也无任何后台埋点。只有在你主动粘贴 Pro 激活码点击升级时，才会联网核销一码一台绑定并拉取经 SHA-256 + Ed25519 双重校验的 Pro 扩展包。

---

## ⚡ 60 秒快速上手

### 方式一：直接下载 Release 安装包（推荐）

1. 前往 [**Releases 最新版本**](https://github.com/EA-Studio-SHARK/fuel-free/releases/latest) 下载 `dsh-fuel-free-1.0.0.tgz`；
2. 关闭 DeepSeek Harness 后执行：

```powershell
dsh plugin --profile desktop add ./dsh-fuel-free-1.0.0.tgz
```

3. 重新打开 **DeepSeek Harness**，点击左侧栏 **FUEL** 即可使用。

### 方式二：从源码本地构建

```bash
git clone https://github.com/EA-Studio-SHARK/fuel-free.git
cd fuel-free
npm ci
npm test
npm pack
```

---

## 📊 真实工程对照实测（`FUEL Pro`）

我们拒绝拿模拟数据吹牛。以下为在 **390 个文件的真实 MkDocs 1.6.1 工程** 上进行的严格开关配对实测（`live24-bench`：相同基线哈希、相同需求提示词、相同模型 `deepseek-flash / low`、禁用重试、零预热、隔离无头环境）：

| 实测指标 | 开启 FUEL Pro 引擎 | 关闭引擎（对照组） | 实测变化 |
| :--- | ---: | ---: | ---: |
| **总 Token 消耗** | **3,280,830** | 4,116,604 | **-20.30%**（少用 835,774） |
| **缓存读取 Token** | **3,170,560** | 4,000,384 | **-20.74%**（少读 829,824） |
| **未缓存输入 Token** | **75,260** | 83,528 | **-9.90%**（少用 8,268） |
| **工具输出实时降噪** | **拦掉 140.3 KB**（触发 5 次，0 重读） | 0 KB | 进上下文前精准裁剪 |
| **标准档参考费用** | **¥1.0647** | ¥1.2287 | **-13.34%** |
| **独立验收（`accept.py` + 单测 + 严格构建）** | **7/7 全通过** | **7/7 全通过** | **零质量回退** |

> **如实说明**：以上为单组配对实测（`n=1`），包含模型自身执行路径波动（39 步 vs 42 步，输出多 7.09%）。真实节省幅度取决于任务类型——**频繁跑单测、构建、搜索的开发任务省得最狠；纯短文本聊天几乎不触发**。我们绝不对外承诺“任何任务固定省 XX%”。

---

## 💎 Free 开源免费版 vs Pro 买断版

| 功能维度 | FUEL Free（永久免费 · MIT） | FUEL Pro（¥199 一次性买断） |
| :--- | :---: | :---: |
| 实时 Token 与人民币/美元双币监控 | ✅ | ✅ |
| 会话时间线、Token 火焰图与缓存掉点分析 | ✅ | ✅ |
| 预算预警、消耗预测与代码按需精读 | ✅ | ✅ |
| **FUEL 省 Token 引擎**（RTK 级测试/失败日志智能降噪、搜索精简、防空转） | — | ✅ |
| **纯本地 API 路由与模型管理**（19 家国内外/本地中转预设、单模型实测、一键同步 Harness/Claude/Codex/Gemini） | — | ✅ |
| **14 维自动分配模型（`fuel/auto`）**（省钱/均衡/质量三档 + 0 成本离线模拟器） | — | ✅ |
| **完整中文调优手册 + 1 对 1 专属接入指导** | — | ✅ |

### 已有免费版如何 5 秒升级 Pro？（无需手动找网盘下载）

1. 打开已安装的 **FUEL Free** → 点击右上角 **「升级方案」**；
2. 粘贴您购买后收到的 **`FUEL-XXXX-XXXX-XXXX`** 一次性激活码，点 **「验证并自动下载升级 Pro」**；
3. 插件自动完成 **一码一台设备绑定**、拉取经 SHA-256 校验的 Pro 完整包并无损保留所有历史数据，重启 DeepSeek Harness 即刻解锁全部 Pro 功能！

> **企业版（FUEL Enterprise · 联系我们 / 待定）**：支持部门/项目/成员电脑配额、局域网/异地并联分摊、出网安全守卫（DLP 防 API Key/私钥泄漏）、HMAC-SHA256 签名策略包集中下发与 SHA-256 防篡改审计链。

---

## 🔒 隐私与安全底线

- **100% 本地存储**：所有统计数据仅保存在 `%USERPROFILE%\.dsh\profiles\<profile>\dsh-fuel\telemetry.sqlite`，按保留天数自动清理。
- **零内容上传**：不上传原始对话、源代码、工具输出或任何 API Key。
- **双重密码学校验**：Pro 升级包同时经过 **Ed25519 数字签名** 与 **SHA-256 完整性校验** 后才允许安装。
- **独立第三方声明**：FUEL 是独立第三方本地效率与 BYOK 路由工具，**非 DeepSeek 官方出品**，不提供云端代理、不代收模型费用。

---

## 🤝 参与贡献与开源协议

欢迎提交 Issue、使用反馈和 PR 共同完善 **FUEL Free**！

- **开源协议**：[MIT License](LICENSE)

<div align="center">

如果 **FUEL** 帮你看清并省下了真金白银的 Token 费，欢迎顺手点一颗 ⭐ Star 支持！

</div>
