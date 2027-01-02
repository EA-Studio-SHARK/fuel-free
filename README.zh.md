<div align="center">

<img src="assets/cover-zh.png" width="100%" alt="FUEL · DeepSeek Harness 用量与成本管理">

**[下载 Windows x64 安装器](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Setup.exe)**　 ·　 [使用指南](docs/user-guide.zh.md)　 ·　 [QQ 交流群](https://qm.qq.com/q/CSPSaYGIpi)　 ·　 [English](README.md)

FUEL 是 DeepSeek Harness 的免费开源插件。按会话追踪 Token、缓存与预估费用，定位高消耗回合，按需精简工具输出。

[完整 ZIP](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/FUEL-Free-1.1.5-Windows.zip) · [校验值](https://github.com/EA-Studio-SHARK/fuel-free/releases/download/v1.1.5/SHA256SUMS.txt) · [MIT 许可](LICENSE) · [隐私与服务状态](docs/privacy-and-services.zh.md) · [第三方许可](docs/third-party-notices.md)

</div>

## 能帮你做什么

| 你的问题 | FUEL 的用法 |
| --- | --- |
| 哪一步消耗最多？ | 按会话、回合和调用查看用量，结合趋势图与调用明细定位。 |
| 为什么 Token 多，费用不一样？ | 分开查看未缓存输入、缓存读写和输出，再核对模型费率。 |
| 怎么控制开发消耗？ | 设置预算提醒，使用本地工具输出精简、重复读取和循环控制。 |
| 只用官方模型，能用吗？ | 可以，本地节流不要求配置外接 API。 |
| 有自己的 API？ | 可选配置提供方和路由，使用离线模拟检查模型选择。 |
| 继续之前的工作？ | 个人 REUSE 引擎辅助整理和复用证据，输入或文件变化后重新验证。 |

个人功能均免费，不以加群、充值、购买服务或企业授权作为使用条件。企业治理源码与历史材料独立保留。

![FUEL 用量概览，使用模拟数据](docs/screenshots/overview.png)

*隔离环境中的界面演示，使用模拟用量。*

## Windows 安装

请保存工作，双击 **FUEL-Free-1.1.5-Setup.exe**，阅读隐私与许可说明，选择「退出并安装」或「安装或升级」。安装器会请求正常退出 Harness，等待结束后自动继续。安装完成默认自动打开 Harness，可取消勾选。在侧栏进入 FUEL，首次欢迎页提供 QQ 群、官网和隐私与开源声明。卸载请打开同一个 EXE，点击左下角「卸载 FUEL」。此安装器为 Windows x64 版本，未签名，请核实来源和校验值。参阅[图文安装与故障指南（下载后打开 HTML）](docs/windows-setup.zh.html)。

**Windows 完整包与手动安装**

从 [v1.1.5 下载页](https://github.com/EA-Studio-SHARK/fuel-free/releases/tag/v1.1.5) 获取 **FUEL-Free-1.1.5-Windows.zip**。解压，保存工作并退出 Harness，再运行“双击安装或升级-FUEL.bat”。脚本会校验随包清单、备份指定 FUEL 数据和插件配置。

也可使用对应 TGZ 手动安装：

~~~powershell
Get-FileHash -Algorithm SHA256 .\dsh-fuel-1.1.5.tgz
dsh plugin --profile desktop add .\dsh-fuel-1.1.5.tgz
~~~

重启 Harness，在侧栏打开 **FUEL**。先到设置中核对模型费率，再查看自己的会话。SHA-256 应与下载页及包内 SHA256SUMS.txt 一致。

### 更新、卸载与恢复

安装前保留原包和数据备份。脚本备份范围不覆盖整机、所有会话或其他插件。退出宿主后使用随包卸载脚本，或运行：

~~~powershell
dsh plugin --profile desktop remove dsh-fuel
~~~

卸载 FUEL不会自动清空历史和备份。回退用原普通版包和对应备份，详见 [操作指南](docs/user-guide.zh.md)。请勿将旧专业版或企业数据覆盖到普通配置。

## 使用边界

- 界面金额依据可见用量和配置费率估算，以服务商实际账单为准。未知用量或价格显示为未知。
- 节流效果取决于任务、日志与模型，可能需要补读。不保证固定节省比例，也不保证不超预算。
- 2027-01-01后续rc.1真实开发对照中，两组均通过功能验收与严格构建，开启组精简触发2次、未发现对应全文重读，但总Token增加16.23%，未证明整体节省。更早受排障和网络影响的实验单独列为历史记录。条件见 [验证记录](docs/validation-status.md)。
- 模型调用和在线采样可能产生第三方费用，执行前单独确认。离线分词或行为对比不能认证模型身份。
- 仅对接入的宿主事件及配置路由可见，不监控所有应用的完整活动。

## 本地数据与 API

用量与配置主要保存在所选 profile 的本机 SQLite。Windows 中 FUEL 数据库内的 API Key 使用当前系统用户 DPAPI 保护，其他系统当前仍明文保存。主动写入外部客户端的配置和备份可能含明文 Key 或本地网关令牌；旧数据库页和备份也可能留有旧明文。界面遮盖或脱敏导出不保护这些副本，参见[数据留存与清理](docs/data-lifecycle.zh.md)。

配置自己的 API 时，请求内容与鉴权会发送至你选择的端点，先核对来源与数据处理方式。不要在问题反馈中提交密钥、完整数据库、私人项目或完整会话。

## 兼容与开发

运行需要 Node.js ≥24.9.0。声明兼容的 Harness 为 0.2.2-rc.5、0.3.0-rc.1、0.3.0-rc.4，以 [package.json](package.json) 为准。声明范围不代表每个版本均已真机验证。

~~~sh
npm ci
npm test
npm pack
~~~

源码构建产物名为 dsh-fuel-1.1.5.tgz。

## 社区与服务

**个人维护的免费开源项目，无公司主体，当前不开展收费交易。**

[AnyAll 官网](https://anyall.cc/) · [问题反馈](https://github.com/EA-Studio-SHARK/fuel-free/issues)

**AnyAll FUEL交流群，QQ 群 1139782541**，用于使用交流、问题反馈和需求建议。正式客服及收费服务暂未开放，目前不接受服务订单或付款。个人功能免费开源，不加群也能使用。不承诺即时回复。

FUEL 是独立第三方插件，非 DeepSeek 官方产品。主项目使用 [MIT](LICENSE)，第三方归属及许可随包保留。

[首次使用与成本检查](docs/first-use.zh.md) · [反馈问题](https://github.com/EA-Studio-SHARK/fuel-free/issues) · [贡献指南](CONTRIBUTING.md) · [数据与密钥](SECURITY.md)

[价格来源与适用范围](docs/pricing-evidence.zh.md)

[Automatic API pricing / 自动API计价](docs/automatic-pricing.zh.md)

<details open>
<summary>AnyAll FUEL · QQ 1139782541</summary>

<img src="web/community-qq.jpg" width="280" alt="AnyAll FUEL QQ group 1139782541">

</details>

[Data lifecycle / 数据留存与清理](docs/data-lifecycle.zh.md) · [Service boundaries / 使用边界](docs/service-boundaries.zh.md) · [Reporting / 隐私与安全反馈](docs/reporting-and-incidents.zh.md)

[About this personal project / 关于个人项目](docs/personal-project.zh.md)

## 首次使用与社区

首次打开 FUEL 会展示隐私、费用边界和 MIT / 第三方开源许可说明，之后可在「服务与社区」重看。本机保存阅读状态，不代表同意营销。QQ群二维码默认展示，也可[打开官方入群邀请](https://qm.qq.com/q/CSPSaYGIpi)或搜索群号 **1139782541**；加群自愿，免费使用无需加入。

新版社区与首次提示：官方隔离宿主，明确标记的模拟用量，无真实账号数据。

![FUEL community](docs/screenshots/community.png)

![FUEL first-open notices](docs/screenshots/welcome.png)
