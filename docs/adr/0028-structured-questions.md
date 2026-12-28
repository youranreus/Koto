# 结构化提问保留同步与异步语义

2026-12-23 确认范围，[Spec #172](https://github.com/youranreus/Koto/issues/172) 已实施，待真机验收。同步提问沿用 [ADR 0004](0004-harness-dual-track-adapter-and-ade-v1-cutline.md) 的 Runtime Request。异步提问允许 Agent 继续执行，其可回答状态独立于发起轮次，避免该轮结束时用户失去回答入口。

所有 Harness 优先使用原生结构化提问能力，缺失时由 Koto 内置 MCP 补充。仅根据明确的结构化请求创建问题，避免将普通正文中的列表误判为选项。

## 编码会话的提问方式

2026-12-27 确认，待实施，见 [Spec #188](https://github.com/youranreus/Koto/issues/188)。所有编码 Agent 在需要用户作出决定、确认需求或补充信息时，默认使用结构化提问。普通交流、反问和无需答复的建议保留为正文。

Skill 决定问题内容。即使 Skill 指定用 Markdown 列题，Agent 也应通过提问卡片呈现问题，保留推荐答案和理由。

Koto 根据适配器在当前会话中可可靠使用的能力，明确告知 Agent 调用哪个工具。优先使用原生提问工具，缺少可靠原生能力时指定内置 MCP 的 `koto_ask_user`。普通编码无需调用项目管理工具的指引不限制提问。

同一轮中可独立回答的问题合成一组。依赖前序答案的问题留到下一轮。只有依赖答案的工作需要等待，其他工作可以继续。例如需求访谈应等本轮回答后再展开下一轮，期间可以查阅与选择无关的资料。

当原生工具缺少异步提问能力时，由 `koto_ask_user` 补齐。异步提问创建卡片后立即返回，Agent 可继续独立工作。发起轮次结束后仍可回答，答案沿用现有机制，以用户消息交回原会话。

同一组可同时包含必答决策和可跳过的偏好。用户答完必答项即可提交整组，Agent 收到提交后可以继续依赖这些决策的工作。跳过偏好不代表接受推荐答案。

工具不可用且确认未生成卡片时，Agent 简要说明情况后用正文提问。卡片是否生成尚不明确时，避免重复提问。用户主动取消后不再追问同一问题。

### Antigravity 验收

验收必须使用真实 Antigravity 会话，用户提示中不点名提问工具。以下场景均须通过。

- 信息不足且需要用户决定时，Agent 主动发出提问卡片。
- Skill 要求以 Markdown 进行多题访谈时，同轮问题合并为一组卡片，保留推荐答案和理由。
- 提交答案后，Agent 根据答案继续任务或进入下一轮访谈。
- 信息充分的普通任务直接执行，不发出无关卡片。
- 异步卡片出现后，Agent 继续独立工作。发起轮次结束后提交答案，原会话能收到并使用答案。
- 必答决策和可选偏好出现在同一组。只回答必答项即可提交并继续。

## 跨端回答与助理会话

macOS 和 iOS 均支持在 Coding Session 和 Mind Session 中回答，任一端回答后同步到其他设备。Mind Session 展示面向用户的问题，继续隐藏内部工具调用。[ADR 0022](0022-local-harness-mcp.md) 的本机访问边界保持不变。

Mind 的同步提问使用 Hermes 原生 `clarify` 批量请求。Hub 将题组附在运行中的会话时间线上，以原请求和题目 ID 回传答案，超时或中断时撤销待答状态。同步回答不另发用户消息。

异步提问从助理完整回复末尾独立起行的 `<koto-question>…</koto-question>` 中读取符合约定的 JSON 题组。有效标记转为异步提问，保留前面的说明。客户端和服务端以 `requestedSchema.async` 识别异步提问，重启后仍可回答。异步回答消息使用选项名称，同名题保留原题号和标题，结构化答案保留选项值。整组均为选填时可直接提交空回答。

## 交互与视觉参考

用户指定交互按 [T3 Code 5c789c2](https://github.com/pingdotgg/t3code/tree/5c789c2fab8a14f7000d32d56bdc6d7405d46241) 收敛。以下为实施与验收所用的参考基线。

- [桌面端](https://github.com/pingdotgg/t3code/blob/5c789c2fab8a14f7000d32d56bdc6d7405d46241/apps/web/src/components/chat/ComposerPendingUserInputPanel.tsx)在输入区上方显示可折叠面板，按队列一次处理一组，逐题显示进度，可返回上一题。复用输入框填写自由回答。单选反馈约 200 毫秒后自动前进，末题答案齐备时提交。多选和自由回答手动推进。切换会话保留题号和答案，按会话与请求隔离草稿。
- [移动端](https://github.com/pingdotgg/t3code/blob/5c789c2fab8a14f7000d32d56bdc6d7405d46241/apps/mobile/src/features/threads/PendingUserInputCard.tsx)在底部可折叠卡片中滚动展示整组问题，每题独立填写，统一确认提交。两端仅在请求允许时提供跳过。折叠保留待答状态。已回答问题在历史记录中可展开查看。
- [Codex 适配](https://github.com/pingdotgg/t3code/blob/5c789c2fab8a14f7000d32d56bdc6d7405d46241/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L7186-L7214)识别带 questions 的异步 agentMessage，避免重复展示同一份纯文本。同步答案回到原调用，异步答案以用户消息交回原会话。[运行时测试](https://github.com/pingdotgg/t3code/blob/5c789c2fab8a14f7000d32d56bdc6d7405d46241/apps/server/src/orchestration-v2/runtimeLayer.test.ts#L2363)覆盖执行器退出后回答、相同请求重试和重复回答，只有一次提交生效。
- 视觉参考 [beUI Approval Card](https://beui.dev/components/agents/approval-card) 的提问模式。采用左侧状态图标、标题与弱化进度、紧凑圆角选项行、胶囊形输入及操作按钮，切题使用轻量过渡。颜色、间距、图标和减少动态效果偏好沿用 Koto 规范。
