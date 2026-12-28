<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="assets/banner-light.svg" />
  <img src="assets/banner-light.svg" alt="FUEL — Local-First AI Token Telemetry &amp; Optimization" width="100%" />
</picture>

<br />

### Real-Time Token Telemetry, Cost Analytics & Pre-Context Optimization for AI Coding Agents

**See where every Token goes. Stop bleeding API spend blindly. 100% Local. Zero Prompt Upload.**

[简体中文](README.zh.md) · [English](README.md) · [Releases](https://github.com/EA-Studio-SHARK/fuel-free/releases) · [Quick Start](#-60-second-quick-start) · [Benchmark](#-real-world-benchmark-fuel-pro) · [Open-Core Editions](#-free-mit-vs-pro)

[![License: MIT](https://img.shields.io/badge/License-MIT-111827?style=flat-square)](LICENSE)
[![Release](https://img.shields.io/github/v/release/EA-Studio-SHARK/fuel-free?style=flat-square&color=2563eb)](https://github.com/EA-Studio-SHARK/fuel-free/releases)
[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A524.9-059669?style=flat-square)](https://nodejs.org/)
[![Privacy](https://img.shields.io/badge/Privacy-100%25%20Local%20SQLite-0f766e?style=flat-square)](#-privacy--security-by-design)
[![DeepSeek Harness](https://img.shields.io/badge/DeepSeek%20Harness-0.2.2%20%7C%200.3.0-4f46e5?style=flat-square)](#)

</div>

---

## Why FUEL?

Modern AI coding agents execute 30–60+ tool calls per task. A single verbose test run (`pytest`, `unittest`, `vitest`, `cargo test`) can dump **50 KB+ of passing logs** into your conversation context — which the model then re-reads on every single subsequent turn.

Most developers only discover the damage when the monthly API invoice arrives.

**FUEL** embeds natively inside **DeepSeek Harness** to give you complete, sub-second visibility into every call, cache hit, context spike, and dollar spent — **100% locally in SQLite, with zero cloud telemetry**.

- 🔍 **Instant Visibility (`FUEL Free` · MIT Open Source)**: Dual-currency cost trends (`USD $` / `CNY ¥`), per-turn call timelines, Token flame graphs, cache hit-rate drop diagnostics, and budget spike alerts.
- 🚀 **Active Cost Reduction (`FUEL Pro` · One-Time Buyout)**: Upgrade in-place with a 1-device activation code — adds an RTK-grade pre-context log denoiser, 19-provider local BYOK API router, and a 14-dimension automatic model router (`fuel/auto`).
- 🔒 **Zero-Trust Privacy**: Full prompts, source code, tool payloads, and API keys **never** leave your machine.

---

## ✨ What's Included in FUEL Free (MIT)

| Capability | What You Get |
| :--- | :--- |
| **📊 Usage Overview** | Today / Month / All-retained interactive trends (`Tokens`, `Estimated Cost`, `Cache Hit Rate`, `Calls`), `CNY ¥` / `USD $` currency switcher with custom FX rate, and honest unpriced-call gap detection. |
| **🔥 Session Profiler & Flame Graph** | Inspect any session and turn down to individual requests: uncached input, cache read/write, output breakdown, context growth delta, and interactive Token flame graph. |
| **🧊 Cache Hit Diagnostics** | Pinpoint exact turns where prompt cache hit rate collapsed — automatically classifies root causes (`route_changed`, `system_changed`, `tools_reordered`, `history_rewritten`, `compaction_observed`). |
| **📈 Budget Alerts & Forecasting** | Configure turn, session, daily, and monthly Token/spend budgets with workload spike detection and What-If estimation. |
| **🎯 Local Code Focus** | Targeted AST-verified code excerpts for TS/JS/Python single-identifier queries and safe same-turn repeat-read reuse — zero external calls. |

---

## 🏗️ Architecture

```mermaid
flowchart LR
    A[DeepSeek Harness Agent] --> B[FUEL Local Plugin<br/>Open-Source Core]
    B --> C[(Local SQLite<br/>Zero Prompt Upload)]
    B --> D[Native Sidebar UI<br/>Overview · Flame Graph · Cache · Forecast]
    B -. Optional 1-Click Activation<br/>1-Code-1-Device .-> E[FUEL Pro Runtime<br/>RTK Denoiser · BYOK Router · Auto-Router]
```

> **Clean Open-Core Boundary**: This public repository contains **100% pure MIT open-source `FUEL Free`** — zero closed-source Pro/Enterprise code and zero hidden network beacons. Online calls happen **only** if you explicitly enter a Pro activation code to bind your device and pull the SHA-256 verified Pro package.

---

## ⚡ 60-Second Quick Start

### Option 1: Install from GitHub Releases (Recommended)

1. Download **`dsh-fuel-free-1.0.0.tgz`** from the [**Latest Release**](https://github.com/EA-Studio-SHARK/fuel-free/releases/latest).
2. Close DeepSeek Harness and run:

```powershell
dsh plugin --profile desktop add ./dsh-fuel-free-1.0.0.tgz
```

3. Reopen **DeepSeek Harness** and click **FUEL** in the left sidebar.

### Option 2: Build from Source

```bash
git clone https://github.com/EA-Studio-SHARK/fuel-free.git
cd fuel-free
npm ci
npm test
npm pack
```

---

## 📊 Real-World Benchmark (`FUEL Pro`)

Before claiming any Token savings, we ran a controlled paired benchmark (`live24-bench`) on a **real 390-file MkDocs 1.6.1 feature development task** (identical baseline hashes, identical prompt, identical `deepseek-flash / low` model, retries disabled, zero pre-warming, headless isolated profiles):

| Metric | FUEL Pro Engine ON | Engine OFF (Control) | Measured Delta |
| :--- | ---: | ---: | ---: |
| **Total Tokens** | **3,280,830** | 4,116,604 | **-20.30%** (-835,774) |
| **Cache Read Tokens** | **3,170,560** | 4,000,384 | **-20.74%** (-829,824) |
| **Uncached Input Tokens** | **75,260** | 83,528 | **-9.90%** (-8,268) |
| **Tool Output Denoised** | **140.3 KB** (5 triggers, 0 rereads) | 0 KB | Real pre-context trim |
| **Standard-Tier Est. Cost** | **¥1.0647** | ¥1.2287 | **-13.34%** |
| **Independent Acceptance (`accept.py` + `unittest` + `mkdocs build --strict`)** | **7/7 PASS** | **7/7 PASS** | **Zero quality loss** |

> **Honest Methodology Note**: Single paired end-to-end run (`n=1`) including natural model trajectory variance (`39` vs `42` calls; output `+7.09%`). Actual savings depend heavily on workflow verbosity — tasks with frequent test/build/search outputs benefit most; short plain-text chat sees minimal compression. We never promise a fixed percentage across all tasks.

---

## 💎 Free (MIT) vs Pro

| Capability | FUEL Free (MIT) | FUEL Pro (`¥199` / `$29` One-Time Buyout) |
| :--- | :---: | :---: |
| Real-time Token & CNY/USD Cost Telemetry | ✅ | ✅ |
| Session Timeline, Flame Graph & Cache Diagnostics | ✅ | ✅ |
| Budget Alerts, Forecasting & Local Code Focus | ✅ | ✅ |
| **FUEL Token-Saving Engine** (RTK test/failure-log denoiser, search compaction, loop guard) | — | ✅ |
| **Local BYOK API Router & Model Manager** (19 presets, per-model chat test, Claude/Codex/Gemini 1-click sync) | — | ✅ |
| **14-Dim Auto Model Router (`fuel/auto`)** (Eco / Balanced / Quality + zero-cost simulator) | — | ✅ |
| **Complete Setup Playbook & 1-on-1 Personal Guidance** | — | ✅ |

### Upgrade In-Place in 5 Seconds (No Manual Re-Download)

1. Open **FUEL Free** → click **Upgrade** in the top-right corner.
2. Paste your 1-device activation code (`FUEL-XXXX-XXXX-XXXX`) and click **Verify & Auto-Upgrade**.
3. FUEL binds your anonymous local machine fingerprint (`1 code = 1 device`), streams the SHA-256 verified Pro package, preserves 100% of your local SQLite history, and unlocks full Pro on restart.

> **Enterprise (`Contact Us`)**: Organization/department/device quotas, LAN & offline pairing, outbound DLP leak guard (warn/redact/block), HMAC-SHA256 signed central policy bundles, and SHA-256 tamper-evident audit chains.

---

## 🔒 Privacy & Security by Design

- **100% Local Storage**: Telemetry stays in `%USERPROFILE%\.dsh\profiles\<profile>\dsh-fuel\telemetry.sqlite` (auto-pruned by configurable retention days).
- **Zero Content Leakage**: Raw user prompts, source files, tool outputs, and API keys are never uploaded to any third-party analytics server.
- **Cryptographic Verification**: Optional Pro upgrades verify both **Ed25519 digital signatures** and **SHA-256 package digests** locally before installing.
- **Independent Third-Party Disclaimer**: FUEL is an independent third-party local efficiency & BYOK tool and is **not affiliated with or endorsed by DeepSeek**.

---

## 🤝 Contributing & License

Issues, bug reports, and PRs for **FUEL Free** are warmly welcome!

- **License**: [MIT License](LICENSE)
- **Built for**: Developers who want AI coding agents to be transparent, fast, and financially sustainable.

<div align="center">

If **FUEL** helps you see and cut your AI Token spend, consider giving it a ⭐ on GitHub!

</div>
