# P4 三种运行方式与恢复联验

对应 [#106](https://github.com/youranreus/Koto/issues/106)、[规格 #97](https://github.com/youranreus/Koto/issues/97) 和 [#89 逐项清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391)。**签名资源联验通过，隔离桌面与 iOS 双端实操待验，P4 暂不放行。**

2026-12-15，在独立检出 `02ab623` 构建一份 Developer ID 签名包，使用 `30fd77c` 的测试脚本首验，复审后用 `631b92d` 在同一份包上重跑。环境为 macOS 27.2.1 arm64、Xcode 27.3、Swift 6.4.4、Node 26.15.0、pnpm 12.29.0、Electron 45.7.0。此包关闭时间戳，未公证，仅供验证。

## 复现和边界

按 [P1 签名流程](p1-native.md)完成打包、沙箱检查、载荷构建、签名和启动器检查。再从仓库根目录执行以下命令。本次在打包冒烟后即移走了开发目录。

```sh
set -eo pipefail
out="$(mktemp -d)"
mv apps/desktop/dist/app "$out/dev"
node tests/desktop-signed.ts 2>&1 | tee "$out/signed-run.log"
pnpm exec vitest run --maxWorkers=1 packages/client-core/src/shared-replay.test.ts tests/client-hub.integration.test.ts tests/client-attachments.test.ts
swift test --package-path apple/Packages/KotoCore -j 2 --filter SharedReplayTests
```

[签名入口](../../tests/desktop-signed.ts)在整组测试前后严格验证深层签名、应用身份及团队。[加载器](../../tests/desktop-machine.ts)检查当前进程确为包内 Node，并从同包导入 Machine。原版 Electron 只加载复制到临时 HOME 的 `app.asar`。本机各场景使用独立配置，双路五次启动共用另一份临时配置。Hub 来自同一检出的服务端源码。联验使用真实 HTTPS、WSS 和回环连接，证书、数据和端口均为临时测试专用。

[旧端样本](p0-samples.md) L58 验证两台 Machine 配对，L64 读取管理方，L45 验证本机排除及审批单次生效，L72 验证附件交付与过期占位。旧端 GUI 没有在本轮重跑。

## 复审修正

初版仅验证第二端独自批准、联网后顺利发送附件，以及停止本机服务时远端仍可用。复审后在测试驱动中增加竞争提交、成功回执丢失、仅关闭回环连接、禁写探测及两条路径分别恢复。生产代码没有改动。两轮均通过深度验签。逐一比对 `app.asar`、包内 Node 与 Machine 入口的 SHA-256，三者均未变化。以下为修正后的结果。

## 验收记录

| 入口和操作 | 预期 | 本次观察 |
| --- | --- | --- |
| 包内启动器使用独立数据目录，再启动竞争实例 | 只有一个服务持有目录 | Machine 1.0.0 报告应用托管，第二实例退出 78，首实例正常退出 0 并移除发现文件 |
| [本机窗口](../../tests/desktop-local.ts)从引导连接应用托管实例，在临时项目发送 `edit this project` | 只用直连，不要求接管，恢复时不重发 | [P3 原有 13 项](p3-signed.md)全部通过，包括渲染崩溃、服务中断、丢回执和九项审批问答。每项去重前只有一次创建、零次追加。允许后独占创建文件，拒绝或取消不落盘 |
| [双路窗口](../../tests/fixtures/dual-ui.cjs)选择仅远程并配对两个同名设备，向 other 发 one，再换错误密钥重启 | 不访问本机服务，保留原会话和草稿 | 配置和显示数据未泄漏配对凭证。直连计数未增加，出现重新配对提示，仍能编辑和添加附件 |
| 删除所选 `offline.txt` 原件，恢复密钥、断网冷启，编辑 `upload offline attachment`，联网后手动发送，Machine 生成成功响应时截断 TLS 并丢弃回执 | 断网禁止发送，重启可读副本，重连不重发 | 远端读到原字节。窗口离线待确认时私有副本仍在，恢复连接后快照中的操作标识与被丢弃的响应对应，附件 ID 与适配器所收一致。确认后副本释放，再次启动只显示一条带附件的消息 |
| 改用外部 CLI，直连 direct 发 alpha，切到 other 时断开 TLS 网关 | 本机不重复，Hub 失联只影响远端 | 远端按钮和 IPC 均禁写，直连成功发送 beta。恢复网关后两台设备都在线，仅一个本机，附件消息、alpha 和 beta 各一条 |
| 恢复网关，隐藏临时 CLI 发现文件后重启，在两台设备的缓存会话分别编辑并直接尝试发送 IPC | 旧身份不能授权，恢复后不自动发送 | 两端发送按钮均禁用，IPC 返回错误且未产生待确认记录。恢复发现文件后两份草稿仍在，未多发请求 |
| 保持 direct 与 Hub 同步，仅断开回环并隐藏发现文件。远端发送 `request permission`，完成后恢复回环 | 本机写入不绕道 Hub，远端仍能工作 | 本机按钮禁用、IPC 拒绝发送。远端成功发起审批，恢复后两台设备均在线，历史去重且本机草稿仍在 |
| 两端处理同一待审批请求。暂缓桌面经 Hub 提交的拒绝，让独立回环端的批准先到 Machine，再交付拒绝 | 两次提交只生效一次，败方得到提示 | 窗口提示「权限请求已在另一台设备处理。」并收卡，仅显示一次允许。快照只含一条裁决，没有待处理请求和活动回合，文件只追加一次。相反顺序另见 [#105 联验](p4-approvals.md) |

[双路驱动](../../tests/desktop-dual.ts)在幂等处理前记录请求，逐条对比 Harness 输入、会话快照和各自的 `result.txt`。direct 仅经直连收到一次创建和一次追加，文件依次为 alpha、beta。other 仅经 Hub 收到一次创建和两次追加，文件依次为 `one`、`upload offline attachment`、`request permission`。两边权威用户消息和助手回复分别为 2/2、3/3，操作标识唯一且与正文一致。另计 other 收到的两次审批提交，直连和 Hub 各一次。

## 仍需隔离实机验收

测试适配器替代了真实模型。应用托管与 CLI 使用真实 MachineDaemon 的不同归属，窗口未通过系统服务启动后台进程。剪贴板、密钥存储、焦点与选取对话框采用测试替身。未安装或启动同身份桌面主程序，未验证真实钥匙串、注册与接管、权限授予、跨物理机网络或真实模型任务。共享 Swift 测试与 iOS 构建不能证明 iOS 屏幕上的审批、附件与会话实际一致，仍需在隔离桌面连接 iOS 客户端复测。

## Swift 端核对

[共享回放](p4-replay.md)使用同一份 27 步样例，TS 和 Swift 都通过。另用同一签名包复跑双路，临时复制 [631b92d 的驱动](https://github.com/youranreus/Koto/blob/631b92d0396200e67034e8dd83bfa83723bbf892/tests/desktop-dual.ts)，只在核验时增加快照输出。将实际返回的两个 `session.snapshot` 用 Swift `KotoSessionSnapshot` 解码，向同一个 `KotoStore` 连续应用每份快照两次，再读取会话明细。

- direct 显示 2 条已确认输入、2 条回复、零附件、零审批。
- other 显示 3 条已确认输入、3 条回复，只有一个 `offline.txt` 和一个状态为已解决、决定为允许本次的请求。
- 两边逐条匹配原文及回复，均无待审批请求。观察范围到 iOS 共用的数据层。

## 本机证据和回归

本机目录为 `~/Library/Application Support/KotoMigration/P4/20261215-02ab623-signed/`。在目录中执行 `shasum -a 256 -c SHA256SUMS` 核对日志、测试包及脚本。复跑 Swift 核对时，在副本的 `source/` 放置同版本独立检出并运行 KotoCore 测试，在 `source/` 中执行 `bash ../logs/probe.sh` 可重读保存的快照。另有 `logs/capture.sh` 用于在构建签名包之后重新生成快照，复跑会替换副本中的两份样本。

- 初验 `signed/signed-run.log`、复验 `signed/final-signed-run.log`、`signed/launcher.log` 和 `signed/zip-check.log` 记录资源哈希、运行结果和解压后深度验签。解压前后 ASAR 字节一致。ASAR 的 SHA-256 为 `4f35d62aeff96cb5bb8c0900fc0f8fcb791a322f76dc43aeefe92dd87430372e`，`signed/KotoMac-P4.zip` 为 `b94edf7c01c7543b0749b5c23200182265e57728533b30affe8e369d8412f08c`。
- `signed/final/regression-status` 记录类型检查、lint、专项 24 项、开发版双路及生成校验。全仓 Vitest 713 项通过，跳过一项真实 agy 测试。协议、设计令牌及 diff-web 重建后无漂移。
- `logs/capture.log`、`logs/direct.json`、`logs/other.json`、`logs/Probe.swift` 和 `logs/probe.log` 记录 Swift 实际快照核对。无 Node 环境中 KotoProtocol 22 项、KotoCore 182 项、KotoDesign 131 项、KotoDiffWeb 7 项均通过。依赖解析按锁文件执行，SQLiteLib 子模块复用本机检出，Git 配置只在测试进程内生效。
- `logs/status` 的 9 项均退出 0。通用 iOS 模拟器构建包含 arm64 和 x86_64。Xcode 报告 CoreSimulator 1174.21.0 低于 1215.3.0，CoreDevice 插件加载失败。未启动模拟器或调整系统组件。
- 初次归档随执行会话结束而中断，保留 `logs/ios-interrupted.log`。回收残留进程后，用 `resume-archive.sh` 重新运行无签名 TestFlight 归档演练。`logs/ios.log` 显示 KotoIOS 1.0.0 归档与交付配置验证通过，离线资源逐目录比较无差异。没有导出或上传。复审修改只涉及测试，Apple 代码和资源未变，沿用这次构建和归档结果。
