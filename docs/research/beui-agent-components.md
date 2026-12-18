# beUI AI Agents 的渲染与运行边界

调研日期为 2026-12-15。范围限于 [beUI 官方 Web 组件目录](https://beui.dev/components/agents.md)的 20 个页面，其中 Loading States 含 3 个独立组件，共 22 个安装项。

**beUI 提供 React DOM 界面，应用负责驱动对话。** [Chat App 源码](https://beui.dev/r/chat-app.json)中的 `chat-app.tsx` 负责侧栏上下文和容器宽度适配。[官方示例](https://beui.dev/components/agents/chat-app.md)在外层用 React 状态保存消息、输入和审批结果，用 `requestAnimationFrame` 逐步显示预设回复。演示中的打字效果无法证明后端采用哪种流式协议。

## 技术栈与源码证据

[官网](https://beui.dev/)通过 shadcn CLI 分发组件源码。按[目录](https://beui.dev/components/agents.md)中的安装名逐项读取 `https://beui.dev/r/<安装名>.json`，合并去重后，`dependencies` 只有 `motion`、`lucide-react`、`@floating-ui/dom`、`clsx`、`tailwind-merge` 和 `shiki`。[安装文档](https://beui.dev/components/agents/chat-app.md)另列 React 和 React DOM。界面使用 Tailwind CSS 和主题令牌，动效从 `motion/react` 导入。清单未声明 Vercel AI SDK、AI Elements、assistant-ui 或 Streamdown 依赖。

| 功能 | 源码与应用的分工 |
| --- | --- |
| 流式正文 | [StreamingResponse](https://beui.dev/r/streaming-response.json) 接收 `children: ReactNode`，处理正文样式、复制、反馈和来源展开。[示例](https://beui.dev/components/agents/streaming-response.md)逐段显示预设内容，Markdown 字符串供复制使用。应用负责接收增量、解析 Markdown、提供引用数据和实现重试。 |
| 代码、差异与工具输出 | [Code Block](https://beui.dev/r/code-block.json)、[File Diff](https://beui.dev/r/file-diff.json) 和 [Tool Result](https://beui.dev/r/tool-result.json) 共用 `agent-code.tsx`，用 Shiki 的 `createHighlighter` 和 `codeToTokensWithThemes` 生成并缓存高亮结果。File Diff 接收已分好的 `FileDiffLine[]`，应用需准备差异行。 |
| 对话滚动 | [Message Scroller 源码](https://beui.dev/r/message-scroller.json)用 `ResizeObserver` 监听内容尺寸变化，默认距底 56 CSS 像素内跟随输出。[文档](https://beui.dev/components/agents/message-scroller.md)说明上翻脱离跟随后可跳回最新消息。消息存储和内容渲染由外层负责。 |
| 输入框 | [Prompt Input](https://beui.dev/r/prompt-input.json) 使用原生 `textarea`，根据测量高度扩展行数，在处理斜杠菜单和提交按键时检查 `isComposing`。Koto 的行内引用仍需独立实现。 |
| 活动与审批 | [Agent Activity](https://beui.dev/components/agents/agent-activity.md) 展示有序事件、跟随进度并在完成时折叠。[Tool Approval](https://beui.dev/r/tool-approval.json) 通过 `onApprove`、`onAlwaysAllow`、`onDeny` 回传选择。调用方负责工具执行和权限处理。 |

## 对 Koto 的意义与局限

结合[确定会话与 ADE 的渲染和交互方案](https://github.com/youranreus/Koto/issues/94)第一轮选型，建议保留 Lexical 行内引用、react-markdown 与 Shiki、TanStack Virtual 和基于 @pierre/diffs 的源码与差异审阅。用 KotoDesign 复现暂停跟随、活动结束折叠与审批等待回执等交互。活动卡片自动折叠需避开用户正在阅读或选择的内容。优先验证虚拟列表在跨消息拖选、卡片高度变化和流式重排时能否保持阅读位置。beUI 的距底阈值仅供参考。

本次核对公开注册表及文档示例，链接指向可更新版本。依赖统计仅覆盖安装项声明，不含完整传递依赖，也无法据此判断使用方的后端选型。未测试长对话性能、原生移植成本或真实模型接入。
