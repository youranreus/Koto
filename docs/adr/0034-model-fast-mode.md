# 快速模式按模型能力展示，按会话选择

2026-12-27 设计定稿，桌面端与 Machine 已实现，待实机验收。Codex、Claude Code 与 Grok Build 都能为部分模型提供加速，适用范围随设备、账号与模型目录变化。Koto 采用 [T3 Code 的速度档位映射](https://github.com/pingdotgg/t3code/blob/f803310c407e20ef08ce90a3bec1f71f7edeadb9/packages/client-runtime/src/modelTraits.ts#L99-L148)，由 Machine 报告每个模型是否支持快速模式，Coding Session 单独保存开关。这修订了 [ADR 0031](0031-grok-build-sdk-harness-adapter.md) 仅传模型和思考深度的取舍，保留其零补丁 SDK 方案。

## 桌面交互

- 在[模型菜单](../../apps/desktop/src/design/composer-panel.tsx)的「思考深度」上方新增一行。左侧仅显示「快速模式」，右侧为「关闭」或「开启」及右箭头。模型不支持或能力未知时隐藏整行。仅在「模型」上方保留分隔线。
- 与「思考深度」共用悬停和点击行为。二级菜单按「关闭」「开启」排列，当前项打勾。选择后收起整个菜单，无额外额度提示或确认弹窗。
- 开启时在思考深度之后、下拉箭头之前显示 16px 实心闪电，保留品牌图标。关闭后移除闪电。

## 会话与执行

- 初始关闭。切到不支持的模型时清除开启状态，切回后保持关闭，避免意外增加用量。旧客户端省略字段时保留已有选择，旧设备没有能力信息时隐藏入口。
- 沿用 [ADR 0013](0013-session-strategy-updates.md) 的会话配置同步规则。选择立即回显，发送前确认保存，运行中修改从下一轮生效。保存失败回滚并保留输入。服务拒绝加速时反馈原因，不能继续把被拒绝的选择显示为已生效。
- 模型目录与会话配置分开传递。适配器只在当前模型支持时应用选项，不改思考深度、不自动切换模型、不写用户全局偏好。不同速度档位中只映射 Fast，Ultrafast 单独保留。

## 能力依据

| 智能体 | 识别和执行依据 |
| --- | --- |
| Codex | 参考 [T3 Code 的动态档位](https://github.com/pingdotgg/t3code/blob/f803310c407e20ef08ce90a3bec1f71f7edeadb9/apps/server/src/provider/CodexProvider.ts#L300-L346)，从 model/list 识别 serviceTiers 的 priority 或 fast，兼容 additionalSpeedTiers 的 fast。按运行时协议传对应服务档位，关闭时恢复标准速度。参见 [Codex 速度说明](https://developers.openai.com/codex/speed/)。 |
| Claude Code | 官方列出 Fable 5.2、Opus 5.5 和研究预览中的 Opus 5。依据 SDK 的 supportsFastMode 和已知账号限制，使用会话级 fastMode，区分临时冷却与禁用。参考 [T3 Code 的 Claude 选项](https://github.com/pingdotgg/t3code/blob/f803310c407e20ef08ce90a3bec1f71f7edeadb9/apps/server/src/claudeModelOptions.ts#L36-L57)及 [Claude Code 说明](https://code.claude.com/docs/en/fast-mode)。 |
| Grok Build | 仅当 SDK 模型提供可切换的 fast 参数时展示。将[当前固定关闭的默认值](../../apps/machine/src/harness/cursor-model.ts)扩展为显式选择，保留其他模型参数。参考 [T3 Code 的 SDK 映射](https://github.com/pingdotgg/t3code/blob/f803310c407e20ef08ce90a3bec1f71f7edeadb9/packages/provider-cursor/src/server/sdkModel.ts)。 |
| Antigravity 与通用 ACP | 现有适配器未提供可验证的快速模式选项，暂时隐藏。 |

2026-12-27 本机 Codex 的 model/list 在排除隐藏模型后返回 9 个带 priority 的模型，分别为 GPT-6.3 Astra、GPT-6.2 Astra / Sol、GPT-6.1 Terra / Sol、GPT-6 Astra / Sol / Luna 和 GPT-5.6 Luna。此清单仅供核对。实际展示以执行设备返回的能力为准，本次未发送计费请求。
