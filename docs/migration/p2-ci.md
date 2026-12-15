# 桌面 CI 接入与旧目标退出条件

[#100](https://github.com/youranreus/Koto/issues/100) 的准备工作。2026-12-15 在 macOS 27.2.1 arm64、Node 26.15.0、pnpm 12.29.0 上，在独立归档验证后，将组件、回放和 CI 增量合到含 #99 修复的 `2399c60` 上，以下记录合入增量后的本地复测。最终提交的干净检出、托管 runner 与 P2 放行仍需单独记录。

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

[Desktop 工作流](../../.github/workflows/desktop.yml) 还在 GitHub 托管的临时 Mac 上直接启动包内的 `Contents/MacOS/KotoMac --koto-test-sandbox`。打包器翻转 Fuse 后重新做 ad hoc 签名，工作流检查签名类型、严格深度验签并回读 Fuse。要求进程 35 秒内以 0 退出且输出 `Koto sandbox passed`，该步骤限时 2 分钟。本机已验证非托管环境会拒绝此入口，未启动同身份应用。托管启动结果待工作流实测，Developer ID 安装与授权另行验收。

集成分支和 master 推送及 PR 均运行桌面和 [TS 与生成物](../../.github/workflows/ts-and-codegen.yml) 检查。[Apple](../../.github/workflows/apple.yml) 在上述分支和 PR 保留原路径过滤，新增桌面包、签名脚本和桌面工作流触发条件。组件回放只证明状态刷新路径，后续还需跨端同步、Storybook 与 Playwright 验收。

## 退出旧目标前

按 [#89 对照表](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 逐项核对 [P0 构建](p0-build.md)、[旧版实操](p0-samples.md) 和 [P1 签名与系统服务](p1-native.md)。隔离账户同身份启动、登录服务、权限和常驻须独立留证。等待新 CI 和前置验收通过，再说明删除旧目标、专用资源与归档入口的影响并取得二次确认。之后需重新解析依赖，清理 SwiftTerm 与旧目标相关的测试断言，干净检出复验桌面和 iOS。当前保留 KotoMac 工程及全部既有检查。
