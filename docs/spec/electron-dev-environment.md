# Electron 本地开发与体验环境

[总规格 #125](https://github.com/youranreus/Koto/issues/125) 已完成 M0 至 M3 的开发环境交付。承接 [#97](https://github.com/youranreus/Koto/issues/97)，遵循 [ADR 0016](../adr/0016-electron-macos-client.md) 与 [ADR 0017](../adr/0017-desktop-development-and-review.md)。本阶段使用现有界面验证开发链路。UI 重建、日常实例接入、Hub 双路实机联调和发布验收另行推进。

交付记录见 [M0 测试基线](https://github.com/youranreus/Koto/blob/a9fd9b752ea1edb9f1b0b939af397da44ccccd2e/docs/migration/electron-m0.md)、[M1 双端开发](https://github.com/youranreus/Koto/blob/a9fd9b752ea1edb9f1b0b939af397da44ccccd2e/docs/migration/electron-m1.md)、[M2 模拟交互](https://github.com/youranreus/Koto/blob/a9fd9b752ea1edb9f1b0b939af397da44ccccd2e/docs/migration/electron-m2.md) 和 [M3 本机联调](https://github.com/youranreus/Koto/blob/a9fd9b752ea1edb9f1b0b939af397da44ccccd2e/docs/migration/electron-m3.md)。新版桌面进度见 [Koto Desktop 实装](electron-desktop-integration.md)。

## 原交付计划

以 `6068257` 为起点，保留原分支，在 `feat/electron-dev-environment` 上按 M0 至 M3 顺序独立提交，暂不合入主分支。一个总 Spec 对应四张子票。每阶段交付复现命令或体验地址、实测结果和已知缺口，用户体验确认后继续下一阶段。

截至 2026-12-18，新版桌面和共用组件位于 `apps/desktop/src/desktop` 与 `apps/desktop/src/design`。开发入口和模拟桥保留在 `apps/desktop/dev`。

## M0 测试精简与工程基线

- 先记录 Desktop、Design 现有测试及失败项。移除截图套件、基线比较、纯视觉脚本、精确样式断言和重复主题遍历。失败诊断可保留截图。
- 按行为去重。混合用例保留引导、中文组词、草稿与焦点恢复、只读比较禁止写入、终端无损切换等独有行为。保留 IPC、权限、凭证、协议、去重、数据隔离与恢复验证。其他模块后续按重复行为复核。
- 在仓库根目录提供下列入口。日常运行受改动影响的测试，阶段交付执行完整工程验证。签名、公证和真实模型调用独立执行。

| 目标命令 | 覆盖范围 |
| --- | --- |
| `pnpm test` | 核心 Vitest |
| `pnpm test:desktop` | 桌面 Vitest |
| `pnpm test:browser` | Desktop 与 Design 的关键浏览器交互 |
| `pnpm test:smoke` | Electron 启动、窗口与沙盒 |
| `pnpm test:all` | 类型检查、Lint、核心测试、浏览器交互与冒烟 |

验收时列明删除和合并的行为、保留位置、前后结果及既有失败。核对 CI 和脚本引用，确保无失效入口，产品行为不变。

## M1 双端开发与组件审查

- 使用 Node 26 和仓库锁定的 pnpm 版本。提供一条命令启动本地首页和 Electron 模拟窗口，另可单独启动浏览器或桌面。默认不接触日常 Machine。
- 用同一份初始场景验证两端加载同一 React Renderer。修改 React 与 CSS 时两端热更新；修改 Main 或 Preload 后开发进程重启。保留正式构建、沙盒和 IPC 来源校验。
- 首页可直达设计系统、完整应用与独立 React 审查页。以真实基础控件和桌面组合各一例验证复用。基础示例随设计包维护，Storybook 与审查页共享示例，桌面组合由 Desktop 引入。

验收时从冷启动到修改同一控件，观察浏览器、Electron 与审查页同步变化。确认停止开发命令后本次启动的进程正常退出。

## M2 可交互模拟场景

浏览器、Electron Mock 和相关 Playwright 测试复用同一组 DesktopBridge 场景。支持按链接选场景和主题，切换、重放及重置。覆盖新建会话、流式回复、审批、离线、失败重试及文件、Diff、终端的模拟输出。

验收时两端分别从同一场景走通交互。流式回复中重置后，旧事件不能写回新场景。全程不依赖 Machine，不执行真实命令或消耗模型额度。

## M3 独立 Machine 真实联调

由 Main 在启动时统一选择开发配置、发现目标、工作目录和日志。开发数据跨重启保留，重置仅作用于明确选定的开发实例。分步联调默认使用测试 Harness，开发首页展示脱敏的连接状态、会话同步、Harness 和日志。

验收时验证建项目、收发消息、审批、文件读取、Diff、终端和重启恢复。用两个隔离目录验证开发实例缺失时停止连接，重置不会改动另一实例。最后由用户显式选择真实 Harness，在独立项目完成一次编码任务，核对实际文件和会话结果。
