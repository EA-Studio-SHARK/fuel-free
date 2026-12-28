<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="assets/banner-light.svg" />
  <img src="assets/banner-light.svg" alt="FUEL — Local-First AI Token Telemetry &amp; Optimization" width="100%" />
</picture>

<br />

### Spend less on logs. Save your budget for code.

**FUEL is a cost tracker for DeepSeek Harness.** Free shows which turn cost the most. Pro trims verbose tool output before it enters the model’s context.

In one paired MkDocs development run, the agent used **835,774 fewer tokens (20.30%)** with Pro compression enabled. At the off-peak rates used for the benchmark, **estimated cost fell 5.30%**. Both runs passed all seven independent checks. [See the breakdown](#benchmark)

[简体中文](README.zh.md) · [English](README.md) · [Download Free](https://github.com/EA-Studio-SHARK/fuel-free/releases/latest) · [Install](#install) · [Compare editions](#editions)

[![License: MIT](https://img.shields.io/badge/License-MIT-111827?style=flat-square)](LICENSE)
[![Release](https://img.shields.io/github/v/release/EA-Studio-SHARK/fuel-free?style=flat-square&color=2563eb)](https://github.com/EA-Studio-SHARK/fuel-free/releases)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524.9-059669?style=flat-square)](https://nodejs.org/)
[![Privacy](https://img.shields.io/badge/Privacy-100%25%20Local%20SQLite-0f766e?style=flat-square)](#privacy)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-0.2.2%20%7C%200.3.0-4f46e5?style=flat-square)](#install)

</div>

---

## How did a three-line fix use so many tokens?

You ask your agent to fix a failing test. The terminal prints hundreds of passing tests before the one error that matters. If that output stays in the conversation, later requests can carry it along again. Even cached input can cost money.

**Start with Free.** Find a spike on the session timeline, then open the flame graph. See whether the cost came from fresh input, cache reads, or a long answer.

**Decide whether Pro fits your work.** If your agent spends much of the day running tests, reading logs, or rebuilding projects, Pro can shorten those results before the model sees them. If you mostly ask short questions, try Free first.

## 🔍 What can you learn with FUEL Free?

| Question | Where to look |
| --- | --- |
| What have I spent this month? | Set the period and currency in Overview. Review CNY or USD estimates and calls with missing prices. |
| Which step cost the most? | Pick a session and turn. The flame graph breaks each call into uncached input, cache reads and writes, and output. |
| Why did my cache hit rate fall? | Check the affected turn for changes to the model route, tool order, or conversation history. |
| Am I about to exceed my budget? | Set alerts by turn, session, day, or month and check the forecast. |
| Does the agent need a whole file to find one function? | Balanced mode can extract focused JS, TS, and Python snippets for eligible queries and reuse repeated reads in the same turn. |

<a id="benchmark"></a>

## 📊 One development task, two runs

We gave DeepSeek Harness the same feature request in a **390-file MkDocs 1.6.1 project**, once with compression on and once with it off. Each run started in a fresh session with the same file hashes, prompt, and `deepseek-flash / low` configuration. Automatic retries were disabled. There was no separate warm-up. We tested **FUEL Pro 0.7.0-pro.24**.

| Metric | Off | On | Change with Pro |
| --- | ---: | ---: | ---: |
| **Total tokens** | 4,116,604 | 3,280,830 | **835,774 fewer (20.30%)** |
| Cache reads | 4,000,384 | 3,170,560 | 829,824 fewer |
| Uncached input | 83,528 | 75,260 | 8,268 fewer |
| Output | 32,692 | 35,010 | 2,318 more |
| Model calls | 42 | 39 | 3 fewer |
| **Estimated cost** | CNY 0.2943 | CNY 0.2787 | **CNY 0.0156 less (5.30%)** |
| Independent checks / strict site build | 7/7 passed / passed | 7/7 passed / passed | Both passed |

**Why did a 20% drop in tokens translate to about 5% in cost?** Most of the difference came from inexpensive cache reads. Output increased by 2,318 tokens. In the enabled run, FUEL trimmed three test logs and two shell results, removing about 140.3 KB. We observed no full rereads.

> This was one paired run. The agent took different paths, so we cannot attribute the entire difference to FUEL. We used the [published DeepSeek Flash off-peak rates](https://api-docs.deepseek.com/quick_start/pricing/) at the time of testing, in CNY per million tokens. The rates were 1 for uncached input, 0.02 for cache reads, and 4 for output. Both runs had zero cache writes. Your provider’s invoice determines your actual cost.

<a id="install"></a>

## ⚡ See what your next coding task costs

Harness versions listed in [package.json] include `0.2.2-rc.5`, `0.3.0-rc.1` and `0.3.0-rc.4`.

1. Download `dsh-fuel-free-1.0.1.tgz` from [GitHub Releases](https://github.com/EA-Studio-SHARK/fuel-free/releases/latest). If you download a newer version, substitute its filename below.
2. Close DeepSeek Harness. Open PowerShell in the download folder and run the following command.

```powershell
dsh plugin --profile desktop add ./dsh-fuel-free-1.0.1.tgz
```

3. Restart DeepSeek Harness and open **FUEL** in the sidebar. Check your rates in Settings, complete a normal coding task, and review the session breakdown.

<details>
<summary>Build from source (Node.js ≥ 24.9.0)</summary>

```bash
git clone https://github.com/EA-Studio-SHARK/fuel-free.git
cd fuel-free
npm ci
npm test
npm pack
```

The locally built archive uses the npm package name. Close Harness and run `dsh plugin --profile desktop add ./dsh-fuel-1.0.0.tgz`.

</details>

<a id="editions"></a>

## 💎 When is Pro worth it?

| Capability | Free · MIT | Pro · ¥199 / US$29 one-time |
| --- | :---: | :---: |
| Token tracking, cost estimates, flame graphs, cache diagnostics, and budget alerts | ✓ | ✓ |
| Focused code excerpts and same-turn read reuse | ✓ | ✓ |
| Shorter test logs, shell output, and search results, plus repeat limits | — | ✓ |
| Manage your own API keys with 19 provider and local endpoint presets | — | ✓ |
| Automatic model selection via `fuel/auto` with Economy, Balanced, and Quality modes and an offline simulator | — | ✓ |
| Chinese setup guide and one-on-one onboarding | — | ✓ |

**[Buy FUEL Pro (¥199 one-time)](https://wzyp.cn/item/ndxawq).** Automatic code delivery. One perpetual Pro license covers one device. Model usage is billed separately. Preview routing choices in the offline simulator before enabling automatic routing.

Already have a code? Open **Upgrade** in FUEL, paste your code, and select **Verify & Auto-Upgrade to Pro**. Once the online device activation and package verification finish, restart Harness.

**Enterprise is available by arrangement.** Review costs and quotas by department, project, and device. Share usage over a LAN or offline, flag or block sensitive outbound data, distribute signed policies, and review audit records.

<a id="privacy"></a>

## 🏗️ Architecture and data handling

```mermaid
flowchart LR
    A[DeepSeek Harness Agent] --> B[FUEL Local Plugin<br/>Open-Source Core]
    B --> C[(Local SQLite<br/>Zero Prompt Upload)]
    B --> D[Native Sidebar UI<br/>Overview · Flame Graph · Cache · Forecast]
    B -. Optional 1-Click Activation<br/>1-Code-1-Device .-> E[FUEL Pro Runtime<br/>RTK Denoiser · BYOK Router · Auto-Router]
```

- This repository contains the [MIT-licensed](LICENSE) Free edition. Pro and Enterprise are separate commercial extensions.
- Usage data stays in local SQLite. FUEL Free does not send raw prompts, source code, or tool output to an analytics service.
- Pro activation contacts the licensing service to redeem a code and bind a device. External model requests go to the provider you select.
- FUEL is an independent third-party plugin with no affiliation with or endorsement from DeepSeek.

[Open an issue](https://github.com/EA-Studio-SHARK/fuel-free/issues) or send a pull request. Please redact keys, private paths, and personal information from screenshots.
