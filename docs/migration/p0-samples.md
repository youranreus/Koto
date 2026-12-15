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

下表各行的“通过”仅限列出的自动化范围。测试名见文末日志，集成文件名省略 `.integration.test.ts`。新端预期遵循 [#97](https://github.com/youranreus/Koto/issues/97)。

| 前置和入口 | 操作 | 旧版实测 | 新端预期 | 证据与状态 |
|---|---|---|---|---|
| 临时 Hub 和两台 Machine | 注册、同步、断开正在读取的设备、离线检索、补齐 | 远程代理中断，保留离线检索，分批补齐 | 故障范围停止写入，其他设备继续工作 | tests/multi-machine-hub 通过 |
| 两端会话 | 交接未提交和未推送内容，断开来源，再次提交同一操作 | 警告与来源关系可核对，幂等处理 | 明示源码未同步，保留来源 | tests/cross-machine-handoff 通过 |
| 本机回环和临时 Git 仓库 | 创建工作树、检查实际工作目录、让 Harness 启动失败 | 使用工作树目录，失败回滚工作树及分支 | 另须保留全部输入和手填分支 | apps/machine/src/worktree 通过 |
| 本机服务 | 读取托管信息、配对、请求停机 | 可读管理方与版本，停机回调触发 | 禁用旧停机接口做预检 | apps/machine/src/app-managed 通过 |
| 编码消息 | 超过附件上限、过期清理 | 拒绝超限，过期后保留占位 | 失效阻止发送，重试不得漏附件 | apps/machine/src/attachment 通过 |
| 文件读取 | 超 400 行、超 2 MiB、长行、改版后续读 | 返回分页与截断标志，旧版本续读报冲突 | 桌面自动取全同版内容，保留 iOS 旧路径 | apps/machine/src/project-reader.test.ts 通过 |
| 临时仓库 | 未提交首版、子模块、确认期间改版、单份补丁过大 | 可见首次变更，阻止子模块和过时丢弃，其余文件可读 | 保留保护，桌面取全可读补丁 | apps/machine/src/git-diff 通过 |
| 工作树终端 | 断开重连、跨会话接管、完成其中一个会话 | 原进程恢复，拒绝外来会话，仅释放所属终端 | 切换停靠位置也不重启 | apps/machine/src/pty、session-lifecycle 通过 |
| 双路与模拟客户端 | 本机排重、双端审批竞争、紧急停止 | 通过路由和审批并发断言 | 实际客户端对齐权威结果 | tests/v1-e2e-acceptance 通过 |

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
 ✓ apps/machine/src/pty.integration.test.ts > koto-machine local loopback PTY integration > spawns interactive PTY bound to project/session cwd, exchanges I/O, resizes, and closes cleanly 369ms
 ✓ apps/machine/src/git-diff.integration.test.ts > koto-machine git diff & file-level actions integration > counts both patches for a partially staged file on an unborn branch 398ms
 ✓ tests/v1-e2e-acceptance.integration.test.ts > Koto v1.0 Release Gate & Full-Chain Acceptance (#59) > enforces Apple v1.0 delivery configuration, entitlements, URL schemes, and zero #available baseline 34ms
 ✓ apps/machine/src/worktree-manager.test.ts > WorktreeManager on real Git repositories > sanitizes branch names into safe slugs 1ms
 ✓ tests/cross-machine-handoff.integration.test.ts > Cross-Machine Handoff E2E Integration (Hub + Machine A + Machine B) > supports repoIdentity recommendation, live uncommitted/unpushed warnings, offline source fallback, lineage pointers, role gating, and clientActionId idempotency 947ms
 ✓ tests/multi-machine-hub.integration.test.ts > Dual-Machine + Hub end-to-end integration (#44) > runs dual-Machine enroll, outbound WSS sync, repoIdentity soft-aggregation, FTS5 offline search, online deep-read proxy, PTY hard block, mid-request disconnect, and chunked backfill 712ms
 ✓ apps/machine/src/worktree.integration.test.ts > MachineDaemon Worktree RPC & CodingSession isolation integration > orchestrates managed worktrees over loopback RPC, injects worktree path as standard cwd to all harnesses, and enforces dirty-check removal 458ms
 ✓ apps/machine/src/session-lifecycle.integration.test.ts > Coding Session lifecycle: Settled, Reopen, Delete, Rename & Auto-Title > extracts deterministic auto-title by stripping Markdown/whitespace and capping at 40 chars 1ms
 ✓ apps/machine/src/app-managed.integration.test.ts > App-managed koto-machine discovery metadata and loopback lifecycle RPCs > publishes managedBy, executablePath, and version in userdata/daemon.json 69ms
 ✓ apps/machine/src/attachment.integration.test.ts > koto-machine HTTP Blob attachments, 7-day TTL reclamation, and ACP passthrough > enforces Bearer auth, 10 MiB file limit, 12 MiB body limit, and 0700/0600 local permissions 110ms
 ✓ apps/machine/src/project-reader.test.ts > ProjectReadManager controlled online deep-read RPCs > pages beyond 2 MiB, finds matches in both directions and rejects stale pages 17ms
 ✓ apps/machine/src/project-files.test.ts > ProjectFileManager > indexes git repos honoring .gitignore and excluding .git internals, with fuzzy relevance ranking and truncation 47ms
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
