# #110 两类会话的连续阅读与中文输入

按 [#110](https://github.com/youranreus/Koto/issues/110)、[#97](https://github.com/youranreus/Koto/issues/97) 的故事 8、11、15、19、20 和 [#89 清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 验证。2026-12-15 在 macOS 27.2.1 arm64、Node 26.15.0、pnpm 12.29.0 上干净检出 `c93752e`。对照端冻结于 [2eb57c5](p0-build.md)。#89 列出旧版编码步骤、行内文件与技能、双输入框附件、组词和长会话滚动入口，未提供本批样本逐项同机结果。以下每行的旧端同机实操均待验证。

## 连续阅读

浏览器使用生产组件和受控数据。下表的 reader、composer 对应 `packages/design/browser/` 下的 Storybook 测试，workspace 对应 `apps/desktop/browser/workspace.spec.ts`，使用桌面打包页面和受控桥接。复制、粘贴通过替身或合成事件核对内容，不使用日常剪贴板。

| 样本、入口与操作 | 新端预期与实测 | 证据 |
| --- | --- | --- |
| 两类排版显示回复、表格、删除线和代码，悬停复制，夹入脚本与外部图片 | 表格和删除线正常，片段开头空格保留，Shiki 高亮可见。复制代码保留原文，复制回复保留粗体标记。无脚本、内嵌框或外图请求 | reader、csp.log |
| 一个代码块含 65,537 个连续字符，后接小代码块 | 大块保留全文且跳过分词，小块仍高亮 | reader |
| 步骤运行中切换展开，随后完成，另有执行失败和待审批 | 运行时展开，成功时自动收起。主动查看、失败、等待确认的步骤仍可见 | reader、workspace |
| 助理流式回复时打开思考过程，再停止回复。编码会话在工具前后分别收到文字 | 助理正文节点仍连接，思考过程保持展开。编码片段在工具两侧保留独立顺序，直到正式回复接替 | workspace、focus.log 中的 local.test.ts |
| 300 条消息上翻后补历史、追加流式片段、延迟显示图片，再回底并追加 | 初始挂载少于 100 行。每次变化后首个完整可见行偏移小于 2 像素，回底后距底部小于 2 像素 | reader |
| 从第 299 号消息反向拖选到第 280 号，选择期间插入历史、图片和新片段 | 图片和代码高亮加载后，选区与复制内容仍是这 20 条连续消息。另测正式回复合并时保留选中节点，取消选择后显示合并正文 | reader |
| 160 条编码消息上翻，写入新稿，同时在头尾补入历史和未闭合 Markdown | 当前消息偏移小于 3 像素，回底后能看到新片段，输入框草稿不变 | workspace |
| 从一句中间选到下条中间，含粗体、相对路径、网址、HTML 实体与反斜杠转义 | 完整链接保留 Markdown 和目标路径，部分文件名只复制选中文字。从解码后 B 前开始时复制以 B 开头，不夹带残缺实体 | reader |
| 打开正文链接并引用。尝试非法协议、无效来源和带括号的本机地址 | 只发送受支持的打开与引用操作，非法来源提示失效。回环目标必须命中本机正文的完整地址，截断前缀或断线回退均拒绝 | workspace、system-external.test.ts |

## 输入、补全与恢复

| 样本、入口与操作 | 新端预期与实测 | 证据 |
| --- | --- | --- |
| 在两个 Lexical 实例输入中文与候选，组词时按 Enter，再按 Enter、撤销、重做 | 模拟组词不触发发送。确认候选插入文件标记，撤销回到查询词，重做恢复标记 | composer |
| Shift+Enter 换行，调出技能候选，Esc 关闭，再按 ⌘Enter | 关闭候选后焦点仍在输入框，发送保留换行 | composer |
| 编码页面延迟旧候选，输入新查询，再释放旧响应。模拟系统面板和键码 229，最后普通 Enter | 仅插入新结果。面板和组词阶段未发送，普通 Enter 后仅发送一次 | workspace |
| 恢复草稿后异步加载技能，再粘贴文件标记和技能 | 文件和 `$ns:review` 可整体删除，`$PATH` 可逐字编辑。粘贴的 `[a.ts](src/a.ts) $lint` 无须重开即可整体删除 | composer |
| 编码会话查找文件与技能，助理转入任务来源，重试旧消息 | 编码查询限定当前目录，不传出本机技能路径。助理只附来源，不自动发送。确认重发后仍保留新稿 | completion.test.ts、client-core 的 local.test.ts、workspace |
| 助理输入框粘贴 32 KiB 文本，再加一个汉字。编码会话离线选择、移除和重传 | 边界值允许普通粘贴，超限走附件操作。离线副本可移除，旧上传回包不能向新目标发消息 | workspace、onboarding.test.ts、client-loopback.integration.test.ts |

助理的实际补全是任务、设备、项目和会话来源，文件与技能取自编码会话。双输入框 Storybook 使用同一份示例候选。相对链接仅在此核对解析与安全分发，工作台打开文件另见 [#111](https://github.com/youranreus/Koto/issues/111)。图片重排使用组件内的一像素样本，未验证真实桌面图片预览。附件与固定引用的其余路径见 [#105](p4-attachments.md) 与 [#109](p5-assistant.md)。

## 回归和证据位置

首轮 `004e06c` 的打包冒烟失败。新增补全接口后，启动检查与沙箱检查仍按旧的五项名单断言，见 regression-004e06c.log。`1d5cf99` 同步两处严格名单，并在两处尝试传入未经允许的工作目录。补全参数检查见 `apps/desktop/src/completion.test.ts`。复跑时打包和沙箱通过，但发现另一项时序问题。

在文件候选 `older` 已选定后，模拟面板关闭并紧接着按回车。旧断言在修复面板前单独重复 12 次有 3 次未发出消息，见 older-red.log。增强测试在同一事件循环检查面板打开、关闭两次通知后的 Enter 与 Esc，定位到按键拦截状态晚于通知更新。`c93752e` 同步切换按键归属，增强用例连跑 20 次通过，见 koto-110-panel-red-both.log、koto-110-panel-green.log。最终全套回归后，将 `1d5cf99` 未修改的 workspace.spec.ts 临时复制到干净副本，针对旧断言独立复跑 12 次全部通过，见 probe.sh、older-green.log。核验结束后移除临时文件。

本机证据保存在 `~/Library/Application Support/KotoMigration/P5/20261215-c93752e/`，含 verify.sh、status、各步骤日志、截图及 SHA256SUMS。另从干净副本根目录运行 verify-csp.cjs，以 esbuild 打包双会话组件，在 Chromium 使用严格内容安全策略验证。

| 操作 | 实测 | 日志 |
| --- | --- | --- |
| 依锁文件安装、全仓类型检查、lint、两名 worker 的 Vitest | 188 项聚焦测试通过。全仓 807 项通过，跳过需要真实登录的 agy 用例 | install、setup、focus、typecheck、lint、test |
| 协议与令牌生成、离线 Diff 构建 | 追踪文件零差异，检出无新增文件 | protocol、tokens、diff-web、drift、tracked |
| 打包桌面页面与 Storybook，分别运行两轮 Playwright | 桌面 44 项、设计包 42 项通过。两轮 10 张候选图逐张哈希相同。独立探针看到高亮颜色，CSP 错误为零 | shell、storybook、design、screenshots、images/、verify-csp.cjs、csp |
| 打包与原版 Electron 的空配置冒烟 | 只暴露六项接口。带 cwd 的补全、越权工作台请求均被拒绝，拒绝日志来自故意构造的反例。取消退出、关窗重开、沙箱及附件手势检查通过 | package、smoke、gestures |
| 隔离配置、临时服务、测试工具执行双路与本机恢复 | 直连收发各 2 条，另一端各 3 条，丢回执、单路断线和并发审批均通过。常规与崩溃重启各写一次，多题只答一次，三轮在去重前均是创建 1 次、追加 0 次 | dual、local、crash、multi |

`7e3a819..c93752e` 的 apple 与 packages/protocol 无变化，见 apple-diff.log。重新核对 `20261215-7e3a819-apple` 的 16 份证据均匹配，见 apple-verify.log。沿用该版本的无 Node Swift 四包 342 项、通用模拟器构建及 TestFlight 归档演练结果。本轮未重新归档或启动模拟器。

未触发远端 CI，未安装同身份应用。中文输入法真实选词、系统面板与焦点、系统剪贴板、签名包长会话操作、真实模型和浅深色基线的用户确认仍待验。此记录不构成 P5 放行。
