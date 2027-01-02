# Design System（UI 视觉与 Token 规范）

编写或修改 Koto 桌面界面（`apps/desktop/`、`packages/design/`）、原生 Apple 界面（`apple/`）、离线 Web 岛（`packages/diff-web/`）或设计令牌（`packages/design-tokens/`）时遵守本规范。面向用户的界面文案与产品术语遵循 [`docs/agents/ui-copy.md`](./ui-copy.md)（不要将 [`GLOSSARY.md`](../../GLOSSARY.md) 中的内部工程术语直接暴露给用户）。

## 事实源与预览（环境即文档）

- **单一令牌源**：[`packages/design-tokens/tokens.json`](../../packages/design-tokens/tokens.json)
- **SwiftUI 消费入口**：[`KotoDesign.swift`](../../apple/Packages/KotoDesign/Sources/KotoDesign/KotoDesign.swift)（由 `Generated/KotoDesignTokens.generated.swift` 驱动）、[`KotoControls.swift`](../../apple/Packages/KotoDesign/Sources/KotoDesign/KotoControls.swift)（共享基础控件与无尖角浮层菜单）、[`KotoLiquidGlass.swift`](../../apple/Packages/KotoDesign/Sources/KotoDesign/KotoLiquidGlass.swift) 与 [`KotoPointerCursor.swift`](../../apple/Packages/KotoDesign/Sources/KotoDesign/KotoPointerCursor.swift)
- **图标系统入口**：[`docs/agents/icons.md`](./icons.md)（`KotoIcon` / Kubai Line 渲染与清单同步规范）
- **UI 文案与产品术语入口**：[`docs/agents/ui-copy.md`](./ui-copy.md)（内部领域术语 → 用户可见中文文案映射、助理动态名称规则与禁用清单）
- **Web 消费入口**：`@koto/design-tokens/generated`（`KOTO_TOKENS_CSS` / `packages/design-tokens/generated/koto-tokens.css`）
- **交互视觉验收页**：运行 `pnpm preview:design-system`，在 `/design-system` 查看基础样式和组件交互。离线预览使用 `pnpm preview:build`。
- **原始取证背景**（仅需溯源设计成因时按需查阅）：[`docs/research/grokbot-design-system.md`](../research/grokbot-design-system.md)（基础表面与 **Mind Session** 气泡语言）、[`docs/research/grok-build-ade-agent-reply-design.md`](../research/grok-build-ade-agent-reply-design.md)（**Coding Session** ADE 回复与工具流语言）

修改任何色彩、圆角、间距或字号令牌时，只编辑 `packages/design-tokens/tokens.json` 并运行 `pnpm design-tokens:codegen`（若影响离线 Diff 岛则同步运行 `pnpm diff-web:build`）。

## 交互与信息层级

- **操作层级**。实色按钮突出当前主要操作，普通配置操作用次级按钮。分组标题旁的刷新、重新检查等辅助操作用轻量文字或有可访问名称的图标按钮，与标题垂直居中。危险操作独立分组，说明影响范围并保留必要确认。
- **说明与反馈**。设置说明只解释用途和后果。配置值和持续状态随事实更新。检查、复制、安装等一次性结果由顶部 Toast 短暂呈现一次，在当前弹窗上方可见，自动消失，不挤动内容。开关、选择器已表达成功时静默。字段校验紧邻输入框，修正后消失。
- **异常与空状态**。区分正在加载、确实为空、搜索无结果、离线和加载失败。只提供当前可执行的下一步。设备、模型和权限问题靠近对应控件，恢复后撤下。取消通用黄色横幅。只有持续阻断整个会话、必须立即干预且无合适局部位置的问题才允许常驻顶部。保留已有内容和草稿。
- **设置归类**。每项配置只保留一个编辑入口，搜索与旧入口指向同一处。显示与阅读偏好归外观，发送按键归快捷键，版本与更新集中在关于。安装路径等排障信息收进诊断。自明的设置省略说明。
- **桌面设置导航**。常规保留日常偏好。撤销对话分类，阅读与显示归外观，发送按键归快捷键。高级集中本机后台服务、命令行链接、系统授权和重开初始设置，重置数据在末尾独立分组。关于保留应用标识、可复制版本、相邻的更新操作和复制诊断信息，运行统计仅进入诊断。
- **等待与恢复**。操作立即响应并防止重复提交。前 200ms 不另显加载提示，超过后仅在受影响区域反馈。刷新保留原内容，首次加载且结构已知才用等尺寸骨架。离线保留可读历史与可编辑草稿，发送受限时说明原因，在设备入口提供重连。自动恢复静默，不自动发送草稿。
- **空状态**。首次使用给出必要引导。正常新对话保留输入框与留白。搜索无结果保留查询并允许清空。失败后提供可行的恢复动作。空列表不能单独作为加载依据。普通空状态沿用 Kubai Line 图标和简短文字，菜单用一行文字即可。首次使用或复杂页面需要说明布局时，可用该页面的微型线框图。
- **输入候选**。新建与已有对话默认向上展开，先限高滚动，上方无法容纳可用列表时再翻转。候选数量变化时保持方向稳定，键盘选中项始终可见。
- **级联菜单**。鼠标斜向子菜单时用安全三角区保护当前项，左右翻转时同步镜像。初始参数为悬停 220ms、保护期间每 80ms 复核、最长保护 1200ms、移出菜单组 360ms 后收起悬停子层。点击、触控、键盘立即响应。悬停不得抢走输入焦点。共享菜单已有保护时避免叠加延时。
- **不可用操作**。当前环境永久不支持的功能隐藏入口。暂不可用时保留入口并说明原因，可配置启用时提供设置入口。执行期间仅禁用冲突操作。
- **消息与动效**。沿用中性实色气泡，同一发送者连续消息缩小组内间距和相邻侧圆角。编码会话助手回复保持无气泡文档流。用户消息操作按钮保留在气泡内原位。新发送消息可轻量入场，按最终宽度排版。后台同步、历史补载和重连不重播入场动画。尊重减少动态效果设置，内容就绪立即显示。
- **主题**。从首帧、启动和初始设置到主界面保持同一主题。跟随系统时响应系统切换，明确指定浅色或深色时尊重用户选择。

## 表面层级与材质分层（ADR-0006）

- **纯中性无色相阶梯**：所有中性背景、悬停态、文字与描边保持零色相偏向（`R == G == B`），暗色 Z 轴按 `sidebarBackground`（最沉）→ `canvasBackground`（主画布/弹窗）→ `paneBackground`（代码块/内嵌面）→ `surfaceElevated`（卡片/浮层）单调提亮。
- **内容层实色，紧凑功能层 Liquid Glass**：
  - 左侧导航栏、**Mind Session** / **Coding Session** 对话流、消息气泡、代码块、Diff 审阅岛、居中设置浮窗全部使用 `KotoDesignTokens.Colors` 实色表面与半透明细边。
  - 顶栏身份胶囊、紧凑工具条、悬浮 Composer 外壳与 iOS 26 底部标签胶囊/审批球统一经由 `KotoLiquidGlass.swift` 的语义 modifier（`.kotoFloatingHeaderGlass()`、`.kotoFloatingControlGlass()`、`.kotoFloatingComposerGlass()`、`.kotoFloatingOrbGlass()`）施加；系统 Liquid Glass 生效时依靠原生高光边缘呈现轮廓，仅在 `accessibilityReduceTransparency` 实色回退分支保留 `1pt` 描边。
  - 多行 Session 信息浮窗使用 `.kotoInfoPopoverSurface()`（或 `.kotoElevation(.popover)` 实色浮层）；对话画布与设置页的顶部/底部滚动边缘采用平滑 `LinearGradient` 渐隐过渡（高度 `52–64pt`），保持无硬分割线的连续层次。

## 几何、描边与立体感

- **连续曲率与同心圆角**：所有圆角矩形统一使用 `RoundedRectangle(cornerRadius: ..., style: .continuous)`，嵌套容器严格满足 `R_inner = R_outer - Padding`（例如 `xxl (16pt)` 弹出菜单内边距 `xs (6pt)` 配 `menuRow (10pt)` 行圆角；`composer (22pt)` 内边距 `md (12pt)` 配 `10pt` 缩略图圆角）。
- **1pt 半透明细边与克制分隔线**：全局细边统一采用 Grok Build 校准的 `KotoDesignTokens.hairlineWidth`（`1pt` / `1px`）搭配半透明 `borderPrimary` / `borderSecondary` / `borderTertiary` / `borderQuaternary`（或别名 `borderSubtle` / `borderStrong`）。面板与区块间优先依靠留白、表面色阶与圆角卡片建立层级，尽量减少横向与纵向分割线（仅在分组卡片内部行间保留左右内缩 `16pt` 的 `1pt` `borderTertiary`）。
- **悬浮层级与暗色发光外环**：浮起控件、悬浮胶囊、弹出菜单与居中弹窗通过 `.kotoElevation(_:cornerRadius:)` 统一获得环境光 + 方向主投影 + 暗色 `12%` 发光细环（`shadowRing`）。

## 组件组合规则

- **双形态消息容器分层**：
  - **Mind Session（柔和气泡式）**：保留 Grok Bot 柔和气泡形态，正文 `15pt`，内边距 `7pt × 12pt`，单条圆角 `Radius.bubble`（`18pt`），同发送者连续消息贴合侧收窄为 `Radius.bubbleGrouped`（`6pt`）；助手气泡叠 `bubbleAgent` 与顶部 `specularSecondary` 微光，用户气泡按强调模式取 `bubbleUserAccent` 或 `bubbleUserMono`。
  - **Coding Session（ADE 无气泡文档轨道式）**：助手回复无气泡、无边框、无底色，直排于居中 `ADE.laneMaxWidth`（`780pt`，宽屏上限 `1200pt`）主轨道，跨行间距 `ADE.rowGap`（`14pt`）；仅用户消息气泡与 **Runtime Request** / **Dispatch Proposal** 审批卡使用容器表面区分角色。两类 Session 在 `KotoDesign` 中共用同一套 Markdown 排版、工具调用折叠件与底部操作组件。
- **强调色与语义色纪律**：主交互默认锁定 `accentFill` / `accentHover` / `accentText`（亮色悬停变深、暗色悬停提亮）；**Coding Session** 画布保持纯中性底板，彩色仅用于运行态（`statusRunning`）、**Runtime Request** / **Dispatch Proposal** 待批（`statusAttention`）、在线/通过（`statusOnline`）、高危/熔断（`statusDanger`）与 **Handoff**（`statusHandoff`）。
- **按钮、共享控件与交互手感**：
  - 优先复用 `KotoControls.swift` 与 `KotoDesign.swift` 提供的共享原子控件：胶囊按钮用 `KotoCapsuleButtonStyle`（高对比主 CTA 用 `.primary`，强调主按钮用 `.accent`，次级描边用 `.secondary` / `.outline`）；图标按钮用 `KotoIconButton`；分段切换用 `KotoSegmentedControl`（选中滑块仅保留柔和投影，无外描边）或无边框 `KotoPillTabBar`；下拉选择用 `KotoSelect` / `.kotoFloatingMenu`（通过窗口根级 `KotoFloatingMenuOverlay` 呈现无尖角 `16pt` 浮层，触发器宽度贴合文本并默认右对齐；点击浮层外部会关闭浮层且该次点击照常传给下方控件，不设拦截遮罩；NSTextView / NSScrollView 不得自行添加 I-beam 光标区域，浮层打开时由 `KotoFloatingMenuHost.isMenuPresented` 统一让出光标）；输入框用 `KotoTextField` / `.kotoInputFieldStyle()`；快捷键键帽用 `KotoKeycap`；开关全应用统一使用 macOS 原生 `.toggleStyle(.switch).controlSize(.regular)`。
  - **设置项多选一统一使用下拉选择（`Select`）**：单选多值设置项（主题、运行方式、默认思考深度、权限级别、发送快捷键等）一律使用标准下拉选择（Web 侧 `SettingsSelectField` / `Choice` / `Select`，原生侧 `KotoSelect`）右对齐展示；新增或修改设置项前，先对照同弹窗内现有设置项复用同一控件形态。胶囊标签组仅用于顶层对象或视图切换（如智能体或设备分栏）。
  - **指针与默认动效**：macOS 上所有可点击按钮、列表行、标签与浮层选项统一施加 `.kotoPointerCursor()` 呈现手型指针；浮层与面板默认使用纯透明度渐显渐隐（`.opacity`，`0.12–0.16s easeOut`），坐标定位即时生效不做侧向飞入。
  - **即时生效与零布局抖动**：本地可瞬时生效的轻量操作（开关切换、设置默认项、表单保存等）采用乐观更新立即落态，保持页面控件持续可交互，不叠加 loading 或全局 disable 阻塞；控件已明确表达成功时静默，需要提示的一次性结果通过顶部浮层 `ToastStack` 呈现，避免在文档流内插入提示横幅或切换不同尺寸的加载图标造成界面上下抖动。仅耗时且不可并行的外部操作（如重新探测 CLI）在触发按钮内部保留等尺寸局部进行态。
  - **表单即时提交与控件等高**：设置页文本输入在失焦（`blur`）与回车（`Enter`）时自动生效，省去冗余「保存」按钮；同行并排的输入框与按钮保持同一高度阶梯（默认 `md` 按钮与 `Input` 等高）。
  - **列表与状态克制**：侧栏会话行与底栏设备名在空闲/正常在线态保持纯净无绿点，仅运行中、待审批、异常或离线时展示语义提示；居中设置弹窗采用 `modal (20pt)` 外圆角与 `settingsCard (24pt)` 分组卡片，单行设置紧凑排列，双行以 `60pt` 为参考，按字号和换行增高，左右边距和控件列统一、行间使用左右内缩 `16pt` 的 `1pt` `borderTertiary` 分隔线。
- **ADE Agent 回复规范（`KotoDesignTokens.ADE` + macOS / iOS 双端契约）**：
  - **双层工具调用折叠组**：
    1. **外层 `WorkGroup`**：轮次完成且最终正文前存在工作行时聚合为 `已工作 用时 XX秒 ⌄`（耗时向上取整至秒，按本地化窄单位格式化）；刚在眼前完成的最新 Turn 自动保持展开，历史 Turn 与冷启动回看默认收起；单条独立工具不套娃。
    2. **内层 `StepGroup`**：相邻的读、搜、获取、命令、编辑与思考步骤合并入同一组；**Task 子代理、提问、Runtime Request / Dispatch Proposal 审批卡与长正文**强制打断分组；仅 1 条调用时不套分组。汇总槽位严格按 `编辑 → 目录 → 文件 → 搜索 → 获取 → lint → MCP → 浏览器 → 图片 → 命令 → 智能体` 以半角 `, ` 拼接，0 计数隐藏，未知 `kind` 回落为 `# 个工具`；**编辑/删除按路径去重，读文件/列目录/搜索/获取/命令按次累计不去重**。
    3. **单行状态、流式预览与详情展开**：去除成功绿勾与旋转圈，运行中采用纯中性文字 + **Shimmer 扫光**，仅失败/取消态保留弱红/弱琥珀语义标识；流式 `StepGroup` 底部提供 `ADE.stepPeekMaxHeight`（`144pt`）限高、顶部 `ADE.stepPeekFadeHeight`（`32pt`）渐隐遮罩、自动滚底的实时预览窗，完成后收束为单行汇总；展开 `StepGroup` 后点击任意单条工具**双端统一采用行内展开**（`ADE.stepDetailMaxHeight: 260pt` 可滚动详情块，不引入桌面 HoverCard）；右侧 `ChevronRight` 在桌面端默认隐藏、hover 或展开时旋转 `90°`（`0.2s`）显现，iOS 触控端降级为轻态常驻。
  - **正文与 Markdown 文档比例尺**：正文 `15pt / 24pt`（`TypographyScale.transcript`，1.6×），段间距 `12pt`；标题 H1–H6 为 `22/28`、`19/26`、`17/24`、`15/24`、`13/18`（均 `600` 半粗），粗体统一 `600`；行内代码 `13pt` 等宽、`line-height: 1`、`inlineCodeBackground`（8% 中性底）、**无边框**、`Radius.sm`（`4pt` / `4px`）圆角、`1pt × 2pt` 内边距；代码块 `12pt / 20pt`、`Radius.base`（`8pt`）圆角、`1pt` `borderSecondary`，**纯语言代码块无常驻顶部语言栏**（右上角 `20×20pt` 图标复制按钮桌面 hover 显现、iOS 轻态常驻），仅关联文件路径/行号时展示头部栏；列表项间距 `6pt`、缩进 `24pt`、`::marker` 用 `textTertiary`；引用块左侧使用 `3pt` 全圆角胶囊竖条；链接默认无下划线、hover 显现 `linkHoverBackground`（12% 蓝底垫片）。
  - **底部操作栏（仅复制按钮 + 时间戳）**：左对齐与正文平齐，距正文 `14pt`，按钮与时间戳净距 `8pt`（无竖线）。桌面端悬停整条 Agent 回复或键盘聚焦栏内控件时显示底栏，最新与历史回复一致，隐藏时保留占位，无悬停能力的设备保持可见。**复制按钮**，桌面 `24×24pt` / iOS `28×28pt`、`Radius.md`（`6pt`）、纯图标（`13pt` Copy，无文字标签），默认 `iconTertiary` → hover `iconSecondary` + `fillHover`、按压微缩 `0.98`，确认写入剪贴板后用顶部 Toast 提示一次，图标保持稳定；整轮结束后仅在末尾显示一次，按顺序复制本轮全部助手正文的**原始 Markdown**（不含工具调用、思考与子会话内部记录）。**时间戳** `15pt`、`line-height: 1`、`textTertiary`，每 `60s` 刷新相对时间（`<60s 刚刚 / 分 / 时 / 天(<30d, 无周) / 月 / 年`）；桌面端 0ms Hover Tooltip 同时展示绝对日期时间与本轮工作耗时，iOS 触控端全量轻态常驻。
- **数字与微文案**：时间戳、百分比、计数器、快捷键键帽与 Diff 行号一律开启等宽数字（`.monospacedDigit()` / `tabular-nums`）；按钮文案保持 2–4 字动宾短语，设置说明按需提供，空状态有操作时点明操作名称。

## 完成判据

UI 和设计令牌按 [本地校验约定](../../AGENTS.md) 在推送或发布时检查。日常编辑和提交不触发整套测试。

1. 视图与样式文件全部引用 `KotoDesignTokens` 或生成后的 `--koto-*` 变量，不含裸 hex 色值。
2. 修改 `tokens.json` 后已运行 `pnpm design-tokens:codegen`（影响 Web 岛时同步运行 `pnpm diff-web:build`）。
3. 推送前使用 `pnpm check`，正式发布使用 `pnpm verify`。涉及 Apple 设计包时按需单独执行 `swift test --package-path apple/Packages/KotoDesign`。
