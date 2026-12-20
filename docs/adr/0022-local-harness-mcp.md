# 开发会话通过本机 MCP 查询，跨机器查询交给 Mind

Mind（PA）持有跨机器的全局上下文。为避免给每条 Coding Session 增加一条跨机器访问路径，内置 MCP 只查询所属 Machine 上获准访问的数据。即使 Hub 在线，也不列举其他 Machine、不返回远端缓存、不代理跨机器查询。跨机器问题由用户向 Mind 提出，沿用现有授权机制。

Machine 提供统一的 `koto` MCP 服务。服务端为每条 Coding Session 绑定独立的调用身份，从中确定 Machine、Project、Harness 和有效权限。工具参数中的目标标识不能改变调用者身份。保留用户原有 MCP 配置，不改写全局配置文件。

## 本机读取边界

用户主动创建的 Coding Session 默认可查询本机已注册的 Project 及其开发会话，方便跨项目复用经验。Mind 派发的 Coding Session 仅可查询目标 Project，避免派发扩大 PA 的数据访问范围。两者均可检索自身历史及范围内已完成的会话，均禁止读取 Mind Session。

服务端独立检查数据访问授权，命令执行权限不授予数据访问权。范围内的只读请求免逐次审批，首版不增加设置入口。恢复时保留原有访问范围。

## 首版工具与发现

当前 Machine 信息并入 `koto_capabilities`，取消 `koto_machine_list`。其余只读工具按模块注册，项目使用 `koto_project_list`、`koto_project_read`，会话使用 `koto_session_list`、`koto_session_search`、`koto_session_read`。

首版即支持按需发现。优先使用 Harness 原生工具搜索，避免重复发现。自行提供搜索时，初始暴露 `koto_capabilities` 和 `koto_tool_search`，搜索后动态公开匹配工具。固定工具列表的客户端额外暴露 `koto_tool_call` 代理调用。搜索结果与实际调用均检查权限。

独立注入简短英文工具指令，说明本机范围、当前可用的发现方式、跨机器问题应询问 PA，以及普通编码任务无需使用 Koto 工具。工具参数由发现机制提供。详见 [P1 验收清单](../spec/local-harness-mcp.md)。

## 可用性与调用记录

Codex、Claude Code、通用 ACP 和 Antigravity 默认启用内置 MCP。启动、连接或注册失败时，保留 P0 上下文和 Harness 原生能力，停止注入不可用的工具说明。连接恢复后重新注册并更新说明。

现有工具时间线展示工具名称、查询目标、执行状态和结果摘要。其他会话的完整正文仅按授权返回给调用方，避免复制到当前会话的展示记录。
