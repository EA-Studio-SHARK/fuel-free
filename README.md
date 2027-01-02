<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/fuel-dark.png">
    <img src="assets/fuel-light.png" width="174" alt="FUEL">
  </picture>
  <p><strong>Track token usage and estimated costs inside DeepSeek Harness.</strong></p>
  <a href="https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Setup.exe"><img src="assets/get-en.png" width="210" alt="Download for Windows"></a>
  <p><sub>Windows x64　·　Free &amp; open source　·　Unsigned installer</sub></p>
  <p><a href="README.zh.md">简体中文</a>　 ·　 <a href="docs/user-guide.zh.md">Guide</a>　 ·　 <a href="https://anyall.cc/">Website</a>　 ·　 <a href="https://qm.qq.com/q/CSPSaYGIpi">QQ community</a></p>
</div>

![FUEL dashboard with synthetic token usage, cache hits and cost estimates](assets/demo-en.png)

<p align="center"><sub>FUEL in an isolated environment with simulated usage. Your provider’s bill determines actual charges.</sub></p>

## Start with a spike

**Find the turn.** Choose a date range in Overview and click a peak on the chart. Open a session to see which turn sent the most input or produced the longest response.

**Understand the bill.** Two calls with the same token count can cost different amounts. Compare uncached input, cache reads, writes and output, then check the rates for each model. Missing data stays unknown.

**Choose what to trim.** Inspect tool output before enabling log trimming, duplicate-read controls or budget alerts. Local controls work with official models alone. Bring your own endpoint to simulate routes, or use the REUSE engine to revisit earlier findings. Recheck them when files change.

## Get started

1. Open DeepSeek Harness Desktop once and save your work.
2. [Download the installer](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Setup.exe) and verify its [SHA-256 checksum](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/SHA256SUMS.txt). Choose **安装或升级** to install or update, or **退出并安装** to request a graceful exit first.
3. Select **FUEL** in the Harness sidebar. Review the privacy and license notices, then check your model rates. No activation or group membership is required.

[Windows bundle with illustrated guide](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Windows.zip) · [First use](docs/first-use.zh.md) · [Releases](https://github.com/EA-Studio-SHARK/fuel-free/releases)

<details>
<summary><strong>Manual installation, removal and recovery</strong></summary>

Run the installer again and select **卸载 FUEL** to uninstall. History and backups stay on disk. Keep the previous package and a separate backup before upgrading. Automatic backups are limited in scope. See the [recovery guide](docs/user-guide.zh.md). For the BAT alternative, quit Harness and extract the complete ZIP first.

For a manual install, [download the TGZ](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/dsh-fuel-1.1.5.tgz).

~~~powershell
Get-FileHash -Algorithm SHA256 .\dsh-fuel-1.1.5.tgz
dsh plugin --profile desktop add .\dsh-fuel-1.1.5.tgz
~~~

Run the following command only to uninstall.

~~~powershell
dsh plugin --profile desktop remove dsh-fuel
~~~

</details>

<details>
<summary><strong>Compatibility and building from source</strong></summary>

Node.js ≥24.9.0 is required. Declared Harness versions are 0.2.2-rc.5, 0.3.0-rc.1 and 0.3.0-rc.4, as listed in [package.json](package.json). A declared range is not a claim of device testing on every version.

~~~sh
npm ci
npm test
npm pack
~~~

The locally built package is named dsh-fuel-1.1.5.tgz.

</details>

## Costs and privacy

Usage depends on host reporting and configured rates. Alerts cannot enforce a hard cap. Trimming may cause extra reads. In one development comparison, total usage rose by 16.23% with trimming enabled. [See the test conditions](docs/validation-status.md)

<details>
<summary><strong>Local data, API keys and pricing</strong></summary>

Usage and configuration are primarily stored in SQLite under the selected local profile. FUEL database API keys use current-user DPAPI protection on Windows; other platforms currently retain plaintext. External client configuration and backups may contain plaintext keys or local gateway tokens. Old database pages and backups may retain earlier plaintext. UI masking and redacted exports do not protect these copies. See [data lifecycle](docs/data-lifecycle.zh.md).

When you configure an API, authentication and request content go to your selected endpoint. Check its source and data handling. Do not attach credentials, full databases, private projects or complete conversations to issue reports.

Online sampling can incur charges. Offline comparisons cannot authenticate a model.

[Pricing](docs/pricing-evidence.zh.md) · [API pricing](docs/automatic-pricing.zh.md)

</details>

<details>
<summary><strong>Preview first use and community</strong></summary>

Isolated environment with simulated data. Reopen the privacy notice in Services & community. The local review marker does not imply marketing consent.

![Welcome](docs/screenshots/welcome.png)

![Community](docs/screenshots/community.png)

</details>

## Community

Join the [AnyAll FUEL QQ group](https://qm.qq.com/q/CSPSaYGIpi) or [report a reproducible issue](https://github.com/EA-Studio-SHARK/fuel-free/issues). Keep keys, private conversations, logs and databases out of public reports.

<img src="web/community-qq.jpg" width="160" alt="AnyAll FUEL QQ group 1139782541">

**QQ 1139782541**　·　[Contributing](CONTRIBUTING.md)　·　[Security](SECURITY.md)　·　[Privacy reports](docs/reporting-and-incidents.zh.md)

FUEL is an [independently maintained](docs/personal-project.zh.md) third-party plugin unaffiliated with DeepSeek. No paid services or guaranteed response times are offered. Model providers may charge for calls.

[MIT license](LICENSE) · [Third-party notices](docs/third-party-notices.md) · [Privacy](docs/privacy-and-services.zh.md) · [Service boundaries](docs/service-boundaries.zh.md)
