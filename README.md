# Koto
One mind across all your machines.

## 本地验证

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
