> **关联 Issue**：[#11 确定 macOS 客户端技术栈与双端共享架构](https://github.com/youranreus/Koto/issues/11)（grilling 过程中的补充取证）

# Grok Bot 及同类桌面端技术栈取证笔记（2026-12-10）

取证对象：本机 `/Applications/Grok Bot.app` v1.10.1（构建于 2026-12-09），通过 Info.plist、Frameworks、`app.asar` 解包（`@electron/asar`）检查；REA `analyze-javascript-application` 以 `--integrity-policy record-and-continue` 运行（原生 `.node` 打包后重签导致 ASAR 完整性不一致，属预期）。

## Grok Bot
- 外壳：**Electron**（Electron Framework + Squirrel 自更新），Bundle ID `com.anysphere.sand`，package `name: "sand"`，`homepage: cursor.com`，即 Cursor（Anysphere）团队出品，内部代号 sand。LSMinimumSystemVersion 12.0，SDK macosx15.5（未针对 macOS 26 Liquid Glass 构建）。
- 进程布局：`electron-main`、多个 preload、`local-exec-daemon`（本机执行守护进程）、`node-agent-coordinator`，另有 Swift/ObjC 原生辅助二进制与 N-API 模块（devicecheck、window-capture、notification-settings、tree-sitter 等）。
- 渲染层：React + **StyleX**（`@stylexjs/stylex`）+ **Base UI**（`@base-ui/react`）+ `motion` 动画 + TanStack Query + Lingui i18n；Composer 为 **Tiptap**（mention/suggestion）；消息渲染为 `react-markdown` + `remark-gfm` + KaTeX，代码高亮用 Shiki，bundle 内含 `streamdown` 字样；未发现 xterm / @pierre/diffs。
- 协议：`@bufbuild/protobuf` + `@connectrpc/connect`（ConnectRPC），`ws`；大量 `@anysphere/*` workspace 包（agent-core、agent-transcript、agent-store-sync 等）。
- 视觉：窗口 `titleBarStyle: hiddenInset` + 自定义 `trafficLightPosition`；**未使用 `vibrancy` / NSVisualEffectView / NSGlassEffectView**，即实色窗口；CSS 中 `backdrop-filter: blur()` 仅在少量浮层（约十余处）使用。
- 设计 token（节选）：圆角 `xs 2 / sm 4 / base 6 / lg 8 / xl 12 / 2xl 14 / 3xl 16 / 4xl 20 / full`；强调色 `#1680F3`（hover `#126FD4`）；字体为 xAI 专有 `X-VF` / `XMono-VF`（不可复用）。

## 本机同类应用对照
| 应用 | 外壳 | 最低系统 | 备注 |
| :--- | :--- | :--- | :--- |
| Grok Bot / Grok Build | Electron | 12.0 | Cursor 团队 |
| T3 Code | Electron | 13.0 | Koto ADE 对标 |
| Paseo | Electron | 13.0 | |
| Antigravity | Electron | 13.0 | |
| Raycast 2.15 | **原生 AppKit + SwiftUI 外壳**（链接 `NSGlassEffectView`）+ 多个 **WKWebView 前端窗口**（React/rolldown 打包的 `main-window.html`、`ai-chat-window.html` 等）+ Rust `libraycast_host.dylib` + 内置 Node 后端 | **26.0** | 「原生玻璃外壳 + Web 内容」混合的量产样本 |

## 对 Koto 的含义
- Grok Bot 的「质感」来自克制的实色表面、紧凑排版与细致动效，而非系统材质；在 SwiftUI 中按 token 重绘成本可控。
- Electron（含 Grok Bot 当前栈）无法让「部分按钮」成为真正的 Liquid Glass：系统玻璃只能作用在窗口底板，Web 内的按钮只能用 CSS `backdrop-filter` 模拟，不折射、不跟随系统 Clear/Tinted 与 Reduce Transparency。
- 「Grok Bot 基调 + 局部液态玻璃按钮」恰好符合 HIG「玻璃只用于功能层」的规范，反而强化原生 SwiftUI 路线（方案 B）。

## REA 证据摘要（authority: shipped-artifact, confidence: derived）
- 输入 `app.asar` sha256 `62b311a6…1d875`；解析 935 个 JS 文件、0 解析失败、约 1080 万 AST 节点；记录 12 处 ASAR 完整性矛盾（均为打包后重签的 unpacked 原生 `.node`，按 record-and-continue 视为不可信字节）。
- Electron 结构：9 处 `BrowserWindow` 构造、21 组显式 `webPreferences`、13 个 `contextBridge` API、19 个 IPC 操作、3 个 utility process、5 个 child process、6 个已解析原生 addon 绑定，与手工解包结论一致（多窗口 Electron + 本机执行守护/协调子进程 + N-API 原生能力补齐）。
- 原始 Evidence：`scratch/grokbot-rea.json`（约 245 MB，未入库）。
