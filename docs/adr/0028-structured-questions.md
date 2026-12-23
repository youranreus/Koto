# 结构化提问保留同步与异步语义

2026-12-23 确认范围，[Spec #172](https://github.com/youranreus/Koto/issues/172) 已实施，待真机验收。同步提问沿用 [ADR 0004](0004-harness-dual-track-adapter-and-ade-v1-cutline.md) 的 Runtime Request。异步提问允许 Agent 继续执行，其可回答状态独立于发起轮次，避免该轮结束时用户失去回答入口。

所有 Harness 优先使用原生结构化提问能力，缺失时由 Koto 内置 MCP 补充。仅根据明确的结构化请求创建问题，避免将普通正文中的列表误判为选项。

macOS 和 iOS 均支持在 Coding Session 和 Mind Session 中回答，任一端回答后同步到其他设备。Mind Session 展示面向用户的问题，继续隐藏内部工具调用。[ADR 0022](0022-local-harness-mcp.md) 的本机访问边界保持不变。

Mind 的同步提问使用 Hermes 原生 `clarify` 批量请求。Hub 将题组附在运行中的会话时间线上，以原请求和题目 ID 回传答案，超时或中断时撤销待答状态。同步回答不另发用户消息。

异步提问从助理完整回复末尾独立起行的 `<koto-question>…</koto-question>` 中读取符合约定的 JSON 题组。有效标记转为异步提问，保留前面的说明。客户端和服务端以 `requestedSchema.async` 识别异步提问，重启后仍可回答。异步回答消息使用选项名称，同名题保留原题号和标题，结构化答案保留选项值。整组均为选填时可直接提交空回答。

## 交互与视觉参考

用户指定交互按 [T3 Code 5c789c2](https://github.com/pingdotgg/t3code/tree/5c789c2fab8a14f7000d32d56bdc6d7405d46241) 收敛。以下为实施与验收所用的参考基线。

- [桌面端](https://github.com/pingdotgg/t3code/blob/5c789c2fab8a14f7000d32d56bdc6d7405d46241/apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx)在输入区上方显示可折叠面板，按队列一次处理一组，逐题显示进度，可返回上一题。复用输入框填写自由回答。单选反馈约 200 毫秒后自动前进，末题答案齐备时提交。多选和自由回答手动推进。切换会话保留题号和答案，按会话与请求隔离草稿。
- [移动端](https://github.com/pingdotgg/t3code/blob/5c789c2fab8a14f7000d32d56bdc6d7405d46241/apps/mobile/src/features/threads/PendingUserInputCard.tsx)在底部可折叠卡片中滚动展示整组问题，每题独立填写，统一确认提交。两端仅在请求允许时提供跳过。折叠保留待答状态。已回答问题在历史记录中可展开查看。
- [Codex 适配](https://github.com/pingdotgg/t3code/blob/5c789c2fab8a14f7000d32d56bdc6d7405d46241/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L7186-L7214)识别带 questions 的异步 agentMessage，避免重复展示同一份纯文本。同步答案回到原调用，异步答案以用户消息交回原会话。[运行时测试](https://github.com/pingdotgg/t3code/blob/5c789c2fab8a14f7000d32d56bdc6d7405d46241/apps/server/src/orchestration-v2/runtimeLayer.test.ts#L2363)覆盖执行器退出后回答、相同请求重试和重复回答，只有一次提交生效。
- 视觉参考 [beUI Approval Card](https://beui.dev/components/agents/approval-card) 的提问模式。采用左侧状态图标、标题与弱化进度、紧凑圆角选项行、胶囊形输入及操作按钮，切题使用轻量过渡。颜色、间距、图标和减少动态效果偏好沿用 Koto 规范。
