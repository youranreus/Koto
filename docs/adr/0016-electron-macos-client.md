# macOS Client 迁至 Electron 与 React

依据 [#97](https://github.com/youranreus/Koto/issues/97) 和 [#91 的七项修订](https://github.com/youranreus/Koto/issues/91#issuecomment-7727398079)，本决策适用于新桌面端。它与 [ADR 0006](0006-native-swiftui-client-and-shared-apple-core.md) 的原生桌面方案冲突。旧版冻结在 `2eb57c5` 作为对照，仍保留工程和检查。只有 P0 可复测、iOS 独立验证和 P1 签名实机验收通过、新 CI 通过、说明移除影响并获用户二次确认后，才在 P2 退出旧目标。此后本决策替代以下 macOS 条款。iOS 继续采用 SwiftUI、原有材质、Swift 生成链和离线 Diff。

## 决策与取舍

1. **技术栈**。Electron Main 管理单实例与单主窗口。隔离、沙盒化的 Renderer 使用 React，禁用 Node 集成，Preload 仅提供类型化意图和快照。Main 校验来源、参数、目标及权限。差异和预览在同一沙盒内渲染。
2. **重审 Electron**。取消局部系统玻璃和双端共用 Swift 运行时的目标后，统一桌面组件、输入和差异渲染能减少跨视图桥接。双端改为共享 `@koto/protocol` 与 `@koto/design-tokens`。代价是两套同步实现，需要共享回放样本验证行为。
3. **模块边界**。Main 通过 `@koto/client-core` 复用 `@koto/transport`，连接、时钟、存储可注入。桌面摆脱 KotoCore、Swift KotoDesign、SwiftTerm、Textual 和 WKWebView，直接集成差异渲染与 xterm。PTY 仍归 Machine。保留 [ADR 0008](0008-wire-protocol-and-realtime-sync-engine.md) 的分层定序和 [ADR 0011](0011-session-scoped-ade-workbench.md) 的会话实际工作目录约束。
4. **双路与托管**。Main 独占回环发现和 Hub 连接，识别本机后从 Hub 排除本机，断线只冻结受影响范围的写入。纯远程模式不启动本机服务。Main 仅通过薄原生适配器管理 `SMAppService.agent`、无弹窗权限探测及浏览器枚举和必要的指定应用打开。优先 N-API，实测不兼容才改包内 Swift Helper。退出窗口或应用不终止后台 Machine。服务归属与排空遵循 [ADR 0009](0009-self-hosted-deployment-and-multi-machine-operations.md)。
5. **视觉**。独立 React KotoDesign 使用共享语义令牌、实色表面和细边，移除 Liquid Glass，保留工作台布局、停靠和操作路径。iOS 视觉不受影响。
6. **凭证与分发**。全新引导与配对，Main 以 `safeStorage` 加密并仅向当前用户开放密文读写，禁止同步密钥或读取旧客户端凭证。解密失败保留项目并重新配对。应用保持非沙盒 Developer ID、Hardened Runtime、嵌套签名与公证，Renderer 仍启用沙盒。Electron 接管用户明确发起的更新，取代 Sparkle，禁止静默或 Hub 触发。
7. **平台范围**。取消桌面绑定 macOS 26 的决定。13.5 仅是当前打包候选，最低版本还需在对应系统核验 Electron、原生桥、内嵌载荷、签名和注册。其他桌面系统不在本期。

## 验证与生效

[桌面检查](../../.github/workflows/desktop.yml) 独立于 Apple 无 Node 检查。保留 TS 与生成物零漂移、四个 Swift 包、iOS 模拟器和 TestFlight 归档演练。P2 移除前后均须在干净检出复验。任一环节失败即暂停合入。自动化无法代替签名安装、系统权限、常驻和用户实操。P3 验收后才可自用，P6 另行判定发布。
