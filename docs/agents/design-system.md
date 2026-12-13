# Design System（UI 视觉与 Token 规范）

编写或修改 Koto 原生 Apple 界面（`apple/`）、离线 Web 岛（`packages/diff-web/`）或设计令牌（`packages/design-tokens/`）时遵守本规范。涉及领域概念时统一使用 [`GLOSSARY.md`](../../GLOSSARY.md) 术语。

## 事实源与预览（环境即文档）

- **单一令牌源**：[`packages/design-tokens/tokens.json`](../../packages/design-tokens/tokens.json)
- **SwiftUI 消费入口**：[`KotoDesign.swift`](../../apple/Packages/KotoDesign/Sources/KotoDesign/KotoDesign.swift)（由 `Generated/KotoDesignTokens.generated.swift` 驱动）与 [`KotoLiquidGlass.swift`](../../apple/Packages/KotoDesign/Sources/KotoDesign/KotoLiquidGlass.swift)
- **图标系统入口**：[`docs/agents/icons.md`](./icons.md)（`KotoIcon` / Kubai Line 渲染与清单同步规范）
- **Web 消费入口**：`@koto/design-tokens/generated`（`KOTO_TOKENS_CSS` / `packages/design-tokens/generated/koto-tokens.css`）
- **交互视觉验收页**：[`docs/design/design-system-demo.html`](../design/design-system-demo.html)（仅锁定视觉语言与原子样式，页面拓扑以现有 SwiftUI 视图与 [ADR-0006](../adr/0006-native-swiftui-client-and-shared-apple-core.md) 为准）
- **原始取证背景**（仅需溯源设计成因时按需查阅）：[`docs/research/grokbot-design-system.md`](../research/grokbot-design-system.md)

修改任何色彩、圆角、间距或字号令牌时，只编辑 `packages/design-tokens/tokens.json` 并运行 `pnpm design-tokens:codegen`（若影响离线 Diff 岛则同步运行 `pnpm diff-web:build`）。

## 表面层级与材质分层（ADR-0006）

- **纯中性无色相阶梯**：所有中性背景、悬停态、文字与描边保持零色相偏向（`R == G == B`），暗色 Z 轴按 `sidebarBackground`（最沉）→ `canvasBackground`（主画布/弹窗）→ `paneBackground`（代码块/内嵌面）→ `surfaceElevated`（卡片/浮层）单调提亮。
- **内容层实色，紧凑功能层 Liquid Glass**：
  - 左侧导航栏、**Mind Session** / **Coding Session** 对话流、消息气泡、代码块、Diff 审阅岛、居中设置浮窗全部使用 `KotoDesignTokens.Colors` 实色表面与半透明细边。
  - 顶栏身份胶囊、紧凑工具条、悬浮 Composer 外壳与 iOS 26 底部标签胶囊/审批球统一经由 `KotoLiquidGlass.swift` 的语义 modifier（`.kotoFloatingHeaderGlass()`、`.kotoFloatingControlGlass()`、`.kotoFloatingComposerGlass()`、`.kotoFloatingOrbGlass()`）施加，自动兼容 `accessibilityReduceTransparency` 实色回退。
  - 多行 Session 信息浮窗使用 `.kotoInfoPopoverSurface()`（或 `.kotoElevation(.popover)` 实色浮层）。

## 几何、描边与立体感

- **连续曲率与同心圆角**：所有圆角矩形统一使用 `RoundedRectangle(cornerRadius: ..., style: .continuous)`，嵌套容器严格满足 `R_inner = R_outer - Padding`（例如 `xxl (16pt)` 弹出菜单内边距 `xs (6pt)` 配 `menuRow (10pt)` 行圆角；`composer (22pt)` 内边距 `md (12pt)` 配 `10pt` 缩略图圆角）。
- **半像素半透明描边**：使用 `KotoDesignTokens.hairlineWidth`（`0.5pt`）搭配 `borderPrimary` / `borderSecondary` / `borderTertiary` / `borderQuaternary`（或别名 `borderSubtle` / `borderStrong`），使其自动融入底层表面。
- **悬浮层级与暗色发光外环**：浮起控件、悬浮胶囊、弹出菜单与居中弹窗通过 `.kotoElevation(_:cornerRadius:)` 统一获得环境光 + 方向主投影 + 暗色 `12%` 发光细环（`shadowRing`）。

## 组件组合规则

- **消息气泡**：正文使用 `Typography.messageBody`（`15pt`），内边距 `7pt × 12pt`，单条圆角 `Radius.bubble`（`18pt`），同发送者连续消息通过 `KotoBubbleCornerRadii.radii(...)` 将贴合侧内角收窄为 `Radius.bubbleGrouped`（`6pt`）；助手气泡叠 `bubbleAgent` 与顶部 `specularSecondary` 微光，用户气泡按强调模式取 `bubbleUserAccent` 或 `bubbleUserMono`。
- **强调色与语义色纪律**：主交互默认锁定 `accentFill` / `accentHover` / `accentText`（亮色悬停变深、暗色悬停提亮）；**Coding Session** 画布保持纯中性底板，彩色仅用于运行态（`statusRunning`）、**Runtime Request** / **Dispatch Proposal** 待批（`statusAttention`）、在线/通过（`statusOnline`）、高危/熔断（`statusDanger`）与 **Handoff**（`statusHandoff`）。
- **按钮与操作控件**：主要与次级操作按钮采用 `Capsule()` 全胶囊形态；高对比主 CTA 用 `fillPrimary` + `textInverted`，强调主按钮用 `accentFill` + `textOnPrimary`，次级外链/描边按钮用 `fillSecondary` + `0.5pt` `borderSecondary`；居中设置弹窗采用 `modal (20pt)` 外圆角与 `settingsCard (24pt)` 分组卡片，卡片内行高 `60pt`、行间使用左右内缩 `16pt` 的 `0.5pt` `borderTertiary` 分隔线。
- **数字与微文案**：时间戳、百分比、计数器、快捷键键帽与 Diff 行号一律开启等宽数字（`.monospacedDigit()` / `tabular-nums`）；按钮文案保持 2–4 字动宾短语，设置项采用「名词主标题 + 无句号一句话说明」，空状态说明直接指明页面操作按钮名。

## 完成判据

提交任何 UI 或设计令牌改动前，确保以下检查全部通过：

1. 视图与样式文件全部引用 `KotoDesignTokens` 或生成后的 `--koto-*` 变量，不含裸 hex 色值。
2. 修改 `tokens.json` 后已运行 `pnpm design-tokens:codegen`（影响 Web 岛时同步运行 `pnpm diff-web:build`）。
3. `pnpm typecheck`、`pnpm lint`、`pnpm test`（含令牌零漂移与纯中性校验）及 `swift test --package-path apple/Packages/KotoDesign` 全部通过。
