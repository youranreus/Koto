# macOS 桌面端技术栈与 iOS Liquid Glass 能力基线调研

> **关联 Issue**：[#5 调研 macOS 桌面端技术栈与 iOS Liquid Glass 能力基线](https://github.com/youranreus/Koto/issues/5)  
> **调研日期**：2026-12-09  
> **术语范围**：遵循仓库 `GLOSSARY.md`（**Mind** / **Hub** / **Machine** / **Harness** / **Project** / **Session** / **Coding Session** / **Mind Session** / **Stream**）。  
> **写作约定**：文中明确区分 **【已核验一手事实】**（附 Apple 官方文档、WWDC 官方会话、框架官方文档及开源仓库源码链接）与 **【工程权衡与 Koto 建议】**。

---

## 执行摘要（TL;DR）

1. **iOS 26 / macOS 26 Liquid Glass 原生基线**：SwiftUI 在 iOS 26.0 / macOS 26.0 提供完整的一等 Liquid Glass 原生能力——系统导航栏、标签栏、工具栏与弹窗在链接新版 SDK 后自动获得液态玻璃效果，自定义悬浮控件则通过 `.glassEffect(_:in:)`、`GlassEffectContainer`、`glassEffectID(_:in:)`、`glassEffectUnion(id:namespace:)` 与 `.buttonStyle(.glass / .glassProminent)` 实现真实光学折射与控件级形变融合（morphing）。在原生 SwiftUI 下复刻类似 ChatGPT iOS 端的液态玻璃交互（底部悬浮 Composer、折叠/展开形变、滚动边缘自然过渡、抽屉导航）实现成本极低；且系统会自动接管深浅色适配、`Reduce Transparency` 无障碍回退以及 iOS 26.1 的 Clear/Tinted 系统偏好。
2. **macOS 桌面端技术栈结论**：对 Koto（单人维护、强依赖原生 macOS / iOS 双端质感、需要与 iOS 共享 **Hub** 协议与 **Mind** / **Session** / **Stream** 核心层）而言，**「原生 Swift / SwiftUI 主体（与 iOS 共享 Swift Package 核心层）+ 按需局部嵌入 SwiftUI `WebView` / `WKWebView`」** 是综合性价比最高的路线：
   - **纯原生 Swift / SwiftUI** 足以高质量覆盖外壳质感（原生 Liquid Glass）、**Mind Session** 与 **Stream** 流式渲染（`Textual` / `swift-markdown`）、以及远端/本机内嵌终端（`SwiftTerm`），并实现与 iOS 端最高比例的协议与状态层复用（零 FFI 成本）。
   - Swift 原生生态唯一明显的短板在于**复杂多文件 Split Diff 与行内批注审阅视图**；而 macOS 26 / iOS 26 原生推出的 SwiftUI `WebView` + `WebPage`（`WebKit`）让「原生壳仅在 Diff 审阅面板局部挂载 `@pierre/diffs` 等成熟 Web 组件」的混合方案工程成本大幅下降，避免为了一个 Diff 面板把整个桌面端降级为全量 Web 容器（Tauri v2 / Electron）。

---

## 第一部分：Apple Liquid Glass（iOS 26 / macOS 26）原生能力基线

### 1.1 核心 SwiftUI / AppKit 原生 API（已核验一手事实）

Apple 在 WWDC 2025 推出跨平台动态材质语言 **Liquid Glass**，覆盖 iOS 26、iPadOS 26、macOS 26、tvOS 26 与 watchOS 26（参考 [Adopting Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)、[WWDC25 Session 219: Meet Liquid Glass](https://developer.apple.com/videos/play/wwdc2025/219/)、[WWDC25 Session 356: Get to know the new design system](https://developer.apple.com/videos/play/wwdc2025/356/) 与 [HIG: Materials](https://developer.apple.com/design/human-interface-guidelines/materials)）。

| 能力类别 | 官方 API / 机制 | 最低系统版本 | 核心语义与用途 | 一手信源 |
| :--- | :--- | :--- | :--- | :--- |
| **系统控件自动适配** | `NavigationSplitView` / `TabView` / `Toolbar` / `Sheet` / `Menu` | iOS 26.0 / macOS 26.0 | 使用新版 SDK 编译后自动采用悬浮式 Liquid Glass 功能层，无需手写材质代码 | [Adopting Liquid Glass](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass) · [WWDC25/323](https://developer.apple.com/videos/play/wwdc2025/323/) |
| **自定义视图玻璃化** | `View.glassEffect(_:in:)` | iOS 26.0 / macOS 26.0 | 为任意自定义视图添加 Liquid Glass，默认 `Glass.regular` + `DefaultGlassEffectShape()`（`Capsule`），支持自定义圆角矩形/圆形 | [`glassEffect(_:in:)`](https://developer.apple.com/documentation/swiftui/view/glasseffect(_:in:)) · [Applying Liquid Glass](https://developer.apple.com/documentation/swiftui/applying-liquid-glass-to-custom-views) |
| **材质变体与交互配置** | `Glass`（`.regular` / `.clear` / `.identity` / `.tint(_:)` / `.interactive(_:)`） | iOS 26.0 / macOS 26.0 | `.regular` 为默认自适应材质；`.clear` 更通透但官方文档要求**必须**在下层加压暗/衬底保障可读性；`.identity` 表现为无材质；`.interactive(_:)` 启用实时触控/指针光效反馈 | [`Glass`](https://developer.apple.com/documentation/swiftui/glass) |
| **原生玻璃按钮样式** | `.buttonStyle(.glass)` / `.buttonStyle(.glassProminent)` | iOS 26.0 / macOS 26.0 | 标准液态玻璃按钮与高强调度玻璃按钮（如主发送/确认 CTA） | [`GlassButtonStyle`](https://developer.apple.com/documentation/swiftui/glassbuttonstyle) · [`GlassProminentButtonStyle`](https://developer.apple.com/documentation/swiftui/glassprominentbuttonstyle) |
| **多元素合批与融合容器** | `GlassEffectContainer(spacing:)` | iOS 26.0 / macOS 26.0 | 将多个带 `glassEffect` 的子视图合批渲染以优化性能，并通过 `spacing` 阈值控制相邻玻璃在接近或动画过程中的液态融合 | [`GlassEffectContainer`](https://developer.apple.com/documentation/swiftui/glasseffectcontainer) |
| **跨状态形变与合并** | `glassEffectID(_:in:)` / `glassEffectUnion(id:namespace:)` / `glassEffectTransition(_:)` | iOS 26.0 / macOS 26.0 | 配合 `@Namespace` 在视图显隐/布局切换时完成 `.matchedGeometry` 或 `.materialize` 形变；`glassEffectUnion` 可使离散视图在静止态即合并为同一块玻璃胶囊 | [`glassEffectID`](https://developer.apple.com/documentation/swiftui/view/glasseffectid(_:in:)) · [`glassEffectUnion`](https://developer.apple.com/documentation/swiftui/view/glasseffectunion(id:namespace:)) · [`glassEffectTransition`](https://developer.apple.com/documentation/swiftui/view/glasseffecttransition(_:)) |
| **滚动边缘模糊过渡** | `scrollEdgeEffectStyle(_:for:)`（`ScrollEdgeEffectStyle`） | iOS 26.0 / macOS 26.0 | 控制滚动内容与顶部/底部悬浮工具栏交界处的边缘柔和过渡（自动启用，也可按需显式指定或关闭某条边） | [`scrollEdgeEffectStyle(_:for:)`](https://developer.apple.com/documentation/swiftui/view/scrolledgeeffectstyle(_:for:)) |
| **标签栏滚动最小化** | `tabBarMinimizeBehavior(_:)`（`TabBarMinimizeBehavior`） | iOS 26.0 / macOS 26.0 | 向下滚动内容流时自动将底部 TabBar 收缩以释放阅读面积，上滑恢复 | [`tabBarMinimizeBehavior(_:)`](https://developer.apple.com/documentation/swiftui/view/tabbarminimizebehavior(_:)) |
| **AppKit 底层玻璃视图** | `NSGlassEffectView` / `NSGlassEffectContainerView` | macOS 26.0（注：`effectIsInteractive` 为 macOS 27.0+） | macOS 原生 AppKit 对应类，支持 `contentView`、`cornerRadius`、`style`、`tintColor` | [`NSGlassEffectView`](https://developer.apple.com/documentation/appkit/nsglasseffectview) · [`NSGlassEffectContainerView`](https://developer.apple.com/documentation/appkit/nsglasseffectcontainerview) |

> **关键细节核验（Modifier 顺序）**：Apple 官方文档 [Applying Liquid Glass to custom views](https://developer.apple.com/documentation/swiftui/applying-liquid-glass-to-custom-views) 明确指出，`.glassEffect(_:in:)` 会捕获视图外观交给容器渲染，因此**必须放在影响视图视觉外观的其他 modifier（如 `padding`、`frame`、`font`）之后**。

### 1.2 系统版本要求、向下兼容与迁移开关（已核验一手事实）

1. **最低系统版本**：所有 SwiftUI 原生 Liquid Glass API（`glassEffect`、`GlassEffectContainer`、`scrollEdgeEffectStyle`、`tabBarMinimizeBehavior`、`GlassButtonStyle`）的官方 `introducedAt` 均为 **iOS 26.0 / iPadOS 26.0 / macOS 26.0**。
2. **向下兼容策略**：若客户端部署目标（Deployment Target）低于 26.0（例如兼容 iOS 18 / macOS 15），必须通过 Swift 的 `if #available(iOS 26, macOS 26, *)` 封装一层自定义 `ViewModifier`（如 `.kotoSurfaceGlass()`）：
   - `>= 26.0`：调用原生 `.glassEffect(.regular.interactive(), in: shape)`；
   - `< 26.0`：回退到标准毛玻璃 `.background(.ultraThinMaterial, in: shape)` + 细描边阴影。
3. **`UIDesignRequiresCompatibility` 逃生阀与日落条款**：Apple 在 Info.plist 中提供了布尔键 [`UIDesignRequiresCompatibility`](https://developer.apple.com/documentation/bundleresources/information-property-list/uidesignrequirescompatibility)（默认 `NO`），设为 `YES` 可让旧 App 在使用新 SDK 构建时临时回退到旧版外观。但 Apple 官方文档带有明确的 Warning 与淘汰时间表：
   > *"The system ignores this key when you build for iOS 27 or later, iPadOS 27 or later, Mac Catalyst 27 or later, macOS 27 or later, or tvOS 27 or later."*
   
   对全新立项的 Koto 而言，**不应依赖该兼容键**，而应直接以 Liquid Glass 层次规范设计界面。

### 1.3 深浅色、性能红线与无障碍回退注意事项（已核验一手事实 + 踩坑清单）

1. **严格区分「功能层」与「内容层」（防 Glass-on-Glass）**：
   - [HIG: Materials](https://developer.apple.com/design/human-interface-guidelines/materials) 规定 Liquid Glass 仅用于**悬浮在内容之上的导航与控制层**（TabBar、Toolbar、侧边栏、悬浮 Composer、快捷菜单），**严禁**平铺用作消息卡片、列表行或代码块的背景，更不要将玻璃叠加在另一层玻璃之上，否则既破坏层级可读性又显著拉高 GPU 采样开销。
2. **性能约束与合批**：
   - 官方文档 [Applying Liquid Glass to custom views](https://developer.apple.com/documentation/swiftui/applying-liquid-glass-to-custom-views) 的 *Optimize performance when using Liquid Glass effects* 明确提醒：在屏幕中同时创建过多独立的 `GlassEffectContainer`，或在容器外对大量零散视图分别施加 `glassEffect`，会导致帧率下降。同组控件（如底部输入框旁的「附件 / 语音 / 模型选择 / 发送」按钮组）**必须包裹在同一个 `GlassEffectContainer` 中**。
3. **`.clear` 变体的可读性陷阱**：
   - 官方 [`Glass.clear`](https://developer.apple.com/documentation/swiftui/glass/clear) 文档要求：使用 `.clear` 时必须在其下方叠加压暗层（例如半透明黑色遮罩），否则当底层滚过浅色代码块或图片时，前景文字对比度会瞬间失守。常规控件优先使用 `.regular`。
4. **深浅色与无障碍（Reduce Transparency / Increase Contrast / Tinted）**：
   - 当用户开启 `Settings > Accessibility > Display & Text Size > Reduce Transparency` 时，SwiftUI 环境值 [`accessibilityReduceTransparency`](https://developer.apple.com/documentation/swiftui/environmentvalues/accessibilityreducetransparency)（iOS 13+ / macOS 10.15+）为 `true`。系统原生的 `glassEffect` 与系统栏会自动退化为不透明高对比实体表面；但若开发者自行叠加了自定义半透明背景、渐变遮罩或透明自定义标题栏，必须显式读取 `@Environment(\.accessibilityReduceTransparency)` 并切换为纯色语义底色（如 `.background(.background)`）。
   - 此外，iOS 26.1 在系统设置（`Display & Brightness > Liquid Glass`）中引入了用户可选的 **Clear / Tinted** 偏好以增强全局不透明度与可读性；只要遵循系统标准材质 API（不手搓 CSS/CoreImage 仿玻璃），即可零代码自动响应系统偏好与 Increase Contrast。

### 1.4 工程评估：在原生 SwiftUI 中实现类 ChatGPT iOS 端交互的成本（工程权衡）

对标 ChatGPT iOS 端在 iOS 26 上的典型交互形态（对应 Koto 的 **Mind Session** / **Stream** / **Coding Session** 移动端视图）：

| 典型交互模块 | 原生 SwiftUI（iOS 26+）实现方式 | 研发成本评估 |
| :--- | :--- | :--- |
| 顶部导航栏 & 侧边抽屉（切换 **Mind** / **Project** / **Session**） | 标准 `NavigationStack` / `NavigationSplitView` + `.toolbar`，链接 iOS 26 SDK 后自动玻璃化 + 滚动边缘模糊 | **极低**（几乎零自定义代码） |
| 底部悬浮液态玻璃 Composer（输入框 + 附件/语音/发送按钮） | `safeAreaInset(edge: .bottom)` + 单个 `GlassEffectContainer` + 输入框 `.glassEffect(.regular, in: .rect(cornerRadius: 24))` + 按钮 `.interactive()` | **低**（约 1–2 天含键盘避让与动效打磨） |
| 附件/工具面板从「+」号按钮丝滑形变展开 | 同一 `GlassEffectContainer` 内通过 `@Namespace` + `.glassEffectID` + `.glassEffectTransition(.matchedGeometry)` 驱动 | **低**（官方标准范式，无需手写物理弹簧曲线） |
| **Stream** 信息流滚动时底部 TabBar 自动收敛 | `TabView` + `.tabBarMinimizeBehavior(.onScrollDown)` + `.scrollEdgeEffectStyle(.soft, for: .bottom)` | **极低**（2 行修饰器） |

> **工程结论**：对 iOS 端而言，原生 SwiftUI 在 iOS 26 上获取顶级 Liquid Glass 质感的成本**极低**；且由于 Koto 本身已计划在 iOS 端采用原生体验，macOS 端若能共享同一套 Swift 技术底座，双端工程杠杆会被显著放大。

---

## 第二部分：macOS 桌面端技术栈深度对比

Koto 桌面端的核心产品定位是 **ADE + Mind 一体化工作台**（参考 Grok Bot PC 端的原生克制质感与 T3 Code 的多 **Session** / Diff / 终端编码审阅能力）。以下针对 6 个最关键的工程硬骨头，结合一手官方文档与开源仓库现状展开核验。

### 2.1 六大核心硬骨头的生态事实核验

#### 1. 高性能流式 Markdown / 代码块渲染
* **Swift / SwiftUI 生态（已核验事实）**：
  * 早期主流库 [`gonzalezreal/swift-markdown-ui`](https://github.com/gonzalezreal/swift-markdown-ui)（3.9k+ Stars）在其仓库描述中已明确宣布进入维护模式（*"Maintenance mode — new development in Textual"*），原因是复杂块级 SwiftUI 视图树在高频流式更新下重排开销大。
  * 其作者全新重写并正在积极迭代的继任者 **[`gonzalezreal/textual`](https://github.com/gonzalezreal/textual)**（MIT，要求 `macOS 15+` / `iOS 18+`，Swift 6）：基于 Foundation `AttributedString` 与 SwiftUI `Text` 原生管线构建，内置 `InlineText` / `StructuredText`、**原生跨块文本选择与复制**、Prism 代码高亮以及 `SwiftUIMath` 数学公式渲染。
  * 底层解析还可直接使用 Apple 官方维护的 **[`swiftlang/swift-markdown`](https://github.com/swiftlang/swift-markdown)**（Apache-2.0，活跃提交至 2026-12），配合工程上的「50–80ms 节流刷新 + 已完成段落冻结（immutable block cache）+ 仅末尾流式块增量重解析」模式，可稳定跑满 ProMotion 120Hz。
* **Web 生态（已核验事实）**：
  * **[`vercel/streamdown`](https://github.com/vercel/streamdown)**（5.8k+ Stars，活跃维护）专为 AI 流式输出设计，内置 `remend` 容错机制处理未闭合的粗体/代码块/链接，配合 Shiki 代码高亮、GFM 表格与 LaTeX 公式开箱即用，无需自己处理大量半截 Markdown 边界状态。
* **工程权衡**：纯 Swift（`Textual` + 分块冻结节流）完全胜任 Koto 的 **Mind Session**、**Stream** 与 **Coding Session** 消息流，且文本选区与滚动惯性最贴近原生 macOS；Web 生态（`Streamdown`）则在「奇异流式语法补全 + 丰富第三方 Markdown 插件（如 Mermaid/自定义交互卡片）」上生态更厚。

#### 2. 多文件代码 Diff 审阅视图
* **Swift / SwiftUI 生态（已核验事实）**：
  * 文本引擎层已有成熟基石：[`krzyzanowskim/STTextView`](https://github.com/krzyzanowskim/STTextView)（TextKit 2 替代 `NSTextView`）、[`CodeEditApp/CodeEditSourceEditor`](https://github.com/CodeEditApp/CodeEditSourceEditor) 与 [`tree-sitter/swift-tree-sitter`](https://github.com/tree-sitter/swift-tree-sitter)（增量语法树高亮）。
  * **核心短板**：Swift 开源生态目前**缺乏**像 Web 生态那样开箱即用、久经打磨的「多文件可折叠 Split/Unified Diff + 词级行内高亮 + 虚拟滚动大 Patch + 行内批注与 Accept/Reject 审阅」一体化组件。现有 Swift Diff 开源项目（如 `gitdiff`、`swifty-diff`）体量与功能完整度远不及 Web 竞品；若纯 Swift 自研高质量并排 Diff 同步滚动与选行批注，单人需投入数周且长期维护成本高。
* **Web 生态（已核验事实）**：
  * **[`pierrecomputer/pierre`](https://github.com/pierrecomputer/pierre)** 开源的 **`@pierre/diffs`**（6.7k+ Stars，Apache-2.0，正是现代 AI Coding 审阅工具的标杆级组件）默认集成 Shiki 语法高亮，原生提供 Split / Stacked 视图、词级行内高亮、自动深浅色主题、行号与折行控制、**灵活的行内批注框架（Annotation Framework）**、选行高亮及 Accept/Reject 扩展点，同时支持 Vanilla JS 与 React。
  * 此外还有 Monaco DiffEditor、CodeMirror `@codemirror/merge` 等成熟备选。
* **工程权衡**：这是 Web 技术栈对比纯 Swift **优势最悬殊**的单一模块。对单人维护的 Koto 而言，在 Diff 审阅视图上重复造原生轮子性价比极低。

#### 3. 轻量内嵌终端（兼顾本机与跨 **Machine** 远端 PTY）
* **Swift 原生生态（已核验事实）**：
  * **[`migueldeicaza/SwiftTerm`](https://github.com/migueldeicaza/SwiftTerm)**（1.7k+ Stars，MIT，活跃提交至 2026-12）：纯 Swift 编写的完整 VT100/Xterm 仿真引擎，**同时原生支持 AppKit（macOS `TerminalView` / `LocalProcessTerminalView`）与 UIKit（iOS）**。尤为契合 Koto 架构的是：它不强绑定本机子进程，可以直接通过字节流接口（`feed(byteArray:)` / `TerminalViewDelegate.send`）无缝对接 **Hub** 转发来的任意远端 **Machine** PTY WebSocket 流，且可通过 `NSViewRepresentable` / `UIViewRepresentable` 轻松嵌入 SwiftUI。
  * 进阶方向上，[`ghostty-org/ghostty`](https://github.com/ghostty-org/ghostty)（65k+ Stars，MIT）正在推进可嵌入的 `libghostty`（Zig + Metal 渲染），但目前对单人项目而言构建/FFI 集成复杂度高于纯 Swift Package 的 `SwiftTerm`。
* **Web 生态（已核验事实）**：
  * **[`xtermjs/xterm.js`](https://github.com/xtermjs/xterm.js)**（21k+ Stars，MIT）是 Web 端事实标准，配合 `@xterm/addon-webgl` 性能强劲，但存在两个实务坑点：
    1. 依赖宿主侧额外提供 PTY 桥接（Electron 常用 `node-pty`，Tauri 需 Rust `portable-pty` 插件）；
    2. 在 macOS `WKWebView` + 透明/玻璃窗口组合下，WebGL 上下文在窗口跨屏 DPI 切换或重载时可能触发 context loss，且透明 Canvas 存在 alpha 混合伪影，需显式处理 `onContextLoss` 与降级渲染器。
* **工程权衡**：对于 Koto 的「轻量内嵌终端（查看 **Harness** 执行输出、临时交互 Shell、远端 **Machine** 终端）」，**`SwiftTerm` 在原生体系下完胜**——零 WebView 开销、天然原生 IME/快捷键体验、且一套终端代码还能顺带赋能 iOS/iPadOS 端。

#### 4. 与 iOS 端共享核心业务 / 协议层
* **Swift / SwiftUI（纯原生或原生壳混合）**：
  * macOS 与 iOS 直接共享同一个 **Swift Package**（例如 `KotoCore`），100% 复用 **Hub** 通信协议（WebSocket/HTTP/SSE）、重连与离线队列、**Mind** / **Project** / **Session** / **Stream** 领域模型、`@Observable` 状态机、本地持久化与 Keychain 凭据逻辑。**零 FFI 胶水、单一语言工具链（Swift 6 并发安全）、单一调试器（Xcode）**。
* **Tauri v2（Rust Core + TS/Web UI）**：
  * Tauri v2 虽然官方也支持构建移动端 WebView App，但 Koto iOS 端明确追求 **iOS 26 原生 Liquid Glass 质感**（SwiftUI 原生）。因此若 macOS 用 Tauri v2、iOS 用原生 SwiftUI，两端的 UI 层**完全无法复用**；若要共享核心协议与状态层，必须将核心抽离为 Rust crate 并引入 **[`mozilla/uniffi-rs`](https://github.com/mozilla/uniffi-rs)** 生成 Swift FFI 绑定，单人开发者需要长期同时维护 **Swift + Rust + TypeScript** 三套语言与构建管线。
* **Electron（Node.js + TS/Web UI）**：
  * Electron 无法运行在 iOS 上，与原生 SwiftUI iOS 端**无法直接共享运行时代码**；仅能通过 OpenAPI / JSON Schema / Protobuf 共享协议类型定义，核心状态机、流式事件归约与断线恢复逻辑必须在 Swift 与 TypeScript 中双写两遍。

#### 5. 内存、包体与启动性能（已核验官方文档事实）
* **纯原生 Swift / SwiftUI**：单进程原生 Mach-O 可执行文件，直接复用系统常驻框架，无独立浏览器渲染进程与 JS 引擎开销，冷启动最快、空闲内存最低。
* **原生壳 + 局部 SwiftUI `WebView`（`WebKit`）**：
  * WWDC 2025 推出的一等 SwiftUI [`WebView`](https://developer.apple.com/documentation/webkit/webview-swift.struct) 与 [`WebPage`](https://developer.apple.com/documentation/webkit/webpage)（`iOS 26.0+` / `macOS 26.0+`，详见 [WWDC25 Session 231: Meet WebKit for SwiftUI](https://developer.apple.com/videos/play/wwdc2025/231/)）支持声明式挂载与异步 [`WebPage.callJavaScript(_:arguments:in:contentWorld:)`](https://developer.apple.com/documentation/webkit/webpage/calljavascript(_:arguments:in:contentworld:)) 桥接，告别繁琐的 `NSViewRepresentable` 样板。
  * **关键优势**：`WKWebView` 的 `WebContent` 进程仅在用户**实际打开 Diff 审阅面板**时按需拉起，关闭面板即可销毁释放内存；日常在 **Mind Session** 与 **Stream** 中停留时，保持纯原生级别的低内存与高响应。
* **Tauri v2**：官方 [Architecture](https://v2.tauri.app/concept/architecture/) 与 [App Size](https://v2.tauri.app/concept/size/) 文档指出，Tauri 采用 Rust Core 进程 + 系统 `WKWebView`（经由 `Tao` / `Wry`）的混合进程模型，不打包 Chromium/Node.js，最小示例安装包可低于 **600 KB**；但因为整个桌面主界面运行在 `WKWebView` 中，WebKit 渲染进程与前端框架（React/Vue）常驻内存。
* **Electron**：官方 [Process Model](https://www.electronjs.org/docs/latest/tutorial/process-model) 与 [Performance](https://www.electronjs.org/docs/latest/tutorial/performance) 文档指出，Electron 继承 Chromium 多进程架构并内置独立 Chromium + Node.js 运行时（Main 进程 + Renderer 进程 + GPU/Utility 进程）。这意味着即便空壳应用也伴随上百 MB 安装包与更高的多进程常驻内存基准，但换来的是跨平台 100% 一致的 V8 / Blink 行为与零 WebKit 兼容性差异。

#### 6. 原生 macOS 窗口 / Liquid Glass 质感与单人维护效率
* **纯原生 / 原生壳混合**：
  * 自动获得 macOS 26 窗口圆角、原生 `NavigationSplitView` 浮动玻璃侧边栏、原生统一工具栏、`GlassEffectContainer` 控件级融合、原生菜单栏/快捷键/窗口标签页、以及与系统 100% 同步的 `Reduce Transparency` 和 Clear/Tinted 偏好——这是达到或超越 Grok Bot PC 端「克制、通透、像苹果第一方应用」质感的最短路径。
* **Tauri v2**：
  * 官方维护的 [`tauri-apps/window-vibrancy`](https://github.com/tauri-apps/window-vibrancy) crate 已支持 macOS 26+ 的 `apply_liquid_glass`（底层封装 `NSGlassEffectView`，注意 `interactive(true)` 对应 macOS 27+ API）。
  * **客观局限**：`NSGlassEffectView` 只能作用在**窗口底板层**；一旦进入 `WKWebView` 内部，工具栏按钮、悬浮输入框、Tab 切换动画等仍全部由 HTML/CSS 绘制，**无法**参与 SwiftUI 的 `GlassEffectContainer` 控件融合、原生滚动边缘折射与系统控件交互反馈；此外启用透明窗口常伴随 `macOSPrivateApi: true` 及 WebKit/CSS `backdrop-filter` 细节对齐成本。
* **Electron**：
  * 核验 [`electron/electron` 官方 `BrowserWindow` 文档](https://www.electronjs.org/docs/latest/api/browser-window) 可见，Electron 第一方内置的 `vibrancy` / `win.setVibrancy()` 仍绑定在传统 `NSVisualEffectView` 上，**未内置**第一方 `NSGlassEffectView` Liquid Glass API；社区方案需通过第三方原生 Node 插件（如 `electron-liquid-glass`）注入 `NSGlassEffectView` 到窗口底板，面临与 Tauri 相同的「仅底板玻璃、Web 控件层无原生融合」上限，且历史上 Chromium 窗口层在大版本 macOS 升级期偶发视觉/合成兼容滞后风险。

---

### 2.2 四种技术方案客观能力矩阵

| 评估维度 | 方案 A：纯原生 Swift / SwiftUI | 方案 B：原生 SwiftUI 壳 + 局部 `WebView`/`WKWebView`（推荐） | 方案 C：Tauri v2（Rust + Web + `WKWebView`） | 方案 D：Electron（Node + Chromium + Web） |
| :--- | :--- | :--- | :--- | :--- |
| **原生 macOS 26 Liquid Glass 质感** | ★★★★★（100% 一等公民，含控件级 morphing） | ★★★★★（外壳/侧栏/导航/Composer 全原生，局部面板透明融入） | ★★★☆☆（`window-vibrancy` 仅支持窗口底板，内部控件靠 CSS 模拟） | ★★☆☆☆（内置仅 `NSVisualEffectView`，Liquid Glass 需第三方 native addon 且仅底板） |
| **流式 Markdown / 代码块** | ★★★★☆（`Textual` + 分块节流，原生选区极佳，复杂插件略少） | ★★★★☆（主消息流用原生 `Textual`，极端富交互卡片可选 `WebView`） | ★★★★★（`Streamdown` + Shiki 开箱即用） | ★★★★★（`Streamdown` + Shiki 开箱即用） |
| **多文件 Split Diff 审阅视图** | ★★☆☆☆（生态缺开箱即用组件，自研并排 Diff + 批注成本高） | ★★★★★（Diff 面板按需挂载原生 SwiftUI `WebView` + `@pierre/diffs`） | ★★★★★（直接集成 `@pierre/diffs` / Monaco） | ★★★★★（直接集成 `@pierre/diffs` / Monaco） |
| **轻量内嵌终端（含远端 PTY）** | ★★★★★（`SwiftTerm` 纯 Swift 原生，直连 **Hub** 字节流，双端可用） | ★★★★★（`SwiftTerm` 纯 Swift 原生，零 WebView/WebGL 坑） | ★★★★☆（`xterm.js`，但透明 `WKWebView` 下需防 WebGL context loss） | ★★★★★（`xterm.js` + WebGL 在 Chromium 下最稳定） |
| **与 iOS 端代码复用率** | ★★★★★（共享 `KotoCore` Swift Package + 大量 SwiftUI 视图，零 FFI） | ★★★★★（共享 `KotoCore` Swift Package + 主体 SwiftUI 视图；Diff Web bundle 甚至可复用至 iPadOS） | ★★☆☆☆（与原生 iOS SwiftUI 无法复用 UI；复用核心层需 Rust + UniFFI） | ★☆☆☆☆（与原生 iOS 无法共享运行时，仅能共享协议 Schema） |
| **内存占用与冷启动** | ★★★★★（单进程原生，最低内存与最快启动） | ★★★★☆（日常纯原生；仅打开 Diff 时按需拉起 `WebContent` 进程） | ★★★★☆（包体极小 `<600KB` 起步，主界面常驻 `WKWebView`） | ★★☆☆☆（内置 Chromium + Node.js，包体大、多进程常驻内存高） |
| **跨平台扩展性（Win/Linux）** | ★☆☆☆☆（仅 Apple 生态） | ★☆☆☆☆（仅 Apple 生态） | ★★★★☆（macOS/Win/Linux，但需处理三端 WebView 引擎差异） | ★★★★★（全桌面平台渲染 100% 一致） |
| **单人维护心智负担（含 iOS 端）** | ★★★★☆（纯 Swift 单栈，唯 Diff 自研会拖慢节奏） | ★★★★★（主栈纯 Swift；Web 仅局限为一个静态打包的薄 Diff 组件） | ★★☆☆☆（Swift + Rust + TS 三语言栈 + FFI 构建复杂度高） | ★★★☆☆（Swift + TS 双语言栈，协议与状态层需双端维护） |

---

## 第三部分：面向 Koto 的工程选型与分阶段落地建议（工程权衡）

> 以下内容属于**工程权衡与架构建议**（区别于上文已核验的客观文档事实），前提假设为：Koto 面向单人/极小团队维护，初期强聚焦 **Apple 生态（macOS 桌面端 + iOS 移动端）**，且将「接近第一方应用的 Liquid Glass 质感」与「高效代码审阅能力」视为同等重要的核心体验。

### 3.1 推荐架构：方案 B（SwiftUI 原生主体 + 按需局部 `WebView` Diff 审阅）

建议将 Koto 客户端组织为**单一 Swift Workspace（macOS + iOS 共享底层）**：

1. **共享核心层（Swift Package：`KotoCore`）**：
   - 承载 **Hub** 长连接协议、断线补帧、**Machine** / **Project** / **Session** / **Stream** 状态机、模型定义与本地缓存。
   - macOS 与 iOS 100% 复用，无 FFI、无多语言序列化漂移。
2. **主体 UI 与高频交互（100% 原生 SwiftUI，目标 iOS 26 / macOS 26）**：
   - 窗口布局（`NavigationSplitView`）、Liquid Glass 侧边栏与悬浮 Composer（`GlassEffectContainer`）、**Stream** 信息流、**Mind Session** 与 **Coding Session** 对话流（`Textual` + 分块冻结节流）、快捷指令面板与全局菜单。
   - 内嵌轻量终端直接采用 **`SwiftTerm`**（`TerminalView` 绑定 **Hub** 转发的远端 **Machine** PTY 流，macOS/iOS 共用同一套流式适配器）。
3. **重度代码审阅隔离岛（按需局部 `WebView` + `WebPage`）**：
   - 仅在用户点击「审阅本次改动 / 多文件 Diff」时，在右侧 Inspector 或独立 Sheet 中按需挂载 macOS 26 / iOS 26 原生 SwiftUI `WebView(page:)`，加载随 App Bundle 离线打包的极薄 `@pierre/diffs` 静态页（零远端依赖、离线可用），通过 `WebPage.callJavaScript` 传入 Unified Patch JSON、接收用户的行内评论与 Accept/Reject 事件。
   - **收益**：既免去了数周自研复杂并排 Diff + 语法高亮 + 批注引擎的坑，又不让 Web 技术栈侵蚀整个 App 的原生手感、内存基线与 Liquid Glass 细节。

### 3.2 何时应推翻此建议改选 Electron / Tauri v2？

在以下任一前提发生根本变化时，应重新评估方案 C / D：
* **触发条件 1（Windows / Linux 桌面成为 P0 刚需）**：若 Koto 桌面端必须在立项首期就交付 Windows / Linux 一等公民客户端，且单人无力维护两套原生桌面 UI，则 **Electron**（若重度追求 Web/Diff/终端一致性与插件生态，对标 T3 Code）或 **Tauri v2**（若极度在意安装包与内存且愿意承担 Rust 维护成本）会取代 SwiftUI 成为主选。
* **触发条件 2（短期内不需要复杂并排 Diff + 行内批注）**：若 MVP 阶段仅需单栏 Unified Diff 预览（只读、无需行内评论），则可直接从 **方案 A（纯原生 Swift / SwiftUI）** 起步，连局部 `WebView` 也可延后至真正需要复杂代码审阅时再平滑引入——因为方案 A 向方案 B 演进是**单向零重构成本**的。

---

## 参考信源汇总（全部已核验可访问）

### Apple 官方文档与 WWDC25
- [Adopting Liquid Glass — Apple Developer Documentation](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)
- [Applying Liquid Glass to custom views — SwiftUI](https://developer.apple.com/documentation/swiftui/applying-liquid-glass-to-custom-views)
- [Human Interface Guidelines: Materials](https://developer.apple.com/design/human-interface-guidelines/materials)
- [SwiftUI `View.glassEffect(_:in:)`](https://developer.apple.com/documentation/swiftui/view/glasseffect(_:in:)) · [`Glass`](https://developer.apple.com/documentation/swiftui/glass) · [`GlassEffectContainer`](https://developer.apple.com/documentation/swiftui/glasseffectcontainer)
- [SwiftUI `glassEffectID(_:in:)`](https://developer.apple.com/documentation/swiftui/view/glasseffectid(_:in:)) · [`glassEffectUnion(id:namespace:)`](https://developer.apple.com/documentation/swiftui/view/glasseffectunion(id:namespace:)) · [`glassEffectTransition(_:)`](https://developer.apple.com/documentation/swiftui/view/glasseffecttransition(_:))
- [SwiftUI `GlassButtonStyle`](https://developer.apple.com/documentation/swiftui/glassbuttonstyle) · [`GlassProminentButtonStyle`](https://developer.apple.com/documentation/swiftui/glassprominentbuttonstyle)
- [SwiftUI `scrollEdgeEffectStyle(_:for:)`](https://developer.apple.com/documentation/swiftui/view/scrolledgeeffectstyle(_:for:)) · [`tabBarMinimizeBehavior(_:)`](https://developer.apple.com/documentation/swiftui/view/tabbarminimizebehavior(_:))
- [SwiftUI `accessibilityReduceTransparency`](https://developer.apple.com/documentation/swiftui/environmentvalues/accessibilityreducetransparency)
- [Info.plist `UIDesignRequiresCompatibility`](https://developer.apple.com/documentation/bundleresources/information-property-list/uidesignrequirescompatibility)
- [AppKit `NSGlassEffectView`](https://developer.apple.com/documentation/appkit/nsglasseffectview) · [`NSGlassEffectContainerView`](https://developer.apple.com/documentation/appkit/nsglasseffectcontainerview)
- [WebKit for SwiftUI: `WebView`](https://developer.apple.com/documentation/webkit/webview-swift.struct) · [`WebPage`](https://developer.apple.com/documentation/webkit/webpage) · [`callJavaScript(_:arguments:in:contentWorld:)`](https://developer.apple.com/documentation/webkit/webpage/calljavascript(_:arguments:in:contentworld:))
- [WWDC25 Session 219: Meet Liquid Glass](https://developer.apple.com/videos/play/wwdc2025/219/) · [Session 323: Build a SwiftUI app with the new design](https://developer.apple.com/videos/play/wwdc2025/323/) · [Session 356: Get to know the new design system](https://developer.apple.com/videos/play/wwdc2025/356/) · [Session 231: Meet WebKit for SwiftUI](https://developer.apple.com/videos/play/wwdc2025/231/)

### 跨平台框架官方文档与开源组件源码
- Tauri v2：[Architecture](https://v2.tauri.app/concept/architecture/) · [App Size](https://v2.tauri.app/concept/size/) · [Inter-Process Communication](https://v2.tauri.app/concept/inter-process-communication/) · [`tauri-apps/window-vibrancy`](https://github.com/tauri-apps/window-vibrancy)
- Electron：[Process Model](https://www.electronjs.org/docs/latest/tutorial/process-model) · [`BrowserWindow` API](https://www.electronjs.org/docs/latest/api/browser-window) · [Performance Guide](https://www.electronjs.org/docs/latest/tutorial/performance)
- Swift 文本/Markdown/编辑器/终端生态：[`gonzalezreal/textual`](https://github.com/gonzalezreal/textual) · [`gonzalezreal/swift-markdown-ui`](https://github.com/gonzalezreal/swift-markdown-ui) · [`swiftlang/swift-markdown`](https://github.com/swiftlang/swift-markdown) · [`migueldeicaza/SwiftTerm`](https://github.com/migueldeicaza/SwiftTerm) · [`ghostty-org/ghostty`](https://github.com/ghostty-org/ghostty) · [`CodeEditApp/CodeEditSourceEditor`](https://github.com/CodeEditApp/CodeEditSourceEditor) · [`krzyzanowskim/STTextView`](https://github.com/krzyzanowskim/STTextView) · [`tree-sitter/swift-tree-sitter`](https://github.com/tree-sitter/swift-tree-sitter)
- Web 流式 Markdown / Diff / 终端与 FFI 生态：[`vercel/streamdown`](https://github.com/vercel/streamdown) · [`pierrecomputer/pierre` (`@pierre/diffs`)](https://github.com/pierrecomputer/pierre) · [`xtermjs/xterm.js`](https://github.com/xtermjs/xterm.js) · [`mozilla/uniffi-rs`](https://github.com/mozilla/uniffi-rs)
