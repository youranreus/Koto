# Grok Bot UI 设计系统与 Design Token 逆向取证报告

> **调研日期**：2026-12-12  
> **取证目标**：本机 `/Applications/Grok Bot.app` **v1.11.1**（`CFBundleIdentifier: com.anysphere.sand`，`sandBuiltAt: 2026-12-11T09:06:55.601Z`，Cursor / Anysphere 团队出品，内部代号 `sand`）。  
> **上下文承接**：承接 [ADR-0006（原生 SwiftUI 双端 Client、共享 Apple 核心层与局部 WebView Diff 岛）](../adr/0006-native-swiftui-client-and-shared-apple-core.md)、既有桌面栈取证（`origin/research/grokbot-desktop-stack:docs/research/grokbot-desktop-stack.md`）与 [对话内容区渲染技术栈调研](./chat-content-rendering-stack.md)；本文作为 **Koto 自有设计语言（`KotoDesign`）的基线参考规范**。  
> **术语范围**：涉及 Koto 架构与映射部分严格遵循仓库 [`GLOSSARY.md`](../../GLOSSARY.md)（**Mind** / **Hub** / **Machine** / **Client** / **Harness** / **Project** / **Session** / **Coding Session** / **Mind Session** / **Settled** / **Task** / **Handoff** / **Dispatch Proposal** / **Runtime Request**）。  
> **信源与取证纪律**：本文所有像素、色值、透明率、字号、行高、圆角、阴影与动效参数均直接提取自本机 `app.asar` 编译产物（CSS / StyleX 原子类 / JS 主题引擎），绝不凭肉眼估算；全文严格区分三类标注：  
> - **【实机取证（ASAR 源码/CSS）】**：直接从 REA 提取的 `Info.plist`、`dist/electron-main/main-core.cjs`、`dist/renderer/assets/index-BvTG1SXc.css` 及各渲染器 JS chunk 解析并数学验算的原始定义。  
> - **【视觉核对（截图）】**：对照用户提供的 5 张本机实机截图（主对话窗口、个人菜单 Popover、设置-通用、设置-用量、设置-保险库）交叉验证渲染结果。  
> - **【Koto 设计系统映射建议】**：面向 Koto 原生 SwiftUI（`KotoDesign`）与离线 Web 岛（`KotoDiffWeb` / 潜在 `KotoWebCanvas`）的工程化落地与演进建议。

---

## 取证溯源与证据账本（Forensic Provenance）

| 证据项 | 路径 / 标识符 | SHA-256 / REA Evidence ID | 覆盖范围与说明 |
| :--- | :--- | :--- | :--- |
| 应用清单 | `/Applications/Grok Bot.app/Contents/Info.plist` | SHA-256: `e4881f2e…9fe294`<br>REA: `ev_1ab6f3ab…f4f25d8` | `CFBundleShortVersionString: 1.11.1`，`LSMinimumSystemVersion: 12.0`，`DTSDKName: macosx15.5`，`ElectronAsarIntegrity` 哈希 `018b5976…8b934d25` |
| 主归档包 | `/Applications/Grok Bot.app/Contents/Resources/app.asar` | SHA-256: `e586af80…62c53a14`<br>清单: `ev_0e819604…eecdb89`（父 `ev_1c3bf664…e724465`）<br>提取: `ev_704441f0…ed569c5`（父 `ev_f8776d41…b57fcc8`） | 共 1,204 个常规文件（81.29 MB）；12 处完整性矛盾全部位于 `dist/deps/` 下已重签名的 unpacked `.node` 原生模块，**渲染器 HTML/CSS/JS/字体/i18n 资产零完整性矛盾** |
| 主样式表 | `dist/renderer/assets/index-BvTG1SXc.css` | 1,007,917 bytes（12,206 个 StyleX 原子类） | 包含 `@layer anysphere.tokens`（687 个 `--cursor-*` token）、`:root,.sand-1i2gm`（232 个 `--sand-*` token）、字体声明及全量 `.sand-*`/`.ui-*` 编译规则 |
| 主题与色彩引擎 | `dist/renderer/assets/index.eager-common-DZW8WKOm.js`<br>`dist/renderer/assets/index.eager-platform-CL6xatcQ.js` | 内部 `o$`（Light/Dark 原语表）、`n$`/`r$`（透明度曲线）、`I$`/`R$`/`K$`（语义解析器）、`ygn`（运行时 CSS 生成器） | 完整定义 Sand Light 与 Sand Dark 双主题、9 色相 × 8 阶原语、DataViz 色板、5 级阴影及字体栈 |
| 组件与页面 Chunk | `index.eager-platform-CL6xatcQ.js`（`@anysphere/ui` + `@sand/primitives`）<br>`index.eager-app-CUWpadg2.js`（主壳/气泡/Composer/侧栏）<br>`chunk-layout-D_0dwe3z.js`（设置双栏壳）<br>`chunk-general-pane-CrTO1oVM.js`、`chunk-view-DizSoM2A.js`（用量）、`chunk-grok-bot-vault-list-Baxj2J_l.js`（保险库）、`chunk-SegmentedControl-CdgZISl2.js`、`chunk-transcript-markdown-DCR__gF5.js`、`chunk-CodeBlock-CEHtgHtW.js` | 对应 `package.json`：`@stylexjs/stylex@0.18.3`、`@base-ui/react@1.9.0`、`motion@^12.18.1`、`@tiptap/core@^3.14.0`、`react-markdown@^10.1.0`、`pele@1.13.0` | 通过 StyleX 静态与动态原子类反解脚本逐一还原全部组件 CSS 规则 |
| 窗口宿主配置 | `dist/electron-main/main-core.cjs` | 偏移 `1238500..1245600` | `hiddenInset` 标题栏、`trafficLightPosition`、默认/最小窗口尺寸 |

---

## 执行摘要（TL;DR）：Grok Bot 视觉质感的六大基因

通过完整反解 Grok Bot v1.11.1 的 CSS 与 StyleX 引擎，其「克制、通透、有触感却绝不浮夸」的桌面质感并非来自系统模糊材质（Electron 窗口完全为实色，零 `vibrancy`），而是由 **六个高度纪律化的工程设计决策** 共同铸就：

1. **绝对纯中性的无色相灰阶（Zero-Tint Achromatic Hierarchy）**：暗色模式下表面层级严格落在纯粹的无色相中性灰——侧栏 `#0E0E0E` → 主画布/弹窗底色 `#121212` → 内容面板 `#161616` → 浮起卡片/浮层 `#1F1F1F`，主文字 `#F5F5F5`。**没有任何蓝灰/冷灰偏向**，因此无论叠加哪种 Bot 强调色都不会发生色相打架。
2. **全量 Apple 连续曲率平滑圆角（Squircle）+ 严格同心圆角数学**：在根 CSS 全局注入 `:where(*), :where(*):before, :where(*):after { -electron-corner-smoothing: 60%; }`（精确对齐 macOS/iOS 连续曲率），且所有嵌套容器遵循 **`R_inner = R_outer - Padding`**（例如弹出菜单外圆角 `16px`、内边距 `6px`、菜单项圆角 `10px`；分段控件与输入框图片缩略图亦采用 `calc()` 动态减法）。
3. **半像素语义细边（`0.5px` Hairline）+ 暗色微发光外环（12% Luminous Ring）**：分隔线、输入框、设置卡片、气泡内描边大量使用 `0.5px` 物理半像素（Retina 1px）而非粗重的 `1px`；所有悬浮表面（Popover / Modal）使用 **三层复合阴影（环境大柔光 + 方向主投影 + `1px` 环边）**，在暗色模式下环边自动切为 `#F5F5F5` 的 **12% 透明度（`#f5f5f51f`）**，形成截图 2–5 中极度锐利的高级轮廓感。
4. **微妙的顶部微高光（Specular Glaze）赋予实色气泡「实体触感」**：助手气泡与用户气泡均非死板的纯色块，而是在填充色上叠加了 `linear-gradient(to bottom, var(--sand-specular-*), transparent)` 微弱顶光，助手气泡更有 `inset 0 0.5px 0` 上下高光与 `0.5px` 极细内描边。
5. **字体大写高度光学居中（Cap-Height Optical Trimming）**：使用现代 CSS `text-box: trim-both cap alphabetic` 与 `padding-block: calc(0.5lh - 0.5cap)` 消除行高上下留白偏差，使全胶囊按钮、标签、快捷键键帽内的中英文与数字达到亚像素级视觉居中。
6. **双层架构 + 双强调色模式**：底层复用 Cursor 体系的 `@anysphere/ui`（`--cursor-*`），上层以 `@sand/primitives`（`--sand-*`）完成消费级精修；支持 **`黑色`（单色高对比）** 与 **`Bot 颜色`（9 色相按角色动态注入 `--sand-*-accent-*` 与用户气泡/发送按钮变量）** 两套强调模式无缝切换。

---

## 第一部分：基础设计令牌（Foundation Design Tokens）

> 本节全部数值为 **【实机取证（ASAR 源码/CSS）】**，源自 `index.eager-common-DZW8WKOm.js`（`o$`、`n$`、`r$`、`I$`、`R$`、`Hne`/`Une`、`J5`、`T5`/`w5`）与 `index-BvTG1SXc.css`。

### 1.1 色彩系统架构：双层原语与透明度曲线

Grok Bot 的色彩系统由 **「两套静态原语表（Light / Dark） + 两套动态透明度混合曲线（`n$` / `r$`）」** 数学合成，共有 **232 个 `--sand-*` 语义变量**，运行时通过 `ygn()` 注入 `:root` 并同步桥接至 `@anysphere/ui` 的 `--cursor-*` 变量。

#### A. 中性色原语阶梯（Neutral Primitives `o$`）

| 原语键 | 语义角色 | Light（`sand-light`） | Dark（`sand-dark`） | 视觉用途说明 |
| :--- | :--- | :--- | :--- | :--- |
| `neutral/3` | `sidebar` | `#F5F5F5` | `#0E0E0E` | 最底层窗口侧边栏底色 |
| `neutral/2` | `chrome` / `text-inverted` | `#FCFCFC` | `#121212` | 主对话区画布、设置弹窗底色、反色按钮文字 |
| `neutral/1` | `pane`（Light 下兼作 `onPrimary`） | `#FFFFFF` | `#161616` | 内容面板 / 输入框内嵌底色 |
| `neutral/0` | `elevated` | `#FFFFFF` | `#1F1F1F` | 浮起层：设置分组卡片、Popover 菜单、Select 下拉面板、顶部浮窗胶囊、Composer 输入壳 |
| `neutral/4` | `baseHover` | `#363636` | `#DBDBDB` | 主强调实心按钮（`neutralPrimary`）悬停态 |
| `neutral/5` | `base`（Dark 下兼作 `onPrimary`） | `#1C1C1C` | `#F5F5F5` | 主文字、高对比反色 CTA 按钮背景（如「试试看」「添加项目」） |
| `neutral/6` | 备用中灰 | `#525252` | `#C1C1C1` | 辅助深灰原语 |

#### B. 核心语义表面、文字、图标、描边与高光 Token（完整 Light / Dark 对照）

> 说明：带透明度的 Hex（8 位 `#RRGGBBAA`）由引擎函数 `mixHex(base, pct)` 精确计算 `Math.round(pct * 255 / 100)`；`over` 类型为实色预混合（Alpha Compositing over Backdrop）。

| Token 名称（`--sand-*`） | 合成公式 | Light 解析值 | Light 透明/混合 | Dark 解析值 | Dark 透明/混合 | 典型应用场景 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **表面层级（Surfaces）** | | | | | | |
| `--sand-bg-sidebar` | `neutral/3` | `#F5F5F5` | 100% | `#0E0E0E` | 100% | 主窗口左侧栏背景 |
| `--sand-bg-chrome` | `neutral/2` | `#FCFCFC` | 100% | `#121212` | 100% | 主聊天区底板、设置 Modal 主体底色 |
| `--sand-bg-pane` | `neutral/1` | `#FFFFFF` | 100% | `#161616` | 100% | 表单输入框底色、代码编辑器面板 |
| `--sand-bg-elevated` | `neutral/0` | `#FFFFFF` | 100% | `#1F1F1F` | 100% | 设置卡片、Popover/Select 菜单面板、顶部胶囊、浮起按钮 |
| `--sand-bg-elevated-hover` | `base over elevated` | `#F1F1F1` | 6% over `#FFF` | `#2C2C2C` | 6% over `#1F1F1F` | 浮起容器悬停实色混合态 |
| `--sand-bg-scrim` | `#000000` mix | `#00000080` | 50% | `#000000B2` | 69.7% | Modal 弹窗半透明遮罩（Scrim） |
| `--sand-bg-scrim-heavy` | `#000000` mix | `#000000E5` | 89.7% | `#000000F2` | 95% | 全屏查看器重度遮罩 |
| **交互填充（Interactive Fills）** | | | | | | |
| `--sand-bg-hover` | `base` mix | `#1C1C1C0F` | 6% | `#F5F5F50F` | 6% | 菜单项、侧栏列表行、标签页通用悬停态 |
| `--sand-bg-active` | `base` mix | `#1C1C1C14` | 8% | `#F5F5F514` | 8% | 侧栏选中项、设置左栏选中导航项（如「通用」「用量」「保险库」） |
| `--sand-bg-primary` | `base` | `#1C1C1C` | 100% | `#F5F5F5` | 100% | 高对比反色主按钮（「试试看」「添加项目」） |
| `--sand-bg-primary-hover` | `baseHover` | `#363636` | 100% | `#DBDBDB` | 100% | 高对比反色主按钮悬停态 |
| `--sand-bg-primary-disabled` | `base` mix | `#1C1C1C26` | 15% | `#F5F5F521` | 13% | 主按钮禁用态 |
| `--sand-bg-secondary` | `base` mix | `#1C1C1C0F` | 6% | `#F5F5F50A` | 4% | 次级按钮（「分享」「连接应用」）、Switch 关态轨道、按键帽底色、选中筛选胶囊 |
| `--sand-bg-secondary-hover` | `base` mix | `#1C1C1C1A` | 10% | `#F5F5F514` | 8% | 次级按钮悬停态 |
| `--sand-bg-secondary-active` | `base` mix | `#1C1C1C2E` | 18% | `#F5F5F533` | 20% | 次级按钮按下态 |
| `--sand-bg-secondary-disabled` | `base` mix | `#1C1C1C0A` | 4% | `#F5F5F505` | 2% | 次级按钮禁用态、Markdown 代码块回退底色 |
| `--sand-bg-tertiary` | `base` mix | `#1C1C1C0F` | 6% | `#F5F5F50A` | 4% | 分段控件轨道底色、Kbd 键帽 |
| `--sand-bg-quaternary` | `base` mix | `#1C1C1C0A` | 4% | `#F5F5F505` | 2% | 保险库搜索框极浅底色、头像角标底色 |
| **对话气泡填充（Bubbles）** | | | | | | |
| `--sand-fill-bubble-agent` | `base` mix | `#1C1C1C0F` | 6% | `#F5F5F50A` | 4% | 助手消息气泡底色（暗色叠 `#121212` 呈 `#1B1B1B`） |
| `--sand-fill-bubble-user` | `base` mix | `#1C1C1CFF` | 100% | `#F5F5F52E` | 18% | 单色模式（`黑色`）用户气泡底色（暗色叠 `#121212` 呈 `#3B3B3B`） |
| **文字层级（Text Hierarchy）** | | | | | | |
| `--sand-text-primary` | `base` | `#1C1C1C` | 100% | `#F5F5F5` | 100% | 标题、正文、激活导航、设置项名称 |
| `--sand-text-secondary` | `base` mix | `#1C1C1CAD` | 68% | `#F5F5F5A8` | 66% | 分组小标题（「外观」「输入」）、副标题、气泡预览、占位提示 |
| `--sand-text-tertiary` | `base` mix | `#1C1C1C8F` | 56% | `#F5F5F58A` | 54% | 时间戳（「昨天 15:47」）、次要元数据（「3% 已用」）、图标提示 |
| `--sand-text-quaternary` | `base` mix | `#1C1C1C66` | 40% | `#F5F5F561` | 38% | 禁用文字、极弱注脚、输入框次级占位符 |
| `--sand-text-on-primary` | `onPrimary` | `#FFFFFF` | 100% | `#F5F5F5` | 100% | 彩色主按钮与彩色用户气泡上的文字 |
| `--sand-text-inverted` | `chrome` | `#FCFCFC` | 100% | `#121212` | 100% | 单色反色按钮（「试试看」「添加项目」）上的高对比文字 |
| **图标层级（Icons）** | | | | | | |
| `--sand-icon-primary` | `base` mix | `#1C1C1CEB` | 92% | `#F5F5F5E6` | 90% | 主操作图标、浮起图标按钮 |
| `--sand-icon-secondary` | `base` mix | `#1C1C1CA8` | 66% | `#F5F5F5A3` | 64% | 菜单行前置图标、Ghost 图标按钮默认态 |
| `--sand-icon-tertiary` | `base` mix | `#1C1C1C85` | 52% | `#F5F5F580` | 50% | Select 下拉箭头、搜索图标、折叠箭头 |
| `--sand-icon-quaternary` | `base` mix | `#1C1C1C52` | 32% | `#F5F5F54D` | 30% | 禁用图标、极弱装饰箭头 |
| `--sand-icon-official` | 蓝色官方标 | `#1680F3` | 100% | `#4D9BFF` | 100% | 官方认证徽标 |
| **半透明边框与分隔线（Borders）** | | | | | | |
| `--sand-border-primary-translucent` | `base` mix | `#1C1C1C3D` | 24% | `#F5F5F538` | 22% | 输入框 `:focus-within` 边框、虚线空区边框 |
| `--sand-border-secondary-translucent` | `base` mix | `#1C1C1C1F` | 12% | `#F5F5F51A` | 10% | 卡片外描边、弹窗 `0.5px` 外框、菜单分隔线、按钮 `outlineHairline`、搜索框边框 |
| `--sand-border-tertiary-translucent` | `base` mix | `#1C1C1C14` | 8% | `#F5F5F50F` | 6% | 设置卡片内部行分隔线、侧栏/设置左栏 `0.5px` 竖隔线、浮起按钮描边 |
| `--sand-border-quaternary-translucent` | `base` mix | `#1C1C1C0F` | 6% | `#F5F5F50A` | 4% | 气泡极细内描边、快捷键键帽描边 |
| `--sand-border-focus-primary` | `blue/0` | `#1E86FC` | 100% | `#1884FC` | 100% | 键盘导航 `:focus-visible` 焦点环颜色 |
| **微高光（Specular Glaze）** | | | | | | |
| `--sand-specular-primary` | `#FFFFFF` mix | `#FFFFFF8F` | 56% | `#FFFFFF1F` | 12% | 强顶光 |
| `--sand-specular-secondary` | `#FFFFFF` mix | `#FFFFFF29` | 16% | `#FFFFFF08` | 3% | 助手气泡顶光渐变 + `0.5px` 上下内高光 |
| `--sand-specular-tertiary` | `#FFFFFF` mix | `#FFFFFF1F` | 12% | `#FFFFFF05` | 2% | 次级高光 |
| `--sand-specular-quaternary` | `#FFFFFF` mix | `#FFFFFF0F` | 6% | `#FFFFFF03` | 1% | 用户气泡顶光渐变 |

#### C. 完整 9 色相 × 8 阶色彩原语与语义角色映射（Light & Dark）

Grok Bot 内置 **9 个色相家族**（`red`, `orange`, `yellow`, `green`, `cyan`, `blue`, `purple`, `magenta`, `brown`），每个色相有 8 个明度阶位（`0..7`），映射到 7 个固定功能槽：`FillBright = 0`, `Fill = 1`, `FillHover = 2`, `Foreground = 3`, `ForegroundHover = 4`, `ForegroundBright = 1`, `FillPressed = 7`。  
4 个系统语义角色默认绑定为：`accent → blue`、`danger → red`、`success → green`、`warn → yellow`。

| 色相 / 语义角色 | 模式 | `0` (`FillBright` / 浅底混合基色) | `1` (`bg-*-primary` / `icon`) | `2` (`bg-*-primary-hover`) | `3` (`text-*-primary`) | `7` (`FillPressed`) | `fill-*-bubble-user` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`blue`（默认 `accent`）** | Light | `#1E86FC` | `#1680F3` | `#126FD4` | `#0B6DD3` | `#0D5EB6` | `#126FD4` (`blue/2`) |
| | Dark | `#1884FC` | `#116DD2` | `#1784FB` | `#4D9BFF` | `#0C58AA` | `#116DD2` (`blue/1`) |
| **`red`（`danger`）** | Light | `#FB2B3E` | `#E72E3B` | `#C82532` | `#CD2834` | `#AB1E29` | `#C82532` |
| | Dark | `#FC2C3E` | `#CF2B35` | `#F73643` | `#FF6463` | `#A8222A` | `#CF2B35` |
| **`green`（`success`）** | Light | `#14C16F` | `#10AB61` | `#0D9655` | `#00854A` | `#098249` | `#0D9655` |
| | Dark | `#14C370` | `#0E9F5A` | `#13BB6B` | `#00BA69` | `#0A844A` | `#0E9F5A` |
| **`yellow`（`warn`）** | Light | `#F59312` | `#DA830E` | `#C2730B` | `#AA6300` | `#AA6409` | `#C2730B` |
| | Dark | `#F69412` | `#C8770C` | `#EA8C10` | `#E28600` | `#A76308` | `#C8770C` |
| **`orange`** | Light | `#FD690F` | `#EE620D` | `#D2550A` | `#C14C00` | `#B64907` | `#D2550A` |
| | Dark | `#F9670E` | `#CD5309` | `#F4650E` | `#FE6600` | `#A84306` | `#CD5309` |
| **`cyan`** | Light | `#13B7A2` | `#10A693` | `#0D9381` | `#008273` | `#0A7F70` | `#0D9381` |
| | Dark | `#13B8A3` | `#0E9886` | `#12B39F` | `#00B7A2` | `#097D6E` | `#0E9886` |
| **`purple`** | Light | `#8F59F9` | `#8351E4` | `#7442D1` | `#7547D0` | `#6539B7` | `#7442D1` |
| | Dark | `#905AFB` | `#7845D7` | `#8E59F8` | `#A582FF` | `#6036AF` | `#7845D7` |
| **`magenta`** | Light | `#F93498` | `#E52F8B` | `#C82779` | `#C62378` | `#AB2067` | `#C82779` |
| | Dark | `#FB3499` | `#CF297E` | `#F63397` | `#FF55A4` | `#AA2066` | `#CF297E` |
| **`brown`** | Light | `#A06B39` | `#9D6937` | `#86592E` | `#996B42` | `#714A25` | `#86592E` |
| | Dark | `#A16B39` | `#8C5D31` | `#AA723D` | `#C59E7D` | `#704925` | `#8C5D31` |

> **关键设计细节**：暗色模式下彩色按钮的悬停行为与亮色模式**明度方向相反**——Light 模式下 `Fill → FillHover` **变深**（如 `#1680F3 → #126FD4`），而 Dark 模式下 `Fill → FillHover` **提亮**（如 `#116DD2 → #1784FB`），且彩色文字 `text-*-primary`（阶位 `3`）在 Dark 模式下专门提升亮度（如 `#4D9BFF`、`#FF6463`、`#A582FF`）以保障深底对比度。各角色次级浅底（`bg-{role}-secondary`）使用 `FillBright` 叠加透明率：Light `9%`（悬停 `17%`，禁用 `6.1%`），Dark `7%`（悬停 `15%`，禁用 `4.1%`）。

#### D. 强调色模式切换引擎：「黑色（`black`）」vs「Bot 颜色（`bot-color`）」

**【实机取证（ASAR 源码/CSS）】**（`index.eager-platform-CL6xatcQ.js` @ `1246433`、`index.eager-app-CUWpadg2.js` @ `453200..455200`）+ **【视觉核对（截图 1 & 截图 3）】**：

设置页「通用 → 外观 → 强调色」提供两个选项 `_Xe = ['black', 'bot-color']`：

1. **`black`（黑色 / 单色模式，`kind: "default"`）**：
   - 不注入局部色相覆盖；
   - 用户气泡 `--sand-transcript-bubble-user-fill` 回落到 `--sand-fill-bubble-user`（Light `#1C1C1C` 纯黑，Dark `#F5F5F52E` 18% 中性灰）；
   - Composer 发送/语音按钮 `--sand-prompt-cta-fill` 回落到 `--sand-bg-primary`（Light `#1C1C1C` / Dark `#F5F5F5` 高对比反色）；
   - 全局系统强调（Switch、焦点环、升级计划按钮）保持默认 `blue`。
2. **`bot-color`（Bot 颜色，`kind: "botTint"`）**：
   - 读取当前会话 Bot 的色相 `hue`（9 色相之一；若为 `gray` 则退回 `default`）；
   - 通过 `G$('accent', hue)` 在会话容器上动态覆写全部 13 个 `--sand-*-accent-*` 变量指向 `var(--sand-*-{hue}-*)`；
   - 同步覆写用户气泡与 Composer CTA：
     ```css
     --sand-transcript-bubble-user-fill: var(--sand-fill-{hue}-bubble-user); /* 蓝色小R在Dark下为 #116DD2 */
     --sand-transcript-bubble-user-text: var(--sand-text-on-primary);        /* #F5F5F5 */
     --sand-prompt-cta-fill: var(--sand-bg-accent-primary);                  /* #116DD2 */
     --sand-prompt-cta-fill-hover: var(--sand-bg-accent-primary-hover);      /* #1784FB */
     --sand-prompt-cta-fill-disabled: var(--sand-bg-accent-primary-disabled);
     --sand-prompt-cta-text: var(--sand-text-on-primary);
     ```
   - 这与截图 1 中蓝色 Bot「小R」呈现出蓝色用户气泡（`#116DD2`）和右下角蓝色语音按钮完全吻合。

#### E. 数据可视化色板（DataViz / 用量图表 `Hne` & `Une`）

| Token | Light（`Hne`） | Dark（`Une`） | 截图 4 用量图核对 |
| :--- | :--- | :--- | :--- |
| `--sand-dataviz-0`（系列 1） | `#1084FE` | `#1084FE` | 「你」（蓝色柱条 & 折线） |
| `--sand-dataviz-1`（系列 2） | `#C24E00` | `#FF6700` | 「例行任务」（橙色柱条 & 折线） |
| `--sand-dataviz-2..7` | `#9159FE`, `#009957`, `#FF309B`, `#C27400`, `#008F7E`, `#97683D` | `#9159FE`, `#00C972`, `#FF309B`, `#FF9800`, `#00BCA6`, `#97683D` | 多 Bot / 多分类堆叠色 |
| `--sand-dataviz-other` | `#777777` | `#777777` | 其他归并项 |
| `--sand-dataviz-negative` | `#C21D2E` | `#FF263C` | 负值/超额警示 |
| `--sand-dataviz-area` | `#1084FE24`（14%） | `#1084FE24`（14%） | 面积图填充 |
| `--sand-dataviz-single-series-rest` | `#B5D9FF` | `#084382` | 单系列未高亮段 |

---

### 1.2 排版系统（Typography System）

#### A. 字体栈与渲染特征

- **UI 无衬线栈**：`'XVF', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif`（随包嵌入可变字体 `X-VF-C7NyO54W.woff2`，`font-weight: 200 800; font-display: fallback`；中文自动回落至 macOS 系统 `PingFang SC`）。*注：`XVF` / `XVF Mono` 为 xAI 专有字体，不可直接复用。*
- **等宽代码栈**：`'XVF Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace`（嵌入 `XMono-VF-K4lk0ar0.woff2`，`font-weight: 200 800`）。
- **数学公式字体**：内置 19 个 `KaTeX_*.woff2` 字体文件。
- **全局排版微调**：
  - `-webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale;`
  - `font-feature-settings: "case" 1, "calt" 1;`（开启大写敏感标点对齐与上下文连字）
  - `--sand-page-title-variation-settings: "opsz" 12;`
  - 数值对齐：`font-variant-numeric: tabular-nums`（用于时间戳、用量百分比、键帽、计数器）
  - 光学垂直居中（`[cap]`）：`min-height: 1lh; padding-block: calc(0.5lh - 0.5cap); text-box: trim-both cap alphabetic;`

#### B. 完整字号阶梯（Sand 8 阶 Type Scale）

| Token 阶位 | Font Size | Line Height | 默认 Letter Spacing | XVF 启用时覆写（`Kne`） | 典型使用场景 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `--sand-font-size-xxs` | `11px` | `16px` | `+0.005em` | `+0.01em` | 微型状态标签、顶部小 Tab、卡片等宽辅助字 |
| `--sand-font-size-xs` | `12px` | `16px` | `0em` | `+0.01em` | Tooltip、时间戳（「昨天 15:47」）、表单次要说明、小按钮 |
| `--sand-font-size-sm` | `13px` | `18px` | `0em` | `+0.015em` | 按钮/输入框默认继承字号（`:where(button,input,select,textarea)`）、代码块正文、小卡片文案 |
| `--sand-font-size-base` | `14px` | `20px` | `0em` | `+0.01em` | 弹出菜单行、设置左侧导航（V2）、设置行标题、列表项 |
| `--sand-font-size-lg` | `15px` | `22px` | `0em` | `+0.01em` | **聊天消息正文**、Composer 输入文字、XL 按钮、卡片主标题 |
| `--sand-font-size-xl` | `17px` | `24px` | `-0.008em` | `+0.01em` | Markdown `h2` 标题、弹窗标题 |
| `--sand-font-size-xxl` | `22px` | `28px` | `-0.012em` | `+0.01em` | 设置页主标题（「通用」「保险库」）、Markdown `h1` 标题 |
| `--sand-font-size-xxxl` | `26px` | `32px` | `-0.015em` | `+0.01em` | 大数字展示（如用量页 `3%`） |

- **字重体系**：仅用 3 档——`regular: 400`、`medium: 500`（页面标题、设置项标题、按钮标签、时间戳）、`semibold: 600`（Markdown 标题 `h1`–`h6`、强调标签），极少使用 `700`（仅底层 `@anysphere/ui` 保留 `--cursor-font-weight-bold: 700`）。

#### C. Markdown 与助手回复 Prose 排版规范（`chunk-transcript-markdown-DCR__gF5.js` & `chunk-CodeBlock-CEHtgHtW.js`）

| 元素 | 字号 / 行高 / 字重 | 间距 / 内边距 / 装饰细节 |
| :--- | :--- | :--- |
| 正文容器（`prose`） | `15px` / `22px`（`--sand-transcript-prose-line-height`）/ `400` | `display: flex; flex-direction: column; gap: 10px;`（段落与块之间统一 `10px` 竖向间距，元素自身 `margin-block: 0`） |
| `h1` | `22px` / `28px` / `600`，`-0.012em` | `color: inherit` |
| `h2` | `17px` / `24px` / `600`，`-0.008em` | `margin-top: 8px`（`:first-child` 为 `0`） |
| `h3`–`h6` | `inherit`（`15px`） / `22px` / `600` | `margin-top: 8px`（`:first-child` 为 `0`） |
| 无序/有序列表 | `15px` / `22px` | `padding-inline-start: 20px; list-style-position: outside;`；嵌套列表 `margin-top: 4px; padding-inline-start: 16px;`；符号递进 `disc → circle → square` / `decimal → lower-alpha → lower-roman` |
| 行内代码（`inline-code`） | 等宽字体 | `bg: var(--cursor-bg-secondary)`，悬停 `var(--cursor-bg-link-hover)`，`padding: 2px 2px`（紧凑模式 `1px 2px`），`border-radius: 4px`（紧凑 `2px`） |
| 链接（`link` / `mutedLink`） | 继承正文 | 主链接：`var(--sand-text-accent-primary)`，默认无下划线、悬停显示；弱链接：`color: inherit`，`1px` 下划线、`text-underline-offset: 3px`、`45%` 透明线色、悬停变 `100%` |
| 代码块卡片（`CodeBlock`） | `13px` / `20px` / `XVF Mono` | 容器 `border-radius: 12px`，`1px solid var(--cursor-stroke-secondary)`，`bg: var(--cursor-bg-editor)`；顶栏 `padding: 6px 8px`，`gap: 6px`，底边 `1px solid var(--cursor-stroke-tertiary)`；代码体 `padding: 6px 10px`；悬浮复制栏默认 `opacity: 0`，容器 `:hover` / `:focus-within` 渐显为 `1` |
| 简易 `<pre>` 回退 | `14px` / `20px`（`codeFallback` `13px/18px`） | `padding: 8px 12px`、`border-radius: 8px`、`bg: var(--sand-bg-secondary-disabled)`、`color: var(--sand-text-secondary)` |
| 行内图片 | — | `max-width: 100%; height: auto; border-radius: 4px;` |

---

### 1.3 窗口框架、空间尺度与布局尺寸（Window Chrome, Spacing & Layout）

#### A. macOS 窗口框架（`dist/electron-main/main-core.cjs`）

- **标题栏样式**：`frame: true, titleBarStyle: "hiddenInset"`（Windows 为 `frame: false, titleBarStyle: "hidden"` + `titleBarOverlay`）。
- **交通灯坐标**：`trafficLightPosition: { x: 16, y: 15 }`。
- **顶部 Chrome 高度**：标准 `52px`（`ppt = 52`，overlay `51px`），精简态 `44px`；导航栏留白 `--sand-nav-bar-inset: 12px; --sand-nav-bar-block-inset: 12px`。
- **窗口尺寸**：默认 `1040 × 760`（大屏模式 `1440 × 960`），最小约束 `512 × 520`。

#### B. 间距基数与布局栅格

- **原子间距体系**：以 `4px` 为基准的精细化阶梯（`--cursor-spacing-0-25` = `1px`、`0-5` = `2px`、`0-75` = `3px`、`1` = `4px`、`1-5` = `6px`、`2` = `8px`、`2-5` = `10px`、`3` = `12px`、`3-5` = `14px`、`4` = `16px`、`5` = `20px`、`6` = `24px`、`8` = `32px` … `20` = `80px`，含对应负间距）。
- **关键页面布局尺寸**：
  - 左侧栏默认宽：`--sand-sidebar-width: 280px`；容器查询 `width <= 130px` 时平滑折叠为 `54px` 图标轨。
  - 右侧详情面板默认宽：`--sand-info-pane-width: 320px`。
  - 聊天区最小宽度：`--sand-chat-min-width: 424px`。
  - 聊天主内容列与 Composer 栏最大宽度：**`768px`**（通过 `padding-inline: max(16px, 50% - 384px)` 居中）。
  - 单条消息气泡最大宽度：**`min(80%, 560px, 100% - 82px)`**（容器 `>= 700px` 时恒定封顶 `560px`）。

---

### 1.4 圆角体系与同心圆角规则（Border Radius & Squircle）

- **全局平滑曲率**：`:where(*), :where(*):before, :where(*):after { -electron-corner-smoothing: 60%; }`（等价 Apple `RoundedRectangle(cornerRadius: r, style: .continuous)`）。
- **基础圆角阶梯（`--cursor-radius-*`）**：`none: 0px`、`xs: 2px`、`sm: 4px`、`base: 6px`、`lg: 8px`、`xl: 12px`、`2xl: 14px`、`3xl: 16px`、`4xl: 20px`、`full: 9999px`。
- **Sand 组件圆角语义映射与同心减法公式**：

| 场景 / 组件 | 外圆角 | 内边距 | 内层子元素圆角 | 同心规则验证 |
| :--- | :--- | :--- | :--- | :--- |
| 弹出菜单 / Select 下拉（`--sand-menu-radius`） | **`16px`** | `6px` | **`10px`**（`--sand-menu-row-radius`） | `16 - 6 = 10`（精确同心） |
| 搜索下拉菜单（`--sand-search-menu-radius`） | **`14px`** | `6px` | **`8px`**（`--sand-search-menu-row-radius`） | `14 - 6 = 8`（精确同心） |
| 命令面板（`--sand-command-palette-radius`） | **`18px`** | `8px` | **`10px`** | `18 - 8 = 10`（精确同心） |
| 侧栏 Popover 变体（`sidePanel`） | **`12px`** | `4px` | **`8px`** | `12 - 4 = 8`（精确同心） |
| 分段控件（`SegmentedControl`） | `R_track`（或 `9999px`） | `2px`（`outline` 为 `3px`） | `calc(R_track - 2px)`（或 `- 3px`） | 精确同心 |
| Composer 输入壳 & 内嵌图片缩略图 | **`22px`** | `12px` | `max(4px, min(32px, 22px - 12px)) = 10px` | 精确同心 |
| 聊天消息气泡（单条 / 连续分组内侧角） | **`18px`**（单行高 `36px / 2`） | — | 连续消息贴合侧收窄为 **`6px`** | 单行成全胶囊，多行成温润大圆角 |
| 设置居中 Modal 弹窗 | **`20px`** | — | 左导航项 `8px` | — |
| 设置分组卡片（V2，截图 3/4） | **`24px`** | — | 内部控件 `8px` / `9999px` | — |
| 侧栏固定 Bot 磁贴 / 对话行 | **`12px`**（`--sand-agent-item-radius`） | — | 角标 `6px` / `4px` | — |
| 语音通话悬浮岛（Dynamic Island 形态） | **`34px`**（失败态 `26px` / 伴随态 `22px`） | `12px` | 内控件 `9999px` | — |
| 所有按钮 / 筛选标签 / 搜索框 / Switch | **`9999px`**（全胶囊） | — | — | — |

---

### 1.5 边框、阴影与层级架构（Borders, Hairlines & Elevation）

Grok Bot 的所有悬浮层级由 `J5`（`index.eager-common-DZW8WKOm.js` @ `749667`）统一生成，共 **5 个层级**，其中 `inline`/`popover`/`modal` 均采用 **「环境柔光 + 方向主阴影 + `1px` 环边（`--sand-shadow-ring`）」** 三层结构：

| 层级 Token | CSS `box-shadow` 完整表达式 | Light 阴影色透明度 | Dark 阴影色透明度 | 典型应用场景 |
| :--- | :--- | :--- | :--- | :--- |
| `--cursor-box-shadow-sm`（`control`） | `0 1px 3px 0 var(--sand-shadow-control)` | `#1C1C1C` @ `12%` | `#000000` @ `32%` | 小型浮起按钮与控件 |
| `--sand-shadow-inline` | `0 4px 12px -1px var(--sand-shadow-inline-ambient),`<br>`0 2px 4px -2px var(--sand-shadow-inline-key),`<br>`0 0 0 1px var(--sand-shadow-ring)` | ambient `8%`, key `6%`, ring `#1C1C1C` @ `0.4%` | ambient `36%`, key `24%`, **ring `#F5F5F5` @ `12%`** | 顶部悬浮 Bot 胶囊（「小R」）、Tooltip |
| `--sand-shadow-popover` | `0 10px 20px -3px var(--sand-shadow-popover-ambient),`<br>`0 4px 6px -4px var(--sand-shadow-popover-key),`<br>`0 0 0 1px var(--sand-shadow-ring)` | ambient `10%`, key `10%`, ring `0.4%` | ambient `48%`, key `32%`, **ring `#F5F5F5` @ `12%`** | 个人菜单 Popover（截图 2）、Select 下拉列表（截图 3）、图表 Tooltip |
| `--sand-shadow-modal` | `0 20px 32px -5px var(--sand-shadow-modal-ambient),`<br>`0 8px 12px -6px var(--sand-shadow-modal-key),`<br>`0 0 0 1px var(--sand-shadow-ring)`<br>*(设置 Modal 改用 `0 0 0 0.5px var(--sand-border-secondary-translucent)` 替代 `1px` ring)* | ambient `10%`, key `10%`, border `12%` | ambient `56%`, key `36%`, border `#F5F5F5` @ `10%` | 设置 Modal（截图 3/4/5）、标准 Dialog |
| `--sand-shadow-window` | `0 22px 70px 4px var(--sand-shadow-window-ambient),`<br>`0 0 0 0.5px var(--sand-shadow-window-edge)` | ambient `56%`, edge `10%` | ambient `72%`, edge `14%` | 独立浮窗（Spotlight 等） |

- **背景模糊令牌**：`--sand-blur-background: 24px`（仅用于极少数局部浮层/遮罩，不作用于主窗口底板）。
- **焦点环规范（Focus Ring）**：
  - 外部控件：`outline: 2px solid var(--sand-border-focus-primary); outline-offset: 1px;`（`#1E86FC` / `#1884FC`）。
  - 列表项/内嵌控件：`outline: 2px solid var(--sand-border-focus-primary); outline-offset: -2px;`（或 `-1px`）。
  - 链接：`outline: 1px solid var(--sand-border-focus-primary); outline-offset: 1px;`。

---

### 1.6 动效、缓动曲线与弹簧物理（Motion, Easing & Springs）

| 类型 | Token / 标识 | 精确参数 | 应用场景 |
| :--- | :--- | :--- | :--- |
| **CSS 时长（`Up`）** | `instant` / `fast` / `normal` / `slow` / `slower` / `drawer` | `50ms` / `100ms` / `150ms` / `200ms` / `300ms` / `500ms` | 悬停色变 `120ms ease-out`；Switch 拇指 `50ms`（按住 `100ms`）；侧栏折叠 `200ms` |
| **CSS 缓动（`Wp`）** | `sharp` | `cubic-bezier(0.165, 0.84, 0.44, 1)`（Ease Out Quart） | Switch 拇指、Radio 指示器、遮罩进出 |
| | `heavy` | `cubic-bezier(0.645, 0.045, 0.355, 1)`（Ease In Out Cubic） | 重型转场 |
| | `drawer` | `cubic-bezier(0.32, 0.72, 0, 1)`（Apple Sheet 曲线） | 抽屉与面板滑出 |
| | Sand 进场曲线 | `cubic-bezier(0.22, 1, 0.36, 1)` / `cubic-bezier(0.23, 1, 0.32, 1)` | Modal 进场（`200ms`）、页面 Push/Pop（`200ms`）、新消息进场（`240ms`） |
| | Sand 退场曲线 | `cubic-bezier(0.4, 0, 1, 1)` | Modal 退场（`160ms`，`scale(0.97) + opacity: 0`） |
| | 折叠区展开 | `cubic-bezier(0.2, 0, 0, 1)`（`240ms`，配合 `interpolate-size: allow-keywords`） | 卡片高度与圆角折叠展开 |
| **按压反馈** | `--ui-press-scale` | `0.98`（减弱动态效果时为 `1`） | `@anysphere/ui` 按压微缩反馈 |
| **弹簧预设（`motion`）** | `MFt`（顺滑无回弹） | `mass: 1, stiffness: 175, damping: 26` | 通用布局/控件弹簧 |
| | `NFt`（柔和临界阻尼） | `mass: 1, stiffness: 100, damping: 20` | 缓慢柔和过渡 |
| | `PFt`（轻快微弹性） | `mass: 1, stiffness: 175, damping: 18.5` | 强调型交互反馈 |
| | SwiftUI 风格换算 | `fV({ duration, bounce })`: `stiffness = (2π/duration)²`, `damping = 2(1-bounce)(2π/duration)` | 跨平台弹簧参数统一公式 |
| **无障碍降级** | `@media (prefers-reduced-motion: reduce)` | `transition-duration: 0s`（或 `0.01ms`），取消 `scale(0.97)` 仅保留淡入淡出 | 全局严格遵守减弱动态效果 |

---

### 1.7 图标体系（Iconography）

- **图标库**：`@anysphere/cursor-icons`（自研线性图标库）+ `@anysphere/file-kind-icons`（Seti/自定义文件图标）。
- **几何规范**：标准 `viewBox="0 0 24 24"`，`fill="none"`，`stroke="currentColor"`，`strokeWidth="2"`，`strokeLinecap="round"`，`strokeLinejoin="round"`。
- **6 档标准尺寸**：`xs: 14px`、`sm: 16px`、`md: 18px`（弹出菜单默认）、`lg: 20px`（搜索框/导航图标）、`xl: 22px`、`xxl: 24px`。
- **视觉微调**：行内图标下沉微调 `--sand-row-glyph-x-height-nudge: 0.5px`；部分 12px 极小标识通过 `-webkit-text-stroke: 0.35px currentColor` 增强视觉重量。

---

## 第二部分：核心组件级 UI 规格（Component Specifications）

> 本节逐一覆盖用户 5 张截图中红框标注的全部重点组件及相邻关键组件，所有数值均为 **【实机取证（ASAR 源码/CSS）】** 并与 **【视觉核对（截图 1–5）】** 一一印证。

### 2.1 消息气泡与对话流（Message Bubbles & Transcript，对照截图 1）

| 属性 | 助手气泡（Assistant Bubble） | 用户气泡（User Bubble） |
| :--- | :--- | :--- |
| **背景色** | `var(--sand-transcript-bubble-agent-fill)`<br>Light `#1C1C1C0F` (6%) / Dark `#F5F5F50A` (4%，叠 `#121212` 呈 `#1B1B1B`) | `var(--sand-transcript-bubble-user-fill)`<br>· `黑色` 模式：Light `#1C1C1C` / Dark `#F5F5F52E` (18% 呈 `#3B3B3B`)<br>· `Bot 颜色`（蓝）：Light `#126FD4` / Dark `#116DD2` |
| **顶部微高光** | `linear-gradient(to bottom, var(--sand-specular-secondary), transparent)`（Light 16% / Dark 3%） | `linear-gradient(to bottom, var(--sand-specular-quaternary), transparent)`（Light 6% / Dark 1%） |
| **描边 / 内阴影** | `inset 0 0.5px 0 var(--sand-specular-secondary),`<br>`inset 0 -0.5px 0 var(--sand-specular-secondary),`<br>`inset 0 0 0 0.5px var(--sand-border-quaternary-translucent)` | 继承无额外硬边（深色底上依靠微弱顶光塑形） |
| **文字颜色** | `var(--sand-text-primary)`（Light `#1C1C1C` / Dark `#F5F5F5`） | `var(--sand-transcript-bubble-user-text)`（Light `#FFFFFF` / Dark `#F5F5F5`） |
| **内边距** | `padding: 7px 12px`（`--sand-transcript-prose-block-padding: 7px`） | `padding: 7px 12px` |
| **排版** | `15px / 22px`，字重 `400`，段间距 `gap: 10px` | `15px / 22px`，字重 `400` |
| **最大宽度** | `min(80%, 560px, 100% - 82px)`（宽屏封顶 `560px`） | `min(80%, 560px, 100% - 82px)`，右对齐 `align-self: flex-end; margin-inline-start: auto` |
| **单条圆角** | **`18px`**（单行高 `22 + 7×2 = 36px`，故单行恰好为完美胶囊） | **`18px`** |
| **连续分组圆角** | · 上接同发送者（`assistantContinuedPrev`）：**左上角 `6px`**<br>· 下接同发送者（`assistantContinuedNext`）：**左下角 `6px`** | · 上接同发送者（`userContinuedPrev`）：**右上角 `6px`**<br>· 下接同发送者（`userContinuedNext`）：**右下角 `6px`** |
| **组内 / 组间间距** | 同组相邻气泡：行上下 `padding-block: 2px` → 视觉净距 **`4px`**<br>新发送者分组（`groupStart`）：`margin-top: 12px` → 总净距 **`16px`** | 同左（若含回复引用 `rowHasReply` 为 `padding-top: 12px`，卡片间 `rowCardGap: 10px`） |
| **特例形态** | 单字符圆气泡：`min-width: 36px; text-align: center`<br>纯 Emoji 消息：去背景/去阴影/去内边距，`font-size: 32px; line-height: 38px` | 同左 |

- **行内来源 / 实体芯片（截图 1 中的 `⊕ Impeccable`、`⊕ Taste Skill`）**：
  - 引用小标（`citation`）：`min-width: 16px; height: 16px; border-radius: 5px; vertical-align: round(0.5cap - 8px, 1px); bg: var(--sand-bg-secondary)`（悬停 `secondary-hover`），`color: var(--sand-text-secondary)`（在用户彩色气泡内自动切换为 `color-mix(in srgb, currentColor 18%, transparent)`）。
  - 实体胶囊（`entity`）：`height: 18px; padding-inline-end: 6px; border-radius: 9999px; vertical-align: round(0.5cap - 9px, 1px); box-shadow: inset 0 0 0 1px var(--sand-border-secondary-translucent)`（悬停 `primary-translucent`）。
- **时间戳**：右滑窥视时间戳（`rowTimestamp`）为 `12px / 1`，`font-weight: 500`，`color: var(--sand-text-tertiary)`，`tabular-nums`，`padding-inline-start: 10px`；分段日期时间分隔（截图 1 `昨天 15:47`）居中采用同款 `12px` `tertiary` 字体层级。
- **新消息入场动效**：`0.24s cubic-bezier(0.23, 1, 0.32, 1)`。

---

### 2.2 Composer 对话输入栏（Chat Input Bar，对照截图 1）

- **底部停靠区（`inputDock`）**：`padding-inline: max(16px, 50% - 384px)`（内容最大宽 `768px`），`padding-bottom: 16px`，`z-index: 3`，背后通过 CSS Anchor Positioning（`anchor-name: --sand-composer-frame`）向下铺设实色 `--sand-bg-chrome` 遮挡滚动文字溢出。
- **输入胶囊外框（`--prompt-input-*`）**：
  - 圆角：`22px`（单行呈大圆角胶囊，多行自动平滑撑高，编辑器最大高度 `max-height: 200px`）。
  - 背景：`var(--cursor-bg-input-surface)`（与 `elevated` 同阶，Dark `#1F1F1F` / Light `#FFFFFF`）。
  - 边框：`1px solid var(--cursor-stroke-tertiary)`（悬停与 `:focus-within` 加深为 `var(--cursor-stroke-secondary)`）；默认无阴影（`none`）。
  - 内部区块间距：`6px`（`--prompt-input-section-gap`）。
- **输入文字与占位符（Tiptap `ProseMirror`）**：`15px / 22px`，主文字 `var(--sand-text-primary)`，占位符（「给 小R 发消息」）`var(--sand-text-quaternary)`（Dark `#F5F5F561` 38%）。
- **左右操作按钮**：
  - 左侧 `+` 附件按钮：圆形 `IconButton`（`secondary` 变体，`bg: var(--sand-bg-secondary)`，悬停 `secondary-hover`，图标 `var(--sand-icon-secondary)`）。
  - 右侧听写麦克风按钮（`dictate`）：`bg: var(--sand-bg-secondary)`（悬停 `secondary-hover`），图标 `var(--sand-text-tertiary)` → 悬停 `var(--sand-text-primary)`，过渡 `0.12s ease`。
  - 右侧语音/发送主 CTA 按钮（`send`）：圆形胶囊，背景 `var(--sand-prompt-cta-fill)`（`Bot 颜色` 蓝模式下为 `#116DD2`，悬停 `#1784FB`；`黑色` 模式下为 `#F5F5F5` 反色），图标 `var(--sand-prompt-cta-text)`；禁用态背景 `*-disabled`、图标 30% 透明。

---

### 2.3 按钮与图标按钮全矩阵（Buttons & IconButtons，对照截图 1–5）

Grok Bot 的所有按钮均采用 **全胶囊圆角（`border-radius: 9999px`）**，过渡为 `background-color, color 0.12s ease-out`，图标与文字间距恒定为 **`gap: 4px`**，并自带 **光学图标缩进补偿**（含前置图标时自动收窄 `padding-inline-start`，含后置图标时自动收窄 `padding-inline-end`）。

#### A. 文本按钮尺寸规格（`@sand/primitives` Button）

| 尺寸 | 高度 / 垂直内边距 | 水平内边距（纯文字） | 含前/后置图标补偿内边距 | 典型场景（截图核对） |
| :--- | :--- | :--- | :--- | :--- |
| `sm` | `padding-block: 4px` | `8px` | `6px` | 紧凑内联操作 |
| `compact` | `height: 28px; padding-block: 0` | `10px` | `8px` | 卡片内紧凑操作、设置返回按钮 |
| `md`（默认） | `padding-block: 6px`（配 `13px/18px` 或 `14px/20px` 约 `30–32px`） | `12px`（`outline` 变体 `10px`） | `8px` | 顶栏「分享」、底部「试试看」、设置页「在 Web 上管理 ↗」、保险库「添加项目 ⌄」 |
| `lg` | `padding-block: 8px`（约 `36px`） | `16px` | `12px` | 个人菜单通栏按钮「管理计划」 |

*(注：旧版/表单内另有一套精确固定高度阶梯 `xs: 22px / sm: 26px / md: 30px / lg: 34px / xl: 38px`，其圆角均为 `height / 2` 即 `11 / 13 / 15 / 17 / 19px`。)*

#### B. 按钮语义变体规格

| 变体 | 默认背景 | 悬停背景 | 文字/图标色 | 描边 / 特殊细节 | 截图实例 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `accentPrimary` | `var(--sand-bg-accent-primary)`（Dark `#116DD2` / Light `#1680F3`） | `var(--sand-bg-accent-primary-hover)`（Dark `#1784FB` / Light `#126FD4`） | `var(--sand-text-on-primary)` | 无 | 截图 2「管理计划」（通栏 `width: 100%`） |
| `neutralPrimary`（高对比反色 CTA） | `var(--sand-bg-primary)`（Dark `#F5F5F5` / Light `#1C1C1C`） | `var(--sand-bg-primary-hover)`（Dark `#DBDBDB` / Light `#363636`） | `var(--sand-text-inverted)`（Dark `#121212` / Light `#FCFCFC`） | 禁用背景 `primary-disabled`、文字 30% | 截图 1「试试看」、截图 5「添加项目 ⌄」 |
| `neutralSecondary` | `var(--sand-bg-secondary)`（Dark 4% / Light 6%） | `var(--sand-bg-secondary-hover)`（Dark 8% / Light 10%） | `var(--sand-text-primary)` | 可叠加 `outlineHairline` | 截图 1「分享」、底部「连接应用」 |
| `outlineHairline`（修饰类） | 透明或叠于 `secondary`/`elevated` | `76%` 混合 `secondary` | `var(--sand-text-primary)` | `box-shadow: inset 0 0 0 0.5px var(--sand-border-secondary-translucent)` | 截图 4「在 Web 上管理 ↗」、截图 1「连接应用」 |
| `ghost` / `neutralTertiary` | `transparent` | `var(--sand-bg-secondary)`（或 `86%` 混合） | `var(--sand-text-secondary)` → 悬停 `primary` | 无 | 卡片次要关闭/返回 |
| `dangerPrimary` / `Secondary` / `Tertiary` | `bg-danger-primary` / `secondary` / `transparent` | `*-hover` | `on-primary` / `text-danger-primary` | 破坏性操作 | 退出/删除确认 |

#### C. 图标按钮（IconButton）与关闭按钮（`×`）

- **6 档尺寸**：`xs: 20px`、`sm: 24px`、`md: 28px`、`lg: 32px`、`xl: 36px`、`2xl: 44px`。
- **形状**：`shapeCircle`（`9999px`，侧栏顶部 `Q` / `+`、关闭按钮 `×`）与 `shapeSquare`（`6px`，工具栏紧凑按钮）。
- **关键变体**：
  - `ghost`：默认透明 + `var(--sand-icon-secondary)`，悬停 `bg: var(--sand-bg-secondary)` + `color: var(--sand-icon-primary)`。
  - `elevated`（截图 1 侧栏顶部 `Q` 与 `+`）：`border: 0.5px solid var(--sand-border-tertiary-translucent)`，`bg: var(--sand-bg-elevated)`，`color: var(--sand-icon-primary)`，悬停叠加 `linear-gradient(var(--sand-bg-hover), var(--sand-bg-hover))`。
- **弹窗关闭按钮（`×`）**：固定 `32 × 32px`（`corner`），`position: absolute; top: 10px; inset-inline-end: 10px; z-index: 3`（带大标题表单为 `16px / 16px`），圆形 `ghost` 交互。

---

### 2.4 侧边栏、顶部悬浮胶囊与推广卡片（Sidebar & Chrome，对照截图 1）

- **左侧栏容器**：背景 `var(--sand-bg-sidebar)`（Dark `#0E0E0E` / Light `#F5F5F5`），默认宽度 `280px`；右缘 `0.5px` 细分隔；窗口缩窄至 `@container sand-sidebar (width <= 130px)` 时自动收敛为 `54px` 头像轨，文字区域以 `0.2s cubic-bezier(0.22, 1, 0.36, 1)` 渐隐。
- **顶部固定 Bot 磁贴区（`tiles`，截图 1 中「小R」）**：
  - 网格：`display: grid; grid-template-columns: repeat(auto-fit, minmax(80px, 1fr)); column-gap: 4px; row-gap: 12px; padding-block: 6px;`。
  - 单个磁贴（`pinned`）：`flex-direction: column; align-items: center; gap: 6px; padding: 6px 8px 4px; border-radius: 12px;`；默认透明，悬停 `var(--sand-bg-hover)`，选中态 `var(--sand-bg-active)`（Dark `#F5F5F514` 8%）。
  - Bot 头像角标（右下小橙星标 `cornerMain` / `avatarBadgeTile`）：`var(--sand-bg-yellow-bright)`（`#F69412`），`box-shadow: 0 0 0 2px var(--sand-bg-sidebar)`（用侧栏底色抠出干净隔离环）；名称居中单行截断 `color: var(--sand-text-primary)`。
- **会话列表行（`expanded`，截图 1 中「Pur」）**：
  - 标准高度 `54px`（紧凑版 `expandedRosterV2` 为 `36px`），`padding: 8px`，`gap: 10px`（`--sand-agent-item-avatar-gap`），`border-radius: 12px`。
  - 标题行与预览行竖向间距 `gap: 1px`（`--sand-agent-item-title-gap`）；名称 `var(--sand-text-primary)`，摘要预览 `var(--sand-text-secondary)`、`min-height: 18px` 单行省略；时间戳 `var(--sand-text-tertiary)` 右对齐。
  - 区域分隔线：`0.5px solid var(--sand-border-secondary-translucent)`，`margin: 8px 9px`。
- **对话区顶部悬浮身份胶囊（截图 1 顶部中央「小R」胶囊）**：
  - `border-radius: 9999px; padding: 8px 14px 8px 8px; gap: 8px; background-color: var(--sand-bg-elevated);`
  - 描边与阴影：`box-shadow: inset 0 0 0 0.5px var(--sand-border-secondary-translucent), var(--sand-shadow-inline);`
  - 左侧头像槽 `24 × 24px`，文字单行省略 `var(--sand-text-primary)`；滚过的聊天内容从其下方柔和淡出。
- **左下角功能推广卡片（截图 1「随处选择任何内容」）**：
  - 外边距 `margin: 0 12px 8px`，圆角 `12px`（或卡片容器 `16px`），内边距 `16px`，暗色 `bg: var(--sand-bg-chrome)` / `elevated` + `box-shadow: 0 0 0 1px var(--sand-border-quaternary-translucent)`；
  - 内部动画演示舞台（`stage`）：`height: 128px; border-radius: 8px; background-color: var(--sand-bg-secondary); font-size: 12px;`；蓝框选区 `1.5px solid`，小标签胶囊 `height: 22px; padding-inline: 9px; border-radius: 11px; font-weight: 500;`；
  - 右上 `×` 关闭按钮 + 右下高对比白色胶囊按钮「试试看」（`neutralPrimary`）。
- **底栏用户头像 +「连接应用」胶囊**：左侧用户圆形头像 + 右侧通栏全胶囊 `neutralSecondary` + `outlineHairline` 按钮，内嵌 3 枚第三方应用小图标。

---

### 2.5 悬浮菜单与下拉选择框（Popovers, Profile Menu & Select Dropdowns，对照截图 2 & 3）

#### A. 弹出菜单通用表面（`[surface]`，截图 2 个人菜单 & 截图 3 下拉选项面板）

| 参数 | 精确值 | 说明 |
| :--- | :--- | :--- |
| 外层容器圆角 | `16px`（`--sand-menu-radius`） | 60% squircle 平滑曲率 |
| 外层背景色 | `var(--sand-bg-elevated)`（Dark `#1F1F1F` / Light `#FFFFFF`） | 纯实色浮层 |
| 外层描边与投影 | `--ui-surface-hairline-width: 0.5px` + `var(--sand-shadow-popover)` | 含暗色 12% 发光外环，截图 2/3 清晰可见 |
| 容器内边距 | `6px`（`--ui-menu-inner-padding`） | 与 `10px` 行圆角构成严格同心圆角（`16 - 6 = 10`） |
| 菜单项间距 | `2px`（`--ui-menu-list-gap`） | 紧致呼吸感 |
| 菜单项圆角 | `10px`（`--sand-menu-row-radius`） | 悬停高亮圆角矩形 |
| 菜单项最小高度 | `32px`（`--sand-menu-row-height`） | — |
| 菜单项内边距 | `padding: 6px 8px`（`block: (32 - 20)/2 = 6px`，`inline: 8px`） | — |
| 菜单项字体 | `14px / 20px`，`letter-spacing: 0em`（XVF `+0.01em`） | — |
| 菜单项图标与间距 | 左侧槽 `18 × 18px`，色值 `var(--sand-icon-secondary)`，元素间距 `gap: 6px` | — |
| 菜单项悬停/高亮态 | `background-color: var(--sand-bg-hover)`（Light/Dark 均为 `6%`） | — |
| 菜单项右侧辅助信息 | 数值（「3% 已用」）或右箭头（`支持 >`）使用 `var(--sand-text-tertiary)`，数值开启 `tabular-nums` | — |
| 菜单内部分隔线 | `height: 0.5px; background-color: var(--sand-border-secondary-translucent); margin: 4px 8px;` | 截图 2 中两组清晰的细灰分隔线 |
| 子菜单动画 | 透明渐隐 `50ms cubic-bezier(0.165, 0.84, 0.44, 1)` | — |

- **截图 2 个人菜单特有结构**：顶部放置通栏蓝色 `accentPrimary` 胶囊按钮（「管理计划」），下方依次为「每周用量（右对齐 `3% 已用`）」→ `0.5px` 分隔线 →「获取 iOS 应用 / 更新日志 / 支持 `>` / 设置」→ `0.5px` 分隔线 →「添加账户 / 退出登录」。

#### B. Select 触发器与下拉选项（截图 3「跟随系统 ⌄」「Bot 颜色 ⌄」「系统默认 ⌄」）

- **Select 触发器（`root` / `limitSelect`）**：
  - `min-height: 32px; border-radius: 8px; padding: 5px 8px 5px 10px;`（右端为箭头预留空间），`background-color: var(--sand-bg-elevated)`（在浮起卡片内呈微对比实底或浅层填充），`border: 0.5px solid var(--sand-border-secondary-translucent)`，`:focus-within` 边框加深为 `var(--sand-border-primary-translucent)`，过渡 `border-color 0.12s ease`。
  - 下拉箭头 `color: var(--sand-icon-tertiary)`，距右缘 `10px`。
- **打开后的 Select Popup（截图 3「黑色 / Bot 颜色 ✓」）**：复用上述 `16px / 6px / 10px` 弹出菜单表面；选中项在右侧尾部槽渲染 `Check` 图标（`var(--cursor-text-primary)` / `primary`），选项行高 `32px`、`14px/20px`，悬停高亮 `var(--sand-bg-hover)`。

---

### 2.6 Modal 弹窗架构与设置双栏壳（Settings Modal，对照截图 3、4、5）

- **遮罩（Scrim）**：`var(--sand-bg-scrim)`（Light `50%` 黑 / Dark `69.7%` 黑）。
- **弹窗外框（`dialog` + `dialogV2`）**：
  - 尺寸：`width: min(900px, 100vw - 32px); height: min(700px, 100vh - 96px);`（另有 `sm: 320px / md: 440px / lg: 560px / xl: 900px` 档位与 `500px / 700px` 固定高）。
  - 表面：`border-radius: 20px; background-color: var(--sand-bg-chrome)`（Dark `#121212` / Light `#FCFCFC`）。
  - 边框与阴影：`box-shadow: 0 0 0 0.5px var(--sand-border-secondary-translucent), 0 20px 32px -5px var(--sand-shadow-modal-ambient), 0 8px 12px -6px var(--sand-shadow-modal-key)`。
  - 开关动效：居中 `translate(-50%, -50%)`，进场 `scale(0.97) → 1` + `opacity 0 → 1`（`200ms cubic-bezier(0.22, 1, 0.36, 1)`）；退场 `160ms cubic-bezier(0.4, 0, 1, 1)`。
- **左侧导航栏（`chunk-layout-D_0dwe3z.js`）**：
  - 宽度：`216.5px`（旧版 `198px`），容器查询 `< 640px` 自动折为 `53px` 纯图标栏；内边距 `padding: 12px 12px`（折态 `8px`），项间距 `gap: 2px`。
  - 右侧竖分隔线：`0.5px solid var(--sand-border-secondary-translucent)`（与右侧主内容区清爽分区）。
  - 导航项（`navItemV2`）：`height: 36px; padding-inline: 9px; gap: 9px; border-radius: 8px; font-size: 14px; line-height: 20px; color: var(--sand-text-primary);`；激活态 `background-color: var(--sand-bg-active)`（Dark `#F5F5F514` 8%），过渡 `0.12s ease`。
- **右侧滚动内容区与粘性顶栏（对比截图 3 顶部大标题 vs 截图 4 滚动后居中吸顶标题）**：
  - 内容区内边距：`padding: 24px 32px 28px 32px`（宽留白变体 `32px`）。
  - 初始页头（`chunk-pane-header-BqoTTwpH.js`）：`padding: 32px 32px 6px 46px`，主标题 `22px / 28px`，`font-weight: 500`。
  - 滚动吸顶态（截图 4「用量」居中 + 细底线）：`detailTitle` 居中显示（`text-align: center; font-weight: 500`）并以 `opacity 0.15s ease-out` 渐显，下方出现 `0.5px` 底分隔线，右上角 `×` 按钮保持 `top: 10px; right: 10px` 固定悬浮。
  - 若底部存在固定操作栏，滚动正文底端自动应用 `48px` 平滑透明度遮罩渐变（`--sand-dialog-footer-fade`）。
- **设置分组标题与分组圆角卡片（`chunk-general-settings-section-BZzsQ3JV.js` & `chunk-settings-row-bTXpsrGj.js`）**：
  - 分组标题（「外观」「输入」「Point and Chat」「按需用量」「管理计划」）：`padding-inline-start: 16px`（与卡片内行文字垂直对齐！），`color: var(--sand-text-secondary)`，`13px` / `14px`。
  - 分组卡片（V2）：`border-radius: 24px; background-color: var(--sand-bg-elevated)`（Dark `#1F1F1F`），`outline: 0.5px solid var(--sand-border-secondary-translucent); outline-offset: -0.5px; overflow: clip;`。
  - 卡片内部行（`cardRow`）：`min-height: 60px; margin-inline: 16px; padding: 12px 0; column-gap: 20px; align-items: center;`；**行间内分隔线** `border-top: 0.5px solid var(--sand-border-tertiary-translucent)`（首行 `:first-child` 隐藏，因设在 `margin-inline: 16px` 上故左右自然留白 `16px` 内缩！）。

---

### 2.7 表单、数据与交互原子控件（对照截图 3、4、5）

#### A. 开关（Toggle Switch，截图 3「输入时检查拼写」「发送消息快捷键」）

| 尺寸 | 轨道宽 × 高 | 滑块直径（`H - 4px`） | 滑动行程 | 轨道颜色（关 / 开 / 开悬停） | 动效 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `sm` | `26 × 16px` | `12px` | `10px` | 关：`var(--cursor-bg-secondary)`<br>开：`var(--cursor-bg-accent)`（Dark `#116DD2` / Light `#1680F3`）<br>开悬停：`var(--cursor-bg-accent-hover)` | 背景 `100ms ease`<br>滑块 `transform 50ms cubic-bezier(0.165, 0.84, 0.44, 1)`（按住 `100ms`） |
| `regular` | `30 × 18px` | `14px` | `12px` | 同上 | 同上 |
| `md` | `32 × 20px` | `16px` | `12px` | 同上 | 同上 |
| `lg`（设置页常用） | `38 × 24px` | `20px` | `14px` | 同上；滑块 `#FFFFFF`，投影 `0 1px 2px var(--cursor-shadow-secondary)` | 同上 |

#### B. 分段切换控件（Segmented Control / Switch Tab，截图 4「按来源 | 按 Bot」）

- **轨道容器**：`display: inline-flex; border-radius: 9999px`（`rounded` 态）或 `R_track`；默认 `background-color: var(--cursor-bg-tertiary)` + `padding: 2px`；`outline` 变体为 `box-shadow: inset 0 0 0 1px var(--cursor-stroke-secondary)` + `padding: 3px`。
- **高度档位**：`sm: 24px`、`md: 28px`、`lg: 32px`、`xl: 36px`（`button-height + 4px`）。
- **激活滑动胶囊**：`position: absolute; z-index: 0; background-color: var(--cursor-bg-secondary)`（滑动期间隐藏选中项底色，由滑块平滑 glide 过渡）。
- **选项文字**：默认 `var(--cursor-text-secondary)`，悬停/激活 `var(--cursor-text-primary)`，过渡 `color 150ms ease`。

#### C. 快捷键键帽（Keyboard Shortcut Keycaps，截图 3 `⌘` `↵`、`⌥` `Space`）

- **Sand 键帽（`base`）**：`height: 20px; min-width: 20px; padding: 0 5px; border-radius: 6px; border: 0.5px solid var(--sand-border-quaternary-translucent); background-color: var(--sand-bg-secondary); color: var(--sand-text-secondary); font-variant-numeric: tabular-nums;`（紧凑态 `min-width: 18px; padding: 1px 4px; border-radius: 4px`；大号 `lg: 24×24px, radius: 8px`；相邻键帽 `gap: 4px`）。

#### D. 保险库筛选胶囊、搜索框与空状态（Vault Controls，截图 5）

- **带计数器的筛选标签（`全部 0`、`登录信息 0`、`支付 0`、`联系信息 0`）**：
  - 容器 `gap: 4px`；单枚标签 `padding: 5px 10px`（默认 `5px 14px`），`gap: 6px`（文字与数字间距），`border-radius: 9999px`。
  - 默认：`background: transparent; color: var(--sand-text-secondary)`，悬停 `var(--sand-bg-hover)`。
  - 选中（`tabSelected`）：`background-color: var(--sand-bg-secondary); color: var(--sand-text-primary)`，计数器 `tabular-nums`。
- **搜索框（`Q 搜索保险库`）**：
  - `height: 32px; flex-basis: 180px`（可缩至 `min-width: 120px`），`padding: 0 8px 0 7px; gap: 6px; border-radius: 9999px;`
  - 表面与描边：`background-color: var(--sand-bg-quaternary)`（Dark 2% / Light 4%），`border: 1px solid var(--sand-border-secondary-translucent)`（`:focus-within` 变 `primary-translucent` + `2px` 蓝色内偏移焦点环 `outline-offset: -1px`）。
  - 图标与占位符色 `var(--sand-text-secondary)`，输入文字 `var(--sand-text-primary)`。
- **右侧主操作下拉按钮（`添加项目 ⌄`）**：标准 `neutralPrimary` 白色胶囊按钮（Dark `#F5F5F5` 底 + `#121212` 字），`[data-trailing-icon]` 自动收窄右内边距至 `8px`。
- **空状态（`emptyV2`）**：居中纵向排列（`flex-grow: 1; min-height: 160px; align-items: center; justify-content: center`），标题 `var(--sand-text-primary)`，引导副文案 `var(--sand-text-secondary)`，`text-wrap: balance`。

#### E. 用量进度条与堆叠图表（Usage Progress & Charts，截图 4）

- **每周用量进度条**：轨道 `width: 120px; height: 6px`（小号 `4px`），`border-radius: 9999px`，底色 `color-mix(in srgb, var(--sand-text-primary) 10%, transparent)`；进度条高 `100%` 全圆角填充，右侧紧跟 `tabular-nums` 百分比（`3%`）。
- **横向堆叠占比条（`shareBar`）**：`height: 8px; gap: 2px; border-radius: 4px; overflow: clip;`（各色块间留 `2px` 清晰切口，分别取 `--sand-dataviz-0` `#1084FE` 与 `--sand-dataviz-1` `#FF6700`）。
- **图例与折线/面积图**：图例项 `gap: 16px`，圆点 `8 × 8px`（`9999px`），下方数值左缩进 `14px`（`8px + 6px`）对齐标签首字；SVG 绘图区高 `260px`（基于 `pele` 图表库），悬浮 Tooltip 宽 `min-width: 180px`、`padding: 8px 12px`、`border-radius: 6px`、`1px solid var(--sand-border-tertiary-translucent)`、`bg: var(--sand-bg-elevated)` + `var(--sand-shadow-popover)`。

---

### 2.8 微文案与多语言风格特征（Microcopy & Copywriting）

**【实机取证（ASAR 源码/CSS）】**（`chunk-zh-CN.generated-BOEAAtq2.js`、`chunk-en.generated-DauyF1bR.js`、`chunk-settings-*.js`）+ **【视觉核对（截图 1–5）】**：

1. **极短动宾按钮标签**：不超过 2–4 个中文字或 2 个英文单词，绝不堆砌修饰词——如「分享」「试试看」「连接应用」「管理计划」「添加项目」「在 Web 上管理 ↗」。
2. **设置项采用「名词主标题 + 一句话无句号机制说明」**：例如「按需每月限额 / 按实际使用计费」「账单 / Web 上的按需支出」「每周用量 / 2 天后重置」，短语干脆不加多余标点；仅多句引导（如升级提示）使用句号。
3. **空状态给出一句明确行动路径**：主句陈述客观现状（「还没有保存任何内容」），次句直接点名页面上的操作按钮名（「通过“添加项目”添加登录信息、卡片或联系信息」）。
4. **第二人称自然对话口吻**：Bot 系统引导语（如插件、密钥、审批确认）使用简短自然的第一/二人称口语（如「先从插件开始。」「密钥设置好了。」「此请求将在 10 分钟后过期。」），避免机械腔与过度营销感。

---

## 第三部分：Koto 设计系统基线映射与演进提案

> 本节为 **【Koto 设计系统映射建议】**，结合仓库 [`GLOSSARY.md`](../../GLOSSARY.md)、[ADR-0006](../adr/0006-native-swiftui-client-and-shared-apple-core.md) 与当前 [`KotoDesign.swift`](../../apple/Packages/KotoDesign/Sources/KotoDesign/KotoDesign.swift) 现状编写。

### 3.1 当前 `KotoDesign.swift` 与 Grok Bot 实机 Token 的关键差距诊断

对照当前仓库中的 [`KotoDesign.swift`](../../apple/Packages/KotoDesign/Sources/KotoDesign/KotoDesign.swift)（共 235 行），已具备良好的基础骨架（`#1680F3` 强调色、`0.5pt` `hairlineWidth`、圆角阶梯、双色自适应），但存在 **6 项高价值视觉落差**，补齐后可立刻将 Koto 的桌面质感拉齐至 Grok Bot 水准：

| 差距维度 | Koto 当前现状（`KotoDesign.swift`） | Grok Bot 实机实证基线 | 影响与修复优先级 |
| :--- | :--- | :--- | :--- |
| **1. 暗色表面带明显蓝灰偏色** | `sidebar: #16181E`、`canvas: #111317`、`elevated: #1D2129`、`border: #2C313B`（偏冷蓝灰，且侧栏比画布更亮！） | 纯中性无色相阶梯：`sidebar #0E0E0E`（最深）→ `chrome #121212` → `pane #161616` → `elevated #1F1F1F`（最亮） | **P0**：切换纯中性灰且修正「侧栏最沉、画布居中、浮起卡片最亮」的 Z 轴明度单调递增关系 |
| **2. 边框使用不透明色而非半透明混合** | `borderSubtle: #E2E5EB / #2C313B`（实色，叠在不同底板上明暗突兀） | 全部采用 `base` 的半透明描边（Dark `4%/6%/10%/22%`，Light `6%/8%/12%/24%`） | **P0**：改用 `primary/secondary/tertiary/quaternary` 四级半透明细边，自动融入任何底层表面 |
| **3. 缺少三层悬浮阴影与暗色发光外环** | 未定义标准 `inline` / `popover` / `modal` 阴影与暗色 `12%` 外环 | 统一 5 级阴影 + Dark `#F5F5F51F`（12%）发光细环 | **P0**：决定 Popover/Modal 在暗色模式下是否「干净立体不发糊」 |
| **4. 缺少完整圆角语义与气泡连续圆角** | 仅有 `2/4/6/8/12/14/16/20`，缺失 `10`（菜单同心）、`18`（气泡）、`22`（Composer）、`24`（设置大卡） | 严格同心体系 + 气泡 `18pt` / 连续内角 `6pt` + 全 `.continuous` 曲率 | **P1**：补齐并统一 SwiftUI `RoundedRectangle(cornerRadius: ..., style: .continuous)` |
| **5. 缺少气泡微高光与双强调模式** | 仅有单一 `#1680F3`（暗色也未区分 Light `#1680F3` vs Dark `#116DD2` / 文本 `#4D9BFF`） | Light/Dark 分离的填充与前景蓝 + 顶部 Specular 微光 + 单色/角色色双模式 | **P1**：暗色模式下蓝底改 `#116DD2`、蓝字改 `#4D9BFF`，对比度与耐看度大幅提升 |
| **6. 缺少高对比反色 CTA 与语义交互态色阶** | 仅有 `surfaceHover` / `surfaceSelected`，缺少 `bgPrimary`（反色 CTA）、`bgSecondary` 4 态与状态浅底 | 完备的 `primary` / `secondary` / `accent` / `danger` / `success` / `warn` 4 态（default/hover/active/disabled） | **P1**：统一按钮、徽章、**Dispatch Proposal** / **Runtime Request** 审批卡色阶 |

---

### 3.2 Koto 统一语义 Token 架构提案（SwiftUI + Web CSS 双端同步映射）

鉴于 ADR-0006 已引入 `KotoDiffWeb`（离线 WebView Diff 岛），且 [对话内容区渲染调研](./chat-content-rendering-stack.md) 指出未来可能将离线 Web 岛扩展为 `KotoWebCanvas`，建议将 Koto Token 设计为 **单一 JSON 事实源（`packages/design-tokens`）→ 同时生成 Swift `KotoDesignTokens` 与 CSS `--koto-*` 变量**，保证原生壳与任何 WebView 岛像素级零色差。

| 语义分层 | Koto 统一 Token 名 | SwiftUI (`KotoDesign`) | Web CSS (`--koto-*`) | Light 值 | Dark 值 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Surface** | `surface.sidebar` | `KotoTokens.Surface.sidebar` | `--koto-bg-sidebar` | `#F5F5F5` | `#0E0E0E` |
| | `surface.canvas` | `KotoTokens.Surface.canvas` | `--koto-bg-canvas` | `#FCFCFC` | `#121212` |
| | `surface.pane` | `KotoTokens.Surface.pane` | `--koto-bg-pane` | `#FFFFFF` | `#161616` |
| | `surface.elevated` | `KotoTokens.Surface.elevated` | `--koto-bg-elevated` | `#FFFFFF` | `#1F1F1F` |
| | `surface.scrim` | `KotoTokens.Surface.scrim` | `--koto-bg-scrim` | `#000000` @ 50% | `#000000` @ 70% |
| **Interactive** | `fill.hover` / `fill.active` | `KotoTokens.Fill.hover` / `.active` | `--koto-bg-hover` / `-active` | `#1C1C1C` @ 6% / 8% | `#F5F5F5` @ 6% / 8% |
| | `fill.ctaPrimary` / `hover` | `KotoTokens.Fill.ctaPrimary` | `--koto-bg-primary` | `#1C1C1C` / `#363636` | `#F5F5F5` / `#DBDBDB` |
| | `fill.secondary` / `hover` | `KotoTokens.Fill.secondary` | `--koto-bg-secondary` | `#1C1C1C` @ 6% / 10% | `#F5F5F5` @ 4% / 8% |
| | `fill.quaternary` | `KotoTokens.Fill.quaternary` | `--koto-bg-quaternary` | `#1C1C1C` @ 4% | `#F5F5F5` @ 2% |
| **Session 气泡** | `bubble.mind` / `bubble.userMono` | `KotoTokens.Bubble.assistant` / `.userMono` | `--koto-bubble-agent` / `-user` | `#1C1C1C` @ 6% / `#1C1C1C` | `#F5F5F5` @ 4% / `#F5F5F5` @ 18% |
| | `bubble.userAccent` | `KotoTokens.Bubble.userAccent` | `--koto-bubble-user-accent` | `#126FD4` | `#116DD2` |
| **Text** | `text.primary` / `secondary` / `tertiary` / `quaternary` | `KotoTokens.Text.*` | `--koto-text-*` | `#1C1C1C` @ 100/68/56/40% | `#F5F5F5` @ 100/66/54/38% |
| | `text.inverted` / `onAccent` | `KotoTokens.Text.inverted` / `.onAccent` | `--koto-text-inverted` / `-on-accent` | `#FCFCFC` / `#FFFFFF` | `#121212` / `#F5F5F5` |
| **Stroke** | `stroke.primary` / `secondary` / `tertiary` / `quaternary` | `KotoTokens.Stroke.*`（宽 `0.5pt`） | `--koto-border-*` | `#1C1C1C` @ 24/12/8/6% | `#F5F5F5` @ 22/10/6/4% |
| **Accent & Status** | `accent.fill` / `hover` / `text` / `tint` | `KotoTokens.Accent.*` | `--koto-accent-*` | `#1680F3` / `#126FD4` / `#0B6DD3` / `#1E86FC` @ 9% | `#116DD2` / `#1784FB` / `#4D9BFF` / `#1884FC` @ 7% |
| | `status.online`（`success`） | `KotoTokens.Status.online` | `--koto-success-*` | `#10AB61` / text `#00854A` | `#0E9F5A` / text `#00BA69` |
| | `status.attention`（`warn`） | `KotoTokens.Status.attention` | `--koto-warn-*` | `#DA830E` / text `#AA6300` | `#C8770C` / text `#E28600` |
| | `status.danger` | `KotoTokens.Status.danger` | `--koto-danger-*` | `#E72E3B` / text `#CD2834` | `#CF2B35` / text `#FF6463` |
| **Typography** | 8 阶字号 + SF Pro / SF Mono | `.system(size: ..., weight: ...)`（`11/12/13/14/15/17/22/26pt`） | `--koto-font-size-*` + `-apple-system` / `ui-monospace` | 中文 `PingFang SC` 自动回落，数值 `.monospacedDigit()` | 同左 |
| **Radius** | `xs..4xl` + 语义圆角 | `style: .continuous`：`4 / 6 / 8 / 10 / 12 / 16 / 18 / 20 / 22 / 24 / .capsule` | `--koto-radius-*` | 遵循 `R_inner = R_outer - Padding` | 同左 |
| **Elevation** | `inline` / `popover` / `modal` | SwiftUI 叠层 `.shadow(...)` + `.overlay(stroke 0.5pt)` | `--koto-shadow-*` | Ambient 8–10% + Key 6–10% | Ambient 36–56% + Key 24–36% + `#F5F5F5` @ 12% ring |
| **Motion** | `fast` / `normal` / `modal` / `spring` | `KotoMotion`：`0.12s easeOut`、`0.20s`（进）/ `0.16s`（出）、`.spring(duration: 0.30, bounce: 0.08)` | `--koto-duration-*` / `--koto-ease-*` | 严格响应 `accessibilityReduceMotion` | 同左 |

---

### 3.3 面向 Koto 领域对象与 macOS 26 Liquid Glass 的适配原则

1. **内容层 100% 沿用 Grok Bot 实色令牌，功能层精准点缀 Liquid Glass（严格落实 ADR-0006）**：
   - **实色内容层**：左侧 **Machine** / **Project** / **Session**（含 **Settled** 折叠区）导航栏（`#0E0E0E` / `#F5F5F5`）、主画布（`#121212` / `#FCFCFC`）、**Mind Session** 与 **Coding Session** 消息气泡、代码块、Diff 审阅岛、居中 `900×700pt` 设置弹窗（`20pt` 外圆角 + `24pt` 分组卡片）均采用纯中性实色 + `0.5pt` 语义细边。
   - **Liquid Glass 功能层**：严格收敛于 macOS 26 / iOS 26 顶部悬浮 **Session** 身份胶囊（对应截图 1 顶部「小R」胶囊，在原生端用 `.glassEffect(.regular.interactive(), in: .capsule)` 替代 Electron 的实色阴影模拟）、顶部紧凑工具胶囊与底部悬浮 Composer 外壳；在开启系统 `Reduce Transparency` 时无缝回退至上述 `surface.elevated` + `stroke.secondary` 实色契约。
2. **用双层强调语义区分 Koto 领域实体（避免色相混乱）**：
   - **Mind Session**（与个人 **Mind** 对话）：可采用默认中性单色或 Koto 蓝（`#116DD2` / `#1680F3`）作为用户气泡与主 CTA 强调色，延续 Grok Bot 的亲和对话感；
   - **Coding Session**（绑定特定 **Project** 与 **Harness**）：对话流保持高度克制的纯中性底板，仅将 9 色相体系中的有限语义色用于状态识别——运行中 `accent`（蓝）、**Runtime Request** / **Dispatch Proposal** 待审批 `warn`（琥珀 `#C8770C` / `#DA830E`）、已通过/在线 `success`（绿）、高危/报错 `danger`（红）、**Handoff** 血缘标识 `purple`（紫）。
3. **跨平台（macOS 26 & iOS 26）一致性边界**：
   - `KotoDesign` 在双端 100% 共享全部色彩、字号、圆角、阴影、动效令牌与原子组件（胶囊按钮、Switch、分段控件、气泡圆角分组、审批状态徽章）；
   - 仅触控热区（iOS 按钮/菜单行最小高 `44pt` vs macOS `32–36pt`）与快捷键键帽（macOS 显式展示 `20pt` 键帽，iOS 仅在外接键盘时按需展示）按平台分流。

---

## 附：未覆盖边界与核验声明

1. **静态取证边界**：本次所有设计令牌均来自对 `/Applications/Grok Bot.app` v1.11.1 `app.asar` 的静态提取与 CSS/JS 语义解析，未对运行中的 Grok Bot 进程执行 Frida/DevTools 注入。
2. **少量运行时动态覆盖**：若远端 Statsig Feature Gate（如 `grok_bot_all_bots_color_theming`、`sand_enable_accent_theming`）切换实验分支，界面会在 `botTint`（用户气泡着色）、`branded`（助手气泡着色）与 `default`（单色）之间动态切换；上述三种分支的精确 CSS 变量覆写逻辑均已在 `index.eager-app-CUWpadg2.js` 中完整取证并记录于 1.1.D 节。
3. **字体版权边界**：`X-VF` 与 `XMono-VF` 属于 xAI 专有可变字体，Koto 不得复制或提取其 `.woff2` 资产，须继续采用 ADR-0006 锁定的原生 `SF Pro` / `SF Mono` / `PingFang SC` 字体体系。
