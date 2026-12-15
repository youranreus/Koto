# P0 · 旧端对照样本和复测范围

2026-12-15，按 [#98](https://github.com/youranreus/Koto/issues/98) 复测 [2eb57c5](https://github.com/youranreus/Koto/tree/2eb57c52f2fd6b3fe6d575185f27c9776bd315fe) 的服务及协议行为。构建与 iOS 另见 [P0 构建记录](p0-build.md)。[#89 附件](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 引用的历史 Release 实操只能说明当时的结果。**本次未验收旧端 GUI。所有新端结果待测，P0 未放行。**

## 在隔离账户或测试机重建输入

从包含本记录的检出目录运行。Node 26 和 Git 即可生成样本，目标必须尚不存在。工作树含绝对路径，第二台设备应重新生成，避免复制后指向原设备。样本不启动服务，不导入账户、凭据或真实会话。

```sh
sample="$(mktemp -d)/comparison"
node tests/fixtures/migration.ts "$sample"
git -C "$sample/a" worktree list
git -C "$sample/left" diff --numstat
```

- A 机项目 `a` 包含 `left` 和 `right` 两个并列的链接工作树。B 机用独立仓库 `b`。为每个目标在对应目录建立编码会话，记录实际会话 ID、设备与工作目录。同名 `source.txt` 各有 926 行，第 400、401、926 行应带各自目录名。断开 B 后不得从 A 补读。
- `left/long.txt` 是以 END 收尾的中文长行，超过 64 KiB。`left/large.md` 有 65,536 行，正文与未暂存补丁均超过 4 MiB。核对首尾、搜索、跨页选取与行号。打开 `invalid.txt` 和不存在的文件后，仍应能读其他文件。另在读取中改写原文，检验版本冲突。
- `attachments/1.txt` 至 `6.txt` 用于先选五件再加一件。`limit.txt` 正好 10 MiB，`too-large.txt` 多一个字节。分别试纯附件、重试、掉线及切换目标，核对数量和内容。
- 会话与故障通过下列集成测试重建，每次新建临时数据。双 Machine 使用同机的两个隔离实例，包含模拟 Harness。服务端自动化与两台实体机的客户端操作分别记录。

## 本次实测

下表每行仅判定旧端自动化范围。L 编号对应文末本次旧端日志的原始行号，列出文件、用例名和结果。同一用例内的多个动作分别记录。新端预期依照 [#97](https://github.com/youranreus/Koto/issues/97)，实测均待补。

| 前置和入口 | 操作 | 旧版实测 | 新端预期 | 证据与状态 |
|---|---|---|---|---|
| 临时 Hub 与两台 Machine | 两端分别注册 | 均完成配对 | 身份明确后按设备路由 | L58 通过 |
| 双机在线 | 通过 WSS 同步 | 两端数据均可见 | 去重且不丢远端会话 | L58 通过 |
| 在线代理读取 | 中途断开目标设备 | 本次读取中断 | 不得改投另一设备 | L58 通过 |
| 设备离线 | 搜索已同步内容 | 仍可命中离线会话 | 保留缓存阅读能力 | L58 通过 |
| 离线产生事件 | 重连后检索新增内容 | 分批补齐后可命中 | 补齐前保持受影响范围只读 | L58 通过 |
| 跨机交接 | 检查未提交变更 | 显示未提交警告 | 明确源码未同步 | L56 通过 |
| 跨机交接 | 检查未推送提交 | 显示未推送警告 | 提示推送状态 | L56 通过 |
| 交接来源离线 | 读取交接来源关系 | 保留来源指针 | 保留来源并提示失联 | L56 通过 |
| 重复交接 | 复用 clientActionId | 按同一操作处理 | 不重复建会话 | L56 通过 |
| 本机回环 | 新建工作树会话 | Harness 使用实际工作树目录 | 绑定工作树目录 | L59 通过 |
| 初始化脚本失败 | 创建工作树 | 回滚工作树 | 退回完整草稿 | L51 通过 |
| 初始化脚本超时 | 创建工作树 | 回滚工作树 | 允许保留原分支输入再试 | L51 通过 |
| 新工作树 | 让 Harness 启动失败 | 回滚工作树及新分支 | 保留输入和手填分支 | L62 通过 |
| 本机服务 | 读取发现文件 | 含管理方、可执行路径和版本 | 核验归属后再操作 | L64 通过 |
| 本机回环 | 向运行中实例发起配对 | 配对成功 | 避免重复启动 | L66 通过 |
| 临时服务 | 请求 machine.shutdown | 触发停机回调 | 不得用该接口预检 | L67 通过 |
| 附件上传 | 超过单件 10 MiB | 拒绝超限文件 | 保留编辑态并提示 | L71 通过 |
| 编码会话 | 一次附加六件 | 拒绝该消息 | 不漏件发送 | L72 通过 |
| 编码会话 | 同时发送图片与文本附件 | ACP 收到两件 | 保持文件类型和数量 | L72 通过 |
| 七天清理后 | 重新获取过期附件 | 返回 410 并标为 expired | 过期后阻止原样重发 | L72 通过 |
| 七天清理后 | 重读历史消息 | 两件附件均保留过期占位 | 历史可读并提示失效 | L72 通过 |
| 超过 400 行 | 省略结束行读取 | 标记 truncated | 桌面自动续读 | L79 通过 |
| 超过 2 MiB | 跨页双向查找 | 双向均能定位 | 自动取全同版内容 | L74 通过 |
| 读取期间改版 | 沿用旧版本续读 | 拒绝过时页 | 中止拼接并提示 | L74 通过 |
| 含 CRLF 和 UTF-8 长行 | 深跳后向前读取 | 按字节分页可回读 | 保持行号与选区 | L75 通过 |
| 无首次提交 | 查看部分暂存文件 | 统计两份补丁 | 呈现完整首次变更 | L23 通过 |
| 子模块指针变化 | 丢弃变更 | 拒绝丢弃 | 禁止丢弃子模块 | L29 通过 |
| 已跟踪文件 | 确认期间改写后丢弃 | 拒绝过时操作 | 重新审阅 | L31 通过 |
| 未跟踪文件 | 确认期间改写后丢弃 | 拒绝过时操作 | 重新审阅 | L33 通过 |
| 暂存区 | 确认期间改版后丢弃 | 拒绝过时操作 | 重新审阅 | L36 通过 |
| 单份补丁超过 Git 输出限制 | 读取其他文件 | 其他文件仍可读 | 局部失败不影响其他文件 | L39 通过 |
| 工作树会话 | 按会话启动终端 | 使用工作树目录 | 绑定实际会话目录 | L34 通过 |
| 终端断线 | 多次重连 | 恢复原进程 | 不重跑命令 | L28 通过 |
| 终端恢复 | 尝试跨会话接管 | 拒绝接管 | 不得跨会话复用 | L28 通过 |
| 双会话终端 | 完成其中一个会话 | 只关闭所属终端 | 保留另一会话 | L65 通过 |
| 双路模拟客户端 | 订阅 Hub | 本机从远端路径排除 | 只走本机回环 | L45 通过 |
| 模拟 Mac 与 iOS | 竞争审批 | 仅一次裁决生效 | 按权威回执收起审批 | L45 通过 |
| 全局紧急停止 | 检查中断范围 | 中断助理任务并保留本机会话 | 保持原有作用范围 | L45 通过 |

## 尚待旧版 Release 同机复测

当前登录账户中 `KotoMacApp.init` 使用 `KotoKeychainStore`，`KotoMacWorkbenchModel` 读取 `UserDefaults.standard`。仅切换 `KOTO_HOME` 无法隔离登录凭据、偏好和服务注册。未在该账户运行同身份的重建包。以下操作须在隔离环境按 #89 每个动作和异常单独补录版本、样本、入口、实测、附件与判定。

1. 干净启动，跳过、返回、设置重开，未授权和缺工具时继续，再探测并配对。
2. ⌘N 本机首发、流式、审批、停止、创建失败退回草稿与已创建后重取详情，检查真实文件。
3. 仅远程、并用双路、断网冷启与重连，核对会话与 iOS 审批，检查附件和迟到响应。
4. ⇧⌘E、⇧⌘D 与 ⌘J 对照上述样本，检查检索、选区、引用、外部打开、双终端移动及折叠。
5. 检查菜单、深链、窗口关闭、取消退出、⌘Q 后服务常驻与重开去重。命令链接冲突和停服超时仅用替身及隔离目录。

## 复跑与日志摘录

Node 26.15.0，pnpm 12.29.0。先跑旧版 12 个文件，再加入样本 CLI 测试运行全套。真实 agy ACP 用例跳过。

```sh
pnpm exec vitest run --maxWorkers=2 --reporter=verbose \
  tests/{multi-machine-hub,cross-machine-handoff,v1-e2e-acceptance}.integration.test.ts \
  apps/machine/src/{app-managed,attachment,git-diff,pty,session-lifecycle,worktree}.integration.test.ts \
  apps/machine/src/{project-files,project-reader,worktree-manager}.test.ts
pnpm typecheck
pnpm lint
pnpm test --maxWorkers=3 --reporter=verbose
pnpm protocol:codegen
pnpm design-tokens:codegen
pnpm diff-web:build
git diff --exit-code 2eb57c5 -- packages apple
```

<details>
<summary>旧版与全套测试摘录、命令退出码</summary>

```text
L23 ✓ apps/machine/src/git-diff.integration.test.ts > koto-machine git diff & file-level actions integration > counts both patches for a partially staged file on an unborn branch 398ms
L28 ✓ apps/machine/src/pty.integration.test.ts > koto-machine local loopback PTY integration > reconnects the original shell across repeated disconnects and refuses stale or foreign sessions 274ms
L29 ✓ apps/machine/src/git-diff.integration.test.ts > koto-machine git diff & file-level actions integration > versions gitlink changes in file and session patches and refuses discard 996ms
L31 ✓ apps/machine/src/git-diff.integration.test.ts > koto-machine git diff & file-level actions integration > refuses stale tracked discard after confirmation 226ms
L33 ✓ apps/machine/src/git-diff.integration.test.ts > koto-machine git diff & file-level actions integration > refuses stale untracked discard after confirmation 222ms
L34 ✓ apps/machine/src/pty.integration.test.ts > koto-machine local loopback PTY integration > spawns PTY by sessionId bound to a managed Git Worktree and runs in the worktree cwd 244ms
L36 ✓ apps/machine/src/git-diff.integration.test.ts > koto-machine git diff & file-level actions integration > refuses stale index discard after confirmation 280ms
L39 ✓ apps/machine/src/git-diff.integration.test.ts > koto-machine git diff & file-level actions integration > keeps other files readable when one tracked patch exceeds Git's output limit 300ms
L45 ✓ tests/v1-e2e-acceptance.integration.test.ts > Koto v1.0 Release Gate & Full-Chain Acceptance (#59) > verifies unified M0-M4 live topology: dual-route exclusion, 3-track harnesses, localCeiling, macOS/iOS CAS + APNs collapse withdrawal, Panic Stop, and backup/restore epochId rotation 3149ms
L51 ✓ apps/machine/src/worktree-manager.test.ts > WorktreeManager on real Git repositories > rolls back worktree creation when worktreeSetupCommand fails or times out 786ms
L56 ✓ tests/cross-machine-handoff.integration.test.ts > Cross-Machine Handoff E2E Integration (Hub + Machine A + Machine B) > supports repoIdentity recommendation, live uncommitted/unpushed warnings, offline source fallback, lineage pointers, role gating, and clientActionId idempotency 947ms
L58 ✓ tests/multi-machine-hub.integration.test.ts > Dual-Machine + Hub end-to-end integration (#44) > runs dual-Machine enroll, outbound WSS sync, repoIdentity soft-aggregation, FTS5 offline search, online deep-read proxy, PTY hard block, mid-request disconnect, and chunked backfill 712ms
L59 ✓ apps/machine/src/worktree.integration.test.ts > MachineDaemon Worktree RPC & CodingSession isolation integration > orchestrates managed worktrees over loopback RPC, injects worktree path as standard cwd to all harnesses, and enforces dirty-check removal 458ms
L62 ✓ apps/machine/src/worktree.integration.test.ts > MachineDaemon Worktree RPC & CodingSession isolation integration > automatically rolls back newly created managed worktree and branch when harness session startup fails 256ms
L64 ✓ apps/machine/src/app-managed.integration.test.ts > App-managed koto-machine discovery metadata and loopback lifecycle RPCs > publishes managedBy, executablePath, and version in userdata/daemon.json 69ms
L65 ✓ apps/machine/src/session-lifecycle.integration.test.ts > Coding Session lifecycle: Settled, Reopen, Delete, Rename & Auto-Title > settling one session closes all its terminals and leaves the other session usable 185ms
L66 ✓ apps/machine/src/app-managed.integration.test.ts > App-managed koto-machine discovery metadata and loopback lifecycle RPCs > enrolls the running daemon via local loopback machine.enroll RPC 74ms
L67 ✓ apps/machine/src/app-managed.integration.test.ts > App-managed koto-machine discovery metadata and loopback lifecycle RPCs > accepts machine.shutdown over local loopback and invokes onShutdownRequested 102ms
L71 ✓ apps/machine/src/attachment.integration.test.ts > koto-machine HTTP Blob attachments, 7-day TTL reclamation, and ACP passthrough > enforces Bearer auth, 10 MiB file limit, 12 MiB body limit, and 0700/0600 local permissions 110ms
L72 ✓ apps/machine/src/attachment.integration.test.ts > koto-machine HTTP Blob attachments, 7-day TTL reclamation, and ACP passthrough > rejects > 5 attachments per message, passes image & text attachments to ACP, and preserves expired metadata placeholder after 7-day TTL cleanup 174ms
L74 ✓ apps/machine/src/project-reader.test.ts > ProjectReadManager controlled online deep-read RPCs > pages beyond 2 MiB, finds matches in both directions and rejects stale pages 17ms
L75 ✓ apps/machine/src/project-reader.test.ts > ProjectReadManager controlled online deep-read RPCs > reads immediately before a deep jump across byte-limited pages, CRLF and long UTF-8 lines 7ms
L79 ✓ apps/machine/src/project-reader.test.ts > ProjectReadManager controlled online deep-read RPCs > reports truncated=true when endLine is omitted on a file with more than 400 lines 4ms
 Test Files  12 passed (12)
      Tests  64 passed (64)

 ✓ tests/migration-samples.test.ts > creates isolated desktop comparison repositories and distinguishes identical paths 362ms
 Test Files  96 passed | 1 skipped (97)
      Tests  491 passed | 1 skipped (492)
pnpm typecheck 0
pnpm lint 0
protocol:codegen 0
design-tokens:codegen 0
diff-web:build 0
drift 0
pnpm test --maxWorkers=3 --reporter=verbose 0
drift = git diff --exit-code 2eb57c5 -- packages apple
```
</details>
