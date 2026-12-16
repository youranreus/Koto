# Electron M3 独立 Machine 真实联调与恢复交付记录

2026-12-16 在 macOS arm64、Node 26.15.0、pnpm 12.29.0 下，基于 `feat/electron-dev-environment` 完成 [#129](https://github.com/youranreus/Koto/issues/129)（承接 [#125](https://github.com/youranreus/Koto/issues/125) 用户故事 17–22）。

## 复现命令与体验地址

以下命令均运行在独立隔离目录（默认 `.koto-dev/instances/<实例名>`），**严禁回退日常 `~/.koto` 或日常 `Koto Desktop` 数据目录**，本阶段**无须启动真实 Hub**：

| 命令 | 作用 |
| --- | --- |
| `pnpm dev:machine` | 启动独立外部 CLI 开发后台服务（默认实例 `default`，默认使用可重复的**测试智能体**，不调用真实模型） |
| `pnpm dev:connect` | 启动本地开发首页与 Electron 独立联调窗口（`desktop:dev`），仅连接所选隔离实例的外部 CLI 后台服务 |
| `pnpm dev:reset` | 显式重置当前所选开发实例的桌面持久数据、Machine 数据与日志，不影响其他开发实例与日常数据 |
| `pnpm dev:machine -- --instance=alt` | 启动第二套完全隔离的外部 CLI 开发后台服务（可与 `default` 并行验证隔离与重置） |
| `pnpm dev:connect -- --instance=alt` | 将 Electron 独立联调窗口连接到第二套隔离实例 `alt` |
| `pnpm dev:reset -- --instance=alt` | 仅重置隔离实例 `alt`（如需一并重置隔离项目目录可追加 `--include-workspace`） |
| `pnpm dev:machine -- --harness=real` | **由用户显式启用真实智能体**，在隔离目录与隔离项目里亲验一次真实编码任务（自动化不触发） |

支持参数与环境变量：可通过 `--instance=<名称>` / `KOTO_DEV_INSTANCE`、`--data-dir=<目录>` / `KOTO_DEV_DATA_DIR`、`--workspace=<项目目录>` / `KOTO_DEV_WORKSPACE`、`--harness=test|real` / `KOTO_DEV_HARNESS`、`--port=<端口>` / `KOTO_DEV_PORT` 统一指定开发实例配置。

默认体验地址（端口 `5173`）：

- 本地开发首页与轻量诊断：`http://127.0.0.1:5173/`（实时展示当前模式、版本、窗口与沙盒、IPC 统计、独立开发后台服务状态、Hub 状态、会话同步、智能体可用性与脱敏日志）
- 诊断 JSON 接口：`http://127.0.0.1:5173/__koto_dev/diagnostics`
- Electron 独立联调窗口：通过 `pnpm dev:connect` 自动打开，加载同一份 Vite React Renderer（`http://127.0.0.1:5173/app`），底层使用生产 `DesktopWorkspace`、`DesktopProfile`、`TerminalOutput`、`koto-preview` 与正式 `readDiscovery` 发现校验规则。

## 实现要点

- **统一隔离配置与防回退发现（`apps/desktop/dev/dev-instance.ts`、`apps/desktop/dev/dev-reset.ts`）**：Main 启动前统一选定开发实例配置、发现目标（`machine-home`）、桌面持久目录（`desktop-data`）、隔离项目工作目录（`workspace`）与日志目录（`logs`）。发现阶段直接复用正式 `readDiscovery(config.discoveryHome)` 权限与归属规则；当开发实例不存在或未启动时立即停止连接并明确报错，绝不回退到日常 `~/.koto`，并在启动与重置前断言路径不与日常主目录或日常 `Koto Desktop` 目录重叠。
- **独立外部 CLI Machine 与测试智能体（`apps/desktop/dev/dev-machine.ts`、`apps/desktop/dev/dev-test-harness.ts`）**：作为独立进程以 `managedBy: "cli"` 启动真实 `MachineDaemon`（`autoConnectHub: false`），默认注入可重复的测试智能体（`dev-test-model`），支持创建会话、流式输出、工具调用事件、权限审批（允许 / 拒绝）、真实写入隔离项目 `src/demo.ts` 以产生真实 Git Diff，以及跨重启 `resumeSession` 恢复；传入 `--harness=real` 时卸载测试适配器，按同一隔离目录启用真实智能体供用户显式亲验。
- **Electron `desktop:dev` 运行时（`apps/desktop/dev/dev-main.ts`、`apps/desktop/dev/dev-preload.ts`、`apps/desktop/dev/runner.ts`、`apps/desktop/dev/app-entry.tsx`）**：复用生产 `src/preload.ts` 与 `DesktopWorkspace`，保持 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false` 与主帧来源校验，不侵入正式构建产物 `apps/desktop/dist/app`。同时统一接管 `runner.ts` 的 `SIGTERM` 信号处理，确保 Vite 不会在 Electron 清理完成前提前退出。
- **轻量开发诊断与严格脱敏（`apps/desktop/dev/dev-diagnostics.ts`、`apps/desktop/dev/vite-server.ts`、`apps/desktop/dev/home-entry.tsx`）**：提供实时 SSE 诊断通道与日志脱敏器（过滤 Bearer Token、Authorization、Cookie、API Key、配对码与 JSON 密钥字段），在开发首页集中呈现 9 类诊断信息与脱敏日志，不依赖真实 Hub。

## 实测结果

### 1. 真实 Electron `desktop:dev` + 独立外部 CLI Machine 进程级联验

在隔离临时目录下分别启动真实 `node apps/desktop/dev/dev-machine.ts`、`node apps/desktop/dev/runner.ts --mode=dev` 与 `node apps/desktop/dev/dev-reset.ts` 实测通过：

- **缺失开发实例严禁回退**：仅启动 `runner.ts --mode=dev` 且未启动开发 Machine 时，诊断接口回报 `mode: "desktop:dev"`、`machine.connected: false`、`machine.fallbackBlocked: true`，并明确停止连接且不回退日常实例；`SIGTERM` 退出码为 `0`。
- **双隔离实例并行与脱敏校验**：同时启动独立外部 CLI Machine A 与 B，Electron `desktop:dev` 仅连接指定实例 A（核对 `machine.pid === machineA.pid`、`managedBy: "cli"`、`window.sandbox: true`、`window.contextIsolation: true`、`ipc.originChecked: true`、`hub.required: false`、`codex` 测试智能体可用、`ipcCalls >= 2`）；核查诊断响应与 `logs/desktop-main.log` 均不包含 `daemon.json` 中的认证令牌。
- **定向重置隔离**：停止实例 A 后执行 `dev-reset.ts` 重置实例 A，确认实例 A 的 `desktop-data`、`machine-home/.koto` 与 `logs` 全部清理，同时实例 B 仍正常运行且数据完好无损。

### 2. 双实例重启持久化、审批/拒绝、文件、Diff 与 User Terminal 联验

`apps/desktop/dev/dev-machine.test.ts` 使用两套隔离目录 + 真实 `MachineDaemon` + 生产 `DesktopWorkspace` 跑通全链路：

- 完成项目注册、会话创建、权限审批（允许后真实修改隔离仓库 `src/demo.ts`；实例 B 验证拒绝审批后文件内容不变）。
- 通过真实 `workspace.files` 读取 `src/demo.ts`，通过真实 `workspace.diff` 核对 Git Diff，通过真实 `workspace.terminal` 启动 PTY 执行 `pwd` 并核对输出等于隔离项目实际工作目录。
- 重启 `DesktopWorkspace` 与 `MachineDaemon` 后核对首次引导完成态、编辑器偏好（`cursor`）、执行权限策略（`approval-required`）、未发送草稿、工作台右侧 Diff 布局全部保留，且追问经由 `resumeSession` 恢复成功。
- 运行中执行重置被安全拒绝；停止并重置实例 A 后实例 B 状态完全不变。

### 3. 全量工程验证

执行 `pnpm test:all` 退出码为 `0`：

| 检查项 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过（全仓 workspace 包及根目录） |
| `pnpm lint` | 通过（562 个文件，0 错误） |
| `pnpm test` | 1094 通过，1 跳过（170/171 测试文件通过，含 `apps/desktop/dev` 共 8 文件 37 项测试） |
| `pnpm test:browser` | Desktop 94 通过（含新增首页轻量诊断与脱敏日志用例）；Design 19 通过 |
| `pnpm test:smoke` | Electron 正式构建启动、IPC、凭据隔离与沙盒检查全部通过 |

## 已知缺口与用户亲验步骤

- **隔离项目真实编码亲验（需用户手动执行）**：按 #129 验收要求，自动化测试不触发真实模型。请用户使用以下两步在隔离项目中显式选择真实智能体亲验一次编码任务，核对实际文件修改、会话记录以及日常 `~/.koto` / 日常 `Koto Desktop` 数据未受影响：
  1. 终端 1：`pnpm dev:machine -- --instance=real-check --harness=real`
  2. 终端 2：`pnpm dev:connect -- --instance=real-check --harness=real`
  3. 体验完成后停止上述两个进程，如需清理可运行 `pnpm dev:reset -- --instance=real-check --include-workspace`。
- **日常实例模式与 Hub 双路联调（留待后续阶段）**：日常实例模式（`desktop:live`）及 Hub 双路实机联调不在本期范围，待 M3 用户体验确认后再另行推进。
- **提交与合入状态**：本阶段改动已独立提交在 `feat/electron-dev-environment` 分支，暂不合入主分支，待用户确认体验后推进下一阶段。
