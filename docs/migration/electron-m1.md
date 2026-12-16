# Electron M1 双端开发与组件审查交付记录

2026-12-16 在 macOS arm64、Node 26.15.0、pnpm 12.29.0 下，基于 `feat/electron-dev-environment` 完成 [#127](https://github.com/youranreus/Koto/issues/127)（承接 [#125](https://github.com/youranreus/Koto/issues/125) 用户故事 5–10）。

## 复现命令与体验地址

以下命令均默认运行在本地模拟模式，不连接日常本机后台服务，不调用真实模型或执行本地命令：

| 命令 | 作用 |
| --- | --- |
| `pnpm dev:desktop` | 一键启动 Vite 本地开发首页（默认自动打开浏览器）与 Electron 模拟窗口，并监听 Main/Preload 变更自动重启 |
| `pnpm dev:web` | 仅启动浏览器端本地开发服务（`web:mock`） |
| `pnpm dev:electron` | 单独启动 Electron 模拟窗口（`desktop:mock`）；若本地开发服务已在目标端口运行则自动附着 |

支持参数与环境变量：可通过 `KOTO_DEV_PORT` 或 `-- --port=<端口>` 指定端口，传入 `-- --no-open` 或 `KOTO_DEV_NO_OPEN=1` 跳过自动打开浏览器。按 `Ctrl+C` 停止命令后，本次启动的开发进程会正常退出。

默认体验地址（端口 `5173`）：

- 本地开发首页：`http://127.0.0.1:5173/`（实时展示 Electron 连接状态与在线窗口数）
- 整窗应用场景：`http://127.0.0.1:5173/app`（与 Electron 模拟窗口共用同一 React 渲染器与初始模拟场景）
- React 组件审查页：`http://127.0.0.1:5173/review`（支持浅色 / 深色 / 跟随系统切换；基础控件示例来自 `@koto/design/examples` 并与 Storybook 共享，桌面组合直接引入 `apps/desktop/src/onboarding.tsx`）
- 组件原型（冻结对照）：`http://127.0.0.1:5173/prototypes/koto-design.html`
- 整窗原型（冻结对照）：`http://127.0.0.1:5173/prototypes/swiftui-97-prototype.html`

## 实测结果

### 1. 冷启动、热更新、Main/Preload 重启与退出

- **一键双端启动与隔离**：运行 `node dev/runner.ts --mode=both` 后，本地首页 `/__koto_dev/status` 实时显示 Electron `已连接`（窗口数 `1`）；Electron 窗口使用临时隔离 `userData` 目录，加载 `http://127.0.0.1:<port>/app` 并保持 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false` 及主帧来源校验，两端呈现同一份初始模拟场景。
- **Vite + React Fast Refresh + CSS 热更新**：修改共用基础控件 `packages/design/src/index.tsx`（`Button`）与 `packages/design/src/controls.module.css` 后，浏览器 `/app`、浏览器 `/review` 与 Electron 模拟窗口均在无整页刷新的情况下即时生效，`/review` 上已切换的开关状态得以保留；还原改动后三端同步回退。
- **esbuild 监听与重启**：在 `--mode=both` 与单独启动的 `--mode=electron` 下修改 `apps/desktop/dev/preload.ts` / `apps/desktop/dev/main.ts` 后，esbuild 增量重编并自动重启 Electron 模拟窗口（PID 变更）且首页恢复 `已连接`（正式 `src/main.ts` / `src/preload.ts` 保持生产隔离，不接入模拟窗口）。
- **分别启动与正常退出**：先运行 `--mode=web`（首页显示 `未连接`），再运行 `--mode=electron` 自动附着同一开发服务（首页转为 `已连接`）；停止 Electron 后首页恢复 `未连接` 且浏览器服务保持可用；发送 `SIGINT` 停止命令后，runner 以退出码 `0` 退出，Electron 进程完全终止且开发端口释放。
- **正式包隔离**：执行 `pnpm --filter @koto/desktop build` 后核查 `apps/desktop/dist/app/`，确认仅包含生产入口与资源，未引入任何开发入口、模拟桥接或审查页代码。

### 2. 全量工程验证

执行 `pnpm test:all` 退出码为 `0`：

| 检查项 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过（全仓 10 个 workspace 包及根目录） |
| `pnpm lint` | 通过（548 个文件） |
| `pnpm test` | 1072 通过，1 跳过（167/168 测试文件通过，含新增 18 项设计包与桌面开发环境测试） |
| `pnpm test:browser` | Desktop 86 通过（含新增 3 项开发首页、整窗、审查页与原型测试）；Design 19 通过（Storybook 复用 `@koto/design/examples`） |
| `pnpm test:smoke` | Electron 正式构建启动、IPC、凭据隔离与沙盒检查全部通过 |

## 已知缺口与后续阶段

- **交互模拟范围（留待 M2 · #128）**：M1 仅提供单份初始模拟场景用于打通双端渲染、热更新与基础操作；多场景链接切换、流式回复、审批/拒绝、离线编辑、失败重试、重置防串写及文件/Diff/终端模拟输出将在 M2 补齐。
- **真实本机后台服务联调（留待 M3 · #129）**：当前默认仅运行模拟模式，不连接外部开发后台服务，也不提供真实日志与诊断面板，留待 M3 建设。
- **视觉体验确认**：本次已通过浏览器与 Electron 自动化实测，界面实际观感、浅深色细节及本地一键启动手感仍需用户实机体验确认后再推进下一阶段。
