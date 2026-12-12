# AI 客户端对话内容区（Conversation Canvas）渲染技术栈深度调研

> **调研日期**：2026-12-11  
> **上下文承接**：承接 [ADR-0006（原生 SwiftUI 双端 Client、共享 Apple 核心层与局部 WebView Diff 岛）](../adr/0006-native-swiftui-client-and-shared-apple-core.md)、既有实机取证（`origin/research/grokbot-desktop-stack:docs/research/grokbot-desktop-stack.md`）与 Apple 客户端基线调研（`origin/research/apple-client-stack:docs/research/apple-client-stack.md`）。  
> **术语范围**：遵循仓库 [`GLOSSARY.md`](../../GLOSSARY.md)（**Mind** / **Hub** / **Machine** / **Client** / **Harness** / **Project** / **Session** / **Coding Session** / **Mind Session** / **Dispatch Proposal** / **Runtime Request**）。  
> **信源纪律**：本文严格区分三类证据等级——**【一手官方】**（官方博客、官方文档、WWDC 会话、开源仓库源码）、**【可核验取证】**（仓库既有实机包取证、公开 LLDB/ASAR 技术剖析）与 **【未公开证实】**（闭源客户端未官方披露的内部细节，绝不将猜测写作事实）；第四部分明确标注为 **【工程权衡与 Koto 建议】**。

---

## 执行摘要（TL;DR）

1. **业界现实格局：主流 AI 桌面端对话内容区压倒性落在 Web DOM，而非纯 SwiftUI。**
   - 在调研的 11 个代表性桌面 AI / Coding Agent 客户端中：**Grok Bot、Claude Desktop、Cursor IDE、T3 Code、OpenAI Codex App、OpenCode Desktop、Cherry Studio、Chatbox** 全部采用 **Electron + Web DOM** 渲染对话内容区；**Raycast 2.x / 2.15** 在 macOS 上采用 **原生 Swift/AppKit（含 Liquid Glass `NSGlassEffectView`）外壳 + `WKWebView` React 内容画布**；仅有 **Zed Agent Panel** 走自研 Rust GPU 框架（**GPUI**），以及 **ChatGPT 经典 macOS / iOS 原生端**坚持 **SwiftUI + AppKit/UIKit 混编**（其中 macOS 端经 LLDB 公开取证可见在 AppKit 文本组件与 SwiftUI 之间做深度混排，且 OpenAI 在 2026 年发布多 Agent 桌面端 Codex App 时也转向了 Electron + Rust 内核）。
2. **「原生 SwiftUI 渲染长对话区能力有限」不是错觉，而是六个客观结构性瓶颈叠加的结果。**
   - SwiftUI `ScrollView` + `LazyVStack` **不做 Cell 实例复用**且高度估算在动态流式输出下极易触发滚动跳动（Scroll Jump）；
   - SwiftUI 原生 `.textSelection(.enabled)` **无法跨 sibling `Text` 视图拖选**；即便使用 `Textual`（`StructuredText`）在单条消息内突破了跨段落选择，在混排「Markdown + 思考折叠块 + 工具卡片 + 多条连续消息」的 **Coding Session** 时间轴上仍难实现浏览器级一拖到底与 `Cmd+F` 页内查找；
   - 流式未闭合 Markdown 容错、复杂宽表、Mermaid 图表与交互式卡片在 Swift 原生生态存在明显供给断层，而 AppKit/TextKit 2 底层（`NSTextView` + `NSTextAttachmentViewProvider` 或 `NSCollectionView`）又面临 TextKit 2 已知布局缺陷与 macOS/iOS 双端分叉维护成本。
3. **面向 Koto 的核心判断：不推翻 ADR-0006 的原生外壳与 Swift `KotoCore`，但需严肃评估「局部 WebView 岛」是否从 Diff 扩展至对话画布。**
   - **不要退回全量 Electron / Tauri v2**：两者都无法实现功能层控件级真 Liquid Glass，且会摧毁 macOS/iOS 共享 Swift `KotoCore` 的零 FFI 优势。
   - **真正需要二选一的是**：
     - **路线 A（坚持 ADR-0006 原生内容区 + 局部补强）**：用 `Textual` + 分块冻结节流（必要时外层列表换 `NSCollectionView`/`UICollectionView`），适合 v1 内容形态聚焦「常规 Markdown + 代码块 + 简洁工具折叠卡」、不强求 Mermaid / 复杂交互表格 / 跨消息拖选的场景；
     - **路线 B（Raycast 2.15 缩小版：原生 Liquid Glass 外壳 + 离线 `WKWebView` 对话画布）**：由于 ADR-0006 已在 v1 引入 `KotoDiffWeb`（离线 Web 打包链），将其演进为统一的离线 `KotoWebCanvas`（共享 React + `Streamdown` + Shiki + KaTeX + Mermaid + `@tanstack/react-virtual` + `@pierre/diffs`），**可在保住 100% 原生 Liquid Glass 壳与 `KotoCore` 唯一状态源的前提下，同时拉满内容区上限并实现 macOS/iOS 对话内容层 100% 复用**。但必须清醒承担真实代价：iOS 26 / macOS 26 原生 SwiftUI `WebPage` 目前**缺少 `WKScriptMessageHandler` 等价推送接口**（仍需薄封 `WKWebView`）、需处理 `WKWebView` 透明合成/防白屏/Liquid Glass 底部留白与快捷键焦点链，以及主界面常驻一个 `WebContent` 进程的内存开销。

---

## 一、代表产品对话内容区技术栈对照表

### 1.1 总览矩阵

| 产品 | 外壳 / 窗口层 | 对话内容区（Conversation Canvas）渲染引擎 | Markdown / 代码 / 数学 / 图表 / 虚拟滚动细节 | 证据等级 |
| :--- | :--- | :--- | :--- | :--- |
| **Grok Bot** (v1.10.1) | Electron（`hiddenInset` 实色，无系统玻璃；N-API 原生辅助） | **Chromium Web DOM**（React + StyleX + Base UI） | `react-markdown` + `remark-gfm` + KaTeX + Shiki，bundle 含 `streamdown`；Composer 为 Tiptap；未见 `@pierre/diffs` / `xterm` | **【可核验取证】**（仓库实机 ASAR/REA 取证） |
| **ChatGPT macOS**（经典原生端） | 原生 **SwiftUI + AppKit**（含 `Option+Space` 全局浮窗与 `AXUIElement` "Work with Apps"） | **原生 AppKit + SwiftUI 混编**（公开 LLDB 取证观察到 `MarkdownTextBlock` 内部将 SwiftUI 视图嵌入 AppKit 文本组件） | 内部 Markdown 解析器、LaTeX 与虚拟滚动细节 **OpenAI 从未官宣**（社区普遍观察为原生非全量 WebView，但内部是否局部混用 TextKit 2 / SwiftUIMath / 自定义 CoreText 属未公开证实） | 外壳与 `MarkdownTextBlock` 混编为 **【一手官方】+【可核验取证】**；内部解析器为 **【未公开证实】** |
| **ChatGPT iOS** | 原生 **SwiftUI + UIKit** | 原生 iOS 渲染管线（非 WebView 套壳） | OpenAI 未发布官方客户端内部渲染架构博文；流式 Markdown 解析器、选区与滚动容器内部实现为 **【未公开证实】** | 原生形态 **【可核验】**；内部渲染栈 **【未公开证实】** |
| **Claude Desktop**（macOS / Windows） | **Electron**（Node 主进程托管本地 MCP `stdio` 子进程 + `app.asar`） | **Chromium Web DOM（React）**，与 `claude.ai` 共享核心 Web UI 资产 | Markdown + 代码块走 Web 渲染管线；**Artifacts**（HTML/React/SVG/Mermaid 实时预览）运行在隔离的**沙箱 iframe** 内；具体内部 Markdown 库未官宣 | Electron / MCP 主进程 **【一手官方】+【可核验取证】**；具体内部 Markdown 库 **【未公开证实】** |
| **OpenAI Codex Desktop App**（2026-02 发布） | **Electron**（`openai-codex-electron`）+ **本地 Rust CLI 执行内核** | **Chromium Web DOM** | 多 Agent 线程、消息流、Diff 审阅与终端均在 Electron Web 前端呈现，沙箱/文件系统/MCP/工具执行由 Rust 内核承担；后续 2026 年逐步整合进统一 ChatGPT 桌面端 | 官方发布与多 Agent 能力 **【一手官方】**；Electron + Rust 内核结构 **【可核验取证】** |
| **Cursor IDE**（Agent / Composer） | **Electron**（VS Code Fork + Node.js） | **Chromium Web DOM**（VS Code Workbench + React / 嵌入式 Webview Canvases） | Agent 对话、`.cursor/plans/` Markdown、Mermaid 与交互式 Canvas 预览全部运行于 Chromium DOM / React Web 管线 | **【一手官方】+【可核验】** |
| **T3 Code** (`pingdotgg/t3code`) | **Electron**（`apps/desktop`）+ 本地 Node WebSocket 后端 | **Chromium Web DOM**（React + Vite，`apps/web`） | 核心时间轴 `MessagesTimeline.tsx` + `ChatMarkdown.tsx`；Diff 审阅用 `@pierre/diffs`；Web 端配合 Shiki，移动端曾优化切换 `@pierre/highlights` | **【一手官方】**（开源仓库源码） |
| **Raycast 2.x / 2.15**（AI Chat） | **原生 Swift / AppKit（macOS，链接 `NSGlassEffectView`，最低 macOS 26）**；C# / WPF（Windows）+ Rust host + 常驻 Node 后端 | **多窗口 `WKWebView`（macOS） / `WebView2`（Windows）** 渲染统一 **React + TypeScript** 前端（`ai-chat-window.html` 等） | 统一 React Web 前端承载 AI Chat / Notes / Launcher；官方工程博文确认针对 `WKWebView` 做了 `NSWindow` 覆写、后台维持展开 frame 防白屏及 Liquid Glass 透明层防闪烁优化 | **【一手官方】**（Raycast 2026-05-14 官方工程博客）+ **【可核验取证】**（仓库实机取证） |
| **Zed Agent Panel** (`zed-industries/zed`) | 原生 Rust 窗口 + **自研 GPU 框架 GPUI**（Metal / Vulkan） | **GPUI 原生 GPU 渲染树**（零 WebView、零 Electron） | `crates/markdown` 基于 `pulldown-cmark`（GFM）解析为 GPUI 元素并支持 `defer_parsing` 延迟解析；`crates/agent_ui` 用 GPUI `ListState` 渲染消息流；通过 `Merman` 原生渲染 Mermaid；支持工具/Shell 输出选区与 `MentionUri` 跳转 | **【一手官方】**（开源仓库源码） |
| **OpenCode Desktop** (`anomalyco/opencode`) | **Electron**（曾尝试 Tauri，后为消除跨 OS WebView 差异迁回 Electron） | **Chromium Web DOM（SolidJS）** | `package.json` 明确使用 `solid-js` + `marked` + `marked-shiki` + `shiki` | **【一手官方】**（开源仓库 `package.json`）+ 社区迁移记录 |
| **Cherry Studio** (`CherryHQ/cherry-studio`) | **Electron**（`electron-vite`） | **Chromium Web DOM（React）** | `react-markdown`（remark/micromark）+ KaTeX（`rehype-katex` / Tiptap math）+ `mermaid` + 虚拟列表（`MessageVirtualList` / `virtua`），并对重型管线做懒加载优化 | **【一手官方】**（开源仓库源码与 Issue） |
| **Chatbox** (`chatboxai/chatbox`) | **Electron**（`electron-vite`） | **Chromium Web DOM（React）** | Markdown 解析（`markdown-it` 等）+ `KaTeX` + `Mermaid` | **【一手官方】**（开源仓库源码） |

### 1.2 关键代表样本的补充说明（防误读）

1. **Grok Bot 与 Koto 的视觉启发边界**（【可核验取证】）：  
   根据仓库 `grokbot-desktop-stack.md` 对本机 `Grok Bot.app` v1.10.1 的解包与 REA 分析，Grok Bot 是 Cursor（Anysphere）团队打造的 Electron 应用，采用 React + StyleX + Base UI + Tiptap + `react-markdown`/`remark-gfm`/KaTeX/Shiki（且 bundle 中已包含 `streamdown`）。它看起来克制精致靠的是实色层级与动效，而非系统材质；其对话内容区完全享受了成熟的 Web 渲染栈红利。
2. **ChatGPT macOS 的真实启示**（【可核验取证】+【未公开证实】）：  
   开发者 Oskar Groth 在 2025-12-11 的 LLDB 逆向排查博文 [*Debugging Strange CALayers in ChatGPT*](https://oskargroth.com/blog/debugging-strange-calayers-in-chatgpt) 中证实，ChatGPT 经典 macOS 端在文本内容区并非「纯 SwiftUI `Text`」，而是将 SwiftUI 视图嵌入了 AppKit 文本组件（`MarkdownTextBlock`），并且这种 SwiftUI-AppKit 深度混排甚至触发了 macOS Core Animation `geometryFlipped` 竞态导致文字上下颠倒（后经 Apple 与 OpenAI 工程师确认为 SwiftUI 框架缺陷）。同时必须严格说明：**OpenAI 并未公开 ChatGPT macOS/iOS 的完整内容区渲染源码或技术论文**，因此社区对其内部是否使用 TextKit 2、自定义 `NSLayoutManager` 或局部渲染策略的推断均属于未公开证实信息。
3. **Raycast 2.0 / 2.15 转向原生壳 + `WKWebView` 的真实动机与隐性成本**（【一手官方】）：  
   Raycast 工程师 Petr Nikolaev 与 Thomas Paul Mann 在 2026-05-14 发布的官方技术博客 [*A Technical Deep Dive Into the New Raycast*](https://www.raycast.com/blog/a-technical-deep-dive-into-the-new-raycast) 中坦承：
   - Raycast v1 是纯 Swift + AppKit（他们几乎不用 SwiftUI，认为其在性能与控制粒度上达不到启动器要求）；
   - v2 转向 **原生壳（macOS Swift/AppKit + Windows C#/WPF）+ `WKWebView`/`WebView2` React 前端 + 常驻 Node 后端 + Rust 索引引擎** 的核心驱动力有两个：**跨 Windows 平台统一产品代码**，以及 **React 热重载将 UI 迭代周期从重编译 Swift Target 压缩到 1 秒以内**；
   - **但做出原生手感代价不菲**：团队专门覆写 `NSWindow` 逻辑以绕开 WebKit 在窗口缩放动画期间挂起绘制的问题、强制 `WKWebView` 在后台维持展开尺寸避免切换闪烁，并在 macOS 26（Tahoe）Liquid Glass 下投入了大量透明合成防闪烁工作。
4. **Apple 原生 Swift 文本生态现况**（【一手官方】）：
   - [`gonzalezreal/swift-markdown-ui`](https://github.com/gonzalezreal/swift-markdown-ui) 已明确进入维护模式（*"Maintenance mode — new development in Textual"*）；
   - 其继任者 [`gonzalezreal/textual`](https://github.com/gonzalezreal/textual)（MIT，Swift 6，要求 macOS 15+ / iOS 18+）基于 Foundation `AttributedString` 与 SwiftUI 原生文本管线重写，提供 `InlineText` / `StructuredText`、Prism 代码高亮、GFM 表格、`swiftui-math` 数学附件及 `.textual.textSelection(.enabled)` 跨块选区；
   - 底层解析与编辑器生态另有 Apple 官方 [`swiftlang/swift-markdown`](https://github.com/swiftlang/swift-markdown) 及基于 TextKit 2 的 [`krzyzanowskim/STTextView`](https://github.com/krzyzanowskim/STTextView)。

---

## 二、为什么原生 SwiftUI 渲染长对话流会感到「能力有限」

用户直觉感受到的「原生 SwiftUI 渲染对话内容区能力有限」，并非编码技巧不足，而是由 SwiftUI 当前架构与 Apple 原生文本栈的 **六个客观技术瓶颈** 共同决定的：

### 2.1 虚拟化与动态高度贴底滚动（`ScrollView` + `LazyVStack` 的结构性短板）

- **无真正 Cell 复用（【一手官方】+ 社区实测）**：Apple 官方文档明确说明 [`LazyVStack`](https://developer.apple.com/documentation/swiftui/lazyvstack) 仅按需延迟创建进入视口的子视图，**并不提供类似 `UITableView` / `NSCollectionView` 的 Cell 实例回收复用池**。在长达数百轮对话、包含大量代码块与折叠工具输出的 **Coding Session** 中，容易出现内存持续攀升或回滚时重算卡顿。
- **动态高度估算引发滚动跳动（Scroll Jump）**：`LazyVStack` 对未测量或离屏消息采用估算高度。当末尾消息以每秒数十个 token 的频率持续增高、或用户上滑查看历史并展开一个工具调用折叠块时，估算值与真实高度的偏差会导致滚动偏移量剧烈抖动。
- **贴底锚定与用户上滑意图的冲突**：尽管 Apple 在近年补充了 [`defaultScrollAnchor(_:for:)`](https://developer.apple.com/documentation/swiftui/view/defaultscrollanchor(_:for:)) 等 API，但在高频流式高度增长 + 向上加载历史 + 用户中途打断自动滚动的复合场景下，开发者仍须手写大量防抖、几何监听与状态守卫。
- **Web 生态对比（【一手官方】）**：[`@tanstack/react-virtual`](https://tanstack.com/virtual/latest) 已一等支持聊天场景专属原语 `anchorTo: 'end'`、`followOnAppend: true` 与 `measureElement` 动态测量；轻量级方案 [`stackblitz-labs/use-stick-to-bottom`](https://github.com/stackblitz-labs/use-stick-to-bottom) 则直接绕开 Safari/WebKit 缺失 CSS `overflow-anchor` 的限制，用 `ResizeObserver` + 速度弹簧实现零抖动贴底。

### 2.2 流式 Markdown 容错自愈与高频重排开销

- **半截语法闪烁**：LLM 流式输出在绝大多数帧里都是「语法不合法的 Markdown」（未闭合的 `**`、只吐了一半的代码围栏 `` ```swift ``、残缺的 GFM 表格行、未闭合的 `$$` 公式）。原生解析器（如直接喂给 `AttributedString(markdown:)` 或 `swift-markdown`）在未闭合时会把原始内容先渲染成纯文本、闭合瞬间整块跳变为富文本，视觉闪烁严重。
- **高频重排与视图树失效**：早期 `MarkdownUI` 将整段文档拆成深层嵌套的 SwiftUI 视图树，每来一次 token 就全量重解析重建，帧率迅速崩塌（这也是作者弃旧建新写 `Textual` 的核心原因）。即便改用 `Textual`，应用层仍需自行实现「50–80ms 节流 + 冻结历史块缓存 + 未闭合 Markdown 预修补」；且 `Textual` 仓库公开 Issue 记录显示，高频布局变化下曾出现 `onChange(of: AnyTextLayoutCollection)` 单帧多次触发以及重排后旧选区越界崩溃等边界问题（【一手官方】GitHub Issue/PR）。
- **Web 生态对比（【一手官方】）**：[`vercel/streamdown`](https://github.com/vercel/streamdown) 专为 AI 流式输出设计，已将 **Remend 语法自愈预处理器** + **块级 LRU 记忆化（已稳定块零重渲染）** + **`isAnimating` 流式期降级** + **Shiki / KaTeX / Mermaid 懒加载** 封装为开箱标准件。

### 2.3 跨段落、跨卡片、跨消息的连续文本选择与页内查找

- **SwiftUI 原生 `Text` 的选区孤岛（【一手官方】）**：SwiftUI 的 [`.textSelection(.enabled)`](https://developer.apple.com/documentation/swiftui/view/textselection(_:)) 作用范围严格受限于**单个 `Text` 视图内部**，无法用鼠标从第一段拖选到第二段、代码块或下一条消息。
- **单消息内突破 ≠ 时间轴级突破**：`Textual` 通过自研 `TextLayout` 选区协调器实现了单个 `StructuredText` 内部跨段落/跨块选区；但当对话内容区由「用户消息 + 思考折叠块 + 工具执行卡片 + 助手正文 + 多条历史消息」交错构成时，各原生视图之间依然形成选区断层——用户无法像在 Grok Bot / Claude / 浏览器中那样「从上一条回答一路拖选到下一条命令输出再 `Cmd+C`」。
- **页内搜索（`Cmd+F`）缺失**：Web 引擎天然内置全文查找、命中计数、所有匹配项高亮与滚动定位；纯 SwiftUI 列表若要实现跨虚拟化消息的全文搜索高亮并精确滚至匹配行，需完整自研一套索引与高亮着色管线。

### 2.4 复杂富内容与可视化组件的生态天花板

| 富内容类型 | 原生 SwiftUI / `Textual` 现状 | Web DOM 生态现状 |
| :--- | :--- | :--- |
| **复杂 GFM 表格** | `Textual` 支持标准 GFM 表格，但超宽多列表格的平滑横向滚动、粘性表头/首列、单元格内复杂混排与一键导出 CSV/Markdown 需大量定制 | CSS Grid/Table + 容器横向滚动 + 极低成本自定义复制/排序 |
| **代码高亮** | `Textual` 内置 Prism（语言覆盖与精准度弱于基于 TextMate 语法的 Shiki），或需引入 `swift-tree-sitter` 自行维护语法包 | **Shiki**（VS Code 同源 TextMate 语法，与 `@pierre/diffs` 共享主题与语言包，零割裂） |
| **LaTeX 数学公式** | 需集成 `SwiftUIMath` 附件，复杂宏/矩阵/对齐环境覆盖度低于 KaTeX/MathJax | **KaTeX**（近乎完整 TeX 覆盖，毫秒级同步渲染） |
| **Mermaid / 流程图 / SVG / 交互图表** | **Swift 原生生态几乎空白**（`Textual` 不含 Mermaid；连 Zed 都专门在 Rust 侧集成了 `Merman` 渲染器），若要在原生 App 里画 Mermaid 往往被迫为单个图表嵌一个子 `WKWebView` | **`mermaid.js` / `@streamdown/mermaid`** 开箱即用，自带缩放、平移与全屏预览 |
| **思考块 / 工具流 / 审批卡混排** | 单个 SwiftUI 卡片写法优雅，但与长文本流混排时易与选区、动态高度、折叠防跳动相互掣肘 | React 组件无缝嵌入 Markdown/Timeline 树，展开折叠由 `ResizeObserver` / 虚拟列表平滑吸收 |

### 2.5 降级到底层 AppKit（`NSTextView` / TextKit 2 / `NSCollectionView`）的现实泥潭

当开发者试图用 AppKit 绕过 SwiftUI 局限时，通常会撞上两堵墙（【一手官方】Apple 文档 + `STTextView` 作者 Marcin Krzyżanowski 与社区一手记录）：

1. **方案 2A（`NSCollectionView` / `NSTableView` + 每格内嵌 `NSTextView`）**：解决了 Cell 复用与滚动平滑度，但**天然丧失跨消息/跨 Cell 拖选**，且在 `NSCollectionView` 中对变高 `NSTextView` 做流式动态高度自适配依然容易产生滚动抖动；同时 iOS 端需要平行维护一套 `UICollectionView` + `UITextView` 桥接代码。
2. **方案 2B（单一 `NSTextView` + TextKit 2 + `NSTextAttachmentViewProvider` 承载卡片/代码块）**：理论上保留全局文本选区，但实务痛点极深——
   - TextKit 2（[`NSTextLayoutManager`](https://developer.apple.com/documentation/uikit/nstextlayoutmanager)）长期存在已知框架缺陷：动态尺寸的 [`NSTextAttachmentViewProvider`](https://developer.apple.com/documentation/uikit/nstextattachmentviewprovider)（用于塞入折叠卡片、宽表、代码块）在 `tracksTextAttachmentViewBounds` 与 `attachmentBounds` 联动时极易抖动或引发 Swift 6 `MainActor` 隔离崩溃；
   - `NSTextLayoutManager` 渲染属性在大文档动态编辑时偶发刷新失灵；
   - macOS（AppKit `NSTextView`）与 iOS（UIKit `UITextView`）细节差异显著，单人维护两套底层 TextKit 2 黑魔法的性价比极低。

### 2.6 AI 时代前端渲染生态的迭代复利

AI 对话界面正处于形态高速演进期（深度思考流、多步工具链聚合、行内 Diff 片段、可交互结构化表单、可视化图表）。在 Web 生态中，Vercel、Cursor、Anthropic、OpenAI、StackBlitz 等头部团队持续开源并打磨基础设施；而在纯 SwiftUI 侧，开发者不仅要自己解决底层滚动与选区，还要独自追赶每一种新富内容形态的渲染器实现。

---

## 三、业界四大主流渲染架构深度对比矩阵

为便于精确比较，下面将「方案 4」细分为 **4A（Electron）**、**4B（Tauri v2）** 与 **4C（自研 GPU UI 如 Zed GPUI）**，与前三大原生/混合路线同台评估：

| 评估维度 | 方案 1：纯 SwiftUI<br>(`ScrollView`/`LazyVStack` + `Textual`) | 方案 2：AppKit / UIKit 底层原生<br>(`NSCollectionView` + `NSTextView` / TextKit 2) | 方案 3：原生 Liquid Glass 外壳 + `WKWebView` 对话画布<br>(Raycast 2.15 收敛版) | 方案 4A：全量 Electron<br>(Grok Bot / Claude / Cursor / Codex) | 方案 4B：全量 Tauri v2<br>(Rust + `WKWebView`) | 方案 4C：自研 GPU UI<br>(Zed GPUI) |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **代表产品 / 生态** | 小型原生 macOS/iOS AI 客户端、`Textual` | ChatGPT 经典 macOS 端（混编）、`STTextView` | **Raycast 2.15**（全窗口版）；Koto 可收敛为仅内容画布版 | Grok Bot、Claude Desktop、Cursor、T3 Code、Codex App、OpenCode、Cherry Studio | 轻量化跨平台桌面 Web 应用 | **Zed** Agent Panel |
| **流式性能（60/120Hz）** | ★★★☆☆<br>需手写节流 + 冻结块；复杂块流式重排易掉帧 | ★★★★☆<br>TextKit 2 视口布局快，但动态附件与 SwiftUI 桥接易出抖动/竞态 | ★★★★★<br>`Streamdown` 块级 LRU 记忆化 + 30–60fps 增量帧合批，120Hz 稳健 | ★★★★★<br>Blink 引擎 + `Streamdown`，全平台表现一致 | ★★★★☆<br>macOS 上同为 `WKWebView`，表现接近方案 3 | ★★★★★<br>Metal/Vulkan 原生 GPU 绘制，理论延迟最低 |
| **超长回复虚拟化与贴底滚动** | ★★☆☆☆<br>`LazyVStack` 无 Cell 复用，变高估算易跳动 | ★★★★☆<br>`NS/UICollectionView` 复用成熟，但变高流式贴底仍需深调 | ★★★★★<br>`@tanstack/react-virtual` (`anchorTo: 'end'`) / `use-stick-to-bottom` 成熟稳定 | ★★★★★<br>同左，且 Chromium 原生支持 `overflow-anchor` | ★★★★★<br>同方案 3（需规避 WebKit 缺 `overflow-anchor`） | ★★★★☆<br>GPUI `ListState`，需团队自建维护滚动细节 |
| **跨块/跨消息选区与 `Cmd+F`** | ★★☆☆☆<br>`Textual` 仅限单条消息内；跨消息与 `Cmd+F` 缺失 | ★★☆☆☆ ~ ★★★☆☆<br>Cell 模式断跨消息选区；单 `NSTextView` 附件极难维护 | ★★★★★<br>统一 DOM 原生跨任意消息/卡片拖选；原生页内查找 | ★★★★★<br>浏览器级完整选区与查找 | ★★★★★<br>同方案 3 | ★★★☆☆<br>需手工实现选区映射与 `thread_search_bar` |
| **富内容上限**<br>（表格/LaTeX/Mermaid/卡片） | ★★☆☆☆<br>缺 Mermaid 与复杂图表；复杂宽表与交互卡受限 | ★★★☆☆<br>仍缺 Mermaid/复杂前端组件；嵌交互卡片成本高 | ★★★★★<br>Shiki + KaTeX + Mermaid + `@pierre/diffs` + 任意 React 交互卡片全覆盖 | ★★★★★<br>全量 Web 生态天花板最高 | ★★★★★<br>全量 Web 生态（仅需注意少量 WebKit CSS/WebGL 差异） | ★★★☆☆<br>每加一种富媒体都需 Rust 自研（如另写 `Merman`） |
| **内存、冷启动与包体** | ★★★★★<br>最低内存、最快冷启动、最小包体 | ★★★★★<br>纯原生单进程，指标与方案 1 同级 | ★★★★☆<br>原生秒启；常驻 1 个 `WebContent` 进程（约 +50–150MB，远低于 Electron），离线静态包数 MB | ★★☆☆☆<br>内置 Chromium + Node，包体上百 MB，多进程常驻内存高 | ★★★★☆<br>包体极小（`<1MB` 起步），主界面常驻 `WKWebView` | ★★★★★<br>原生二进制，极快启动与低内存 |
| **与 macOS 26 Liquid Glass 原生壳协同度** | ★★★★★<br>100% 一等公民（控件折射/形变融合/`Reduce Transparency`） | ★★★★☆<br>外壳原生，底层视图桥接需留意层级/坐标翻转细节 | ★★★★☆<br>顶栏/侧栏/悬浮 Composer 保留 100% 真 Liquid Glass；但需精细处理 `WKWebView` 透明防白屏、底部 `contentInset` 与焦点链 | ★★☆☆☆<br>内置仅 `NSVisualEffectView`；无控件级真 Liquid Glass | ★★★☆☆<br>`window-vibrancy` 仅支持窗口底板玻璃，内部控件仍靠 CSS 模拟 | ★★☆☆☆<br>自绘 GPU 引擎不走 SwiftUI/AppKit 原生控件体系 |
| **单人维护成本与 iOS 26 复用** | ★★★★☆<br>单栈 Swift 极简；但一旦补齐富内容/选区/贴底会陷入长期自研泥潭 | ★★☆☆☆<br>需维护 AppKit + UIKit 双套底层桥接与 TextKit 2 避坑，单人极重 | ★★★★☆<br>Swift（`KotoCore` + 壳）+ 离线 TS/React（对话画布 + Diff）；**对话画布在 macOS/iOS 100% 复用**，但须维护清晰的单向桥接协议 | ★★☆☆☆<br>无法运行于 iOS；与原生 iOS 端核心状态机须 TS/Swift 双写 | ★★☆☆☆<br>与原生 iOS 共享核心层须引入 Rust + UniFFI（Swift+Rust+TS 三栈） | ★☆☆☆☆<br>自研 GPU UI 框架与全部生态组件，完全不适合单人项目 |

---

## 四、面向 Koto 的演进建议与取舍（工程权衡）

> 以下分析严格立足于 Koto 的产品前提与 [ADR-0006](../adr/0006-native-swiftui-client-and-shared-apple-core.md) 约束：**单人长期维护、目标平台锁定 macOS 26 / iOS 26（原生 Liquid Glass 功能层）、`KotoCore` 纯 Swift 双端共享（零 FFI）、且 ADR-0006 已在 v1 纳入离线打包的 `KotoDiffWeb`（`@pierre/diffs`）**。

### 4.1 明确排除的路线

- **不回退全量 Electron / Tauri v2（方案 4A/4B）**：ADR-0006 放弃二者的根本前提并未改变——Electron 无法实现局部功能层真 Liquid Glass 且割裂 iOS 运行时；Tauri v2 引入 Rust + UniFFI 三语言栈且同样只有窗口底板玻璃。
- **不走全量 AppKit/UIKit TextKit 2 底层重造（方案 2）**：对单人项目而言，同时驾驭 AppKit `NSTextView`/`NSCollectionView` 与 UIKit `UITextView`/`UICollectionView` 的 TextKit 2 坑位，不仅工程投入远高于 Web 画布，最终还是无法获得 Mermaid、Shiki 统一高亮与高上限交互表格。
- **不照搬 Raycast 2.15 的全栈重型化**：Raycast 2.15 为了跨 Windows 才引入了 Node 后端、Rust host 与多窗口 WebView；Koto 已有纯 Swift `KotoCore` 与 `Machine` 守护进程，**绝对不应**在客户端内再塞入 Node 进程，也**不应**把侧栏、顶栏、设置页、悬浮 Composer 或终端放进 WebView。

### 4.2 真正的十字路口：方案 1（继续原生）vs 方案 3 收敛版（原生壳 + 离线 `WKWebView` 对话画布）

先看一个 **ADR-0006 已经改变的边际成本事实**：  
在最初写 `apple-client-stack.md` 时，保持「零 Web 工具链」曾是纯原生的一大加分项；但 **ADR-0006 已经为了多文件 Split Diff + 行级批注，在 v1 正式引入了 `KotoDiffWeb`（离线静态 Web 资源 + WebKit 挂载）**。这意味着：
- 仓库里**已经存在**一套极轻量的前端打包管线（Vite + TypeScript + Shiki/`@pierre/diffs`）；
- 因此，评估「是否让对话内容区也进入 WebView」时，**边际新增的并不是一整套陌生技术栈，而是「把现有的离线 Diff 岛扩展为共享的离线内容画布（`KotoWebCanvas`）」，并付出常驻 WebView 与原生壳深度磨合的工程成本**。

#### 两者真实收益与代价的直面对比

| 权衡项 | 坚持 ADR-0006 现状（`Textual` 原生对话流 + 仅 Diff 用 WebView） | 升级为「原生 Liquid Glass 外壳 + 离线 `WKWebView` 对话画布」 |
| :--- | :--- | :--- |
| **日常内存与冷启动** | **胜出**：日常停留在 **Mind Session** / **Coding Session** 时 0 个 `WebContent` 进程，纯原生最低内存 | **代价**：主会话界面常驻 1 个 `WebContent` 进程（约 +50–150MB 级增量，远轻于 Electron 但重于纯原生） |
| **流式长对话上限** | **短板明显**：需自写未闭合 Markdown 容错、节流冻结块、防滚动跳动；超长 **Coding Session** 易出现卡顿或跳动 | **压倒性胜出**：`Streamdown` + `@tanstack/react-virtual` + `use-stick-to-bottom` 一步到位 |
| **富内容与跨消息选区** | **短板明显**：无 Mermaid、表格交互弱、代码高亮与 Diff 岛（Shiki）割裂、无法跨消息/工具卡拖选、无原生 `Cmd+F` | **压倒性胜出**：与 Diff 岛共用 Shiki 主题、原生支持 KaTeX / Mermaid / 复杂表格 / 跨消息拖选 / `Cmd+F` |
| **macOS + iOS 内容层维护** | **中等**：SwiftUI 复用度高，但若为修滚动/选区下沉 AppKit/UIKit，双端立即分叉 | **隐性红利**：对话内容画布 bundle 在 macOS 与 iOS **100% 共享**，仅用响应式 CSS 区分桌面/移动端排版密度 |
| **壳层协同与工程坑位** | **最省心**：原生滚动边缘自动喂给 Liquid Glass `scrollEdgeEffectStyle`，键盘/快捷键/VoiceOver 天然一致 | **必须攻克的硬工程成本**（见下文 4.3 详列）：薄封 `WKWebView`、防首帧白屏、透明背景与悬浮 Composer 折射对齐、iOS 键盘视口联动、快捷键焦点链 |

### 4.3 若采用「原生壳 + `WKWebView` 对话画布」，必须直面的 5 个工程坑（一手避坑清单）

1. **不能依赖 iOS 26 / macOS 26 原生 SwiftUI `WebView` / `WebPage` 做重双向通信（【一手官方】限制）**：  
   WWDC25 推出的 SwiftUI `WebPage` 虽支持 Swift→JS 的 [`callJavaScript(_:arguments:in:contentWorld:)`](https://developer.apple.com/documentation/webkit/webpage/calljavascript(_:arguments:in:contentworld:)) 与 [`URLSchemeHandler`](https://developer.apple.com/documentation/webkit/webkit_for_swiftui)，但**目前未提供与 `WKScriptMessageHandler` 等价的原生 JS→Swift 事件推送通道**。对话画布需要实时回传「点击工具卡展开/跳文件」「点击行级引用」「审批 **Runtime Request**」「右键菜单上下文」「是否贴底」等事件，因此生产落地**应直接薄封 `WKWebView`（`NSViewRepresentable` / `UIViewRepresentable`）**，通过 `WKUserContentController`（`WKScriptMessageHandler`）+ `WKURLSchemeHandler` 加载离线 Bundle。
2. **状态架构严守「单向投影」，绝不在 Web 侧维护第二份状态权威**：  
   - 唯一状态源留在 Swift `KotoCore`（快照 + 按 `seq` 增量事件归约）；
   - Swift→Web 严禁每次收到 token 就把整条 **Session** JSON 全量 `evaluateJavaScript` 推过去，必须采用 **30–60fps 合帧增量补丁（Append / Patch Frame）**；
   - Web 侧不做网络请求、不做持久化、不碰 Keychain，只负责把增量帧渲染为 DOM，并把用户交互以强类型 Action JSON 回传给 Swift。
3. **透明合成、防白屏与 Liquid Glass 视觉衔接**：  
   - 借鉴 Raycast 2.0 官方经验：必须关闭 `WKWebView` 默认白底（macOS `setValue(false, forKey: "drawsBackground")` 或透明 CSS + 与实色内容层精确同步的系统语义背景色）、在 App 启动后后台预热 1 个复用的 `WKWebView` 实例池，切换 **Session** 时直接复用同一画布实例切数据，**彻底消除切换会话时的白屏与重新加载延迟**；
   - 底部悬浮 Liquid Glass Composer 叠在画布上方时，Swift 侧通过动态高度回调同步 CSS `--composer-inset-bottom`，确保消息末尾不被遮挡且滚过玻璃底部时呈现自然的背景色彩折射。
4. **Safari / WebKit 特性适配**：  
   - `WKWebView` 底层是 WebKit（非 Chromium），**不能依赖 CSS `overflow-anchor`** 实现贴底防跳动，必须使用 `ResizeObserver` 驱动方案（如 `use-stick-to-bottom` 或 `@tanstack/react-virtual` 的 `anchorTo: 'end'` + `measureElement`）；
   - 严禁在画布内叠加重型 WebGL Canvas（终端仍保持原生 `SwiftTerm`，不进 WebView）。
5. **macOS 快捷键焦点链与 iOS 键盘体验**：  
   - macOS 需明确区分焦点在 Composer（原生 `NSTextView`/SwiftUI）还是在对话画布（`WKWebView`）：`Cmd+F` 路由至画布页内搜索条，`Cmd+C` 在画布有选区时复制文本，拖放文件优先由外层原生 DropDelegate 捕获送入 Composer；
   - iOS 需在真机上专门验证软件键盘弹起/收起时 `WKWebView` `scrollView.contentInset` 与悬浮 Composer 的同步动画（这是混合方案在 iOS 上最容易显出「非原生感」的地方）。

### 4.4 推荐的务实决策路径（面向下一步行动）

建议 Koto **不要凭感觉做架构大转弯，而是按「场景分级 + 48 小时原型验真」决策**：

1. **先明确 Koto v1 对话内容区的产品硬门槛**：
   - 若 v1 **仅要求**「标准 Markdown + 语法高亮代码块 + 折叠思考/工具卡片」，且可接受「仅单条消息内选区、无 Mermaid、无跨消息 `Cmd+F`」→ **继续执行 ADR-0006（`Textual` + 分块冻结节流）**，保持纯 Swift 主体最低心智负担；
   - 若 v1 或近期明确把 **「Mermaid 架构图 + 复杂多列宽表 + 跨消息/跨卡片自由拖选与 `Cmd+F` + 与 `@pierre/diffs` 统一 Shiki 视觉 + 超长 Coding Session 120Hz 零跳动」** 视为核心体验（而非锦上添花）→ **果断升级为「原生 Liquid Glass 外壳 + 离线 `WKWebView` 对话画布（`KotoWebCanvas`）」**，把 Diff 岛与对话画布统一进同一个极薄的离线 Web 视图层，外层外壳/导航/悬浮 Composer/`SwiftTerm` 终端/`KotoCore` 全部维持 100% 原生 Swift。
2. **若倾向升级，先做一次 2–3 天的抛弃式原型（Throwaway Prototype）验证 4 个生死指标**（通过后再起草新 ADR 修订 ADR-0006）：
   - **指标 1（视觉融合）**：macOS 26 窗口下，底部悬浮原生 Liquid Glass Composer 盖在 `WKWebView` 对话画布之上滚动时，玻璃折射、背景色同步与切换会话零白屏是否达到第一方质感；
   - **指标 2（极限流式压测）**：注入 500 条历史消息（含 Shiki 代码块、宽表、KaTeX、Mermaid、折叠工具卡）并在末尾以 100 tokens/s 流式追加时，120Hz 滚动与上滑打断贴底是否零跳动、CPU 与 `WebContent` 内存是否可控；
   - **指标 3（桌面交互）**：跨消息拖选复制、`Cmd+F` 页内查找、点击工具卡回调 Swift 原生打开 Diff 面板或文件跳转是否零延迟；
   - **指标 4（iOS 26 真机手感）**：iOS 真机上软键盘升降、惯性滚动、底部 Liquid Glass Composer 贴合与长按选区是否自然。

---

## 五、参考信源汇总

### 一手官方文档与 WWDC
- Apple Developer Documentation — [`LazyVStack`](https://developer.apple.com/documentation/swiftui/lazyvstack) · [Grouping data with lazy stack views](https://developer.apple.com/documentation/swiftui/grouping-data-with-lazy-stack-views)
- Apple Developer Documentation — [`defaultScrollAnchor(_:)`](https://developer.apple.com/documentation/swiftui/view/defaultscrollanchor(_:)) · [`defaultScrollAnchor(_:for:)`](https://developer.apple.com/documentation/swiftui/view/defaultscrollanchor(_:for:))
- Apple Developer Documentation — [`textSelection(_:)`](https://developer.apple.com/documentation/swiftui/view/textselection(_:)) · [`TextSelection`](https://developer.apple.com/documentation/swiftui/textselection) · [`scrollEdgeEffectStyle(_:for:)`](https://developer.apple.com/documentation/swiftui/view/scrolledgeeffectstyle(_:for:))
- Apple Developer Documentation — [Using TextKit 2 to interact with text](https://developer.apple.com/documentation/uikit/using_textkit_2_to_interact_with_text) · [`NSTextLayoutManager`](https://developer.apple.com/documentation/uikit/nstextlayoutmanager) · [`NSTextAttachmentViewProvider`](https://developer.apple.com/documentation/uikit/nstextattachmentviewprovider)
- Apple Developer Documentation — [WebKit for SwiftUI](https://developer.apple.com/documentation/webkit/webkit_for_swiftui) · [`WebView`](https://developer.apple.com/documentation/webkit/webview-swift.struct) · [`WebPage`](https://developer.apple.com/documentation/webkit/webpage) · [`WebPage.callJavaScript(_:arguments:in:contentWorld:)`](https://developer.apple.com/documentation/webkit/webpage/calljavascript(_:arguments:in:contentworld:)) · [Adopting Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)
- WWDC25 Session 231 — [Meet WebKit for SwiftUI](https://developer.apple.com/videos/play/wwdc2025/231/)
- WWDC25 Session 308 — [Optimize SwiftUI performance with Instruments](https://developer.apple.com/videos/play/wwdc2025/308/)
- Raycast 官方工程博客（2026-05-14，Petr Nikolaev & Thomas Paul Mann）— [A Technical Deep Dive Into the New Raycast](https://www.raycast.com/blog/a-technical-deep-dive-into-the-new-raycast)
- Electron 官方文档 — [Process Model](https://www.electronjs.org/docs/latest/tutorial/process-model)
- Tauri v2 官方文档 — [Architecture](https://v2.tauri.app/concept/architecture/)

### 开源仓库源码与渲染库一手资料
- Swift 原生渲染生态：[`gonzalezreal/textual`](https://github.com/gonzalezreal/textual) · [`gonzalezreal/swift-markdown-ui`](https://github.com/gonzalezreal/swift-markdown-ui) · [`swiftlang/swift-markdown`](https://github.com/swiftlang/swift-markdown) · [`krzyzanowskim/STTextView`](https://github.com/krzyzanowskim/STTextView)
- Web AI 对话渲染生态：[`vercel/streamdown`](https://github.com/vercel/streamdown)（[`streamdown.ai`](https://streamdown.ai)） · [`pierrecomputer/pierre` (`@pierre/diffs`)](https://github.com/pierrecomputer/pierre) · [TanStack Virtual (`@tanstack/react-virtual`)](https://tanstack.com/virtual/latest) · [`stackblitz-labs/use-stick-to-bottom`](https://github.com/stackblitz-labs/use-stick-to-bottom)
- 开源 AI / Coding Agent 桌面端：[`pingdotgg/t3code`](https://github.com/pingdotgg/t3code) · [`zed-industries/zed`](https://github.com/zed-industries/zed) · [`anomalyco/opencode`](https://github.com/anomalyco/opencode) · [`CherryHQ/cherry-studio`](https://github.com/CherryHQ/cherry-studio) · [`chatboxai/chatbox`](https://github.com/chatboxai/chatbox)

### 可核验技术取证与仓库既有材料
- 仓库既有取证：`git show origin/research/grokbot-desktop-stack:docs/research/grokbot-desktop-stack.md`（Grok Bot v1.10.1 与 Raycast 2.15 实机包体与 REA 取证）
- 仓库既有调研：`git show origin/research/apple-client-stack:docs/research/apple-client-stack.md`
- 仓库既定决策：[ADR-0006 原生 SwiftUI 双端 Client、共享 Apple 核心层与局部 WebView Diff 岛](../adr/0006-native-swiftui-client-and-shared-apple-core.md)
- 社区可核验 LLDB 取证（2025-12-11，Oskar Groth）— [Debugging Strange CALayers in ChatGPT](https://oskargroth.com/blog/debugging-strange-calayers-in-chatgpt)
