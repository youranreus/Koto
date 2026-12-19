# 原生 SwiftUI 双端 Client、共享 Apple 核心层与局部 WebView Diff 岛

> [ADR 0016](0016-electron-macos-client.md) 已替代本文的 macOS Client 决策。Xcode 工作区只交付 KotoIOS。以下桌面条款保留为旧版对照，iOS 条款继续有效。

Koto macOS **Client** 与 iOS **Client** 统一采用原生 Swift / SwiftUI（部署目标锁定 macOS 26 / iOS 26，不写 `#available` 降级分支），在单仓 `apple/` 下以单一 Xcode workspace + 本地多模块 SwiftPM（`KotoProtocol` / `KotoCore` / `KotoDesign` / `KotoDiffWeb` + 双端 App target）组织；macOS 视觉以 Grok Bot 的克制实色语言为基调（按 token 在 SwiftUI 中重绘），Liquid Glass 仅用于功能层控件，唯一的 Web 技术栈是按需挂载 SwiftUI `WebView` / `WebPage` 承载随包离线打包的 `@pierre/diffs` 多文件 Diff 审阅岛（v1 即纳入，以满足 ADR-0004 锁定的 macOS「双视角 Diff + 行级引用追问」）。

## Considered Options

- **沿用 Grok Bot / T3 Code 同款 Electron（React + Web 生态全量复用）**：取证本机 Grok Bot v1.10.1 可见其为 Cursor 团队的 Electron 应用（React + StyleX + Base UI + Tiptap + react-markdown/Shiki + ConnectRPC），窗口为 `hiddenInset` 实色、未启用任何系统材质；T3 Code、Paseo 亦为 Electron。但 Electron 下系统玻璃只能铺在窗口底板，「局部按钮液态玻璃」只能用 CSS `backdrop-filter` 仿制（不折射、不跟随 Clear/Tinted 与 Reduce Transparency），且与原生 iOS 端无法共享运行时，协议归约与断线恢复须在 TS 与 Swift 双写，故放弃。
- **Tauri v2（Rust Core + WKWebView）**：包体小，但同样只有窗口底板级玻璃，若要与 iOS 共享核心层须引入 Rust + UniFFI，单人长期维护 Swift / Rust / TS 三栈，故放弃。
- **Raycast 2 式「原生玻璃外壳 + 全量 WKWebView 内容」**：Raycast 2.15 已量产验证（原生 AppKit/SwiftUI + `NSGlassEffectView` 外壳、多个 React WebView 窗口、Rust host + Node 后端，最低 macOS 26），可最大化复用 Web 渲染生态。但会形成 Swift 与 Web 两套 UI 栈及双向状态桥接；Koto 唯一显著依赖 Web 生态的是多文件 Diff，已由局部 WebView 岛覆盖，故不采用。
- **MVP 先纯原生、Diff 后补 WebView**：调研建议的「方案 A 起步、单向零重构演进到方案 B」前提是 MVP 不需要并排 Diff + 行内批注；ADR-0004 已将其锁入 macOS v1，故 WebView Diff 岛直接进入 v1。
- **双端各自手写协议类型 / 引入 Protobuf、TypeSpec 中立 IDL**：手写必然漂移；中立 IDL 需额外工具链。由于协议生产方 **Machine** 守护进程已锁定 TypeScript（ADR-0004），改为 TS 侧 schema 作单一事实源 → 导出 JSON Schema → 生成 Swift Codable 进 `KotoProtocol`，CI 校验漂移。

## Consequences

- **模块边界**：`KotoProtocol`（生成的线协议 Codable，无依赖）← `KotoCore`（`ConnectionRouter`、同步引擎、规范化实体 Store、GRDB 缓存、Keychain 凭证）← `KotoDesign`（token、玻璃 modifier、`Textual` Markdown 渲染、状态徽章等原子组件）；`KotoDiffWeb` 为离线静态资源，macOS 用 Split + 行级引用，iOS 用 Unified 只读。双端复用止于 token、原子组件与协议/状态层，导航、页面与业务组件按平台分别设计；macOS 交互式 PTY 抽屉用 `SwiftTerm`，iOS 不承载交互式终端。
- **连接分工与本机 Machine 托管**：`ConnectionRouter` 内置本机回环与 **Hub** WSS 两种 transport；macOS 按 `localMachineId` 分流（ADR-0001），iOS 仅连 **Hub**。本机 **Machine** 守护进程监听 `127.0.0.1` 随机端口并写 `~/.koto/userdata/daemon.json`（0600，含端口与一次性 token，详见 ADR-0009），**Client** 读取后建 WebSocket 并校验 Origin。macOS **Client** 在 v1 通过原生 `SMAppService.agent` 内嵌并托管本机 **Machine** 后台常驻守护进程（Release 打包阶段将私有 Node.js 26 与预打包 `koto-machine` 注入 `KotoMac.app` 并统一签名公证，日常本地 Xcode 开发保持零 Node 依赖并回退连接外部 `~/.koto/userdata/daemon.json`）：Onboarding 默认推荐开启本机 **Machine**（本地优先即时启动，登录 **Hub** 后支持端内一键完成 `enroll` 免敲终端命令），同时允许关闭以纯远程 **Client** 模式运行；Cmd+Q 真正退出 UI 进程且不默认常驻菜单栏图标（首次退出或有活跃会话时轻提示后台仍在运行，菜单栏模式可选），本机 **Machine** 仍在后台常驻。若检测到本机已有外部 CLI 运行的健康实例则温和复用，设置页提供一键切换为 App 托管；关闭开关或拖入废纸篓卸载仅注销后台服务，保留 `~/.koto/userdata/`（设置页另提供显式「重置本机数据」危险操作）。
- **状态与离线**：Store 按实体规范化（**Machine** / **Project** / **Coding Session** / **Mind Session** / **Task** / **Dispatch Proposal**），以「快照 + 按 `seq` 增量事件归约」更新；服务端唯一权威、不做乐观写（仅本人消息 pending 回显，审批以服务端 First-Response-Wins 回执为准）。GRDB 只读缓存支撑冷启动与离线浏览，断网时禁用全部写入与派发入口、仅持久化 Composer 草稿；macOS 断开 **Hub** 时本机 ADE 经回环照常可用。
- **视觉基线**：`KotoDesign` 以 Grok Bot token 起步（圆角 2/4/6/8/12/14/16/20、强调色 `#1680F3`、实色表面层级），字体用 SF Pro / SF Mono（Grok Bot 的 `X-VF` / `XMono-VF` 为 xAI 专有字体）；遵循 macOS 26 HIG 材质分层，强折射 Liquid Glass 严格收敛于顶栏胶囊、紧凑控制条与底部悬浮 Composer 外壳等紧凑功能控件，大面积多行信息浮层（弹窗态用系统标准克制磨砂 `.regularMaterial`，宽屏右侧让位常驻态用安静实色轻浮卡）与 Grok Bot 风格居中浮窗设置页均采用低干扰材质 + 0.5pt 语义细边，内容层保持实色。
- **凭证与分发**：每台 **Client** 的 **Hub** 凭证存 Keychain 且关闭 iCloud 钥匙串同步（每设备独立、可单独吊销）；macOS 以 Developer ID 签名 + 公证 + Sparkle 更新分发、不上 Mac App Store（规避沙盒对 `~/.koto`、回环连接与内嵌 `SMAppService` 守护进程的限制），更新需用户显式确认并在重启内嵌 **Machine** 前执行 60s 优雅排空（严禁静默自更或远端 **Hub** 触发升级）；iOS 经 TestFlight / 开发证书安装，APNs 依托已加入的 Apple Developer Program。
- **放弃的能力**：桌面端仅覆盖 Apple 平台，且仅支持 macOS 26+；被 MDM 锁定在旧系统的电脑只能运行 **Machine** 守护进程而无法运行 **Client**。若 Windows / Linux 桌面成为 P0，需以新 ADR 重议。
