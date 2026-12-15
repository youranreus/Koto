# #112 连续差异审阅、进度恢复与 Git 操作

按 [#112](https://github.com/youranreus/Koto/issues/112)、[#97](https://github.com/youranreus/Koto/issues/97) 故事 23、24、30 和 [#89 清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 验证。[旧端](p0-build.md) 冻结于 `2eb57c5`。其 KotoDiffSidebarView.swift 第 56–70、102–105 行列出三种工作区范围和只读分支比较，确认丢弃覆盖暂存和未暂存内容，未跟踪文件会被删除。#89 记录了 DiffReview、DiffPatchCache、KotoDiffWeb 与 KotoMacWorkbenchModel 的入口，未给出下列样本的旧端实测结果。各行旧端同机对照均待隔离桌面。

2026-12-15 在 macOS 27.2.1 arm64、Git 2.54.0、Node 26.15.0、pnpm 12.29.0 环境干净检出 `599999d`。下表各项新端自动化均通过。证据保存在本机 `~/Library/Application Support/KotoMigration/P5/20261215-599999d/`，短名对应同名 .log 文件。

## 连续审阅

| 样本、入口与操作 | 预期与实测 | 证据 |
| --- | --- | --- |
| 通过受控菜单事件进入工作区，标记 main.ts 后重载，比较 main 再切回 | 重载恢复 1/1。比较页为 0/1，无暂存或提交入口，返回工作区仍为 1/1。⇧⌘D 映射见 system-access.ts，真实按键待验 | shell，workspace.spec.ts |
| 在全部、已暂存、未暂存间切换。重开同版，随后更新文件 | 全部 1/2，重开不变，已暂存独立显示 0/1，切回后仍为 1/2。文件改版回到 0/2。未暂存视图可引用重命名后的索引路径 | shell，diff-review.spec.ts |
| 展开 src，折叠再定位，跳至下一未审阅文件，过滤已审阅项。另搜索第三个文件 | bad 单独显示加载错误。其余文件仍可审阅，搜索可越过失败项并引用 src/b.txt 的 b-only | shell |
| 统一视图展开上下文，切双栏，引用新增第 3 行再改版 | 展示 context，双栏生效。快照仍为 src/a.txt 第 3 行 next，路径、行号和原文不跟随改版 | shell |
| 展开对话内折叠补丁、历史变更文件，另测原始路径引用 | 折叠时只呈现统计，展开才渲染正文。事件补丁须匹配记录版本。重命名的删除行保留原路径。仅有轮次摘要且无原文的记录无法还原补丁，打开当前工作区也不能将变更归到该轮 | shell、focus，diff-access.test.ts、onboarding.tsx |
| 24,000 行、约 2.4 MiB 的统一差异，搜末行，跳第 14,500 行再重开 | 末行可达，挂载行数低于 300，重开后第 14,500 行仍在视口内。单独在 1280×800 页面重复跳转，滚动 289,869 像素时标题与滚动区顶部同为 91.5 像素 | shell、sticky、images/sticky.png |
| 同时改动 25 份文件，再单独测试 README.md 超出 Git 输出限制与正常 src/index.ts 并存 | 列摘要时不生成全部补丁，按需请求单个文件。大文件未阻塞另一份可读补丁 | focus，git-diff.integration.test.ts |
| 直连和 Hub 各读 notes.md，含 100 行上下文、125 万组 🧪界 与首尾标识 | 单行内容达 8,750,000 字节，跨帧取回，无截断，字节数、末尾和上下文一致。错序、切分支或改版时拒绝旧传输 | focus，client-hub.integration.test.ts、git-diff.integration.test.ts |

## 文件与仓库状态

全部 Git 样本使用临时仓库和本机裸远端。浏览器通过受控桥接检查确认过程，后端另用真实 Git 验证落盘结果。

| 样本、入口与操作 | 预期与实测 | 证据 |
| --- | --- | --- |
| 在无首次提交的 main 上暂存未跟踪 sample.txt，取消，再全量提交 | 索引读到 first，取消后索引为空。首次提交得到的 SHA 与 HEAD 相同。另测部分暂存仅提交索引版本并保留自定义钩子 | focus，client-hub.integration.test.ts、git-diff.integration.test.ts |
| 确认期间改文件、切换分支、替换原目录或从分支比较请求写入 | 旧操作被拒绝，保留后改内容。比较页请求丢弃或提交均失败，Worktree 操作不影响主目录，也不向上级仓库暂存 | focus |
| 取消或确认整文件丢弃，覆盖纯暂存、混合修改、新建、删除、重命名和子模块 | 取消不写。确认后丢弃指定文件的全部暂存和未暂存变更，删除未跟踪文件。重命名核对新旧两端，拒绝覆盖替换文件，子模块禁止丢弃 | shell、focus，workspace.spec.ts、git-diff.integration.test.ts |
| 移除 actionVersion、使用旧服务摘要或尝试从渲染进程指定仓库和版本 | 无有效文件版本禁止对应写入。旧服务仍可查看和标记审阅，缺少 git-review-v2 加 64 位小写十六进制摘要时不显示 Git 写入入口。主进程拒绝越权参数 | shell、focus，workspace-diff.test.ts、diff-access.test.ts、preload.test.ts |
| 在 topic 提交并推送，再用另一克隆先推进远端 main，模拟推送失败 | 裸仓库 topic 指向返回的提交 SHA。分叉场景返回 push_rejected。浏览器确认包含暂存全部和推送选项，失败时提示未确认推送成功 | focus、test、shell，popover-actions.integration.test.ts、workspace.spec.ts |
| 在提交钩子中改变索引或切分支，另模拟 Git 忽略事务钩子 | 只允许推送已审阅的提交和分支。缺少事务保护时拒绝操作，HEAD 与索引保持不变。忽略钩子由测试替身模拟 | focus，git-diff.integration.test.ts |

文件版本在写入前复核。外部进程仍可能在最后一次核验与实际写入之间替换文件，测试没有排除这段时间窗。

## 缓存回归与分支绑定

首轮 `df75690` 在聚焦与全仓测试中各有两项失败。直连和 Hub 均在 notes.md 改写后返回缓存中的旧补丁。保留了原拒绝断言，日志见同级 `20261215-df75690/` 的 focus 和 test。`5fea611` 在缓存命中时重新检查当前授权、目录、分支和所选范围的版本，聚焦 131 项全部通过，见 `20261215-5fea611/focus.log`。

终验 `599999d` 进一步覆盖以下场景。

- 在 main 上取摘要，再切到内容相同的 same-content 分支。直连和 Hub 均在首次读取时拒绝旧请求。切回 main 取得完整补丁，改写文件再次请求时拒绝旧缓存，见 focus。分块请求的可选字段 `expectedBranch` 省略时兼容旧客户端，空字符串表示分离头指针。
- 在受控页面撤销访问后，重新展开上下文或已折叠的文件。复核未通过时旧内容不出现，见 shell 的 diff-review.spec.ts，以及 focus 的 diff-access.test.ts。渲染进程不能自行指定复核哈希。

## 回归与验收范围

桌面记录 status 中 21 步通过，另有吸顶实测。SHA256SUMS 列出的 47 份证据校验一致。

| 操作 | 实测 | 日志 |
| --- | --- | --- |
| 锁定依赖安装、类型检查、lint 和 Vitest 双 worker | 聚焦 134 项通过，全仓 871 项通过，跳过一项需真实登录的 agy 测试 | install、setup、typecheck、lint、focus、test |
| 协议、设计令牌生成和离线 Diff 重建 | 无跟踪差异或新增文件 | protocol、tokens、diff-web、drift、tracked、worktree |
| 构建 Storybook，两包 Playwright 各跑两轮 | 桌面共 98 项、设计包共 42 项通过。10 张候选截图两轮逐图哈希一致 | storybook、shell、design、screenshots、images/ |
| 打包与沙箱、附件手势冒烟 | Electron 45.7.0 打包通过，核对 IPC、凭据、Node、文件和网络访问限制 | package、smoke、gestures |
| 隔离桌面双路与本机常规、崩溃及多问题恢复 | 直连收发各 2 条，另一端各 3 条。本机三种恢复均只创建一次，零次追加 | dual、local、crash、multi |

Apple 采用同一提交的 `20261215-599999d-apple/`，10 步通过，25 份证据校验一致。桌面目录中的 apple-verify 仅核对过往版本日志。因新增可选字段，本次另对照终验副本，Swift 生成文件、schema、黄金向量及五个离线资源的哈希全部匹配，见 protocol-sha256、diff-web-sha256、protocol-compare。check-branch 另验 Swift 分块请求与响应在省略分支和使用 `feature/预览` 时均能往返编码。

无 Node 环境下 KotoProtocol、KotoCore、KotoDesign、KotoDiffWeb 分别通过 23、182、131、7 项，共 343 项。Xcode 27.3 通用 iOS 模拟器构建包含 arm64 和 x86_64，TestFlight 归档演练与离线资源比对通过，见 simulator、simulator-arch、ios、offline-resources、archive-diff-web。

全程本地验证。未上传归档，未安装同身份应用。真实系统快捷键、签名包重启恢复、旧端与 iOS 同机对照及视觉验收仍待隔离环境或用户确认。本记录不构成 P5 放行。
