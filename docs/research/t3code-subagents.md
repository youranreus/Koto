# T3 Code 的子会话与任务委派

[#212](https://github.com/youranreus/Koto/issues/212) 调研，基于 [T3 Code b66a4daf](https://github.com/pingdotgg/t3code/tree/b66a4daf5084af722cc2f63a0e6d25d8d0f07ec4) 的静态源码。本文不改变 Koto 的产品决策。

## 两条执行路径

- 原生子会话（provider_native）由执行器创建。T3 将事件整理成可展示的记录，详情按执行器能力获取。用户向父会话发指令。能否停止单个任务另行判断，不能从只读推断所有操作都不可用。[原生记录](https://github.com/pingdotgg/t3code/blob/b66a4daf5084af722cc2f63a0e6d25d8d0f07ec4/packages/provider-core/src/server/subagentProjection.ts) · [停止条件及树结构](https://github.com/pingdotgg/t3code/blob/b66a4daf5084af722cc2f63a0e6d25d8d0f07ec4/packages/client-runtime/src/state/threadSubagents.ts#L89-L130)
- 应用委派（app_owned）由父 Agent 调用 MCP 的 delegate_task 发起。新线程初始只收到任务描述，可选模型、项目、机器和独立工作树。用户可直接在委派线程补充要求、处理审批。执行权限和交互模式受父级约束。[使用说明](https://github.com/pingdotgg/t3code/blob/b66a4daf5084af722cc2f63a0e6d25d8d0f07ec4/docs/user/subagents.md) · [权限收敛](https://github.com/pingdotgg/t3code/blob/b66a4daf5084af722cc2f63a0e6d25d8d0f07ec4/apps/server/src/mcp/delegatedTaskModes.ts)
- 两者共用[子会话记录](https://github.com/pingdotgg/t3code/blob/b66a4daf5084af722cc2f63a0e6d25d8d0f07ec4/apps/server/src/persistence/Migrations/OrchestrationV2/Subagents.ts)，分别存储父节点、运行、来源、执行器线程和应用线程。委派任务结束后再向该线程发送消息会取得新的任务 ID。一个线程可以承载多次委派。

## 任务完成和结果送达

父 Agent 可查询能力、发起委派、查询状态和取消任务。子线程一轮结束时，若下级工作仍在进行，任务可处于等待子级状态。结果可用后唤醒父级，读取最终结果会确认送达。取消覆盖排队、运行及后代委派，保留已经完成的结果。启动调度按额度限制退避并逐步恢复。[工具契约](https://github.com/pingdotgg/t3code/blob/b66a4daf5084af722cc2f63a0e6d25d8d0f07ec4/apps/server/src/mcp/toolkits/orchestrator/tools.ts) · [送达确认](https://github.com/pingdotgg/t3code/blob/b66a4daf5084af722cc2f63a0e6d25d8d0f07ec4/apps/server/src/mcp/OrchestratorMcpService.ts#L2590-L2615) · [启动调度](https://github.com/pingdotgg/t3code/blob/b66a4daf5084af722cc2f63a0e6d25d8d0f07ec4/apps/server/src/orchestration-v2/DelegateLaunches.ts)

## Koto 的决定

现有[协议](../../packages/protocol/src/subagents.ts)和 [Machine 实现](../../apps/machine/src/subagents.ts)已支持父子关系、摘要和增量读取。主会话或侧聊是发起位置，原生或应用委派是执行归属，二者相互独立。[ADR 0035](../adr/0035-subagent-sessions-and-side-chats.md) 已确认双轨并存，Koto 委派由 #218 独立交付。等待超时后转为完成唤醒的实现见 [awaitTask](https://github.com/pingdotgg/t3code/blob/b66a4daf5084af722cc2f63a0e6d25d8d0f07ec4/apps/server/src/mcp/OrchestratorMcpService.ts#L2861-L2893)。Koto 的调度和恢复方案见[委派设计](../design/koto-delegation.md)。
