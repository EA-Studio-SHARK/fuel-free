<div align="center">
  <img src="assets/social-preview.png" width="100%" alt="FUEL — See where your tokens go.">
  <p><strong>DeepSeek Harness 的免费开源用量与成本管理插件</strong></p>
  <p>从一天的用量高峰追到具体回合，看清输入、缓存和输出各占多少。<br>在本机核对预估费用，按需精简重复的工具输出。</p>
  <a href="https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.6/FUEL-Free-1.1.6-Setup.exe"><img src="assets/get-zh.png" width="194" alt="下载 Windows 版"></a>&nbsp;&nbsp;
  <a href="https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.6/FUEL-Free-1.1.6-macOS-universal.dmg"><img src="assets/mac-zh.png" width="194" alt="下载 macOS 版"></a>
  <p><strong>非官方插件 · 1.1.7 测试分支</strong><br>上方为 1.1.6 正式下载，支持 Harness 0.2.2-rc.5 / 0.3.0-rc.1 / 0.3.0-rc.4。仅测试版额外适配 0.4.0-rc.2。</p>
  <p><sub>1.1.6　·　Windows x64 未签名　·　macOS 13+ 通用版未公证</sub></p>
  <p><a href="#windows">Windows 安装指南</a>　 ·　 <a href="#macos">Mac 安装指南</a>　 ·　 <a href="https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.6/SHA256SUMS.txt">SHA-256</a></p>
  <p><a href="README.md">English</a>　 ·　 <a href="docs/user-guide.zh.md">使用指南</a>　 ·　 <a href="https://anyall.cc/">官网</a>　 ·　 <a href="https://qm.qq.com/q/CSPSaYGIpi">QQ 交流群</a></p>
</div>

![FUEL 用量概览，展示模拟会话的 Token 趋势、缓存命中和费用估算](assets/demo-zh.png)

<p align="center"><sub>隔离环境中的 FUEL 实际界面，使用模拟数据。费用以服务商账单为准。</sub></p>

## 哪次操作用掉了最多 Token？

假如一次修复只改了两行代码，当天用量却翻了一倍，先从这三个地方查起。

1. **定位回合。** 在「概览」点趋势图的高点，筛出当天的会话。打开会话详情，看高消耗回合是传入了大量文件和日志，还是模型生成了长回复。
2. **核对价格。** 在缓存页区分未缓存输入、缓存读取、缓存写入和输出，按模型核对相应费率。即使总量相同，费用也可能不同。
3. **处理重复日志。** 如果每次跑测试都返回相似的长日志，在「API 路由 → 本地节流」选择「均衡」并保存。只用官方模型也能试，无需另配密钥。下次做相似任务时，同时比较用量、费用和测试结果。需要逐行排错时，关闭节流并查看完整输出。

> **为什么图里的缓存命中率是 70.8%，缓存读取却只占 64.6%？** 同样的 863,270 个缓存读取 Token，前者除以上报缓存信息的输入量，后者除以含输出的 1,337,320 个总 Token。两个百分比都不能直接换算成省下的钱。

<details>
<summary><strong>预算提醒、API 路由和 REUSE 引擎，什么时候用？</strong></summary>

- **想控制开销** — 先核对币种和模型费率，再设置预算提醒。达到阈值后仍要留意服务商账单，提醒无法替你锁定账户支出。
- **已有其他 API** — 先模拟选路，看请求会发往哪个端点和模型。确认服务商可信、价格合适后再发送真实请求。
- **新会话继续旧任务** — 用 REUSE 引擎查找之前的分析线索。若相关文件发生变化，先核对当前内容再继续修改。

</details>

## 安装与首次使用

### Windows

1. 打开一次 DeepSeek Harness 桌面版，保存手头的工作。
2. [下载安装器](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.6/FUEL-Free-1.1.6-Setup.exe)，对照 [SHA-256 清单](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.6/SHA256SUMS.txt) 核验文件。运行后选择「安装或升级」或「退出并安装」。
3. 在 Harness 侧栏打开 **FUEL**，阅读隐私与许可说明，核对模型费率，再查看已有会话。无需激活或加群。

[完整 Windows 包与图文教程](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.6/FUEL-Free-1.1.6-Windows.zip) · [首次使用指南](docs/first-use.zh.md) · [版本记录](https://github.com/EA-Studio-SHARK/fuel-free/releases)

<details>
<summary><strong>Windows · 手动安装、卸载与恢复</strong></summary>

再次运行安装器，点左下角「卸载 FUEL」并确认。历史与备份会保留。升级前保存旧包和数据，自动备份仅覆盖指定范围。回退参见[操作指南](docs/user-guide.zh.md)。也可退出宿主，解压完整包并运行对应 BAT。

[下载 TGZ](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.6/dsh-fuel-1.1.6.tgz) 手动安装。

~~~powershell
Get-FileHash -Algorithm SHA256 .\dsh-fuel-1.1.6.tgz
dsh plugin --profile desktop add .\dsh-fuel-1.1.6.tgz
~~~

仅在需要卸载时运行以下命令。

~~~powershell
dsh plugin --profile desktop remove dsh-fuel
~~~

</details>

### macOS

**[下载 1.1.6 通用 DMG](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.6/FUEL-Free-1.1.6-macOS-universal.dmg) · macOS 13+ · Apple 芯片及 Intel**

请核对 [SHA-256](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.6/SHA256SUMS.txt)。安装助手未经 Apple Developer ID 签名及公证，如系统阻止打开，请停止安装，保留系统安全设置。已在 Apple 芯片 Mac 上做隔离命令行测试，Intel 实机及登录后桌面端自动退出和重开尚未验证。

1. 启动一次 DeepSeek Harness 桌面版，保存工作。挂载 DMG 并打开 **FUEL Free Setup**。
2. 选择「安装或升级」。默认自动打开 Harness，在侧栏进入 FUEL。
3. 卸载时再次打开安装助手，选择「卸载 FUEL」。历史、备份和钥匙串密钥会保留。

[安装、恢复与钥匙串帮助](docs/mac.zh.md) · 旧版 1.1.5 TGZ 不含 Mac 密钥保护。请勿用旧版读取新配置。

<details>
<summary><strong>兼容版本与源码构建</strong></summary>

运行需要 Node.js ≥24.9.0。声明兼容的 Harness 为 0.2.2-rc.5、0.3.0-rc.1、0.3.0-rc.4、0.4.0-rc.2，以 [package.json](package.json) 为准。声明范围不代表每个版本均已真机验证。

~~~sh
npm ci
npm test
npm pack
~~~

源码构建产物名为 dsh-fuel-1.1.7.tgz。Mac 需安装 Xcode 命令行工具，在 macOS 下完成 npm ci 和 npm run build 后运行 bash scripts/macos/build.sh。

</details>

## 费用与隐私

用量与费用取决于宿主上报和配置费率。预算提醒无法阻止所有超支，精简工具输出也可能引发补读。历史开发对照中有一组开启后总 Token 增加了 16.23%。[查看实测条件](docs/validation-status.md)

<details>
<summary><strong>本机数据、API 密钥与计费依据</strong></summary>

用量与配置主要保存在所选 profile 的本机 SQLite。Windows 中 FUEL 数据库内的 API Key 使用当前系统用户 DPAPI 保护，macOS 版使用钥匙串保护，其他平台仍明文保存。主动写入外部客户端的配置和备份可能含明文 Key 或本地网关令牌；旧数据库页和备份也可能留有旧明文。界面遮盖或脱敏导出不保护这些副本，参见[数据留存与清理](docs/data-lifecycle.zh.md)。

配置自己的 API 时，请求内容与鉴权会发送至你选择的端点，先核对来源与数据处理方式。不要在问题反馈中提交密钥、完整数据库、私人项目或完整会话。

在线采样可能产生费用，离线对比不能验证模型身份。

[Pricing](docs/pricing-evidence.zh.md) · [API pricing](docs/automatic-pricing.zh.md)

</details>

<details>
<summary><strong>查看首次提示与社区界面</strong></summary>

隔离环境，模拟数据。可在「服务与社区」重看隐私说明。阅读状态保存在本机，不代表营销授权。

![Welcome](docs/screenshots/welcome.png)

![Community](docs/screenshots/community.png)

</details>

## 服务与社区

**企业版 · 需求咨询**　[提交团队预算、报表或私有部署需求](docs/enterprise.md)。仅做需求调研，不接单、不收款。

在 **[AnyAll FUEL 交流群](https://qm.qq.com/q/CSPSaYGIpi)** 分享使用方法，或在 [GitHub Issues](https://github.com/EA-Studio-SHARK/fuel-free/issues) 提交可复现的问题。请勿公开密钥、私人会话、日志或数据库。

<img src="web/community-qq.jpg" width="160" alt="AnyAll FUEL 交流群，群号 1139782541">

**QQ 1139782541**　·　[贡献指南](CONTRIBUTING.md)　·　[安全报告](SECURITY.md)　·　[隐私反馈](docs/reporting-and-incidents.zh.md)

FUEL 是[个人维护](docs/personal-project.zh.md)的第三方插件，与 DeepSeek 无官方隶属关系。目前不接受服务订单或付款，不承诺即时回复。模型服务商可能收取调用费用。

[MIT 许可](LICENSE) · [第三方声明](docs/third-party-notices.md) · [隐私与服务](docs/privacy-and-services.zh.md) · [使用边界](docs/service-boundaries.zh.md)
