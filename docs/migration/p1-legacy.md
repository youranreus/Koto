# P1 · 旧 Machine 能力边界

[#99](https://github.com/youranreus/Koto/issues/99) 中的旧端探测，按 [#97](https://github.com/youranreus/Koto/issues/97) 和 [#89 验收表](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 记录。2026-12-15 在 Darwin arm64、Node 26.15.0、pnpm 12.29.0、Git 2.54.0 上验证冻结版 `2eb57c52f2fd6b3fe6d575185f27c9776bd315fe`。下列三组旧版探针通过。新版行为、Hub 转发和签名安装均待独立实测。

| 前置样本与操作 | 旧版实测 | 新版预期与当前应阻止的操作 |
| --- | --- | --- |
| 空闲读取 `machine.status`，用 `trackActiveTurn` 登记一个未完成回合，重读，最后释放回合 | 本地计数为 1 时与空闲返回完全相同，释放后仍相同 | 不凭在线状态判空闲。需要只读预检同时涵盖回合、待审批和活跃终端，忙碌默认延期 |
| 同一回合中分别请求候选方法 `machine.preflight`、`machine.drain.begin`、`machine.drain.cancel` | 三次均为 `not_found`，回合仍在，状态可读 | 缺少可取消排空时延期更新，不替换实例。补齐后再验证拒绝新任务、60 秒超时取消与恢复接单，强制中断需用户显式确认 |
| 临时 Git 项目和模拟 Harness 的会话中，`project.file.read` 打开 926 行编号文本，按首版从 401、801 行续读 | 首次止于第 400 行并标截断，三页合并与原文逐字相符。改写后携旧版本读取返回 `conflict` | 自动按同一版本取全，版本变化或断流禁止拼接 |
| 改写为 65,536 个 ASCII 字符加 `tail`，从首行字节偏移 65,536 续读 | 首次 64 KiB，末行不完整，续读首行标为片段，内容为 `tail` | 保留行号和字节偏移，禁止把片段当完整行 |
| 写入 `start\n`、2 MiB 的 x、`tail` 到未跟踪的 big.md，带 preview 打开，再带版本请求完整文档 | 首页标截断，完整快照被拒绝，`invalid_request` 且 `previewTooLarge=true` | 旧版禁止声称渲染完整，需补同版分块与完整性核验 |
| `session.diff.patch` 按路径选中同一个 big.md | 报告字节数超过 2 MiB，`truncated=true`，补丁止于完整的 `+start` 行 | 不把截断结果当完整审阅，需按差异版本取全选中文件 |
| 对同一回环连接，用无副作用的状态请求携带 4 MiB 减 1 KiB、4 MiB 加 1 字节的 ASCII 填充，随后正常重读 | 较小请求成功，较大请求在 StreamMux 发送侧返回 `protocol_error`，`maxBytes=4194304`，连接仍可用 | 禁止放大单帧上限。按实际序列化后的字节数分块，并为封装与编码膨胀留空间，保留 iOS 原路径 |

候选方法名只用于负向探测。另核对冻结版 [Machine 请求分派](https://github.com/youranreus/Koto/blob/2eb57c5/apps/machine/src/daemon.ts#L1589-L1616) 与 [协议](https://github.com/youranreus/Koto/blob/2eb57c5/packages/protocol/src/machine.ts#L555-L566)，没有独立的预检、开始或取消排空接口。`machine.shutdown` 返回活动数时已安排停机，不能作为探测或可取消排空。本次从未发送该 RPC。测试仅通过既有 afterEach 释放自己启动的临时实例。

## 复现与记录

在具备冻结提交、Node 26、pnpm 12.29.0 与 Git 的仓库根目录运行。探针只给临时归档中的既有测试增加用例，复用其随机回环端口、临时数据目录、会话和清理逻辑。安装时本次使用已缓存的依赖，空缓存环境可去掉 `--offline`。

```sh
(
  set -eu
  root=$(pwd)
  sample=$(mktemp -d)
  echo "$sample"
  git archive 2eb57c52f2fd6b3fe6d575185f27c9776bd315fe -o "$sample/base.tar"
  cd "$sample"
  tar -xf base.tar
  git apply "$root/docs/migration/p1-legacy.patch"
  pnpm install --offline --frozen-lockfile
  file=apps/machine/src/git-diff.integration.test.ts
  pnpm exec biome check "$file"
  pnpm --filter @koto/machine typecheck
  pnpm exec vitest run "$file" -t P1 --reporter=verbose
)
```

本次测试记录摘录，18 个未选中的既有用例不计入本次结果。

```text
Checked 1 file in 16ms. No fixes applied.
$ tsc --noEmit -p tsconfig.json
✓ P1 reports idle and busy equally and cannot negotiate cancellable drain 57ms
✓ P1 pages source, rejects a large Markdown snapshot and truncates a selected patch 228ms
✓ P1 rejects an oversized JSON frame and keeps the same connection usable 50ms
Test Files  1 passed (1)
Tests  3 passed | 18 skipped (21)
Start at  19:31:08
Duration  579ms
```
