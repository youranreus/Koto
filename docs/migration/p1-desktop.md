# #99 桌面窗口和沙盒复测

2026-12-15 在 macOS 27.2.1、arm64、Node 26.15.0 和 pnpm 12.29.0 上，从 `2eb57c5` 加入 P1 桌面入口。Electron 锁定 45.7.0，React 由工作区锁文件解析为 19.3.1。使用物理路径进入检出目录，避免 macOS 上 `/tmp` 和 `/private/tmp` 让 TypeScript 重复解析含私有字段的工作区类型。

## 重跑

在仓库根目录运行以下命令。首次执行打包和启动需要下载 Electron。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm exec vitest run apps/desktop/src --maxWorkers=2
pnpm --filter @koto/desktop package:mac
pnpm --filter @koto/desktop exec electron-fuses read --app dist/KotoMac.app
pnpm --filter @koto/desktop smoke:package
```

`package:mac` 生成 `apps/desktop/dist/KotoMac.app`，声明 `dev.koto.mac` 和 `koto://`。该步骤只准备签名前的应用。13.5 是最低系统候选，尚未在该系统启动验证。后续还需嵌入原生模块和服务载荷并完成正式签名。

## 本轮结果

| 入口和操作 | 预期与实测 |
| --- | --- |
| `src/access.test.ts` 从其他窗口、子框架、已导航或已失效的框架调用，或附带路径、凭证参数 | 拒绝且未调用原生探测，已通过 |
| 向只读资源协议提交 POST、非清单路径、其他来源、编码路径或查询参数 | 返回 403 且不访问文件，页面包含 CSP 和 nosniff，已通过 |
| 读取打包后的 Fuse 配置 | RunAsNode、NODE_OPTIONS、Node 调试和 file 额外权限均关闭，仅允许加载 ASAR，启用内嵌完整性校验，已通过 |
| `scripts/check.cjs` 用原版 Electron 加载包内 `app.asar`，使用空临时配置目录，检查实际窗口和页面 | 沙盒、上下文隔离开启，页面无法访问 Node。仅暴露 `readStatus()`，只返回三类状态和浏览器数量。带参数调用被拒绝，已通过 |
| 从同一页面读取 file URL、发起 HTTPS 请求、弹窗、动态求值 | 两种请求均失败且观察到 `connect-src` 违规事件，弹窗和动态求值被拒绝，已通过 |
| 同配置目录启动第二个 Electron 进程 | 第二进程退出，第一进程收到通知且仍只有原窗口，已通过 |

`smoke:package` 只加载打包的应用代码，原版 Electron 没有原生模块，界面应显示未确定和系统默认。此检查不会启动已安装的 KotoMac，也不会请求注册。隔离账户中签名应用的安装启动、系统权限、服务注册、退出常驻和重开去重仍待实测。以上结果不能放行 P1。

## #99 审查后补测

2026-12-15 在同一构建机用原版 Electron 重跑开发入口和打包 ASAR。常规路径核对「本机后台服务」及浏览器计数的等宽数字样式，带参数调用在 Preload 被拒绝。独立自检进程沿用相同页面、沙盒与 IPC 处理器。两条入口均通过，下列签名安装版操作仍待隔离实测。

仅在[隔离测试 Mac](p1-native.md)安装完成并关闭现有实例后运行以下命令，留存签名、应用校验值、标准输出和退出码。不要混用其他测试参数。

```sh
codesign --verify --deep --strict /Applications/KotoMac.app &&
shasum -a 256 /Applications/KotoMac.app/Contents/Resources/app.asar &&
/Applications/KotoMac.app/Contents/MacOS/KotoMac --koto-test-sandbox
echo "$?"
```

- 仅自检模式下，Preload 将带参数的请求替换为固定的虚构凭据路径。真实 Main 必须记录拒绝且调用方收到失败。原始参数不会透传，不接触真实凭据，不添加 IPC 通道。
- 页面只能看到 `readStatus`，正常结果只含三项状态及浏览器数量，无法访问 Node。读取 `file:///etc/hosts` 和请求 `https://example.invalid` 均须失败，并分别观察到 `connect-src` 违规事件。
- 仅输出 `Koto sandbox passed: IPC, credentials, Node, file, network` 且退出码为 0 才算通过。自检不会注册服务或请求授权，失败、超时或已有实例时不予放行。还需按原生验证记录独立实测单实例、权限与服务生命周期。
