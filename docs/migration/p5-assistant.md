# #109 助理从任务看板到跨机派发与交接

按 [#109](https://github.com/youranreus/Koto/issues/109) 与 [#89 逐项清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 核对 [#97](https://github.com/youranreus/Koto/issues/97) 故事 8、9、13、15、16、18、30。2026-12-15 从 `0610de2` 干净检出，在 macOS 27.2.1 arm64、Node 26.15.0、pnpm 12.29.0 上验证。旧端基线沿用 [2eb57c5](p0-build.md)，#89 记录旧版助理重试只带文字和引用，附件退回输入框。本次未启动对照端，各行旧端同机操作均待验。

下表列出自动化通过项。服务联验使用临时 Hub、Machine 和受控 Hermes 或编码工具，交接使用临时 Git 仓库。浏览器以生产组件和受控状态验证交互。原版 Electron 使用隔离配置。日志 `focus.log` 覆盖 tests/client-{mind,tasks,dispatch}.integration.test.ts 等 10 个文件，`shell.log` 记录 apps/desktop/browser 下的 Playwright 操作。

## 助理与消息恢复

| 样本与操作 | 新端预期与实测 | 证据 |
| --- | --- | --- |
| 已配对后模拟 ⌘1 对应命令，读另一端新建的主会话，发送“你好” | 进入唯一主对话。收到流式片段后以正式回复替换，用户消息 1 条，共 2 组 | shell.test.ts、workspace.spec.ts、client-mind |
| 固定任务后再次添加相同来源，取消固定再添加，随后重新固定 | 固定项不重复加入输入框，重新固定后草稿中不再重复引用 | client-mind |
| 点击失效来源，随后从派发会话的助理名称徽章回跳 | 失效时明确提示，合法徽章转到派发来源 | workspace.spec.ts、session-picker.spec.ts |
| 慢回合中另写新稿再中断 | 只调用一次发送、一次中断，回到空闲，新稿未发出也未被清除 | client-mind |
| 离线导入 offline.txt，两种格式引用同一任务，重启后模拟上传失败，另写新稿再重试 | 只保留一个引用，失败消息仍有附件，重试再次上传，新稿保留 | client-mind |
| 仅附 only.txt，上传返回时使原目标失效，随后显式重试 | 第一次不提交，重试保留原文件名和 4 字节内容，新稿不变，另一配对身份不能复用 | client-mind |
| 发送 only once 后丢失回执，用另一设备查询再重连 | 另一设备查不到该回执。原设备冷启按操作编号核对成功，恢复对应轮次的来源，发送调用总计一次 | client-mind |
| 提交分别返回失败和结果未知，分别直收或丢掉回执再核对 | 四种路径均保留输入、附件和引用。未知时不自动重发，用户明确操作后保留新稿，原附件 original.txt 与任务引用均在 | client-mind |
| 旧 Hub 不支持查询或只有布尔回执，随后补回权威结果 | 保持未知，重发前再次核对，迟到成功回执阻止重复发送。过期的回合恢复标识不能解除当前回合 | client-mind |
| 合成粘贴 32 KiB 文本，再加一个汉字 | 边界值仍允许普通粘贴，超出后拦截并请求转附件。未读写真正的剪贴板 | workspace.spec.ts、workspace.test.ts |
| 纯引用，另测 10 MiB、10 MiB 加 1 字节、5 件和第 6 件，重启后移除一件 | 纯引用只有一条用户消息、无附件。上限可用，超限拒绝，重启保留 5 件，移除后重读剩 4 件 | probes.log，见下方补测 |

## 任务看板

| 样本与操作 | 新端预期与实测 | 证据 |
| --- | --- | --- |
| 打开抽屉，检查 ⇧⌘K 对应命令，再模拟任务链接 | 已配对时启用看板命令，任务链接定位同一标题。已删除来源只提示失效 | shell.test.ts、workspace.spec.ts、task-board.spec.ts |
| 打开三列看板，分别开关已完成和已取消，再输入筛选词 | 两类关闭状态单独过滤，筛选结果不含无关行 | task-board.spec.ts |
| 双客户端新建“调试任务”、改名、开始处理、评论“跟进”、定时挂起再清除 | 另一端可见新增项，状态、评论和挂起时间与服务结果一致，清除后时间为空 | client-tasks |
| 模拟创建失败，修正后再创建，取消删除，随后断线 | 失败后保留输入，修正后可提交。取消不调用删除，断线禁新增与删除 | task-board.spec.ts |
| 转入助理多次，重连后用过时目标删除，再用当前目标确认 | 引用仅一份，保留原文，消息数为零。过时操作被拒，最后确认删除后列表为空 | client-tasks |

## 派发与停止

| 样本与操作 | 新端预期与实测 | 证据 |
| --- | --- | --- |
| 两个客户端对同一提案分别提交 edit-A、edit-B，另在浏览器调整任务内容与权限 | Hub 仅接受一次，目标只执行胜方内容，双方看到批准，另一端提示已处理。权限受提案上限约束 | client-dispatch、dispatch.spec.ts |
| 目标下线后批准再拒绝，模拟丢失拒绝回执并重连 | 不能批准，Hub 仍接受拒绝。核对后状态为已拒绝，提交总计一次，旧连接操作被拒 | client-dispatch |
| 组件模拟已锁定、时钟快进 65 秒，服务返回已取消或已过期 | 锁定时不能批准，仍可拒绝有效提案。过期禁用两种决定，取消、过期和另一端处理使用不同提示 | dispatch.spec.ts、client-dispatch |
| 两台临时 Machine，分别确认单机、全局紧急停止及解除 | 单机只锁一台，全局锁两台，解除后各自回到零锁定。确认期间另一端先锁定不会把停止变成解除 | client-dispatch、dispatch.spec.ts |
| 用无关按钮和改写后的命令尝试停止、派发审批或重发 | 缺少对应点击、换设备、改范围、改内容或改目标均被拒，匹配动作才放行 | gestures.log、attachment-gestures.cjs |

## 交接与回溯

| 样本与操作 | 新端预期与实测 | 证据 |
| --- | --- | --- |
| 临时仓库有未提交改动，组件模拟另有一笔未推送提交，预览后取消 | 提醒未提交、未推送且不会同步源码。取消未发出交接 | client-dispatch、dispatch.spec.ts |
| 目标登记 main 后切至 feature。预览主目录，错项目、篡改简报或替换确认编号 | 不将默认分支声明为当前分支。错误目标和失效确认都被拒绝 | client-dispatch |
| 选另一台设备，创建 handoff-preview 工作树，附加 Check this 确认启动 | 预览含历史和备注，目标收到的首轮文本与预览完全一致。记录关联的源和派生会话，原确认不能再次使用 | client-dispatch |
| 改选已有工作树并取消立即开始，另切换工具至 Claude | 确认使用选定工作树和已核对的简报，预览请求带入新的工具编号。仅验证组件选择，无真实模型调用 | dispatch.spec.ts、tool.log |
| 目标离线后尝试交接，再改选同一台设备仅建会话 | 离线时原来源和已建关联均保留。同机只建会话也有来源链接，未新增首轮请求 | client-dispatch |
| 派生已创建但首轮失败，重启后重新打开交接 | 展示核对提示和现有派生入口，旧确认和直接重试均受阻。显式核对后才可重新预览，派生会话与首轮调用各一次 | client-dispatch、dispatch.spec.ts |

## 回归与证据范围

本机证据根目录为 `~/Library/Application Support/KotoMigration/P5/`。终验目录 `20261215-0610de2` 保存 verify.sh、status、分项日志、候选图、补测探针和 SHA256SUMS。额外验证在干净回归结束后临时将 assistant-probes.test.ts 放入 tests、assistant-tools.spec.ts 放入 apps/desktop/browser，分别运行 Vitest 和桌面 Playwright，完成后移除并检查工作树。未改动生产代码。

| 操作 | 实测 | 日志 |
| --- | --- | --- |
| 锁定安装、类型检查、lint、两名 worker 全仓 Vitest | 804 项通过，跳过需登录真实 agy 的一项。另 69 项聚焦、2 项补测通过 | install、typecheck、lint、test、focus、probes |
| 协议与令牌生成、离线 Diff 重建 | 追踪文件零差异，检出无新增文件 | protocol、tokens、diff-web、drift、tracked |
| 桌面 Playwright 两轮、补测工具切换，Storybook 和设计包 | 桌面 38 项、工具切换 1 项、设计包 8 项通过。两轮桌面截图按主题哈希一致，八张候选图待用户确认 | shell、tool、storybook、design、screenshots、images/ |
| 打包、沙箱、附件手势、双路冷启与恢复 | 未授权的工作台调用被拒，沙箱通过。直连收发各 2 条，远端各 3 条，双路单边恢复、附件丢回执与审批竞争通过 | package、smoke、gestures、dual |
| 本机常规、崩溃、多题 | 各轮去重前 1 次创建、0 次追加。前两轮分别跨重启只修改文件一次，多题只回答一次 | local、crash、multi |

同日 `20261215-7e3a819-apple` 的 16 份证据校验通过，已比对 `7e3a819..0610de2` 的 apple 和 packages/protocol 无差异。无 Node 环境下 Swift 四包分别通过 22、182、131、7 项，共 342 项。通用模拟器 x86_64 和 arm64 构建、TestFlight 归档演练与离线资源比对均通过。Xcode 报告 CoreSimulator 版本偏旧及 CoreDevice 插件加载警告，未启动模拟器。

未安装同身份应用或操作日常服务。隔离桌面的真实快捷键、系统面板、剪贴板、真实模型、实体 iOS 端显示和用户视觉确认仍待验。共享 Markdown 阅读和 Lexical 编辑器由 #110 接入。此记录不构成 P5 放行。
