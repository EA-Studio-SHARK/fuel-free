<div align="center">

<img src="assets/cover-en.png" width="100%" alt="FUEL · Token usage and cost management for DeepSeek Harness">

**[Download for Windows x64](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Setup.exe)**　 ·　 [Guide](docs/user-guide.zh.md)　 ·　 [Community](https://qm.qq.com/q/CSPSaYGIpi)　 ·　 [简体中文](README.zh.md)

FUEL is a free, open-source plugin for DeepSeek Harness. Track tokens, cache usage and estimated costs by session, find expensive turns and trim long tool outputs.

[Full ZIP](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Windows.zip) · [Checksums](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/SHA256SUMS.txt) · [MIT license](LICENSE) · [Privacy and service status (Chinese)](docs/privacy-and-services.zh.md) · [Third-party notices](docs/third-party-notices.md)

</div>

## What you can do

| Question | How FUEL helps |
| --- | --- |
| Which step used the most tokens? | Inspect sessions, turns and calls using charts and detailed usage records. |
| Why do token counts and costs differ? | Separate uncached input, cache reads, cache writes and output, then check model rates. |
| How can I manage development usage? | Configure budget alerts and optional tool-output trimming, duplicate-read and loop controls. |
| Can I use official models only? | Yes. Local trimming does not require an external API. |
| Can I use my own endpoint? | Optionally configure providers and model routes. Review selection in the offline simulator. |
| Can I continue previous work? | The personal REUSE Engine helps organize and reuse evidence. Revalidate changed files or inputs. |

Personal features are free. Joining a community, buying a service, recharging or holding an enterprise license is not required. Enterprise governance source and historical materials remain separate.

![FUEL overview with synthetic data](docs/screenshots/overview.png)

*Preview with synthetic usage in an isolated environment.*

## Windows installation

Save your work and run **FUEL-Free-1.1.5-Setup.exe**. Review the privacy and license information, then select “退出并安装” (request a graceful exit and install) or “安装或升级” (install or update). Harness opens after a successful install unless you clear the checkbox. Select FUEL in the sidebar for community links, privacy and licenses. Use “卸载 FUEL” in the same EXE to uninstall. This Windows x64 build is unsigned. Verify the source and checksum first. [Illustrated guide in Chinese (open the HTML locally)](docs/windows-setup.zh.html).

**Windows bundle and manual installation**

Download **FUEL-Free-1.1.5-Windows.zip** from the [v1.1.5 release page](https://github.com/EA-Studio-SHARK/fuel-free/releases/tag/v1.1.5). Extract it, save your work, exit Harness, then run “双击安装或升级-FUEL.bat”. The installer verifies the supplied manifest and backs up the specified FUEL data and plugin configuration.

You can also install the matching TGZ manually:

~~~powershell
Get-FileHash -Algorithm SHA256 .\dsh-fuel-1.1.5.tgz
dsh plugin --profile desktop add .\dsh-fuel-1.1.5.tgz
~~~

Restart Harness and open **FUEL** from its sidebar. Check model rates in Settings before interpreting costs. Match SHA-256 against both the release page and the supplied SHA256SUMS.txt.

### Update, uninstall and recovery

Keep the previous package and a data backup. The installer does not back up every host session, other plugins or your whole computer. Exit Harness before running the supplied uninstaller, or use:

~~~powershell
dsh plugin --profile desktop remove dsh-fuel
~~~

Removing the plugin does not erase history or backups. Roll back using the earlier **Free** package and its corresponding backup, as described in the [guide](docs/user-guide.zh.md). Do not overwrite personal configuration with archived professional or enterprise data.

## Measurement limits

- Costs are estimates based on visible usage and configured rates. Provider bills are authoritative. Missing usage or prices remain unknown.
- Trimming results depend on the task, logs and model. Follow-up reads may add usage. No fixed saving or spending cap is guaranteed.
- The later rc.1 real development pair on 2027-01-01 passed feature acceptance and strict builds. Two trims occurred without corresponding full rereads, but total tokens increased 16.23%, so overall savings were not established. The earlier interrupted comparison is listed separately as historical evidence. See [validation details](docs/validation-status.md).
- Model requests and online samples can incur provider charges. Confirm separately before running them. Offline tokenization or behavior comparisons do not authenticate model identity.
- Visibility covers connected host events and configured routes. FUEL does not monitor all activity in every application.

## Local data and API access

Usage and configuration are primarily stored in SQLite under the selected local profile. FUEL database API keys use current-user DPAPI protection on Windows; other platforms currently retain plaintext. External client configuration and backups may contain plaintext keys or local gateway tokens. Old database pages and backups may retain earlier plaintext. UI masking and redacted exports do not protect these copies. See [data lifecycle](docs/data-lifecycle.zh.md).

When you configure an API, authentication and request content go to your selected endpoint. Check its source and data handling. Do not attach credentials, full databases, private projects or complete conversations to issue reports.

## Compatibility and development

Node.js ≥24.9.0 is required. Declared Harness versions are 0.2.2-rc.5, 0.3.0-rc.1 and 0.3.0-rc.4, as listed in [package.json](package.json). A declared range is not a claim of device testing on every version.

~~~sh
npm ci
npm test
npm pack
~~~

The locally built package is named dsh-fuel-1.1.5.tgz.

## Community and services

**An independently maintained personal open-source project. No company or paid service is currently operated.**

[AnyAll website](https://anyall.cc/) · [Issue tracker](https://github.com/EA-Studio-SHARK/fuel-free/issues)

Join **AnyAll FUEL community**, QQ group **1139782541**. Formal support and paid services are not open. No service orders or payments are accepted. Personal features remain available without joining a group. Immediate replies are not promised.

FUEL is an independent third-party plugin, not an official DeepSeek product. The main project uses the [MIT License](LICENSE); third-party notices and licenses are included.

[First-use guide (Chinese)](docs/first-use.zh.md) · [Report an issue](https://github.com/EA-Studio-SHARK/fuel-free/issues) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

[Pricing provenance and applicability (Chinese)](docs/pricing-evidence.zh.md)

[Automatic API pricing / 自动API计价](docs/automatic-pricing.zh.md)

<details open>
<summary>AnyAll FUEL · QQ 1139782541</summary>

<img src="web/community-qq.jpg" width="280" alt="AnyAll FUEL QQ group 1139782541">

</details>

[Data lifecycle / 数据留存与清理](docs/data-lifecycle.zh.md) · [Service boundaries / 使用边界](docs/service-boundaries.zh.md) · [Reporting / 隐私与安全反馈](docs/reporting-and-incidents.zh.md)

[About this personal project / 关于个人项目](docs/personal-project.zh.md)

## First use and community

FUEL shows privacy, cost boundaries, MIT and third-party notices on first open. Review them anytime under Services & community. The review state stays local and is not marketing consent. The QQ invitation is visible by default; [open the official invitation](https://qm.qq.com/q/CSPSaYGIpi) or search **1139782541**. Joining is optional.

Community and first-open notices in the isolated official host, using labeled synthetic usage and no real account data.

![FUEL community](docs/screenshots/community.png)

![FUEL first-open notices](docs/screenshots/welcome.png)
