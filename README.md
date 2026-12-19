# Koto

> macOS 客户端由 `apps/desktop` 下的 Electron 和 React 构建，产物仍为 `KotoMac.app`。Xcode 工作区仅保留 SwiftUI 的 [KotoIOS](docs/release/apple-delivery.md)。[桌面切换记录](docs/migration/koto-desktop-m9.md)列出了复验结果与发布前待办。
One mind across all your machines.

## 本地验证

日常编辑和提交不自动跑测试。推送前由 Agent 执行 `pnpm check`，直接使用 Git 时需自行运行。正式发布用 `pnpm release 1.0.0`，会重新执行 `pnpm verify` 并准备 GitHub 草稿。仅在本机体验用 `pnpm build:dmg`。参见[桌面发布说明](docs/release/desktop.md)。

使用 Node 26 和 pnpm 12.29.0，在仓库根目录执行 `pnpm install --frozen-lockfile`。首次运行浏览器测试前执行 `pnpm --filter @koto/desktop exec playwright install chromium`。

| 命令 | 适用场景 |
| --- | --- |
| `pnpm test` | 全仓 Vitest，包含桌面测试 |
| `pnpm test:desktop` | 仅运行 Desktop 包的 Vitest |
| `pnpm test:browser` | 依次运行 Desktop 和 Design 的 Chromium 交互测试 |
| `pnpm test:smoke` | 在图形桌面启动 Electron，检查窗口、IPC 与沙盒 |
| `pnpm test:all` | 依次执行类型检查、Lint、全仓 Vitest、浏览器交互和 Electron 冒烟，失败即停止 |

只改一个包时，可单独运行 `pnpm --filter @koto/desktop test:browser` 或 `pnpm --filter @koto/design test:browser`。默认无需模型、签名或发布凭证。参见 [M0 测试范围和复测记录](docs/migration/electron-m0.md)。

## 本地开发与组件审查

在 Node 26 与 pnpm 12.29.0 下，可使用以下根级命令启动本地模拟开发环境（默认不连接日常本机后台服务）：

| 命令 | 说明 |
| --- | --- |
| `pnpm dev:desktop` | 一键启动本地开发首页与 Electron 模拟窗口（两端共用 React 渲染器与初始模拟场景） |
| `pnpm dev:web` | 仅启动本地开发首页、整窗模拟场景、React 组件审查页与冻结原型服务 |
| `pnpm dev:electron` | 单独启动 Electron 模拟窗口（若本地开发服务已在运行则自动附着） |

默认地址为 `http://127.0.0.1:5173/`（可通过 `KOTO_DEV_PORT` 或 `-- --port=<端口>` 指定，传入 `-- --no-open` 可跳过自动打开浏览器）。停止命令（`Ctrl+C`）后会正常退出本次启动的全部开发进程。参见 [M1 开发环境交付记录](docs/migration/electron-m1.md)。

## 在 Mac 上试用 Koto

- `pnpm dev:koto` 启动支持热更新的 **Koto Dev** 和隔离的本机后台服务。首次启动会在 `apps/desktop/dist/dev` 缓存专用 Electron 副本。使用 `pnpm dev:koto --harness=test --instance=demo` 可体验测试智能体。
- `pnpm build:koto` 生成本机签名的 **Koto**，内含原生模块、Node 26 和本机后台服务。需要 Xcode 工具链和 Koto 团队的 Developer ID Application 签名身份。若有多个匹配项，请设置 `DEVELOPER_ID_APPLICATION`。构建结束会自动验证签名和沙盒，不会公证、安装或注册服务。
- 在仓库根目录执行 `open apps/desktop/dist/KotoMac.app` 即可脱离开发服务器运行。打包版会连接日常本机服务，使用真实项目和会话。首次启用应用托管需要安装至 `/Applications/KotoMac.app`。已有旧版时，试用期间请保留原安装与服务。
- 若只需验证桌面界面，可用 `pnpm --filter @koto/desktop package:mac` 生成临时签名包。该命令会覆盖同一构建目录中的完整应用，不包含原生模块和后台服务。

开发版与独立版共用 `apps/desktop/src/desktop/desktop.tsx`。独立版首次启动可能先显示初始设置，可从 macOS 菜单「Koto → 设置…」重新配置服务。构建会在隔离环境检查新版桌面是否实际渲染。旧界面仅供回归测试使用。
