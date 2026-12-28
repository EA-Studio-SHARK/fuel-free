# FUEL Free 1.0.0 (Open Source)

> **Independent third-party local AI Token monitor & analytics plugin for DeepSeek Harness** (not affiliated with DeepSeek).  
> [中文说明](README.zh.md)

**FUEL Free** is permanently free and MIT open-source. All metrics and pricing configurations stay strictly in local SQLite on your machine — zero prompt upload, zero cloud telemetry.

## Included in FUEL Free (MIT)

- **Usage Overview**: Today / Month / All retained trends, CNY / USD dual-currency estimation, model breakdown & unpriced call detection.
- **Session Profiler & Flame Graph**: Per-turn call timeline, Token breakdown flame graph, and context growth diagnostics.
- **Cache Analysis**: Cache hit-rate tracking, drop detection, and prefix stability alerts.
- **Budget Alerts & Forecasting**: Turn / session / daily / monthly budget alerts and workload spike forecasting.
- **Local Code Focus**: Targeted TS/JS/Python code excerpts and verified same-turn read reuse.

## Upgrade to FUEL Pro ($29 / ¥199 One-Time Buyout)

Upgrade directly inside FUEL Free with a 1-device activation code (`FUEL-XXXX-XXXX-XXXX`) — no manual package download needed:
- **FUEL Token-Saving Engine**: RTK-grade test/terminal/failure log denoising (preserves full error tracebacks), grouped search compaction & loop guard.
- **Local BYOK API Routing & Model Manager**: 19 domestic/global/local gateway presets, per-model chat test, and 1-click sync for Harness / Claude Code / Codex / Gemini CLI.
- **14-Dim Auto Model Router (`fuel/auto`)**: Eco / Balanced / Quality profiles with zero-cost offline simulator.
- **Full Setup Documentation & 1-on-1 Personal Guidance**.

Open FUEL → **Upgrade** → paste your `FUEL-XXXX-XXXX-XXXX` code → FUEL verifies your 1-device license online, automatically downloads the SHA-256 verified Pro package, preserves all local history, and unlocks Pro on restart.

> Note: This public repository contains only the open-source FUEL Free codebase. Closed-source Pro & Enterprise modules are distributed separately upon activation.

## Build & Test

```sh
npm ci
npm test
```

Licensed under the [MIT License](LICENSE).
