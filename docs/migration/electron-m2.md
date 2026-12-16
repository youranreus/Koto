# Electron M2 可交互模拟场景交付记录

2026-12-16 在 macOS arm64、Node 26.15.0、pnpm 12.29.0 下，基于 `feat/electron-dev-environment` 完成 [#128](https://github.com/youranreus/Koto/issues/128)（承接 [#125](https://github.com/youranreus/Koto/issues/125) 用户故事 11–16）。

## 复现命令与体验地址

以下命令均运行在本地离线模拟模式，全程无需本机后台服务（Machine），不调用真实模型、不执行真实系统命令，也不访问日常用户数据：

| 命令 | 作用 |
| --- | --- |
| `pnpm dev:desktop` | 一键启动浏览器本地首页与 Electron 模拟窗口（默认场景 `default`） |
| `pnpm dev:desktop -- --scenario=approval --theme=dark` | 以指定模拟场景与主题同时启动浏览器与 Electron 模拟窗口 |
| `pnpm dev:web` | 仅启动浏览器模拟服务（`web:mock`） |
| `pnpm dev:electron -- --scenario=workbench --theme=dark` | 单独启动 Electron 模拟窗口（`desktop:mock`）并加载指定场景与主题 |

支持参数与环境变量：可通过 `--scenario=<场景>` / `KOTO_DEV_SCENARIO`、`--theme=<light|dark|system>` / `KOTO_DEV_THEME`、`--port=<端口>` / `KOTO_DEV_PORT` 指定启动配置。

默认体验地址（端口 `5173`）：

- 本地开发首页：`http://127.0.0.1:5173/`（列出全部 6 个可交互模拟场景的浅/深色直达链接；Electron 在线时可一键「同步到 Electron」）
- 日常工作台（多项目切换、新建会话与流式回复）：`http://127.0.0.1:5173/app?scenario=default&theme=light`
- 流式回复中（进入即流式输出，便于测试停止、重置隔离与重放）：`http://127.0.0.1:5173/app?scenario=streaming&theme=light`
- 权限审批与拒绝：`http://127.0.0.1:5173/app?scenario=approval&theme=light`
- 离线编辑与重连：`http://127.0.0.1:5173/app?scenario=offline&theme=dark`
- 发送失败与重试：`http://127.0.0.1:5173/app?scenario=failure&theme=light`
- 工作台文件、Diff 与终端：`http://127.0.0.1:5173/app?scenario=workbench&theme=dark`

在浏览器 `/app` 与 Electron 模拟窗口底部均提供可折叠的「模拟场景控制栏」，可直接切换场景、切换浅/深色/跟随系统、点击「重置」或「重放」，并实时同步 URL 参数与「复制链接」。

## 实现要点

- **共享模拟场景引擎（`apps/desktop/dev/mock-scenarios.ts`、`apps/desktop/dev/mock-bridge.ts`）**：浏览器（`web:mock`）、Electron（`desktop:mock`）与 Playwright 用例共用同一套 `createMockScenarioController` / `DesktopBridge` 模拟实现，集中管理状态修订号（单调递增 `revision`）、状态代次（`generation` / `targetKey`）、定时器注册表与订阅清理。
- **防串写与可重放**：每次切换场景、重置或重放都会递增 `generation` 与 `revision` 并立即清理旧定时器，确保流式回复中途重置或切换后，旧订阅与延迟事件不会写回新场景；重放可稳定恢复同一起始状态与流式过程。
- **双端一致的模拟能力**：完整覆盖切换项目、新建会话、发送与追问流式回复、中断停止、权限审批允许/拒绝、离线编辑与重连保留草稿、发送失败重试/丢弃，以及嵌套模拟文件树与全文搜索、模拟 Git 变更审阅（查看、暂存/取消暂存/丢弃/提交/分支对比）和交互式模拟终端输出（支持 `help` / `ls` / `pwd` / `git status` / `pnpm test` / `clear` 及预设脚本，不调用真实系统进程）。
- **Electron 模拟 IPC 与生产隔离**：`apps/desktop/dev/dev-ipc.ts`、`preload.ts`、`main.ts` 仅用于本地开发模拟窗口，保持 `sandbox: true`、`contextIsolation: true`、`nodeIntegration: false` 与主帧来源校验，不侵入正式构建产物 `apps/desktop/dist/app`。

## 实测结果

### 1. 双端一致性实测（Browser + Electron `desktop:mock`）

在真实 Electron 无头模拟窗口（CDP 附着）与 Chromium 浏览器同时加载 `http://127.0.0.1:<port>/app?scenario=approval&theme=dark` 实测通过：

- **同一起始状态与交互路径**：两端均以深色主题进入「运行模拟验证命令」权限卡片，依次完成「允许本次」流式回复 → 「重放」恢复审批卡片 → 「拒绝」路径，结果一致。
- **首页联动导航与工作台联验**：通过 `/__koto_dev/electron/navigate` 同步切换 Electron 窗口至 `workbench` + `dark`，核验右侧 Diff 变更审阅展示 2 个模拟变更文件、切换文件页签读取 `README.md` 正文、底部模拟终端经由 Electron IPC 展示初始输出并响应 `ls` 模拟命令。
- **流式回复中途切换隔离**：在 Electron 中切换至 `streaming` 后中途切换至 `offline`，等待超过全部旧定时器周期后确认无任何旧流式内容写回；发送 `SIGINT` 后 runner 以退出码 `0` 正常退出。

### 2. 全量工程验证

执行 `pnpm test:all` 退出码为 `0`：

| 检查项 | 结果 |
| --- | --- |
| `pnpm typecheck` | 通过（全仓 workspace 包及根目录） |
| `pnpm lint` | 通过（552 个文件） |
| `pnpm test` | 1080 通过，1 跳过（167/168 测试文件通过，含 `apps/desktop/dev` 共 5 文件 23 项测试） |
| `pnpm test:browser` | Desktop 93 通过（含新增 `browser/mock-scenarios.spec.ts` 7 项与 `dev-environment.spec.ts` 3 项）；Design 19 通过 |
| `pnpm test:smoke` | Electron 正式构建启动、IPC、凭据隔离与沙盒检查全部通过 |

## 已知缺口与后续阶段

- **真实本机后台服务联调（留待 M3 · #129）**：当前全部交互由内存中的模拟场景驱动，不连接外部独立开发后台服务，也不验证跨进程重启持久化、测试智能体联调或脱敏诊断面板，留待 M3 建设。
- **既有独立 Playwright 夹具**：`apps/desktop/browser/` 中部分历史专项用例（如 `diff-review.spec.ts`、`terminal-dock.spec.ts` 等细粒度边界测试）仍保留各自最小夹具以免扩大改动面；M2 新增的全路径端到端交互用例统一复用共享 `DesktopBridge` 模拟场景。
- **验收状态**：已于 2026-12-16 完成双端视觉实拍核验（同步修复开发首页卡片标题/按钮对齐与变更审阅 Diff 跟随 `html[data-theme]` 深色主题）并由用户验收通过，可推进至 M3（#129）。
