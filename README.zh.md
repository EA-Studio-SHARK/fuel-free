<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/fuel-dark.png">
    <img src="assets/fuel-light.png" width="174" alt="FUEL">
  </picture>
  <p><strong>在 DeepSeek Harness 里，按会话查看 Token 用量与预估费用。</strong></p>
  <a href="https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Setup.exe"><img src="assets/get-zh.png" width="194" alt="下载 Windows 版"></a>
  <p><sub>Windows x64　·　免费开源　·　安装器未签名</sub></p>
  <p><a href="README.md">English</a>　 ·　 <a href="docs/user-guide.zh.md">使用指南</a>　 ·　 <a href="https://anyall.cc/">官网</a>　 ·　 <a href="https://qm.qq.com/q/CSPSaYGIpi">QQ 交流群</a></p>
</div>

![FUEL 用量概览，展示模拟会话的 Token 趋势、缓存命中和费用估算](assets/demo-zh.png)

<p align="center"><sub>隔离环境中的 FUEL 实际界面，使用模拟数据。费用以服务商账单为准。</sub></p>

## 从一次高消耗回合开始

**找到峰值。** 在「概览」选择时间范围，点击趋势图上的高点，筛出当天的会话。打开「会话分析」，查看哪一回合发出了最多输入，或生成了最长的回复。

**看懂费用。** 两次调用的 Token 数相同，价格也可能不同。在「缓存分析」区分未缓存输入、缓存读写和输出，再按模型核对费率。缺失数据会显示为未知。

**选择要精简的内容。** 先观察工具输出，再按需开启长日志精简、重复读取控制或预算提醒。只用官方模型也能开启本地节流。有自己的 API 时，可在「API 路由」里模拟选路。跨会话接续工作可使用 REUSE 引擎，文件变化后需重新核验。

## 安装与首次使用

1. 打开一次 DeepSeek Harness 桌面版，保存手头的工作。
2. [下载安装器](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Setup.exe)，对照 [SHA-256 清单](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/SHA256SUMS.txt) 核验文件。运行后选择「安装或升级」或「退出并安装」。
3. 在 Harness 侧栏打开 **FUEL**，阅读隐私与许可说明，核对模型费率，再查看已有会话。无需激活或加群。

[完整 Windows 包与图文教程](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Windows.zip) · [首次使用指南](docs/first-use.zh.md) · [版本记录](https://github.com/EA-Studio-SHARK/fuel-free/releases)

<details>
<summary><strong>手动安装、卸载与恢复</strong></summary>

再次运行安装器，点左下角「卸载 FUEL」并确认。历史与备份会保留。升级前保存旧包和数据，自动备份仅覆盖指定范围。回退参见[操作指南](docs/user-guide.zh.md)。也可退出宿主，解压完整包并运行对应 BAT。

[下载 TGZ](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/dsh-fuel-1.1.5.tgz) 手动安装。

~~~powershell
Get-FileHash -Algorithm SHA256 .\dsh-fuel-1.1.5.tgz
dsh plugin --profile desktop add .\dsh-fuel-1.1.5.tgz
~~~

仅在需要卸载时运行以下命令。

~~~powershell
dsh plugin --profile desktop remove dsh-fuel
~~~

</details>

<details>
<summary><strong>兼容版本与源码构建</strong></summary>

运行需要 Node.js ≥24.9.0。声明兼容的 Harness 为 0.2.2-rc.5、0.3.0-rc.1、0.3.0-rc.4，以 [package.json](package.json) 为准。声明范围不代表每个版本均已真机验证。

~~~sh
npm ci
npm test
npm pack
~~~

源码构建产物名为 dsh-fuel-1.1.5.tgz。

</details>

## 费用与隐私

用量与费用取决于宿主上报和配置费率。预算提醒无法阻止所有超支，精简工具输出也可能引发补读。历史开发对照中有一组开启后总 Token 增加了 16.23%。[查看实测条件](docs/validation-status.md)

<details>
<summary><strong>本机数据、API 密钥与计费依据</strong></summary>

用量与配置主要保存在所选 profile 的本机 SQLite。Windows 中 FUEL 数据库内的 API Key 使用当前系统用户 DPAPI 保护，其他系统当前仍明文保存。主动写入外部客户端的配置和备份可能含明文 Key 或本地网关令牌；旧数据库页和备份也可能留有旧明文。界面遮盖或脱敏导出不保护这些副本，参见[数据留存与清理](docs/data-lifecycle.zh.md)。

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

在 **[AnyAll FUEL 交流群](https://qm.qq.com/q/CSPSaYGIpi)** 分享使用方法，或在 [GitHub Issues](https://github.com/EA-Studio-SHARK/fuel-free/issues) 提交可复现的问题。请勿公开密钥、私人会话、日志或数据库。

<img src="web/community-qq.jpg" width="160" alt="AnyAll FUEL 交流群，群号 1139782541">

**QQ 1139782541**　·　[贡献指南](CONTRIBUTING.md)　·　[安全报告](SECURITY.md)　·　[隐私反馈](docs/reporting-and-incidents.zh.md)

FUEL 是[个人维护](docs/personal-project.zh.md)的第三方插件，与 DeepSeek 无官方隶属关系。目前不接受服务订单或付款，不承诺即时回复。模型服务商可能收取调用费用。

[MIT 许可](LICENSE) · [第三方声明](docs/third-party-notices.md) · [隐私与服务](docs/privacy-and-services.zh.md) · [使用边界](docs/service-boundaries.zh.md)
