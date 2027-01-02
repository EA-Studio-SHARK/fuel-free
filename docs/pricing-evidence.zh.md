# 价格来源与适用范围

本轮核对于2027-01-01。API官方公开价格来源 https://api-docs.deepseek.com/quick_start/pricing/ 。当前Flash和V4 Pro峰谷价格为美元/百万Token。手工峰谷模板保持固定，新增自动模板按请求开始时间与已核对的2027节假日表解析，详见automatic-pricing.zh.md。估算不能代替实际账单。

官方Harness接入文档 https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/guide/providers.md 区分账号接入与API Key。账号服务文档 https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/account/deepseek-account/README.md 说明账号和余额接口，但不足以证明该账号的合同费率等同API。因此删除未经核实的账号价格模板，账号费率由用户依据实际合同或账单配置。

API参考模板只为本机已观察到且完全匹配deepseek-official/model的缺价路由填充草稿，已有价格保留，不自动保存。路由标识是配置名称，不是远端身份认证。用户仍须确认端点是自己有权使用的官方API，不向其他服务商推广价格适用范围。

每条参考价记录来源、核对日期和峰谷适用说明，随请求开始时的配置保存至调用证据。修改其他行或费率版本不会追溯重算历史。手动编辑某条价格或模型名后，该行参考来源标记清除，成为自定义价格，避免冒称官方核实。旧记录没有来源时保持为空，不补造证据。

手工参考价是有日期的本地快照。选择自动模板后，使用时最多每日检查固定官方价格页，核对日期不是合同生效日期或当前价格保证。模型调用量缺失、费率未知及缓存字段缺失不视为零。估算不等于供应商账单，不用余额变化或本地requestId宣称逐笔实付。

真实开发样本已发现开启组总Token增加16.23%，其中多数为缓存读，不能把总Token变化比例等同费用变化比例。离线分析表明增长早于首次精简，两组开发路径不同，局部压减不等于净收益。完整本地分析在runs/pro-009/pricing-closeout，不将含会话正文的原始记录公开发布。
