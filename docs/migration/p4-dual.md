# P4 双路与离线冷启动联验

对应 [#104](https://github.com/youranreus/Koto/issues/104) 和 [#89 核对表](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 中的首次配对、复用外部 CLI、仅远程、双路并用、断网冷启和恢复连接。验收范围以 [#97](https://github.com/youranreus/Koto/issues/97) 为准。

2026-12-15 在 macOS 27.2.1、Node 26.15.0、Electron 45.7.0 上实测。仓库按锁文件安装依赖并备妥 Electron 后，在根目录运行 `node tests/desktop-dual.ts`。驱动将桌面源码和构建脚本复制到临时目录，自行构建，使用同一个临时配置依次启动五个独立的 Electron 进程。

## 样本与边界

- `tests/desktop-dual.ts` 启动一个 HubDaemon 和两个 MachineDaemon，用随机回环端口和临时证书进行 HTTPS 配对与 WSS 通信。网关中断时关闭已有连接并拒绝新流量。仅测试进程信任临时证书。
- 两台设备显示同名，项目分别位于临时目录下的 `direct/project`、`other/project`。外部 CLI 模式复用前者的本机发现文件。Codex 适配器由可重复的测试实现替代，检查工作目录，向各自的 `result.txt` 追加输入并流式回复。
- `tests/fixtures/dual-ui.cjs` 驱动沙箱页面的按钮和输入框，通过正常的 Main 与预加载桥读取状态。用临时链接、确认框替身和 AES-256-GCM 临时密钥替代系统剪贴板、人工确认与系统密钥存储。退出时删除临时目录，单次 Electron 上限 45 秒，整组上限 120 秒。

## 操作与结果

| 操作 | 预期 | 实测 |
| --- | --- | --- |
| 从默认应用托管切到仅远程，粘贴配对链接，在 other 发送 one，再切换同名设备并编辑不同的草稿 | 只经 Hub 连接，选中项目与会话隔离，私有配置和页面状态不含明文凭证 | 两个同名设备的路径分别正确，direct 未出现 other 正文。配置无组或其他用户权限，明文凭证和配对链接均未出现在所查配置与页面状态 |
| 换用无法解密的临时密钥重新启动 | 提示重新配对，项目正文和草稿保留 | 看到重新配对、原回复和 draft，将草稿改成 locked draft |
| 恢复原密钥，断网后冷启动 | 可读正文、可改草稿，发送禁用。联网后只发送明确提交的内容 | 显示 done other one 和 locked draft。离线写入 two，联网后同进程恢复，点击发送后收到对应回复。以上阶段本机直连计数未增加 |
| 重启并切到外部 CLI，在本机发 alpha，切回 other 后切断网关 | 本机只出现一次，Hub 失联时本机可继续工作 | 共两个设备，其中本机一个。远程断连后切回本机，beta 发送成功 |
| 恢复网关，重启，切到 other 后关闭本机 Machine | 本机离线时远程可继续工作 | 页面状态显示本机断开，other 发送 three 成功 |

Machine 在 RPC 去重前记录请求。两台各收到一次创建会话请求，首条输入随创建请求提交。本机另收到一次直连追加请求，远端另收到两次 Hub 追加请求。两份文件分别精确包含 alpha、beta 和 one、two、three，次数和顺序均符合预期。成功日志为 `HTTPS pairing, offline cold start, drafts, CLI/Hub isolation and exact writes passed`。

本项没有执行同身份安装、真实系统密钥存储、系统服务注册或接管、权限授权、跨物理机联网或真实模型调用。应用托管只核对默认选择，签名安装与系统服务仍需隔离桌面验收。共享事件样例另见 [P4 事件回放](p4-replay.md)。

## 目录增量与编码会话刷新

2026-12-15 运行 `pnpm exec vitest run tests/client-hub.integration.test.ts --maxWorkers=1`，10 项通过。测试在临时目录启动真实 Hub 和 Machine，用 Hub 发布仅进入事件流的设备名称变更，区分客户端增量合并与反复全量读取。相同配对对象、Hub 纪元和本机排除范围内，重连从已验证的内存目录继续。验证了连续更新、跳号补齐、排除本机后零条回放、游标已同步、强制重建、排除范围变化，以及关闭 Hub、轮换数据库纪元再重启后丢弃旧游标。冷启动无内存基线，重新请求过滤后的目录。

[远程会话约定](https://github.com/youranreus/Koto/issues/93#issuecomment-7728076610)要求 Hub 事件触发快照。`apps/hub/src/daemon.ts` 的 `handleSubscribe` 仅接受公共事件和 Mind 会话，编码会话无法直接订阅流式片段。客户端合并 80 ms 内的同会话事件，在途有变化时补刷一次。仅在进行中的轮次采样草稿，内容不变时逐次延长间隔，最长 2 秒。新事件抢占等待，草稿变化恢复初始间隔，轮次结束停止采样。上述集成测试将初始间隔缩至 15 ms，统计真实代理请求，并延迟一份已返回的响应，验证轮次结束事件触发一次补刷。五进程桌面回环中的适配器即时完成回复，单靠桌面回环无法判断增量回放或长轮次草稿采样是否正确。

另在两条空闲会话上用本机直连改名，临时丢弃 Hub 发出的第一条更新，让客户端先收到下一条实时事件，再从 Hub 回放两条更新。后到的实时更新分别来自另一会话和原会话。两种情况下，原会话都只补读一次，标题与最新目录一致。会话改名不增加正文事件序号，因此远程快照去重同时核对会话元数据。

## 独立检出回归

2026-12-15 在同一台 arm64 Mac 上用 `git clone --local --no-hardlinks` 创建临时检出，固定到 `fa6121f18c860115b822c1179fd23ef218ba0a72`，使用 pnpm 12.29.0。全部检查在本机运行，未触发远端 CI。

| 检查 | 实测结果 |
| --- | --- |
| `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm lint` | 全部通过 |
| `pnpm test --maxWorkers=2` | 117 个文件、669 项通过。未设置 `KOTO_REAL_AGY_E2E=1`，跳过 1 项真实 agy 端到端测试 |
| `pnpm protocol:codegen`、`pnpm design-tokens:codegen`、`pnpm diff-web:build` | 重新生成后 `git diff --exit-code` 通过，`git status --porcelain` 无输出 |
| 在 `@koto/desktop` 运行 `package:mac`、`smoke:package` | 打包成功，沙箱检查通过。日志中的“无法读取工作台”对应测试主动触发的非法调用，`localDenied` 为真 |
| `node tests/desktop-dual.ts` | 上述五次启动通过，两条链路的写入次数及内容符合预期 |
| `node tests/desktop-local.ts` 分别不带参数、带 `--crash`、带 `--runtime multi` | 三轮均通过。每轮去重前均收到一次创建、零次追加。常规与崩溃场景各跨两次启动，只写入一次 |

另用两个 worker 复跑 `packages/client-core/src/local.test.ts`、`tests/client-hub.integration.test.ts`、`tests/client-loopback.integration.test.ts`、`apps/desktop/src/local-recovery.test.ts`，71 项全部通过，已计入全量结果。复核 `8cba601..fa6121f` 时重点检查了三条恢复路径。

- 同会话或另一会话的新事件先抵达时，漏掉的改名仍可补读一次。
- 已建会话的首条消息因附件被拒，迟到的失败结果只归回原项目，切换项目后仍能找回原会话及草稿。
- Machine 更换纪元后，未确认发送不会自动重发。用户需核对目标并明确选择恢复编辑。离线、项目目录不符或纪元再次变化时，旧确认无效。

离线历史仅覆盖已缓存的内容。本机直连恢复后可请求补读，受服务端保留范围限制。远程编码会话仍受 Hub 快照范围限制。本轮打包冒烟没有安装应用，上述隔离桌面与真实系统权限验收仍待完成。运行脚本、退出码和日志保存在测试机 `~/Library/Application Support/KotoMigration/P4/20261215-fa6121f/`，已核验 `SHA256SUMS` 并清理临时检出和构建产物。
