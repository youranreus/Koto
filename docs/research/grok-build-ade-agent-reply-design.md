# Grok Build（原 Cursor）ADE 对话界面 Agent 回复设计深度调研报告

> **调研日期**：2026-12-12  
> **取证目标**：本机 `/Applications/Cursor.app` **v3.34.14**（`CFBundleIdentifier: com.todesktop.230313mzl4w4u92`，`distro: d5c0e77a0214208f36b56d42e8e787de88d02ea4`）内置的独立 ADE（Agent Development Environment / Agents Window）渲染子系统——内部代号 **`molten`**（路径 `/Applications/Cursor.app/Contents/Resources/app/molten/`，页面标题 `<title>Grok Build</title>`）。  
> **与 Grok Bot 的边界区分**：本报告调研的是 **Grok Build ADE（`molten`）** 的 Coding Agent 对话流（无气泡直排画布 + `@anysphere/ui` `--cursor-*` 令牌 + `mg-*` 布局层），而非 [`grokbot-design-system.md`](./grokbot-design-system.md) 中的 **Grok Bot（`sand`，`/Applications/Grok Bot.app` v1.11.1）**。两者同源复用底层 `@anysphere/ui`（`--cursor-*`），但在消息容器形态、色彩透明度曲线、字号排版与 Markdown 渲染管线上存在明确分野（详见第 0 节对照）。  
> **术语范围**：涉及 Koto 落地参考部分遵循仓库 [`GLOSSARY.md`](../../GLOSSARY.md)（**Mind** / **Coding Session** / **Mind Session** / **Harness** / **Runtime Request** / **Dispatch Proposal** 等）。  
> **信源与取证纪律**：全文所有像素值、字号、行高、色值、透明率、分组规则、计数分支、动效时长与中英文 i18n 模板均直接提取自本机未加壳的 `molten/dist/` 编译产物与官方公开资料，绝不凭肉眼估算；全文严格区分四类标注：  
> - **【实机取证（Molten 源码/CSS）】**：直接提取自 `/Applications/Cursor.app/Contents/Resources/app/molten/dist/` 下的 JS chunks、StyleX CSS 样式表、Lingui i18n JSON、JSONC 主题文件与 Node Worker 模块。  
> - **【公开官方资料】**：来自 Cursor / Grok Build 官方博客与官方社区公告（附确切 URL）。  
> - **【视觉核对（截图）】**：对照用户提供的实机截图（三个红框分别标定顶部工具调用折叠区、中间正文与 Markdown 区、底部操作栏）交叉验证渲染结果。  
> - **【Koto 落地参考要点】**：面向 Koto **Coding Session** 消息流与 `KotoDesign` 的工程化借鉴建议。

---

## 取证溯源与证据账本（Forensic Provenance）

| 证据项 | 路径 / URL | 文件大小 & SHA-256（前12…后8） | 覆盖范围与关键符号 |
| :--- | :--- | :--- | :--- |
| 应用清单与包元信息 | `/Applications/Cursor.app/Contents/Info.plist`<br>`/Applications/Cursor.app/Contents/Resources/app/package.json` | `39,412 B` / `4d68f11bec06…d52da8fc`<br>`421 B` / `bdadfac7886c…2d65575a` | `CFBundleShortVersionString: 3.34.14`，`CFBundleIdentifier: com.todesktop.230313mzl4w4u92`，`Anysphere, Inc.` |
| ADE 渲染器入口 | `molten/dist/renderer/index.html` | `5,185 B` / `465bbcd43c61…bf7237db` | `<title>Grok Build</title>`、Trusted Types（`molten-katex`/`molten-mermaid`/`anysphereUiPolicy`）、独立于 VS Code workbench（`out/vs/workbench/workbench.desktop.main.js`） |
| 核心组件库包（`@anysphere/ui` & conversation） | `molten/dist/renderer/assets/startup-packages-Cr_kTQNZ.js` | `3,138,093 B` / `03c4697b174f…5a08d25e` | `KRe`/`VRe`/`DO`/`GP`/`tF`（StepGroup 分组/计数/渲染）、`FG`/`mZe`/`gZe`/`yB`（WorkGroup 折叠与耗时）、`uO`/`dO`/`iO`（Collapsible 与 Chevron）、`FH`/`VH`/`UH`/`xH`/`pP`（TurnActions、Copy、Timestamp）、`_ve`/`uh`/`dh`/`fh`/`lh`/`Sve`/`S_e`（Markdown & CodeBlock StyleX）、`vAe`/`gAe`（Light/Dark 主题公式） |
| ADE 应用宿主层 | `molten/dist/renderer/assets/startup-shared-lnSyqSr6.js` | `4,594,439 B` / `4a6054f1348c…e6b127bc` | `Q8.lane` / `a7.frame`（`780px` 轨道与 `14px` 行间距）、`vG`/`yG`/`xG`/`wG`（Worker AST Markdown 渲染）、`H3r`/`p7`/`I3r`/`l3r`/`V2r`/`s3r`（`getTurnActions`、复制源收集、Turn 悬停显露时间戳）、`q_n`（`Intl.ListFormat`+`Intl.NumberFormat` 耗时格式化）、`#S`/`R5`（最新轮次自动展开策略） |
| 工具调用视图 Chunk | `molten/dist/renderer/assets/agent-transcript-tool-views-DEhpuvbs.js` | `166,995 B` / `bb16640a6b06…cb5596d4` | 单条工具调用分发视图（`readToolCall`、`grepToolCall`、`globToolCall`、`webFetchToolCall`、`shellToolCall`、`editToolCall`、`taskToolCall`、`mcpToolCall`）、`Qi`（360×280 HoverCard）、`Fi`（Shell 卡）、`Wi`（子代理卡） |
| 对话区 i18n 适配 | `molten/dist/renderer/assets/agent-conversation-copy-lT-FGHuF.js` | `63,026 B` / `9e8fa1364dd7…7a9653a1` | `moltenAgentConversationCopy`：`workGroup`、`stepGroups`、`thinking`、`turnActions`、`toolActions`、`x()`（`Intl.RelativeTimeFormat` 相对时间） |
| 字体与主题运行时引擎 | `molten/dist/renderer/assets/render-CSOD9NLG.js` | `664,184 B` / `6e6a107ad25d…5a258175` | `E9`/`D9`（三端字体栈）、`bce`（macOS 抗锯齿光学字重补偿 `418`）、`Cce`（根 CSS 变量）、`Ace`/`jce`（主题注入） |
| 主样式表 & 懒加载样式表 | `molten/dist/renderer/assets/render-D-tbNDpQ.css`<br>`molten/dist/renderer/assets/stylex-lazy-4yh9ible.css` | `772,114 B` / `3123367d4173…4317de71`<br>`309,727 B` / `e3287d89b95e…fe06d770` | `@layer anysphere.tokens`（`--cursor-*` 令牌与 `.ui-1wg6lzp` transcript 字号阶）、全部 `.ui-*` 与 `.mg-*` StyleX 原子类 |
| 多语言资源包（Lingui） | `molten/dist/renderer/i18n-locales/zh-CN.json`<br>`molten/dist/renderer/i18n-locales/en.json` | `747,147 B` / `aa92b8e9c585…396e4b51`<br>`336,898 B` / `a2e7d9d4e042…a080f729` | 完整中英文文案 ID（`PFiTLA`、`jgSVVo`、`DUaiRR`、`ICaUGi`、`V50q2h`、`XJ0M6m`、`5HDdM3`、`SBNXYw`、`MMCc-a` 等） |
| 内置主题（JSONC） | `molten/dist/themes/cursor-light.json`<br>`molten/dist/themes/cursor-dark.json` | `48,723 B` / `2c2389b76923…7436e05d`<br>`48,678 B` / `23399193cdaf…da38e356` | Light (`#FFFFFF`/`#1C1C1C`/`#FCFCFC`/`#085AB2`) 与 Dark (`#191919`/`#F5F5F5`/`#141414`/`#8FBFFF`) 原语值 |
| 离线渲染 Worker | `molten/dist/engine/markdown-worker.cjs`<br>`molten/dist/engine/highlight-worker.cjs` | `97,610 B` / `8807b049ef6e…e0b4c118`<br>`99,347 B` / `21702b2fcc20…a2adf0eb` | 后台线程 Markdown 解析（`mdast`/KaTeX）与 WASM 语法高亮（`highlights.wasm` + Oniguruma/TextMate） |
| 公开官方资料 | [Meet the new Cursor (Cursor 3)](https://cursor.com/en-US/blog/cursor-3)<br>[Cursor is now Grok Build (Official Forum Announcement)](https://forum.cursor.com/t/cursor-is-now-grok-build/179623) | 公开网页（2026-04 / 2026-12-01） | 明确说明全新 Agents Window 已彻底脱离 VS Code 内部架构从零重写（响应速度 3×），即本机取证的 `molten` 渲染器 |

---

## 0. 架构背景与 Grok Bot 的核心差异

### 0.1 独立于 VS Code 的 `molten` ADE 渲染器
- **【公开官方资料】**：2026 年 4 月 Cursor 3 推出以 Agent 为中心的独立 Agents Window（[cursor.com/en-US/blog/cursor-3](https://cursor.com/en-US/blog/cursor-3)）；2026 年 12 月 1 日官方宣布 Cursor 整合更名为 **Grok Build**，并正式发布彻底脱离 VS Code workbench、从零重写的全新 Agents Window（[forum.cursor.com/t/cursor-is-now-grok-build/179623](https://forum.cursor.com/t/cursor-is-now-grok-build/179623)）。
- **【实机取证（Molten 源码/CSS）】**：在 `/Applications/Cursor.app/Contents/Resources/app/` 中，旧版 IDE 仍位于 `out/vs/workbench/`（`workbench.desktop.main.js` / `workbench.glass.main.js`），而截图所对应的 Grok Build ADE 界面完全运行在独立目录 **`molten/`** 下（`molten/dist/renderer/index.html`，React 19 + React Compiler + `@base-ui/react` + `@stylexjs/stylex` + Rolldown 构建）。

### 0.2 Grok Build ADE（`molten`）vs. Grok Bot（`sand`）对照

| 维度 | Grok Build ADE（`molten`，本报告） | Grok Bot（`sand`，见 `grokbot-design-system.md`） |
| :--- | :--- | :--- |
| **Token 命名空间** | 直接消费 `@anysphere/ui` 的 **`--cursor-*`**，叠加 `.mg-*` 布局层 | 在 `--cursor-*` 之上叠加消费级 **`--sand-*`**（232 个语义变量） |
| **助手消息容器** | **无气泡、无边框、无背景**，直接排布于 `780px` 中央主画布轨道（宽屏 `1200px`）；仅用户消息使用右对齐圆角气泡 | 助手与用户消息均使用带顶部 Specular 微高光与 `0.5px` 内描边的圆角气泡 |
| **正文基准字号/行高** | `--cursor-font-size-transcript: 15px` / `--cursor-line-height-transcript: 24px`（1.6×） | 正文与通用 UI 分层，`--sand-*` 偏向轻量即时聊天密度 |
| **文字透明度阶梯（Light / Dark）** | `primary 100%` / `secondary 74%` / `tertiary 62%` / `quaternary 36%` | `primary 100%` / `secondary 68%/66%` / `tertiary 56%/54%` / `quaternary 40%/38%` |
| **字体栈** | 原生系统字体（macOS `-apple-system` + `Menlo`），开抗锯齿时自动光学加粗 `--cursor-font-weight-normal: 418` | 内置 xAI 专有可变字体 `X-VF` / `XMono-VF` |
| **Markdown 渲染管线** | 引擎后台线程 **`markdown-worker.cjs`**（`mdast` 解析为紧凑 JSON AST）+ **`highlight-worker.cjs`**（`highlights.wasm`），渲染器零解析阻塞 | 渲染器内直接运行 `react-markdown@^10.1.0` + `pele@1.13.0` |

---

## 第一部分：回复中的工具调用块（Tool Call Blocks & Collapsible Groups）

> **【视觉核对（截图）】** 截图红框 1 清晰呈现了 Grok Build ADE 回复顶部的**双层折叠结构**：
> 1. **外层工作耗时行（已展开态）**：`已工作 用时 33秒 ⌄`（向下箭头可见）；
> 2. **内层探索汇总行（折叠态）**：`已探索 10 个文件, 3 次搜索, 1 次获取, 运行了 2 个命令`（未悬停，箭头隐藏）。

### 1.1 两级折叠架构总览（WorkGroup → ActivityGroup / StepGroup）

**【实机取证（Molten 源码/CSS）】** 在 `startup-packages-Cr_kTQNZ.js` 的投影管线 `TZe()` → `eZe()` → `kB()` 中，一条完整的 Agent Turn 被结构化为**两层嵌套折叠体系**：

```text
Turn（一次用户提问 → 最终助手回复）
├── [Tier 1] WorkGroup（组件 FG，rowId: work-group:{turn}:{finalAssistantRowId}）
│   ├── Header: 「已工作 用时 33秒 ⌄」  ← dO / uO (tone="tertiary", tabularNums=true)
│   └── Children (展开后平铺进入虚拟化行流，行间距 gapPx = 14px):
│       ├── [Tier 2] ActivityGroup / StepGroup（组件 tF，rowId: activity-group:{lane}:{id}）
│       │   ├── Header: 「已探索 10 个文件, 3 次搜索, 1 次获取, 运行了 2 个命令」 ← uO (tabularNums=true)
│       │   └── Children (展开后垂直栈 XP.base，间距 var(--step-gap, 6px)):
│       │       ├── 单条 Thinking（zP）
│       │       ├── 单条 Read / Grep / Glob / WebFetch / Shell / Edit / MCP ...
│       │       └── （流式期间未手动展开时，在 Header 下渲染 144px 限高自动滚底渐隐预览区）
│       └── 独立不入组的工具行（如 Task 子代理卡、CreatePlan、AskQuestion、ComputerUse、MCP Auth 等）
├── AssistantMarkdown（正文回答，行间距 14px）
└── TurnActions（底部操作栏：👍 👎 😀 📋 ⑂ 2个月前，行间距 14px）
```

---

### 1.2 单条工具调用展示规范（流式进行中 vs. 完成态）

**【实机取证（Molten 源码/CSS）】** 单条工具调用的文案映射由 `LO()` / `yO()`（`startup-packages-Cr_kTQNZ.js`）统一生成 `{ action, details, mcp?, error? }`，视觉组件分发位于 `agent-transcript-tool-views-DEhpuvbs.js`。

#### A. 四类基础视觉呈现容器

| 容器形态 | 适用工具类型 | 布局结构与交互 | 关键 StyleX 样式（实测解析值） |
| :--- | :--- | :--- | :--- |
| **1. 单行轻量化行（`ED` / `.ui-tool-call-line`）** | `readToolCall`、`getMcpToolsToolCall`、`reflectToolCall`、`updateTodosToolCall`、简单失败/跳过行 | 横向单行 `flex`（`align-items: center`，`gap: 4px`），结构为 `[可选 icon] + [action 动词] + [details 参数摘要]`，超出单行截断（`white-space: nowrap; overflow: hidden; text-overflow: ellipsis`）。`readToolCall` 完成态点击可直接跳转打开对应文件与行号范围（`Lstart-end`）。 | `font-size: 15px`（`var(--conversation-font-size, 13px)`）、`line-height: 24px`、`user-select: none`；`action` 色：`--cursor-text-secondary`（74%）、`font-weight: 400`；`details` 色：`--cursor-text-tertiary`（62%）、`font-variant-numeric: tabular-nums`；`dimmed` 态降一级为 `tertiary` / `quaternary`；**无背景、无边框、无圆角**。 |
| **2. 悬停详情卡片行（`Qi` / `.ui-tool-call-hover-card`）** | `grepToolCall`、`globToolCall`、`lsToolCall`、`semSearchToolCall`、`webSearchToolCall`、`webFetchToolCall`、`readLintsToolCall` | 主体仍是 `ED` 单行（不占垂直展开空间），完成态且有结果时悬停/键盘聚焦弹出 **`bottom-start` HoverCard**（宽 `360px`、最大高 `280px`），内列匹配文件、行号、URL 或诊断项。 | HoverCard 内边距 `padding-block: 4px/4px`、`padding-inline: 8px`；空结果提示 `color: --cursor-text-tertiary`；预览摘要 `font-family: var(--cursor-font-family-mono)`。 |
| **3. 紧凑内联 / 折叠卡片（`Fi` Shell & `EditToolCall`）** | `shellToolCall`、`editToolCall`、`deleteToolCall` | 受 `conversationDensity` 控制：<br>- **紧凑模式（ADE 默认 `compact-all-grouped`）**：`editToolCall` 呈单行 `minimal-header`（`Edited` + 文件名 + 绿/红 `+additions -deletions` + 10px 折叠箭头，点击展开内联 Diff）；`shellToolCall` 以紧凑折叠行呈现，展开显示命令与终端输出。<br>- **详细模式（`detailed`）**：渲染完整 `.ui-card`（`bg: --cursor-bg-editor`，`border: 1px solid --cursor-stroke-tertiary`，`radius: 8px`），带标题栏、复制/外部终端打开按钮与运行中红色 Stop 按钮。 | 卡片 `.ui-card` (`aF.base`)：`background: var(--cursor-bg-editor)`、`border: 1px solid var(--cursor-stroke-tertiary)`（8%）、`border-radius: 8px`（`--cursor-radius-lg`）、`overflow: clip`；行增删计数 `$P`：`tabular-nums`，`+N` 绿 / `-N` 红。 |
| **4. 独立任务/审批卡片（`Wi` Subagent & `rF` Approval）** | `taskToolCall`（子代理）、待审批 `edit`/`shell`/`mcp`、浏览器截图 MCP | **绝不折叠进普通探索组**。`taskToolCall` 渲染带状态图标的卡片（`inset: 12px`），展开后内嵌 `maxHeight: 300px` 可滚动子代理 Turn 列表；待审批工具渲染 `rF` 审批卡（`Skip` / `Always Run` / `Run ⏎`）。 | 子代理状态图标：进行中为 `Ze` Spinner（`size="base"`）、失败为红色 `ExclamationCircleFilled`、完成为次级灰图标；卡片展开体 `maxHeight: 300px`。 |

#### B. 各类工具的流式态 vs. 完成态 vs. 错误/跳过态文案与状态指示

**【实机取证（Molten 源码/CSS）】** 来源：`startup-packages-Cr_kTQNZ.js`（`LO()`、`yO()`、`zP()`、`wD` Shimmer）与 `agent-conversation-copy-lT-FGHuF.js`：

| 工具类型（`toolCase`） | 流式进行中（`loading: true`） | 完成态（`success`） | 失败 / 跳过 / 中止态 | 参数摘要（`details`）规则 |
| :--- | :--- | :--- | :--- | :--- |
| **读文件 (`readToolCall`)** | `Reading`（`正在读取`）+ **文字扫光 Shimmer** | `Read`（`已读取`） | 失败：`Read attempted`；跳过：`Skipped` | 提取 basename `MD(path)`；有行范围时格式化为 `{file} L{start}-{end}`；读技能文件显示 `Using/Used {skill}` |
| **目录列举 (`lsToolCall`)** | `Listing`（`正在列出`）+ Shimmer | `Listed`（`已列出`） | `List attempted` | `MD(path)` |
| **文本/正则搜索 (`grepToolCall`)** | `Grepping` + Shimmer | `Grepped` | `Grep attempted` | 有路径：`{pattern} in {basename}`，否则 `{pattern}` |
| **文件搜索 (`globToolCall`)** | `Searching files` + Shimmer | `Searched files` | `Search files attempted` | 有目标目录：`{globPattern} in {dir}`，否则 `{globPattern}` |
| **语义搜索 (`semSearchToolCall`)** | `Searching` + Shimmer | `Searched` | `Search attempted` | 截断后的语义查询串 `query` |
| **网页搜索 (`webSearchToolCall`)** | `Searching web` + Shimmer | `Searched web` | `Search web attempted` | `searchTerm` |
| **网页获取 (`webFetchToolCall`)** | `Fetching` + Shimmer | `Fetched` | `Fetch attempted` | `url` |
| **终端命令 (`shellToolCall`)** | `Running` + Shimmer（卡片带 Stop 按钮） | `Ran` | `Aborted`（中止）/ `Skipped`（跳过）/ 超时文案 `Command timed out after {ms}ms` | 优先取 `description`，否则截取 `command`（超 60 字截断为 `57 + "..."`） |
| **文件编辑 (`editToolCall`)** | 新建 `Creating` / 修改 `Editing` + Shimmer | 新建 `Created` / 修改 `Edited` | 拒绝：`Skipped`；失败：`Edit attempted` | `MD(path)` + 增删行数 `+N -M` |
| **文件删除 (`deleteToolCall`)** | `Deleting` + Shimmer | `Deleted` | 拒绝：`Skipped`；失败：`Delete attempted` | `MD(path)` |
| **读取 Lint (`readLintsToolCall`)** | `Reading lints` + Shimmer | 0 错：`No linter errors`；>0 错：`Found {N} errors` | `Read lints attempted` | 悬停卡展示各文件诊断列表 |
| **MCP 工具 (`mcpToolCall`)** | 浏览器工具按动作名显示；普通 MCP 为 `Running` + 服务器图标 | `Ran` + `{toolName}` / `{serverName}` | 拒绝：`declined`；中止：`Aborted`；错误：`Failed` | 浏览器 MCP 自动解析为人类可读动作（如 `Clicked "..."`、`Took screenshot`） |
| **子代理 (`taskToolCall`)** | `Working on task` + Spinner + 标题 Shimmer | `Completed task` | `Error`（红图标 + 错误行） | `description || "subagent"` |
| **思考 / 推理 (`thinking`, 组件 `zP`)** | `Thinking`（`思考中`）+ Shimmer；有思考内容时可展开查看流式 Markdown（`shouldFade: true`） | 默认 `Thought`（`思考了`）+ 耗时（`<500ms` 显示 `briefly`/`片刻`，否则 `{N}s`）；若首行含 `**标题**` 或 `# 标题` 且开启 `parseHeaders`，则直接将标题作为 `action` 显示！ | — | 展开体使用 `normalized: true` Markdown 渲染，`opacity` 降低（`ui-byyjgo`） |

> **状态指示机制（无冗余打勾图标）**：普通单行工具与折叠头在**进行中**不放旋转圈，而是对 `action`（及默认同步对 `details`）施加基于 CSS 渐变扫光的 **`wD` Text Shimmer**（`--ui-text-shimmer-base` → `--ui-text-shimmer-highlight`）；**完成态**不加绿色勾号，直接以静态动词过去式 + 稳定中性字色收口，极大降低了多步工具流的视觉噪音；仅 **子代理卡 (`Wi`)** 与 **Fork 进行态** 使用旋转指示器（Spinner / Ring）。

---

### 1.3 调用组（Tool Call Group）的分组与折叠逻辑

**【实机取证（Molten 源码/CSS）】** 源码中存在**两处协同的分组引擎**：
- **转录行级通道分组 `xXe(entries, conversationDensity, foldBrowserRuns)`**（`startup-packages-Cr_kTQNZ.js` 偏移 `1619000`）：负责将扁平的转录条目合并为 `activityGroup`（单组上限 `bXe = 200` 条）。
- **步骤级分组 `KRe(steps, options)`**（`startup-packages-Cr_kTQNZ.js` 偏移 `1129400`）：用于精细化步骤归组与摘要聚合。

#### A. 哪些工具类型允许合并？

1. **基础探索集合 `yRe`**（任何密度模式下均可合并）：
   - `readToolCall`、`grepToolCall`、`globToolCall`、`lsToolCall`、`semSearchToolCall`、`searchConversationsToolCall`、`readLintsToolCall`、`readTodosToolCall`、`fetchToolCall`、`webFetchToolCall`、`webSearchToolCall`、`getMcpToolsToolCall`、`generateImageToolCall`。
2. **密度模式 `conversationDensity` 对 Shell 与 Edit/Delete 的合并控制**（`DFe()`，**ADE 默认值为 `compact-all-grouped`**）：

| 密度模式 | `edit`/`delete` 紧凑单行 (`kFe`) | `shell` 紧凑单行 (`AFe`) | `edit`/`delete` & `shell` 入组 (`nD`/`jFe`) | 所有工具混入同一混合组 (`MFe`/`NFe` & `wXe`) |
| :--- | :---: | :---: | :---: | :---: |
| **`compact-all-grouped`（默认）** | ✅ | ✅ | ✅ | ✅（`wXe` 返回 `'all'`，读/搜/获取/命令/编辑全混编入同一 `activityGroup`） |
| `compact-grouped` | ✅ | ✅ | ✅ | ❌（按 `lane` 分开：探索组、编辑组、命令组各自独立） |
| `compact-ungrouped` | ✅ | ✅ | ❌ | ❌ |
| `compact-shells` | ❌（Edit 保持大卡） | ✅ | ❌ | ❌ |
| `detailed`（别名 `verbose`） | ❌ | ❌ | ❌ | ❌ |

3. **特殊子组（自动独立归类）**：
   - **浏览器操作组（`browser-group`）**：当 `mcpToolCall` 属于 `cursor-ide-browser` / `cursor-browser-extension` 或工具名以 `browser_` 开头时归入独立 `browser` 通道，且**至少 2 条工具调用**才折叠为组（`t < 2` 时退化为单条）；相邻的 `thinking` 可吸收进浏览器组不打断分组。
   - **后台等待组（`waiting-group`）**：遇到 `awaitToolCall` 时启动等待通道，可吸收紧随其后的 `thinking` / `await` / `read` / 特定 `grep` / `shell` / `mcp`（非 `edit/delete`），达到 `vRe = 2` 条工具调用才成组。

#### B. 哪些元素会强制打断分组？

根据 `xXe()`、`ARe()`、`KRe()` 的精确判定逻辑，以下任一情况会**立即 flush 当前组并单独渲染**：
1. **强制独立工具**（永不入组）：
   - `taskToolCall`（子代理任务卡，`Az`）
   - `createPlanToolCall`（创建计划，`vXe`）
   - `askQuestionToolCall`（向用户提问，`Mz`）
   - `mcpAuthToolCall`（MCP 认证，`Nz`）
   - `computerUseToolCall`（桌面控制，`Hz`）
   - `connectScmToolCall`（连接 GitHub/SCM，`Uz`）
   - 失败的 `prManagementToolCall`（`Wz`）
   - 带有 `approval.status === 'pending'` 的待审批编辑/删除（`FRe`）或标记 `standaloneInTurn === true` / `shouldRenderStandalone === true` 的条目。
2. **长正文 / 结构化 Markdown 文本**：
   - `xXe()` 中所有 `assistantMarkdown` 行都会打断 `activityGroup`（随后外层 `WorkGroup` 会将最终回复之前的所有中间工作行整体折进 `WorkGroup`）。
   - 在 `KRe()` 中，**短过渡文本**允许被吸收进组（默认 `groupText: true`），但必须同时满足 `kRe()`：**字符数 `<= 100`、行数 `<= 2`、且不含代码块 `` ``` ``、标题 `#`、列表 `-`/`*` 或表格 `|...|`**；且当该轮已完成时，**最后一条 `assistant-message` 永远不被折叠进组**（确保最终回复始终外露）。
3. **思考块（`thinking`）的归属**：
   - 思考块**会被吸收进当前 `activityGroup`**（`groupThinking: true`），且**整体并入外层 `WorkGroup`**；
   - 若一组内**全部为 `thinking`**（零 tool-call），则由 `UKe()` 渲染为 `Thinking` / `Thought {duration}`（或直接展示解析出的 Markdown 标题）；
   - 若已完成的轮次末尾只残留 settled 的纯思考块（无后续工具或回复），`fZe()`（`trimSettledThinkingTail`）会将其裁掉避免空挂。
4. **单条 vs. 多条工具调用的成组门槛（`TXe` & `kO`）**：
   - 在转录行级 `xXe()` → `Qz()` → `TXe()` 中：**如果组内仅包含 1 条有效工具调用（且不含多条条目）**，直接退化为 `single` 单条工具行渲染，**不包裹一层多余的 `Explored 1 file` 折叠组**；
   - 在步骤级 `kO()` 中：默认 `minGroupSize = 1`，但若全组仅由 `readToolCall`/`lsToolCall` 组成且不含 `thinking`，阈值自动提升至 **`Math.max(minGroupSize, 3)`（至少 3 条）** 才折叠，避免仅读 1–2 个文件时过度折叠；单条 `shellToolCall` 若不满足阈值同样退化为单条展示。

#### C. 自动折叠 / 展开策略（流式态 vs. 完成态 vs. 用户手动状态）

**【实机取证（Molten 源码/CSS）】** 位于 `startup-shared-lnSyqSr6.js`（`#S`、`R5`）与 `startup-packages-Cr_kTQNZ.js`（`mZe`、`tF`）：

1. **外层 `WorkGroup`（`已工作 用时 33秒`）**：
   - **流式运行中**：`!e.completed` 时不生成折叠的 `workGroup`，工具行/步骤组实时外露；
   - **刚在眼前完成的最新一轮**：`#S()` 追踪到该轮是在当前会话活跃观察期（`bootPaint !== true && !continuesBelow && (running || hasRunningSubagents)`）内运行的，因此传入 **`unfoldLatestTurn: true`** → `mZe()` 为该 `workGroup` 标记 **`defaultOpen: true`**（完成后**保持展开**，呈现截图红框 1 中「`已工作 用时 33秒 ⌄` 展开并露出下方 `已探索 ...`」的效果，防止画面突然跳塌）；
   - **历史轮次 & 冷启动重新打开的对话**：`defaultOpen` 为 `false`，自动折叠为单行 `已工作 用时 XX秒`；
   - **用户手动切换**：点击后持久化至 `expansion.workGroupChoice(rowId)`，`R5()` 优先读取用户手动选择覆盖 `defaultOpen`。
2. **内层 `StepGroup`（`已探索 10 个文件, ...`）**：
   - **初始状态**：`useState(loading && !showLoadingPreview)`（`showLoadingPreview` 默认为 `true`），即无论流式还是完成态，手风琴本体 `open` 默认均为 **`false`**；
   - **流式态独特设计（144px 滑动窥视窗）**：当 `loading && !open && showLoadingPreview` 时，在 Header 下方渲染一个 **`maxHeight: 144px`（`QP = 144`）、`autoScrollToBottom: true`** 的只读滚动预览容器；内容超出 `144px` 时（`ResizeObserver` 监听），顶部自动叠加 **`mask-image: linear-gradient(#00000026 0, #000 32px)`** 32px 渐隐遮罩，点击预览区任意位置即展开完整组（`onClick: () => setOpen(true)`）；
   - **完成后**：144px 预览窗立即卸载，自然收束为单行汇总头（`已探索 ...`），用户点击后可按需展开全部单步明细。

---

### 1.4 两层折叠汇总行的精确结构、统计计数、时间计算与 i18n 模板

#### A. 第一层：顶层工作耗时折叠行（`WorkGroup` / 组件 `FG`）

- **组件定位**：`FG()`（`startup-packages-Cr_kTQNZ.js` 偏移 `1858600`），使用 `dO` / `uO` 渲染 `.ui-step-group-collapsible.agent-transcript-work-group-collapsible`。
- **触发条件（`mZe()`）**：轮次已完成、在最终 `assistantMarkdown` 之前存在至少 1 条工作行（`activity` / `activityGroup` / `toolPlaceholder`）、且该段全部行可折叠且不含未结算的独立中断项；若折叠后仅剩 1 条非纯思考的单一 `activity`（非多条目 `activityGroup`），`oZe()` 会解包避免套娃。
- **文案拼接（标准 ADE 模式 `presentation !== 'project'`）**：
  - `action`（动词）：`workGroup.worked` → EN `Worked` / ZH **`已工作`**（Lingui ID: `PFiTLA`）；若有后台子任务仍在运行则切为 `{count} working`；
  - `details`（耗时副文）：`workGroup.forDuration(bD(copy, yB(durationMs)))` → EN `for {duration}` / ZH **`用时 {duration}`**（Lingui ID: `jgSVVo`）；
  - 若发生智能体路由（`routedModelLabel`）且已展开，则追加 ` · Routed to {modelLabel}`；
  - **视觉核对**：`action` + `gap: 4px` + `details` 在 `zh-CN` 下精确渲染为 **`已工作 用时 33秒`**（完全吻合截图！）。
- **时间计算与格式化规则（`dB` / `ZXe` / `mB` / `yB` / `q_n`）**：
  - **耗时计算**：
    - 标准模式（`dB`）：取该轮最早工作条目的 `startMs` 至最终助手消息 `max(startMs, completedAtMs)` 之差；仅当 `durationMs > 0` 时显示耗时（无最小 1 秒隐藏阈值，凡 `> 0ms` 均展示）。
    - 项目多段模式（`ZXe` + `mB`）：按唤醒/订阅事件切分时间区间（`spans`）并做区间合并去重累加，避免把空闲等待时间算入工作耗时。
  - **取整与分段（`yB(ms)`）**：
    - `seconds = Math.max(1, Math.ceil(ms / 1000))`（**向上取整，最低 1 秒**）；
    - `< 60s`：`[{ unit: 'second', value: seconds }]`；
    - `60s .. 3599s`：`minute = floor(s/60)`，`second = s % 60`（余数为 0 时省略秒）；
    - `>= 3600s`：`hour = floor(s/3600)`，`minute = floor((s%3600)/60)`（余数为 0 时省略分，不再显示秒）。
  - **本地化格式（`q_n`，`startup-shared-lnSyqSr6.js` 偏移 `1895955`）**：
    - 使用原生 **`Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow' })`** 与 **`Intl.ListFormat(locale, { type: 'unit', style: 'narrow' })`** 拼接！
    - 实测输出：`zh-CN` → `33秒`、`2分钟5秒`、`1小时3分钟`；`en-US` → `33s`、`2m 5s`、`1h 3m`（与截图 `用时 33秒` 一字不差）。

#### B. 第二层：探索 / 操作汇总行（`StepGroup` / 组件 `tF` + `GP`）

- **汇总优先级链（`GP()`，`startup-packages-Cr_kTQNZ.js` 偏移 `1424700`）**：按顺序命中首个适用规则：
  1. `UKe`（纯思考组）：`Thinking` → `Thought {duration}`（或解析首行标题）
  2. `WKe`（纯浏览器操作组）：`Running` → `Ran {N} browser actions`
  3. `GKe`（后台任务等待组）：`Monitoring background task(s)` → `Monitored background task(s), {c} complete, {a} active`
  4. `KKe`（纯画布操作组）：`Updating/Upgrading/Deleting canvas` → `Updated/Upgraded/Deleted canvas`
  5. `$Ke`（通用工具组，含全命令组、全生图组、全跳过组、含编辑/删除组、通用探索混合组）
- **通用混合组（`$Ke` + `XKe` + `NKe`）的精确统计分类与去重规则（`VRe` + `yLe` + `GRe`）**：

| 汇总槽位（严格按此顺序拼接） | 计入的具体 `toolCase` | 是否按路径去重？ | 单条特例 / 计数为 0 行为 | 英文模板（`en.json`） | 中文模板（`zh-CN.json` & ID） |
| :--- | :--- | :---: | :--- | :--- | :--- |
| **主导动词（`action`）** | 有 `edits > 0` → `Edited`（新建单文件为 `Created`）；否则有 `deletes > 0` → `Deleted`；否则 → `Explored` | — | 全部为命令时切为 `Ran`；全部为生图时切为 `Generated` | `Explored` / `Exploring` | `已探索` (`DUaiRR`) / `正在探索` (`l5ZOLO`) |
| **1. 文件变更（若含编辑/删除）** | `editToolCall`、`deleteToolCall`（排除失败且已结算的编辑 `ORe`） | **✅ 按完整路径 `Set` 去重**（`editPaths`、`deletePaths`） | 仅改 1 个文件时直接显示文件名 `basename`；0 时不输出 | `{count} file(s)` | `# 个文件` (`ICaUGi`) |
| **2. 目录（`directories`）** | `lsToolCall`（有 `path`） | **❌ 不去重**（数组 `push(MD(path))`） | 仅 1 项且居首位时直接显示目录名；0 时隐藏 | `{count} directory/directories` | `# 个目录` (`C_5o4K`) |
| **3. 文件（`files`）** | `readToolCall`（有 `path` 且非 `skipped`） | **❌ 不去重**（数组 `push(MD(path))`，同一文件多次读取累计计数） | 仅 1 项且居首位时显示文件名；0 时隐藏 | `{count} file/files` | `# 个文件` (`ICaUGi`) |
| **4. 搜索（`searches`）** | `globToolCall`、`grepToolCall`、`semSearchToolCall`、`searchConversationsToolCall`、`webSearchToolCall`、`getMcpToolsToolCall`（+ 启用 `countOnlyCompletedMcpCalls` 时成功 `listMcpResourcesToolCall`） | ❌ 按调用次数计数 | 0 时隐藏 | `{count} search/searches` | `# 次搜索` (`V50q2h`) |
| **5. 获取（`fetches`）** | `fetchToolCall`、`webFetchToolCall` | ❌ 按调用次数计数 | 0 时隐藏 | `{count} fetch/fetches` | `# 次获取` (`XJ0M6m`) |
| **6. Lint（`lints`）** | `readLintsToolCall` | ❌ 布尔存在即展示 | **不显示数字**，直接输出词条；0 时隐藏 | `lints` | `lint 结果` (`_ElaMU`) |
| **7. MCP 工具（`mcpToolCalls`）** | 非浏览器的 `mcpToolCall`（+ `readMcpResourceToolCall`） | ❌ 按调用次数计数（可选仅计完成态 `GRe`） | 0 时隐藏 | `{count} tool/tools` | `# 个工具` (`sDUW53`) |
| **8. 浏览器操作（`browserActions`）** | `mcpToolCall`（`cursor-ide-browser` / `browser_*`） | ❌ 按调用次数计数 | 0 时隐藏 | `{count} browser action(s)` | `# 次浏览器操作` (`6kVwtu`) |
| **9. 图片生成（`images`）** | `generateImageToolCall` | ❌ 按调用次数计数 | 0 时隐藏 | `{count} image/images` | `# 张图片` (`UohPWX`) |
| **10. 终端命令（`ranCommands`）** | `shellToolCall`（若开启 `countOnlyRanCommands` 则仅统计状态为 `Ran` 的命令，排除 `Skipped`/`Aborted`） | ❌ 按调用次数计数 | 0 时隐藏；全组仅有 1 条命令时优先显示命令 `description` | `ran {count} command(s)` | `运行了 # 个命令` (`5HDdM3`) |
| **11. 子代理（`taskCalls`）** | `taskToolCall` | ❌ 按调用次数计数 | 0 时隐藏 | `{count} agent/agents` | `# 个智能体` (`7ayfGW`) |
| **末尾附加：增删行数** | `fileChangeStats`（来自 `yLe` 合并 diff） | 按文件合并前后快照 | 仅当 `additions > 0 || deletions > 0` 时追加在末尾（空格分隔） | `+{add} -{del}` | `+{add} -{del}` |

- **分隔符与混合从句规则**：
  - 各非零项使用 `stepGroups.joinParts` 连接，中英文均使用半角逗号+空格 **`, `**（`agent-conversation.summary-separator`）——这解释了截图中为何是英文逗号 `已探索 10 个文件, 3 次搜索, 1 次获取, 运行了 2 个命令` 而非中文顿号！
  - 若该组同时包含文件编辑与探索操作，主导动词为 `Edited`，探索部分的首个子句会自动套上 `stepGroups.exploredPart`（`explored {part}`），例如 `Edited foo.ts, explored 3 files, ran 1 command`。

#### C. 折叠头（`uO`/`dO`）与 Chevron 箭头的完整样式 Token

**【实机取证（Molten 源码/CSS）】** 解码自 `VD`、`HD`、`UD`、`iO`、`ZLe`、`dU`、`XP`（`render-D-tbNDpQ.css`）：

| 视觉元素 | CSS 属性 / Token | 解析值（Light / Dark） | 交互与状态变化 |
| :--- | :--- | :--- | :--- |
| **Header 容器** (`VD.base`) | `display: flex; align-items: center; gap: var(--cursor-spacing-1)`<br>`font-size: var(--conversation-font-size, 13px)`<br>`line-height: var(--conversation-line-height, 22px)` | 间距 **`4px`**；ADE 中注入 `.ui-1wg6lzp` 后为 **`15px / 24px`**；无背景、无边框 | `cursor: pointer`、`user-select: none`、单行省略 |
| **Action 动词** (`HD`) | `font-weight: var(--cursor-font-weight-normal)`<br>默认 `tone="default"`（StepGroup）：`--cursor-text-secondary`<br>`tone="tertiary"`（WorkGroup）：`--cursor-text-tertiary` | 字重 `400`（macOS 抗锯齿补偿 `418`）<br>`secondary`：**74%**（`#1C1C1CBD` / `#F5F5F5BD`）<br>`tertiary`：**62%**（`#1C1C1C9E` / `#F5F5F59E`） | `tabular-nums: true`；颜色过渡 `0.1s ease`（`--cursor-duration-fast`） |
| **Details 副文** (`UD`) | 默认 `tone="default"` / `tertiary`：`--cursor-text-tertiary`<br>`tone="muted"`（Project 模式）：`--cursor-text-quaternary` | `tertiary`：**62%**（`#1C1C1C9E` / `#F5F5F59E`）<br>`quaternary`：**36%**（`#1C1C1C5C` / `#F5F5F55C`） | 可收缩截断（`flex-shrink: 1; min-width: 0; text-overflow: ellipsis`）；`tabular-nums` |
| **Chevron 箭头** (`iO` + `BD`) | 图标：`ChevronRightIcon`（`size="sm"`），`margin-inline-start: var(--cursor-spacing-0-75)`（**`3px`**）<br>颜色：`--cursor-icon-tertiary`（52%）→ 展开/悬停升至 `--cursor-icon-secondary`（66%） | **默认 `chevronVisibility="open-or-hover"`**：<br>- **折叠且未悬停**：`opacity: 0`，`transform: rotate(0)`（朝右）<br>- **悬停**：`opacity: 1`（`0s` 瞬显），`rotate(0)`<br>- **展开（`[data-panel-open]`）**：`opacity: 1`，**`transform: rotate(90deg)`（朝下 `⌄`）** | 过渡：`transform 0.2s cubic-bezier(.165,.84,.44,1)`（`--cursor-duration-slow` + `--ease-sharp`），`color/opacity 0.1s ease`（展开/悬停时 `0s`）；`reduced-motion` 下关闭旋转过渡 |
| **折叠展开动效** (`ZLe`) | `@base-ui/react` Collapsible Panel：`height: var(--collapsible-panel-height)`，`[data-starting-style]`/`[data-ending-style]` 为 `height: 0` | `transition: height 0.2s cubic-bezier(.165, .84, .44, 1)` | 内部 `StepGroup` 步间距 `var(--step-gap, 6px)`；外层虚拟化平铺行间距 `gapPx = 14px` |

---

## 第二部分：正文样式（Body Typography & Markdown Rendering）

> **【视觉核对（截图）】** 截图红框 2 展示了 Grok Build ADE 标志性的「文档级阅读排版」：无背景气泡、高对比纯中性黑字、宽松 1.6× 行高、清晰 `12px` 段间距、极克制 2px 浅灰行内代码胶囊（`09-18-fix-model-selection-and-auto-update`、`planning`、`v0.2.1` 等）、以及带序号缩进与半粗小标题的多行有序列表。

### 2.1 渲染技术栈与源码定位

**【实机取证（Molten 源码/CSS）】**
1. **解析引擎**：主线程不直接跑同步 Markdown 解析器，而是通过 `molten/dist/engine/markdown-worker.cjs`（基于 **`mdast` / micromark**，内置 **KaTeX** 数学公式与 GFM 表格/任务列表/删除线）将源文本异步编译为紧凑 AST（`blocks`: `{ t: 'p' | 'h' | 'list' | 'quote' | 'hr' | 'code' | 'table' | 'math' | 'html' | 'wrap', ... }`），并带内存缓存 `peek()` 实现切换会话瞬间首帧出图。
2. **代码语法高亮引擎**：`molten/dist/engine/highlight-worker.cjs` 驱动 **`highlights.wasm`**（WASM + Oniguruma TextMate 词法器），输出按行 token 数组渲染至 `DefaultCode`（`z_e`），CSS 变量兼容 `--shiki-token-*` 语义映射（流式防抖 `F_e = 120ms`）。
3. **视图层组件**：`startup-shared-lnSyqSr6.js` 中的 `vG`（`Markdown`，导出于 `_molten_engine-conversation-markdown-C_5a0nyj.js`）消费 `blocks`，递归调用 `yG` → `xG` → `SG`（块级）与 `TG` → `M_n`（行内），所有样式类名直接复用 `startup-packages-Cr_kTQNZ.js` 导出的 `@anysphere/ui` StyleX 规则表（根类名 `.ui-markdown.markdown-root`）。

---

### 2.2 基础排版与画布容器规格（Typography & Container）

**【实机取证（Molten 源码/CSS）】** 来源：`render-CSOD9NLG.js`（`E9`/`D9`/`bce`）、`render-D-tbNDpQ.css`（`.ui-1wg6lzp`）、`startup-shared-lnSyqSr6.js`（`Q8.lane`、`a7.frame`）、`startup-packages-Cr_kTQNZ.js`（`vAe`、`gAe`、`nwe`）：

| 属性 | CSS 变量 / 源码符号 | 精确解析值 | 备注 |
| :--- | :--- | :--- | :--- |
| **Sans 字体族** | `--cursor-font-family-sans` (`E9`) | macOS: `-apple-system, BlinkMacSystemFont, sans-serif`<br>Windows: `"Segoe WPC", "Segoe UI", sans-serif`<br>Linux: `system-ui, "Ubuntu", "Droid Sans", sans-serif` | macOS 下中文字体由系统自动回落至 `PingFang SC`；用户可在设置中覆写 `uiFontFamily` |
| **Monospace 字体族** | `--cursor-font-family-mono` (`D9`) | macOS: `Menlo, Monaco, "Courier New", monospace`<br>Windows: `Consolas, "Courier New", monospace`<br>Linux: `"Droid Sans Mono", "monospace", monospace` | 通用回退包含 `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas` |
| **正文基准字号** | `--conversation-font-size` → `--cursor-font-size-transcript` | **`15px`**（紧凑尺寸 `size="sm"` 下为 `13px`） | 整个 transcript 容器统一应用 `.ui-1wg6lzp` |
| **正文行高** | `--conversation-line-height` → `--cursor-line-height-transcript` | **`24px`**（行高比 **1.60**） | — |
| **字重阶梯** | `--cursor-font-weight-*` + `bce` | `normal`: **`400`**（macOS 开启原生抗锯齿且用系统字体时光学补偿为 **`418`**）<br>`medium`: **`500`**、`semibold`: **`600`**、`bold`: **`700`** | 有效消除 macOS `-webkit-font-smoothing: antialiased` 下系统正文发细的问题 |
| **字距** | `--cursor-letter-spacing-*` | `base (13px)`: `-0.08px`、`lg (15px)`: `-0.24px`、`sm (12px)`: `0px`、`code`: `0` | Markdown 正文根元素未强制覆盖负字距，保持浏览器自然中文/英文排版 |
| **正文主色** | `--cursor-text-primary`（`base` 100%） | Light: **`#1C1C1C`** / Dark: **`#F5F5F5`** | 绝对无色相纯中性灰 |
| **正文次色 / 弱色** | `--cursor-text-secondary`（74%）<br>`--cursor-text-tertiary`（62%） | Light: **`#1C1C1CBD`** / **`#1C1C1C9E`**<br>Dark: **`#F5F5F5BD`** / **`#F5F5F59E`** | 次色用于引用块、H5/H6、工具动词；弱色用于删除线、列表 marker、时间戳、工具参数 |
| **画布底色** | `cursor-light.json` / `cursor-dark.json` | Light: 主画布 `chrome #FCFCFC` / 编辑器卡 `pane #FFFFFF`<br>Dark: 主画布 `chrome #141414` / 编辑器卡 `pane #191919` | 截图为 Light 模式，正文直接落在画布上无卡片外框 |
| **正文容器最大宽度与内边距** | `Q8.lane`（`--mg-chat-max-width`）& `a7.frame` | 标准最大宽 **`780px`**（轨道总宽 `780 + 16 = 796px`，宽屏模式 `nwe(true) = 1200px`），水平居中 `margin-inline: auto`；左右动态内边距 **`16px`**（`padding-inline: calc(16px - clamp(0px, 50cqi - 50%, 16px))`）；`--conversation-text-inset: 0px` | 窄视口保持 16px 呼吸边，宽视口零额外内缩 |
| **块间段间距 & 跨行间距** | `dh.base` & `a7.frame` | 同一条消息内段落间距 **`12px`**；不同消息/折叠区行间距 `--react-composer-transcript-row-gap` = **`14px`** | 首子元素 `margin-top: 0`，末子元素 `margin-bottom: 0` |

---

### 2.3 各类 Markdown 元素完整样式规范表

**【实机取证（Molten 源码/CSS）】** 以下像素值均按 ADE 正文基准 `1em = 15px` 及 CSS `round()` 函数精确计算（来源：`startup-packages-Cr_kTQNZ.js` 偏移 `501000..515500` 及 `481500..495000`、`render-D-tbNDpQ.css`）：

#### A. 段落与标题（`p`、`h1`–`h6`）

| 元素 | CSS 类名 | 字号（公式 → 15px 基准） | 行高（公式 → 15px 基准） | 字重 & 字色 | 上外边距 `margin-top` | 下外边距 `margin-bottom` | 特殊排版规则 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **段落 `p`** | `.ui-markdown__paragraph` (`dh`) | `15px`（继承） | `24px`（继承） | `400`（macOS `418`），`text-primary` | **`12px`**（`round(12em/15, 1px)`） | **`12px`**（下接表格为 `10px`） | `word-break: break-word`；首/末元素归零；位于 `li` 内时 `mt/mb: 0`；独立加粗小节段（`data-md-section-label`）在 sectioned 模式下 `mt: 22px, mb: 10px` |
| **标题 `h1`** | `.ui-markdown__heading` (`uh.level1`) | `1.46667em` → **`22px`** | `round(1.27273em, 1px)` → **`28px`** | `600` (`semibold`)，`text-primary` | **`28px`** | **`12px`** | `uh.chatGap` 强制紧随其后的 `p`/`ul`/`ol`/`blockquote`/`table`/`code-block` `margin-top: 0`，避免双倍叠加 |
| **标题 `h2`** | `uh.level2` | `1.26667em` → **`19px`** | `round(1.36842em, 1px)` → **`26px`** | `600`，`text-primary` | **`24px`** | **`12px`** | 同上（紧随块 `mt: 0`） |
| **标题 `h3`** | `uh.level3` | `1.13333em` → **`17px`** | `round(1.41176em, 1px)` → **`24px`** | `600`，`text-primary` | **`24px`** | **`6px`** | 下接 `blockquote`/`table`/`code-block` 时该块 `mt: round(0.66667em, 1px) = 10px` |
| **标题 `h4`** | `uh.level4` | `1em` → **`15px`** | `round(1.6em, 1px)` → **`24px`** | `600`，`text-primary` | **`24px`** | **`6px`** | 同 H3 |
| **标题 `h5` / `h6`** | `uh.level5`（H5/H6 共用） | `0.866667em` → **`13px`** | `round(1.38462em, 1px)` → **`18px`** | `600`，**`text-secondary` (74%)** | **`24px`** | **`6px`** | 思考块或 `normalized` 模式下所有标题统一收敛为 `15px` / `line-height: 1.42` / `mt/mb: 6px` |

#### B. 行内代码（Inline `code`）与代码块（`pre` / `CodeBlock`）

| 元素 | CSS 类名 / 符号 | 精确样式规范（15px 基准 & Light/Dark 解析值） |
| :--- | :--- | :--- |
| **行内代码 `code`** | `.ui-markdown__inline-code`<br>(`lh.base` + `Sve.base` + `gG.code`) | - **字体**：`var(--cursor-font-family-mono)`（macOS `Menlo`）<br>- **字号 / 行高**：`0.866667em` = **`13px`**（`Sve.base` 覆盖 `lh.base` 的 `0.9em`），`line-height: 1`<br>- **字色**：`var(--cursor-text-primary)`（Light `#1C1C1C` / Dark `#F5F5F5`）；位于链接 chip 内时继承链接蓝<br>- **背景色**：`--ui-inline-code-bg` = `var(--cursor-bg-secondary)` = **8% `base`**（Light **`#1C1C1C14`** / Dark **`#F5F5F514`**）；**无边框**<br>- **圆角**：在 Markdown 根内被 `_ve.base` 覆写为 `--ui-inline-code-radius: var(--cursor-radius-xs)` = **`2px`**（独立非 Markdown 场景默认 `4px`）<br>- **内边距**：`padding-block: 1px`（`--cursor-spacing-0-25`），`padding-inline: 2px`（`--cursor-spacing-0-5`），`box-decoration-break: clone` 保证跨行断折时每段都有圆角与底色<br>- **换行策略**：`word-break: normal; overflow-wrap: break-word`，`dir="ltr"` |
| **代码块容器 `pre`** | `.ui-code-block`<br>(`S_e` + `C_e` + `Vve.theme`) | - **背景色**：`var(--cursor-bg-editor)`（Light `#FFFFFF` / Dark `#191919`）<br>- **边框**：`1px solid var(--cursor-stroke-secondary)`（12%：`#1C1C1C1F` / `#F5F5F51F`）<br>- **圆角**：Markdown 根内 `--ui-code-block-radius: var(--cursor-radius-lg)` = **`8px`**（独立默认 `12px`）<br>- **外边距**：`margin-block: round(nearest, calc(20em / 15), 1px)` = **`20px`**（首/末元素归零，紧跟 H1/H2 归零，紧跟 H3–H6 为 `10px`） |
| **代码块头部栏（文件引用型）** | `nh.base` | 仅当代码块关联文件路径（`filePath` + `startLine`/`endLine`）时渲染顶部 Header：`display: flex; align-items: center; gap: 6px`，`padding: 6px 8px`，底部细隔线 `1px solid var(--cursor-stroke-tertiary)`（8%），左侧文件类型图标（Seti / Lucide `12px`）+ 文件名（`13px`, `text-secondary`）+ 行号（`12px`, `text-tertiary`），悬停整栏高亮 `--cursor-bg-hover`，点击直接打开文件。纯语言代码块不强行占用头部栏，采用右上角悬浮复制按钮。 |
| **代码块内容与复制按钮** | `w_e` + `z_e` + `D_e` + `th` | - **字号 / 行高 / 字重**：`font-size: 12px`（`--cursor-font-size-sm`），`line-height: 20px`（`--ui-default-code-line-height`），`font-weight: 400`，`tab-size: 4`，`letter-spacing: 0`<br>- **内边距**：上下 `10px`（`--cursor-spacing-2-5`），左右 `12px`（`--cursor-spacing-3`）<br>- **横向滚动 vs. 自动换行**：默认 `white-space: pre; overflow-x: auto` 横向滚动；若用户开启「代码块中自动换行」（`codeBlockWordWrap`），切为 `white-space: pre-wrap; overflow-wrap: anywhere`<br>- **悬浮复制按钮（`th` / `.ui-code-block-copy`）**：绝对定位 `top: 10px; right: 4px; height: 20px; z-index: 10`，**默认 `opacity: 0`，悬停代码块（`.ui-code-block:hover`）、聚焦或 `data-copied` 时变为 `opacity: 1`**；使用 `size="sm"`（`20×20px`，圆角 `4px`）`outline` 按钮，底色 `--cursor-bg-editor` 遮挡下方代码防重叠，点击由 `CopyIcon` 切为 `CheckIcon`。 |

#### C. 列表、强调、链接、引用块、表格、分隔线与任务列表

| 元素 | CSS 类名 / 符号 | 精确样式规范（15px 基准） |
| :--- | :--- | :--- |
| **有序 / 无序列表** (`ol`/`ul`/`li`) | `.ui-markdown__list` (`fh`)<br>`.ui-markdown__list-item` (`vve`) | - **布局与项间距**：`display: flex; flex-direction: column; gap: round(6em/15, 1px)` = **`6px`**（列表项之间固定 `6px` 呼吸感）<br>- **上下外边距**：顶层列表 `mt/mb: 12px`；**嵌套子列表** `mt: 6px, mb: 0`<br>- **缩进**：默认 `padding-inline-start: round(1.6em, 1px)` = **`24px`**；当有序列表序号达到 3 位数（`markerDigits > 2`，即 `>= 100`）时动态扩展为 `calc(${markerDigits}ch + 1em)` 防序号溢出<br>- **Marker 样式**：无序列表按嵌套深度自动切换 `depth 0 → disc`、`depth 1 → circle`、`depth 2+ → square`；有序列表 `decimal`；`::marker` 颜色统一为 **`var(--cursor-text-tertiary)` (62%)**、`font-size: 1em`、`font-variant-numeric: inherit`<br>- **列表内多段落**：`li > p` 自身 `mt/mb: 0`，但 `li > p + *`（第二段起，对应截图中 `1.` / `2.` 下多行换行段落）施加 `margin-top: round(0.4em, 1px)` = **`6px`** |
| **任务列表** (`contains-task-list`) | `.ui-markdown__task-marker` (`yve`, `w_n`) | `ul` 取消原生圆点且 `padding-inline-start: 0`；每个任务 `li` 保持 `position: relative; padding-inline-start: 24px`，在左侧绝对定位 `height: 1lh` 的自定义图标（已完成/未完成 Icon，`size="base"`, `color="tertiary"`，非原生丑陋 `<input type="checkbox">`） |
| **强调** (`strong`/`em`/`del`) | `[data-streamdown="strong"]`<br>`.ui-markdown__del` | - **粗体**：使用 `<span data-streamdown="strong">` 渲染（`Bve.root`），`font-weight: var(--cursor-font-weight-semibold)` = **`600`**（而非过重的 `700`，让截图中的 `模型选择缺失（已完成并归档）` 精致克制）<br>- **斜体**：标准 `<em>`<br>- **删除线**：`<del class="ui-markdown__del">`，文字色降级为 **`var(--cursor-text-tertiary)` (62%)** |
| **链接 & 文件/PR 引用 Chip** (`a`) | `bve` + `wve` + `H_n` | - **文字色**：`var(--cursor-text-link)`（Light **`#085AB2`** / Dark **`#8FBFFF`**），**默认无下划线**（`text-decoration-line: none`）<br>- **悬停态**：不加下划线，改为胶囊底色高亮 `background-color: var(--cursor-bg-link-hover)`（`--cursor-bg-blue-secondary` 12% 透明蓝），配 `padding: 2px 2px; margin-inline: -2px; border-radius: 4px` 实现不挤动周围字符的零抖动背景垫片<br>- **智能引用 Chip**：`H_n` 自动识别非 HTTP/mailto 的本地文件路径（`B_n`，带 `:line` / `#L1-L2` 后缀）与 GitHub PR 链接（`prLinks`），自动在左侧插入 `12px` 文件类型图标（`V_n`）或渲染 PR 状态徽章与悬停预览卡（`LU`） |
| **引用块** (`blockquote`) | `.ui-markdown__blockquote` (`Dve`) | - **文字色**：`var(--cursor-text-secondary)`（74%），无背景填充<br>- **外边距与内边距**：`margin-block: round(1.33333em, 1px)` = **`20px`**（首/末元素归零，紧跟 H1/H2 归零，紧跟 H3–H6 为 `10px`），`padding-inline-start: 24px`<br>- **左侧竖条**：`::before` 绝对定位 `inset-inline-start: 0; top: 0; bottom: 0; width: 3px; border-radius: 9999px; background: var(--cursor-stroke-secondary)`（12% 胶囊竖条，而非生硬直角左边框）；支持 GitHub Callout（`note`/`tip`/`important`/`warning`/`caution`，组件 `Dye`）带 16px 实心图标与语义浅底边框 |
| **表格** (`table`) | `.ui-markdown__table` (`Mve`~`Rve`) | - **外框容器**：包裹在水平滚动容器 `Tne` 内，`border: 1px solid var(--cursor-stroke-secondary)`（12%），`border-radius: 8px`（`--cursor-radius-lg`），`margin-block: 20px`<br>- **表格排版**：`border-collapse: separate; border-spacing: 0; width: max-content; min-width: 100%`；单元格 `padding: 6px 10px`（`round(0.4em,1px)` × `round(0.6667em,1px)`），`vertical-align: top`，内层 `.md-table-cell-content` 按列数动态计算列宽上限 `clamp(15ch, round(80 / cols), 60ch)`（`A_n`）<br>- **表头 `th`**：`background: var(--cursor-bg-quaternary)`（Light 4% / Dark 6%），`font-weight: 500`，`white-space: nowrap`<br>- **分隔线**：单元格 `1px solid --cursor-stroke-secondary`（最后一行去底边，第一列去左边） |
| **水平分隔线** (`hr`) | `.ui-markdown__hr` (`Ave`) | `border-top: 1px solid var(--cursor-stroke-tertiary)`（8%），其余三边 `0`，`margin-block: 20px` |

---

## 第三部分：底部元素（Footer Elements — 复制按钮与时间戳）

> **【视觉核对（截图）】** 截图红框 3 精确框出了底部操作栏（`.agent-transcript-turn-actions`）：从左到右依次为 **赞（Thumbs Up）**、**踩（Thumbs Down）**、**表情回应触发器（Smiley+）**、**复制按钮（双叠方块 Copy）**、**分支对话（Fork）**，紧接着右侧是灰色相对时间戳 **`2个月前`**。

### 3.1 Footer 容器布局与可见性规则

**【实机取证（Molten 源码/CSS）】** 源码定位：`FH()`（`startup-packages-Cr_kTQNZ.js` 偏移 `1729600`）与宿主封装 `l3r()`（`startup-shared-lnSyqSr6.js` 偏移 `3808600`）：

| 维度 | 源码定义与 CSS 解析值 |
| :--- | :--- |
| **容器结构与对齐** | 外层 `l3r` 套用 `Q8.lane`（`780px` 居中轨道）+ `Q8.rule` + `tUr.timestampAtTranscriptSize`；内层 `.agent-transcript-turn-actions`（`kH.bar`）为 `display: flex; align-items: center; gap: 4px`（左对齐，与正文左边缘平齐，因为 `--conversation-text-inset: 0px`）；按钮组容器 `.agent-transcript-turn-actions-trailing`（`kH.trailingActions`）为 `flex-direction: row; align-items: center; gap: 2px`（`--cursor-spacing-0-5`）。 |
| **与正文的间距** | 作为虚拟化转录列表中的一个独立 `turnActions` 行，与上方 `assistantMarkdown` 正文及下方下一个 `human` 气泡均保持全局行间距 **`gapPx = 14px`**（`--react-composer-transcript-row-gap: 14px`）。 |
| **容器高度** | 按钮高 `24px`（`--cursor-height-md`）；当包含 inline 表情反应胶囊时施加 `kH.barWithReactions`：`min-height: 26px`（`--ui-reaction-pill-height`）。 |
| **按钮顺序（上下文）** | 左 → 右：`[ThumbsUp]` `[ThumbsDown]` `[ReactionTrigger]` **`[Copy]`** `[ForkChat]` `[可选 Reply]` `[可选 ReactionPills]` **`[Timestamp]`**。 |
| **可见性策略（重要！）** | - **操作按钮组（含复制按钮）**：**常驻可见（`opacity: 1`）**，无论是最新的最后一条消息还是历史消息，均不隐藏（与常见聊天气泡仅 hover 出现工具栏的设计截然不同）。<br>- **时间戳（Timestamp）**：<br>  1. **最后一条已完成消息（`isLastTurn === true && !finalMessageHasActions`）**：传入 `alwaysVisible: true`，**常驻 `opacity: 1`**；<br>  2. **历史消息（`isLastTurn === false`）**：施加 `kH.timestampReveal`（`opacity: var(--turn-actions-timestamp-opacity, 0)`）**默认隐藏**；当鼠标悬停在 **Footer 自身**（`.ui-11y6kxe:hover`）或悬停在 **整条 Assistant Turn 任意位置**（`V2r(rowId)` 注入 `s3r = { "--turn-actions-timestamp-opacity": 1 }`）时立即显现为 `opacity: 1`！<br>  *(视觉核对：截图中虽然该回复下方还有用户追问「这些都完成了，直接收尾吧」，但 `2个月前` 处于显露状态，正是因为该条消息处于 hover / 焦点命中态或测试截图光标悬停在 Turn 区域内。)* |

---

### 3.2 复制按钮（Copy Button，组件 `VH`）

**【实机取证（Molten 源码/CSS）】** 来源：`VH()`、`AH`、`Rm.size.md`、`c_e.tertiary`、`__e.ghost`、`DH()`、`pP()`、`sP`（`startup-packages-Cr_kTQNZ.js`）及 `H3r()`、`p7()`（`startup-shared-lnSyqSr6.js`）：

| 设计参数 | 精确取证值 | 源码依据 |
| :--- | :--- | :--- |
| **按钮规格与热区尺寸** | **`24 × 24 px`**（`--cursor-height-md: 24px` × `--ui-icon-button-scale: 1`）；触屏粗指针 `@media (hover: none) and (pointer: coarse)` 下按 `28 / 24` 自动放大至 **`28 × 28 px`** | `AH = CH({ size: 'md', iconSize: 13, tone: 'tertiary' })`、`Rm.size.md`、`Cce` |
| **圆角** | **`6px`**（`var(--cursor-radius-base)` × scale） | `Rm.size.md` (`ui-1yjv14k`) |
| **图标尺寸与图形** | **`13 × 13 px`**（`iconSize: 13`），`viewBox="0 0 16 16"` 线性圆角双叠矩形 `CopyIcon`（`Tm`）；点击成功态切换为单笔圆角勾 `CheckIcon`（`wm`） | `Tm` / `wm`（偏移 `452726`）、`Zm`（带挂载过渡的图标切换器） |
| **默认态色值** | 背景：`transparent`；图标色：`--cursor-icon-tertiary` = **52% `base`**（Light **`#1C1C1C85`** / Dark **`#F5F5F585`**） | `__e.ghost` (`ui-14iu9ww`)、`c_e.tertiary` (`ui-1mn641q`) |
| **Hover 态色值** | 背景：`--cursor-bg-hover`（Light **5%** `#1C1C1C0D` / Dark **8%** `#F5F5F514`）；图标色升亮至 `--cursor-icon-secondary` = **66% `base`**（Light **`#1C1C1CA8`** / Dark **`#F5F5F5A8`**） | `__e.ghost` (`ui-mdwf68`)、`c_e.tertiary` (`ui-17wn194`) |
| **Active 按压态** | 微缩弹回 `transform: scale(0.98)`（`--ui-press-scale: .98`，`transform-origin: 50%`） | `zm.self` (`ui-1uf67wv`) |
| **Hover Tooltip** | EN: `Copy Message` / ZH: **`复制消息`**（Lingui ID: `J70MYY`） | `c.turnActions.copyMessageTooltip` |
| **已复制反馈态** | - **异步确认**：使用 `copyMessageAwaited` + `DH(true)`，仅在剪贴板写入 Promise 返回 `true` 后才切入已复制态（防止假阳性）；若写入失败则弹出 `Copy failed`（`复制失败`）错误提示；<br>- **视觉与无障碍变化**：图标切为 `CheckIcon`（`wm`），`aria-label` 从 `Copy message`（`复制消息`）切为 `Copied`（`已复制`，ID: `8ne1LE`）；由于是内联图标确认，传入 `unannounced: true` 抑制多余的底部全局 Toast；<br>- **复原时长**：**`2000 ms`（2 秒）** 后自动恢复为 `CopyIcon`（防抖锁定期间重复点击忽略）。 | `sP = 2e3`、`cP()`、`pP()`、`DH()`、`H3r()` |
| **复制的源内容（`p7` + `H3r`）** | **原始 Markdown 纯文本，完全不包含工具调用与思考块！**<br>- `p7(turn, rows)` 从 `finalBubbleId` 向前连续收集该轮末尾连续的 `kind === 'assistant'` 消息（遇到非通知类工具调用或用户输入即停止回溯），用双换行 **`\n\n`** 拼接每条消息的 `fullText ?? text`；<br>- 若超长历史消息在内存裁剪了全文（`fullTextDropped === true`），会自动异步调用引擎 RPC `rowText(sessionId, ids)` 拉回完整原始 Markdown 再写入剪贴板。 | `p7()`（偏移 `3785324`）、`H3r()`（偏移 `3821100`） |
| **隐藏交互** | 右键点击复制按钮（当 `moreSections.length > 0` 时）可呼出 `maxHeight: 180px` 的上下文菜单 | `VH()` `onContextMenu` |

---

### 3.3 时间戳（Timestamp，组件 `UH`）

**【实机取证（Molten 源码/CSS）】** 来源：`UH()`、`OH()`、`xH()`、`VQe()`、`HQe()`、`kH`（`startup-packages-Cr_kTQNZ.js`）、`x()`（`agent-conversation-copy-lT-FGHuF.js`）、`I3r()` & `tUr.timestampAtTranscriptSize`（`startup-shared-lnSyqSr6.js`）：

| 设计参数 | 精确取证值 | 源码依据 |
| :--- | :--- | :--- |
| **字体 / 字号 / 行高** | Sans 系统字体；**字号在 ADE 宿主被 `tUr.timestampAtTranscriptSize` 覆写为 `--cursor-font-size-transcript = 15px`**（组件自身回退基线为 `--cursor-font-size-base = 13px`）；**`line-height: 1`**；字重 `400` | `kH.timestamp` (`ui-o5v014`)、`kH.timestampSize` (`ui-1rc3ghi`)、`tUr` (`mg-r5r0el`) |
| **颜色** | `var(--cursor-text-tertiary)` = **62% `base`**（Light **`#1C1C1C9E`** / Dark **`#F5F5F59E`**） | `Nh` `color="tertiary"` |
| **与左侧按钮组的间距** | **无竖线分隔符**；当左侧存在操作按钮（`afterActions: true`）时施加 `kH.timestampAfterActions`：`padding-inline-start: var(--cursor-spacing-1-5)` = **`6px`**，叠加上容器 `gap: 2px`，总视觉间距为 **`8px`** | `kH.trailingActions` (`ui-137clkk`) + `kH.timestampAfterActions` (`ui-v853mj`) |
| **时间戳取值来源（`I3r`）** | 遍历当前轮次内所有非用户气泡，取最大的 **`endMs ?? startMs`**（即 Agent 完成回复的时刻） | `I3r()`（偏移 `3822442`） |
| **实时刷新周期** | **`60,000 ms`（每 60 秒）** 通过 `window.setInterval(update, 60000)` 定时重算相对文案 | `zQe = 6e4`、`UH()` `useEffect` |
| **Hover Tooltip（完整绝对时间 + 工作耗时）** | **0ms 零延迟弹出**（`[vxe]: 0`）：<br>- **主行（绝对时间，`VQe`）**：`Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })`（例如 `Oct 12, 2026, 3:42 PM` / `2026年10月12日 下午3:42`）；<br>- **副行（耗时，`HQe`）**：当该轮有 `workDurationMs > 0` 时，附带显示 `Worked for {duration}` / **`已工作 {duration}`**（如 `已工作 33秒`）！ | `VQe()`、`HQe()`、`UH()` tooltip props |

#### 相对时间分段阈值与中英文 i18n 精确输出表（`xH` + `agent-conversation-copy` `x()`）

**【实机取证（Molten 源码/CSS）】** 偏移计算为 `elapsedSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000))`，严格采用向下取整（`Math.floor`）与固定秒数分界，文案由 **`Intl.RelativeTimeFormat`**（`minute`/`hour` 使用 `style: 'short', numeric: 'always'`；`day`/`month`/`year` 使用 `style: 'long', numeric: 'always'`）生成：

| 经过时长区间（`elapsedSec`） | 单位与计算公式 | `Intl.RelativeTimeFormat` 风格 | 英文实测输出（`en-US`） | 中文实测输出（`zh-CN`） |
| :--- | :--- | :--- | :--- | :--- |
| **`0s .. 59s`**（`< 60`） | 返回 `null` → 走 `turnActions.justNow` | 静态文案（Lingui ID: `wZM6PE`） | `Just now` | **`刚刚`** |
| **`60s .. 3,599s`**（`1m .. 59m`） | `Math.floor(s / 60)` `minute` | `style: 'short', numeric: 'always'` | `5 min. ago` | **`5分钟前`** |
| **`3,600s .. 86,399s`**（`1h .. 23h`） | `Math.floor(s / 3600)` `hour` | `style: 'short', numeric: 'always'` | `3 hr. ago` | **`3小时前`** |
| **`86,400s .. 2,591,999s`**（`1d .. 29d`） | `Math.floor(s / 86400)` `day` | `style: 'long', numeric: 'always'` | `2 days ago` | **`2天前`** |
| **`2,592,000s .. 31,535,999s`**（`30d .. 364d`） | `Math.floor(s / 2592000)` `month`（按 30 天/月） | `style: 'long', numeric: 'always'` | `2 months ago` | **`2个月前`**（与截图完全一致） |
| **`>= 31,536,000s`**（`>= 365d`） | `Math.floor(s / 31536000)` `year`（按 365 天/年） | `style: 'long', numeric: 'always'` | `1 year ago` | **`1年前`** |

> **注**：库内另有一套通用组件 `LiveRelativeTime-BdyiW3lc.js` + `relativeTimeLabel-DFoD1XEd.js`（用于侧边栏列表/PR 面板等，支持精确调度下次边界跳变与 `week` 单位），而**对话流底部 `TurnActions` 实际使用的是上述 `UH()` + `xH()`（无 `week` 档，29 天以内均显示 `X天前`，满 30 天直接切 `1个月前`）**。

---

## 第四部分：面向 Koto 的落地参考要点

**【Koto 落地参考要点】** 结合 Koto 现有 [`GLOSSARY.md`](../../GLOSSARY.md) 领域模型与 [`grokbot-design-system.md`](./grokbot-design-system.md) 基线，建议在 **Coding Session** 的 Agent 回复呈现中吸收以下 6 项经过 Grok Build ADE 验证的成熟决策：

1. **区分「Mind Session（气泡式）」与「Coding Session（无气泡文档轨道式）」**：
   - **Mind Session** 保留 Grok Bot 的柔和气泡感；
   - **Coding Session** 参考 Grok Build ADE 采用**无边框、无底色直排画布**（`maxWidth: 780pt`、`15pt / 24pt` 基准排版），让长篇代码分析、嵌套列表、代码块与 Diff 拥有最大阅读呼吸感，仅用户消息与审批卡（**Dispatch Proposal** / **Runtime Request**）使用容器表面区分角色。
2. **落地两级折叠体系（WorkGroup + StepGroup）与 144pt 流式窥视窗**：
   - 外层按 Turn 聚合工作耗时（`已工作 用时 XX秒`），**当前眼皮底下刚跑完的最新 Turn 保持展开**（`unfoldLatestTurn`），历史 Turn 与冷启动回看默认收起；
   - 内层将连续的读文件/搜索/获取/命令聚合成 `已探索 X 个文件, Y 次搜索, Z 次获取, 运行了 N 个命令`（注意：**编辑按路径去重，读文件按次数累计**；单条调用不套多余分组；子代理、提问与待审批操作必须打断分组单独展示）；
   - 流式运行期间内层组顶部用 Shimmer 扫光文字替代旋转圈，下方提供 `144pt` 限高、顶部 `32pt` 渐隐遮罩、自动滚底的实时预览窗，完成后自动收束为单行汇总。
3. **细节克制的 Chevron 显露机制**：
   - 折叠行右侧的 `ChevronRight` 默认 `opacity: 0` 隐藏，仅在**悬停**或**展开态（顺时针旋转 90° 朝下）**时以 `0.2s` 锐利曲线显露，避免满屏箭头造成视觉杂音。
4. **文档级 Markdown 比例尺（15pt 基准）**：
   - 严格建立 `15pt / 24pt`（1.6×）正文、`12pt` 段间距、`6pt` 列表项间距、`24pt` 列表缩进与 `600` 半粗（而非 `700`）粗体；
   - 行内代码采用极克制的 `13pt` 等宽 + `8%` 中性浅底 + `2pt` 微圆角 + 无边框，视觉上清晰区分符号与自然语言却绝不喧宾夺主；
   - 代码块（`12pt / 20pt`、`8pt` 圆角、`1px` 12% 细边）仅在关联文件时显示头部栏，纯语言块采用右上角 hover 显现的复制按钮。
5. **常驻轻量 Footer + 历史悬停显露时间戳**：
   - 复制等高频操作按钮采用 `24×24pt`（iOS/触控端 `28×28pt`+）、`13pt` 图标、`52% → 66%` 低饱和中性灰并**常驻可见**；复制源严格取**原始 Markdown**（排除工具调用输出），成功写入剪贴板后再切 `CheckIcon` 并保持 **`2000ms`**；
   - 时间戳在最后一条消息常驻、历史消息随 Turn 悬停显现，与按钮组间留 `8pt` 空白不加竖线，Hover Tooltip 一并给出完整绝对时间与该轮工作耗时。
6. **macOS 原生渲染光学微调**：
   - 若在 WebView 岛中渲染正文且启用 `-webkit-font-smoothing: antialiased`，可借鉴 `render-CSOD9NLG.js` 将系统无衬线常规字重微调至 `418`；在原生 SwiftUI 端则直接利用 `SF Pro` + `.monospacedDigit()` + `PingFang SC` 系统回落实现同等质感。

---

## 附：未覆盖边界与核验声明

1. **静态取证边界**：本报告全部数值与逻辑均来自对本机 `/Applications/Cursor.app` v3.34.14 `molten/dist/` 静态编译产物（JS/CSS/JSON/Worker）的直接提取、StyleX 规则反解与 Node 运行时 `Intl` API 验证，未对运行进程执行动态注入。
2. **Project 模式与标准模式差异**：源码中存在 `presentation === 'project'` 分支（用于多智能体协作 Project 页面，其 `WorkGroup` 改用 `IG` 动画计数组件与 `tone="muted"`）。用户截图对应的是标准单仓库/工作区 ADE 聊天界面（`presentation !== 'project'`，`tone="tertiary"`），报告已以标准 ADE 为主并注明了 Project 分支差异。
3. **未修改代码声明**：本次调研仅新增本文档，未改动仓库内任何业务代码或配置文件。
