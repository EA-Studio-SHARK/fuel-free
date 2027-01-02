<div align="center">
  <img src="assets/social-preview.png" width="100%" alt="FUEL — See where your tokens go.">
  <p><strong>Free, open-source usage and cost tracking for DeepSeek Harness</strong></p>
  <p>Trace a spike in daily usage to a single turn. See how much came from input, cache reads and output.<br>Check estimated costs locally and trim repetitive tool output when it gets in the way.</p>
  <a href="https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Setup.exe"><img src="assets/get-en.png" width="210" alt="Download for Windows"></a>&nbsp;&nbsp;
  <a href="#macos"><img src="assets/mac-en.png" width="182" alt="macOS setup guide"></a>
  <p><sub>Windows x64 · Unsigned installer　 /　 macOS · Manual installation, untested</sub></p>
  <p><a href="README.zh.md">简体中文</a>　 ·　 <a href="docs/user-guide.zh.md">Guide</a>　 ·　 <a href="https://anyall.cc/">Website</a>　 ·　 <a href="https://qm.qq.com/q/CSPSaYGIpi">QQ community</a></p>
</div>

![FUEL dashboard with synthetic token usage, cache hits and cost estimates](assets/demo-en.png)

<p align="center"><sub>FUEL in an isolated environment with simulated usage. Your provider’s bill determines actual charges.</sub></p>

## Which turn used the most tokens?

You changed two lines of code, but daily usage doubled. Here’s how to investigate.

1. **Find the turn.** Click the peak in Overview to filter sessions by day. Open Sessions to see whether the spike came from a large input, such as files and logs, or a long response.
2. **Check the price.** In Cache, separate uncached input, cache reads, cache writes and output. Check the rate for each category and model. Two calls with the same token count can cost different amounts.
3. **Trim repeated logs.** If each test run returns a similar wall of text, try the **Balanced** local throttling preset under API Routing and save it. This works with official models without another API key. Compare usage, cost and test results on similar tasks. Turn it off when you need the full trace.

> **Why does the demo show a 70.8% cache hit rate but only 64.6% cache reads?** Both use the same 863,270 tokens. The hit rate divides by input tokens for calls reporting cache data. The breakdown divides by all 1,337,320 tokens, including output. Neither percentage measures money saved.

<details>
<summary><strong>When to use budget alerts, API routing and the REUSE engine</strong></summary>

- **Tracking spending** — Check the currency and model rates before setting a budget alert. An alert cannot cap charges on your provider account.
- **Using another API** — Simulate a route to check the destination and model. Verify the provider and pricing before sending a live request.
- **Resuming work** — Use the REUSE engine to find earlier observations in a new session. Recheck any files that have changed before editing them.

</details>

## Get started

### Windows

1. Open DeepSeek Harness Desktop once and save your work.
2. [Download the installer](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Setup.exe) and verify its [SHA-256 checksum](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/SHA256SUMS.txt). Choose **安装或升级** to install or update, or **退出并安装** to request a graceful exit first.
3. Select **FUEL** in the Harness sidebar. Review the privacy and license notices, then check your model rates. No activation or group membership is required.

[Windows bundle with illustrated guide](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Windows.zip) · [First use](docs/first-use.zh.md) · [Releases](https://github.com/EA-Studio-SHARK/fuel-free/releases)

<details>
<summary><strong>Windows · Manual installation, removal and recovery</strong></summary>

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

### macOS

**Experimental manual installation. Untested on Mac.** This is a Harness plugin package. There is no DMG or PKG. On macOS, FUEL stores custom API keys in plaintext in its local database. Start with official models and leave custom keys blank.

1. Launch DeepSeek Harness Desktop once. Save your work and quit with Command + Q. Back up your data before upgrading.
2. Save the [FUEL 1.1.5 plugin](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/dsh-fuel-1.1.5.tgz) to Downloads. Keep the original filename and leave the archive intact.
3. Use [Desktop’s bundled dsh](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/desktop/README.md#bundled-command-runtime) in Terminal. If it is missing or points to an npm installation, set up the Desktop command first. Installation proceeds only after the checksum passes.

~~~sh
cd "$HOME/Downloads" &&
command -v dsh &&
printf 'eaf89386b9ca07e3b22bb401bdb1b76cc396e97a105b5c1cbdba193e182fdb2f  dsh-fuel-1.1.5.tgz\n' | shasum -a 256 -c - &&
dsh plugin --profile desktop add "$PWD/dsh-fuel-1.1.5.tgz" &&
dsh plugin --profile desktop list
~~~

Look for `dsh-fuel` in the list, then reopen Harness and select FUEL in the sidebar. To uninstall, quit Harness, run `dsh plugin --profile desktop remove dsh-fuel` and reopen Harness.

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
