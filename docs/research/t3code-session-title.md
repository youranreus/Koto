# 根据首个问题生成会话标题

2026-12-23 用户确认，每个 Coding Session 只自动命名一次。第二天继续聊、切换设备或再次打开都沿用原名。手动改名优先。

## T3 Code 的做法

参考版本为 pingdotgg/t3code 的 739704f19f28。

- [首次发送](https://github.com/pingdotgg/t3code/blob/739704f19f2800bba80974f4b0fb28f8ecee43d6/apps/server/src/orchestration-v2/Orchestrator.ts#L8935-L8975)时先显示临时标题，再把消息标识交给后台任务。已有指定标题的会话保留原名，维护命令不占用首次命名机会。
- [标题生成服务](https://github.com/pingdotgg/t3code/blob/739704f19f2800bba80974f4b0fb28f8ecee43d6/apps/server/src/orchestration-v2/ThreadTitleRegenerationService.ts#L154-L256)按标识读取首条消息，可结合附件、项目名和标题指令，使用独立配置的文本生成模型。首次生成最多重试两次，总超时 45 秒。主动重新生成另有入口，可以参考对话历史。
- [改名时取消待处理请求](https://github.com/pingdotgg/t3code/blob/739704f19f2800bba80974f4b0fb28f8ecee43d6/apps/server/src/orchestration-v2/Orchestrator.ts#L6314-L6320)，[完成时核对请求标识](https://github.com/pingdotgg/t3code/blob/739704f19f2800bba80974f4b0fb28f8ecee43d6/apps/server/src/orchestration-v2/Orchestrator.ts#L6645-L6669)。过期结果不会覆盖新标题。

## Koto 实现（用户已验收）

1. 在 [SessionManager](../../apps/machine/src/session-manager.ts) 统一处理创建时带问题、先创建再发送两条路径。仅在首次有效用户问题成功入队且未指定标题时启动一次后台任务。跳过重复发送、维护命令和历史会话回填。
2. 沿用[现有提取规则](../../apps/machine/src/session-title.ts)，立即显示首个有效行，最多 40 个字符。后台用首条用户原文概括任务，保留关键专名，跟随提问语言，忽略技能前缀和系统注入内容。例如本次需求可命名为「根据首问自动命名会话」。
3. 用户确认复用当前编码工具的授权，优先选择目录中的轻量模型，找不到时沿用会话模型，无需新设置。独立调用不向原会话追加消息。生成失败、超时、返回空值或工具缺少该能力时保留原题，不阻塞正常回复。首版不增加手动重新生成入口。
4. 依照 [ADR 0020](../adr/0020-realtime-session-sync.md)，由 Machine 校验并发布变更。写回时原子核对待处理请求标识。手动改名使请求失效，即使用户又改回临时标题，旧结果也不能生效。会话删除后丢弃结果。

[Machine 数据库](../../apps/machine/src/store.ts) v17 保存新会话是否仍在等待首个问题。入队时在同一事务内消耗命名机会。旧会话默认关闭，手动改名永久关闭。只为用户创建的编码会话发起生成，纯附件消息等待后续文字。每次最多尝试一次，45 秒后取消，进程重启不补发。

Codex 使用临时只读执行并关闭已配置的 MCP 服务，Claude 使用无工具且不保存历史的 SDK 调用，Antigravity 使用独立临时目录和沙箱计划模式。通用 ACP 和不兼容的启动配置保留本地标题。

验收应覆盖两条创建路径、手动改名与生成并发、跨端同步、跨天续聊、生成失败及首条消息重发。现有[生命周期测试](../../apps/machine/src/session-lifecycle.integration.test.ts)覆盖本地标题提取及后续消息保持标题。
