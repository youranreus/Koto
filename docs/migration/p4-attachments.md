# P4 草稿、附件与发送恢复

对应 [#105](https://github.com/youranreus/Koto/issues/105)、[#97](https://github.com/youranreus/Koto/issues/97) 用户故事 7、15–17、30 和 [#89 核对表](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391)。跨设备审批的操作、文件变化和裁决次数见[审批回放](p4-approvals.md)。

2026-12-15 在 macOS 27.2.1 arm64 上从本地仓库独立检出 `02ab623777998befc79673cbb28bb6553bb4bc8a`。使用 Node 26.15.0、pnpm 12.29.0、Vitest 5.1.2、Electron 45.7.0，临时目录内建立项目、设备配置和副本。真实 Machine 回环与 Hub 测试使用临时身份和测试适配器。选择器和剪贴板提供预置数据，隐藏窗口的手势测试使用真实渲染页面、预加载脚本和内存 IPC。

## 逐项核对

旧版 `2eb57c5` 的[服务样本](p0-samples.md) L71 拒绝超过 10 MiB 的单件，L72 收到图片和文本两件，清理后读取返回 410，历史保留过期占位。#89 记录旧版助理重试可能漏附件、退回新建会话可能丢手填分支。以下各行的旧版桌面操作均待隔离复测，判定仅针对新版所列自动化范围。证据列为 `focus.log` 中的测试文件名，未指明路径的 `local.test.ts` 属于桌面端，手势另见 `gestures.log`。

| 前置状态与操作 | 预期 | 新版实测与判定 | 证据 |
| --- | --- | --- | --- |
| 离线从项目 p 选择 a.txt，重开记录，再移除 | 保存正文，移除只影响选中项 | 通过。恢复 keep 和三字节副本，移除后正文仍在，页面只收到编号、文件名和大小 | attachment-input.test.ts |
| 离线插入文件和长文本，删除源文件后重开 | 保留副本及输入选项 | 通过。两份副本可用，模型、思考、权限、计划和工作树选择一致。副本目录权限为 0700，文件为 0600 | composer.test.ts、client-attachments.test.ts |
| 粘贴本机文件 URL，分别取消与确认 | 仅经确认可取本机文件 | 通过。取消未取文件，确认后取得路径，远程地址、控制字符与查询参数被拒 | attachment-input.test.ts |
| 粘贴 PNG 样本，经 Hub 上传再下载 | 字节一致，关闭目标后拒绝继续上传 | 通过。解析图片和 Hub 字节往返分别验证，断开后再次上传失败 | attachment-input.test.ts、client-hub.integration.test.ts |
| 模拟点击、可信点击后再次请求，再拖入单件和多件 | 一次手势仅允许一次读取，拖入仅限单件 | 通过。模拟点击无 IPC，可信点击仅一次，多件返回空路径，工作台拒绝空路径 | gestures.log、workspace.test.ts |
| 回环上传四个二进制文件和一段长文本，其中一个文件正好 10 MiB | 五件全部接收 | 通过。返回五个不同的编号，抽取首件下载比对字节一致 | client-loopback.integration.test.ts |
| 已有五件再粘贴长文本 | 超限不上传，保留原五件 | 通过。界面报上限且仍列五件，副本库在上传前拒绝 | onboarding.test.ts、client-attachments.test.ts |
| 导入 10 MiB 加一字节的文件或长文本 | 拒绝超限内容 | 通过。二进制和文本路径均拒绝 | client-attachments.test.ts、pastes.test.ts |
| 副本写盘和草稿保存分别注入空间不足 | 保持原草稿，不遗留新副本 | 通过。清理未提交的文件，原引用仍在，桌面显示空间提示 | client-attachments.test.ts、composer.test.ts、attachment-input.test.ts |
| 上传回执已过期、摘要错误或编号异常 | 不接受无效回执 | 通过。均拒绝，五个副本保留 | client-attachments.test.ts |
| 服务拒绝缺失或过期附件，读取历史中已过期的 log.txt | 明确说明原因，保留占位 | 通过。提示重新添加后再发送，历史保留过期文件名 | local.test.ts |
| 选择器未返回时切项目再切回，或远端粘贴时切本机 | 迟到结果不写入任何新稿 | 通过。项目未新增附件，切回远端仍为原稿 | attachment-input.test.ts、workspace.test.ts |
| 远端项目 p 上传 input.txt，延迟回执，切本机同编号项目写 local，再返回远端 | 迟到回执不能触发发送或串稿 | 通过。桌面工作台使用两条模拟连接，双方创建和追加均为零次。本机保留 local，远端保留 remote 和原附件，无待确认操作 | workspace.test.ts |
| 上传中使目标失效，再测试副本被篡改和丢失 | 不漏件发送 | 通过。只请求项目列表，没有创建会话，保留原附件引用。此项直接模拟上传失效，跨物理设备切换待验 | composer.test.ts |
| 删除 sample.txt 原件后重开，仅发附件创建会话 | 读取私有副本，确认后释放 | 通过。副本为 private content，空正文首发完成，副本已删除 | client-loopback.integration.test.ts |
| 重复引用两行回复，重开后只发引用，首次拒绝，写新稿后重试并丢弃回执 | 引用去重，重连核对，不重复写入 | 通过。适配器只收到一次两行引用，待确认记录消失，新稿 next 保留 | client-loopback.integration.test.ts |
| 创建分支 feature/retry 被拒，新增另一份带附件草稿后重试 | 重传原附件并复用原选项 | 通过。两次请求使用不同上传编号，分支相同，新稿未变。删除失败记录只释放原副本 | composer.test.ts |
| 分支 feature/next 首发丢回执，重启核对后退回编辑 | 恢复手填分支、模型及附件等 | 通过。权限、模式、思考、模型、分支和一份副本均恢复 | composer.test.ts |
| 旧消息丢回执后另写带附件新稿，重连核对，再主动确认重发 | 核对前禁止重发，明确确认后只发旧内容 | 通过。核对后仍仅一次请求，主动重发产生第二个操作编号，新稿和两份副本保留 | composer.test.ts、onboarding.test.ts |
| 创建返回会话 s 但首发失败，重试丢回执，另写带附件新稿 | 先核对旧消息，阻止新稿覆盖，明确重发后沿用 s | 通过。核对后只有一次创建、一次追加，页面阻止发送新稿。手动重试成功后新稿归入 s，仅保留新副本 | client-core/src/local.test.ts、onboarding.test.ts |
| 同样的重试丢回执，未写新稿，核对后丢弃 | 不留下旧附件或副本草稿 | 通过。未生成新稿，副本目录为空 | client-core/src/local.test.ts |
| 引用 go、正文 old 和甲乙两个附件发送后丢回执，另写带丙的新稿，主动重发 | 原文、引用与附件不漏、不乱序 | 通过。核对后仅一次追加，重发后两次内容一致。上传顺序为甲、乙、甲、乙，确认后仅留丙及新稿 | client-core/src/local.test.ts |
| 纯文本被明确拒绝，另写新稿后尝试发送 | 保留失败记录供用户处置 | 通过。发送受阻，旧文 old 和新稿 new 分别保留 | client-core/src/local.test.ts |
| 当前稿和另一项目失败记录共用一份副本，先移除当前引用 | 无引用才可删除 | 通过。首次移除仍在，切换项目丢弃失败记录后副本数为零 | composer.test.ts |

## 本地回归与待验范围

日志根目录为本机 `~/Library/Application Support/KotoMigration/P4/`。在 `20261215-f184f31/` 保存首轮 `run.sh`、`SHA256SUMS`、`logs/status` 和每步输出。首轮 707 项通过，1 项跳过，另复跑 11 个文件的 96 项聚焦用例。代码生成后工作区无变化。修复后重跑全部步骤，见 `20261215-02ab623/` 下同名文件。下表为修复后的实测结果。

| 检查 | 结果与日志 |
| --- | --- |
| `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm lint` | 通过，见 frozen、typecheck、lint |
| `pnpm exec vitest run --maxWorkers=2` | 121 个文件、713 项通过，跳过需真实登录的 agy 测试。未设置 `KOTO_REAL_AGY_E2E=1`，见 test。另复跑 12 个文件的 153 项聚焦用例，全部通过，见 focus |
| `pnpm --filter @koto/desktop` 下的 `package:mac`、`smoke:package`、`smoke:attachments` | 构建、打包配置、沙箱和输入手势通过，见 package、smoke、gestures |
| `node tests/desktop-dual.ts` | HTTPS 配对、离线冷启、草稿、双路隔离和精确写入次数通过，见 dual |
| `node tests/desktop-local.ts` 分别不带参数、带 `--crash`、带 `--runtime multi` | 常规及崩溃场景跨两次启动只写一次，多问题场景一次回答。三轮去重前均为一次创建、零次追加，见 local、crash、multi |
| `pnpm protocol:codegen`、`pnpm design-tokens:codegen`、`pnpm diff-web:build` | 通过，`git diff --exit-code` 通过且 `git status --porcelain` 为空，见 protocol、tokens、diff-web、drift |

未安装或启动同身份应用，未读写系统剪贴板，未改动日常服务，未使用远端 CI。隔离账户下的旧端和新版签名包、系统文件面板和剪贴板实操、真实 iOS 对端及助理输入框仍待验证。此处只记录编码会话与共享逻辑，不构成 P4 放行。
