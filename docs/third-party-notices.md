# 随包许可证与来源

主项目 dsh-fuel：MIT，版权原文见根目录 [LICENSE](../LICENSE)。免费普通版与另行提供的部署、维护服务是两件事；服务是否收费不改变已授出的许可。分发副本或重要部分请保留对应版权、许可及免责原文。企业源码和数据沿用其各自来源及访问边界，不通过本包转让他方权利。

| 随包内容 | 依据与归属 |
| --- | --- |
| web/glass.js 与配套样式中的 Liquid Glass | [bilalgursen/liquid-glass，固定版本 7780238](https://github.com/bilalgursen/liquid-glass/tree/7780238992b64e7938f45a8273a42c84c7e68f1c/src/components/liquid-glass)。MIT，© 2026 Bilal Abdullah Gürşen。保留构建产物内声明，不修改上游引擎。 |
| 同一 Glass 构建的其他声明 | tailwindcss 4.3.3（Tailwind Labs）、react 与 react-dom 19.2.8、scheduler 0.27.0（Meta）：MIT；@ui-sdk/core 与 @ui-sdk/react 0.1.0-beta.13（Vercel）：Apache-2.0。原记录逐项许可证见 [LiquidGlass-MIT.txt](LiquidGlass-MIT.txt)，不因文件名含 MIT 将其他组件重新许可为 MIT。 |
| dist/parser/typescript.cjs，离线 TypeScript 语法解析 | Microsoft Corp. 的 TypeScript 5.9.3（Apache-2.0）。scripts/parser.mjs 校验版本并从该依赖原样复制解析器、[完整 Apache-2.0 许可](../dist/parser/LICENSE.txt)和[附带的第三方声明](../dist/parser/ThirdPartyNoticeText.txt)；后者含其依赖的原始归属与许可，三份文件均已与本地 5.9.3 依赖比对哈希。 |
| 分词计数/行为对比中的 TypeScript 移植 | [okyssta/model-fingerprint](https://github.com/okyssta/model-fingerprint)，MIT，© 2026 Kyssta (okyssta)。移植范围为缩短语料与基线检查等；见 [model-fingerprint-MIT.txt](model-fingerprint-MIT.txt)。不因此取得第三方商标、模型权重或 API 使用权。 |

协议格式互操作与直接移植区分：兼容模型服务 API 或客户端配置格式不意味着捆绑或转授权这些服务及客户端。第三方模型、宿主、品牌归各自权利人。本清单是依据当前候选及既有声明的包内清单，不是完整版权链认证。[MIT 标准文本参考](https://spdx.org/licenses/MIT.html)。

2026-12-31 来源复核：[Glass 固定提交的原始许可证](https://raw.githubusercontent.com/bilalgursen/liquid-glass/7780238992b64e7938f45a8273a42c84c7e68f1c/LICENSE) 与 [model-fingerprint 上游许可证](https://raw.githubusercontent.com/okyssta/model-fingerprint/main/LICENSE) 均列 MIT，逐项核对权利人、年份、授权与免责段落。后者指向检查当时的 main，并非对历史移植提交的独立鉴定。两份随包文档按字节保留历史来源文件，Glass 汇编还含构建组件的附加声明，因此其整文件哈希不会等于单份上游 LICENSE。
