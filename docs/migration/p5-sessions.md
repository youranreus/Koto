# #108 新建、检索与管理编码会话

按 [#108](https://github.com/youranreus/Koto/issues/108) 与 [#89 验收清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 复核 [#97](https://github.com/youranreus/Koto/issues/97) 故事 10、11、12、14。2026-12-15 在 macOS 27.2.1 arm64、Node 26.15.0、pnpm 12.29.0 上从干净副本执行。旧端沿用 [2eb57c5 冻结基线](p0-build.md)。#89 记录旧端退回编辑可能丢手填分支。本次未启动旧版，各行旧端同机实测均待隔离账户核对。

## 首发与恢复

以下预期均由本地断言验证。两条服务路径使用真实临时 Machine、本机回环或临时 Hub，编码工具为受控替身。浏览器使用生产渲染资源与模拟主进程。详细用例见 focus.log、shell.log。

| 入口、样本与操作 | 新端预期与实测 | 证据 |
| --- | --- | --- |
| 模拟 ⌘N 命令，在工作室选 Koto、Codex、标准模型、思考深度高、新建 Worktree，输入 feature/x 和首条消息 | 打开选择界面，草稿写入模型、强度、手填分支与正文。恢复后继续编辑保留权限、强度和分支 | shell.test.ts、workspace.spec.ts、onboarding.test.ts |
| 非 Git 项目直接首发，再尝试新建 Worktree | 主目录首发成功。新建 Worktree 失败，退回编辑保留正文、feature/test 和基准分支 main | client-hub.integration.test.ts，两条路径 |
| 临时仓库初始化脚本 exit 1，再退回编辑 | 保留原输入，未遗留已登记工作树 | 同上 |
| 跳过初始化重试创建 | 工作目录独立，分支为 feature/test。按实际工作树编号确认删除后列表为空 | 同上 |
| 明确 Git 创建失败，与超时或不确定结果分别核对 | 仅已识别的明确失败允许直接编辑。回执丢失且历史只保留最近 200 条时仍保持未知，不能据此再创建 | client-core/src/local.test.ts |
| 新建请求未确认时另写草稿，经目录进入已建会话再写另一稿，随后补回执 | 两份草稿分别保留。切换会话并重连时仅在所属会话核对待确认消息 | 同上 |

## 会话操作与策略

| 前置条件和操作 | 新端预期与实测 | 证据 |
| --- | --- | --- |
| 两条路径依次新建、列举、改名、更新权限、完成、重开、再次完成并发送 | 标题变为 named，完成后回到空闲，工具依次仅收到 first 和 second | client-hub.integration.test.ts |
| 标记完成，确认后点击撤销 | 依次只发一次完成和重新打开指令，撤销按钮随即收起 | 验收目录中的 undo.spec.ts、undo.log |
| 取消永久删除，再次选择并单独勾选移除 Worktree | 取消无写入，默认不选移除，明确选中后提交对应编号。目录共享而保留时显示保留提示 | workspace.spec.ts、desktop/src/local.test.ts |
| 从普通渲染代码直接请求删除，或使用错误 Worktree 编号 | 无确认的操作被拒，错误编号不能移除工作树 | preload.test.ts、client-hub.integration.test.ts |
| 保存权限未返回时调整思考深度、点击发送，模拟保存失败与排队期间编辑 | 控件仍可用，策略串行合并，发送等待保存。失败回退并阻止发送，期间新增编辑不会被误发或清空 | workspace.spec.ts、desktop/src/local.test.ts、client-core/src/local.test.ts |
| 在会话 s 保存模型与权限时切至 b，再分别模拟断线重连与移除原会话 | 只切换时剩余权限仍写入 s。重连或移除后拒绝旧队列。失败提示指向原会话，模型改变后更新可选档位并拒绝过时值 | 两组 local.test.ts |
| 思考深度低已在途或排队时切到只支持高的模型，分别不再选择或显式选择高 | 合并后的模型请求不继承旧值，只有切换后显式选择才写入高。保留同期权限修改 | desktop/src/local.test.ts，三组受控延迟 |

## 检索与切换

| 前置条件和操作 | 新端预期与实测 | 证据 |
| --- | --- | --- |
| 模拟 ⌘K，按标题、项目、两个目录、设备名称与编号、分支、工具及多词查询缓存 | 可离线检索。按需要关注、进行中、已完成分组，同组按活动时间排序，设备间同名编号不混淆 | shell.test.ts、session-search.test.ts |
| 11 个结果下输入无匹配词、组词期间回车、⌘9、向上循环选择 | 无匹配与组词不跳转。第九项有快捷键，第十项没有，⌘9 选中编号 8，向上循环可打开编号 10 | session-picker.spec.ts |
| 展开已完成组并右键重开，在线重命名，离线检查管理按钮 | 对应命令携带目标，离线管理按钮禁用 | 同上 |
| 移除首项再回车、切换设备、切换中按 ⌘1 或回车 | 不跳至替换行，设备切换关闭搜索，切换中没有写入 | 同上 |
| 尚未选项目时重启，随后刷新目录并移除会话 | 离线可恢复目录，移除目标与迟到列表不能使旧会话重新可写 | client-core/src/local.test.ts |

## 回归与证据范围

本机证据位于 `~/Library/Application Support/KotoMigration/P5/` 下按日期与提交命名的目录。首轮 `20261215-481ea33` 的 Vitest 通过 771 项。打包时重新下载 Electron 过慢，中止该次下载后核对缓存与 45.7.0 依赖清单 SHA-256 一致，重新打包及后续检查通过。第二轮 `20261215-812ff7f` 的 Vitest 通过 776 项，19 步回归通过。每轮均跳过一项需真实登录的 agy 测试。

终验使用独立检出 `5b7946e`，本机目录 `20261215-5b7946e` 留存 verify.sh、status、分项日志、截图及 SHA256SUMS。撤销验证额外将 undo.spec.ts 临时放入该副本 apps/desktop/browser，打包后运行 `pnpm exec playwright test browser/undo.spec.ts`，检查后移除。仅测试代码使用受控快照模拟状态回传，未改动生产组件。

| 操作 | 终验结果 | 日志 |
| --- | --- | --- |
| 锁定安装、类型检查、lint、两名 worker 运行 Vitest | 779 项通过，1 项跳过。另复跑 8 个聚焦文件，159 项通过 | install、typecheck、lint、test、focus |
| 协议与设计令牌生成、离线 Diff 重建、检查工作树 | 追踪文件无差异，验证副本没有未跟踪文件 | protocol、tokens、diff-web、drift、tracked |
| 桌面 Playwright 两轮与撤销探针，构建 Storybook 并测试设计包 | 桌面 16 项、撤销 1 项、设计包 8 项通过。两轮桌面截图按主题哈希相同，八张候选图未批准 | shell、screenshots、undo、storybook、design、images/ |
| 打包、沙盒、附件手势、双路冷启与恢复 | 原版 Electron 加载包内资源通过。直连收发各 2 条，远端各 3 条，审批竞争和附件丢回执对账通过 | package、smoke、gestures、dual |
| 本机常规、崩溃及多题三轮 | 每轮去重前均为 1 次创建、0 次追加，前两轮跨两次启动只修改文件一次，多题仅回答一次 | local、crash、multi |

未更换安装或操作日常服务。真实输入法与菜单、真实模型、隔离桌面与用户视觉确认待验。未改 Apple 工程，本轮未重跑 iOS 归档，历史结果见 [P4 联验](p4-signed.md)。行内技能与连续阅读由 #110 覆盖，文件内容检索由 #111 覆盖。
