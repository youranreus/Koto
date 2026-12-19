# 桌面 CI 接入与旧目标退出条件

> 本文记录当时的验证结果。Swift 桌面目标及归档入口已移除，当前工程状态见 [M9 切换记录](../migration/koto-desktop-m9.md)。

[#100](https://github.com/youranreus/Koto/issues/100) 的准备工作。2026-12-15 在 macOS 27.2.1 arm64、Node 26.15.0、pnpm 12.29.0 上，在独立归档验证后，将组件、回放和 CI 增量合到含 #99 修复的 `2399c60` 上。下表记录合入增量后的本机复测，审查后的最终结果单列。

## 与工作流相同的本地检查

在 macOS 仓库根目录用物理路径执行，首次需要下载 Electron 45.7.0。

```sh
pnpm install --frozen-lockfile
pnpm --filter @koto/desktop typecheck
pnpm exec vitest run apps/desktop/src packages/transport/src/cursors.test.ts --maxWorkers=2
pnpm --filter @koto/desktop package:mac
pnpm --filter @koto/desktop smoke:package
```

| 样本与操作 | 预期与实测 |
| --- | --- |
| 锁定依赖并重新打包 | 成功生成 KotoMac.app，测试样本的 app.asar SHA-256 为 `f9f5003e1dd81394b117c7b11500cff0655eea379c0007ecdbbd001dfb707900` |
| IPC、原生适配与传输层游标 | 35 项通过。检查非法来源、参数、重复帧、缺口和纪元不符时的拒绝与游标保持 |
| stock Electron 在临时配置下加载包内 ASAR | 实际 Preload 只暴露读取本机状态，拒绝非法参数，Renderer 禁止直接访问文件与网络，第二进程退出且仍只有原窗口。独立沙盒自检确认 Main 拒绝了非法参数 |
| 真实 IPC 检查完成后，由测试进程替换状态响应，依次点击两次「重新检查」 | 界面依次显示「等待批准」「已启用」，磁盘、自动化与浏览器三行也与样本相符。脚本未打入包，不操作系统服务 |
| 全仓类型检查、lint 与两 worker 测试 | 全仓 520 项通过、1 项跳过，类型和 lint 通过 |

## 审查后补测

基于 `2b2ddf9`，本机用同一份包复核了临时签名与六项 Fuse 设置，严格深度验签通过。状态回放用原版 Electron 加载 ASAR，两个刷新动作各消费一次样本。额外注入第三次读取时，原脚本误判通过，修复后以实际调用 3 次、预期 2 次失败。正常回放及沙盒自检均通过。

## #100 最终提交 363f07c

2026-12-15 本机干净检出通过冻结安装、打包、ASAR 烟测、严格深度验签、全仓测试和生成物零漂移检查。结果保存在 `~/Library/Application Support/KotoMigration/P1/20261215-363f07c/`。本机验证了非托管环境会拒绝直接启动包内程序，未启动同身份应用。

同日 [GitHub Desktop 运行 49533456965](https://github.com/youranreus/Koto/actions/runs/49533456965) 在托管 Mac 上全部通过。除类型、IPC、回放、打包及 ASAR 检查外，[Desktop 工作流](https://github.com/youranreus/Koto/blob/4396a8f/.github/workflows/desktop.yml) 验证了 ad hoc 签名、严格深度验签和 Fuse 设置，直接启动 `Contents/MacOS/KotoMac --koto-test-sandbox`，进程在 35 秒内以 0 退出且输出 `Koto sandbox passed`。该结果仅对应 `363f07c`，后续提交与 Developer ID 安装、授权仍须分别验证。

工作流配置为集成分支和 master 推送及 PR 触发桌面和 [TS 与生成物](https://github.com/youranreus/Koto/blob/4396a8f/.github/workflows/ts-and-codegen.yml) 检查。[Apple](https://github.com/youranreus/Koto/blob/4396a8f/.github/workflows/apple.yml) 在上述分支和 PR 保留原路径过滤，新增桌面包、签名脚本和桌面工作流触发条件。此次推送的 Apple 和 TS 与生成物工作流处于手动禁用状态，远端仅有 Desktop 结果。组件回放只证明状态刷新路径，后续还需跨端同步、Storybook 与 Playwright 验收。

## 远端检查已停用

2026-12-15 为节省运行额度，项目保留工作流定义，手动停用了 GitHub Actions 的全部五个工作流。关闭前的 [Desktop 运行 49537789337](https://github.com/youranreus/Koto/actions/runs/49537789337) 对应 `b86a48f`，已通过。后续提交以对应版本的本机测试和构建记录为准，推送不会自动补验。隔离安装、授权和系统服务仍需实机验证。

## 退出旧目标前

按 [#89 对照表](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 逐项核对 [P0 构建](p0-build.md)、[旧版实操](p0-samples.md) 和 [P1 签名与系统服务](p1-native.md)。隔离账户同身份启动、登录服务、权限和常驻须独立留证。等待新 CI 和前置验收通过，再说明删除旧目标、专用资源与归档入口的影响并取得二次确认。之后需重新解析依赖，清理 SwiftTerm 与旧目标相关的测试断言，干净检出复验桌面和 iOS。当前保留 KotoMac 工程及全部既有检查。
