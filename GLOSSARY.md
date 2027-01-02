# Koto

Koto 是一个面向单人多机场景的一体化个人智能体与开发工作台系统（"One mind across all your machines"），将分散在多台设备上的开发上下文统一到同一颗个人大脑之下。

> 本词汇表仅约束工程、代码、协议与架构文档中的内部统一语言；面向用户的界面文案映射与禁用清单见 [`docs/agents/ui-copy.md`](./docs/agents/ui-copy.md)。

## Language

**Mind**:
用户自行运行并接入 **Hub** 的个人智能体（日常亦称 PA）。用户在各台 **Client** 上通过同一条主对话流与它交互。
_Avoid_: Bot, Assistant

**Mind Binding**（助理接入关系）:
**Hub** 与一个 **Mind** 之间的独立配对关系，标识接入身份与 **Mind Session** 的归属。每个 **Hub** 同时最多有一个有效绑定，离线保留绑定，解配后重新接入会建立新绑定。

**Mind Avatar**（助理头像）:
用户为当前 **Mind Binding** 选择的助理形象，在各 **Client** 上标识同一个 **Mind**。头像可以通过表情和动作传达工作进度或提醒用户查看回复。

**Hub**:
用户自建的常驻中枢，负责 **Client**、**Machine** 与 **Mind** 之间的消息中继、全局上下文索引和跨设备授权。每个 **Hub** 可接入一个 **Mind**，未接入时仍支持设备管理和开发会话。
_Avoid_: Server, Relay, Cloud

**Machine**:
接入 **Hub** 的一台计算设备（如个人电脑、公司电脑、云主机），负责承载本机 **Project** 与 **Harness**。
_Avoid_: Node, Host, Worker

**Machine Form Factor**（设备形态）:
**Machine** 的硬件类别，包括笔记本、小型主机、一体机、台式主机和服务器。设备改名、切换查看它的 **Client** 或上下线都不会改变设备形态。

**应用托管**：
本机 **Machine** 的运行周期由桌面 **Client** 管理的模式。关闭窗口仍可继续工作，退出应用后本机服务停止。

**Machine Presence**（设备在线状态）:
**Hub** 向 **Client** 报告的远端 **Machine** 在线或离线的状态。**Client** 与 **Hub** 失联期间，远端设备的当前状态未知。

**Machine Connection**（设备连接）:
桌面 **Client** 与本机 **Machine** 之间的本地直连通道。访问远端 **Machine** 不维护单独的设备连接，统一共享 **Client** 到 **Hub** 的连接。

**Client**:
面向用户交互的终端应用（v1 涵盖 macOS 桌面端与 iOS 移动端），用于访问 **Hub**（及本机 **Machine**）。
_Avoid_: App, Frontend, Terminal

**Harness**:
运行在 **Machine** 上的外部编码 Agent 执行器（如 Claude Code、Codex、Antigravity、Grok Build）。
_Avoid_: Runner, Agent, Backend

**Fast Mode**（快速模式）:
当前模型提供的加速选项。开启后，用户保留所选模型和思考深度，以更快获得回复，可能消耗更多额度。

**Koto Runtime Context**（基础上下文）:
Koto 向 **Harness** 提供的当前 **Coding Session** 的运行信息与 **Client** 展示约定，范围限于本次会话所在的 **Machine**、**Project** 和实际可用的能力。

**Project**:
某台 **Machine** 上的代码仓库或工作目录，作为一等上下文对象同时对 ADE 视图与 **Mind** 可见。
_Avoid_: Workspace, Repo

**Project Instructions**（项目提示词）:
用户为某台 **Machine** 上的 **Project** 设定的长期指令，适用于该项目下的所有 **Coding Session**，包括 **Mind** 派发的任务所用的会话。

**Session**:
一次持续的对话与执行上下文；分为绑定特定 **Project** 与 **Harness** 的 **Coding Session**，以及承载 **Mind** 单一主对话流的 **Mind Session**。
_Avoid_: Thread, Chat, Conversation

**Session Draft**（新会话草稿）:
用户为发起一条 **Coding Session** 准备的独立内容与环境选择。同一 **Project** 可以有多份草稿，每份草稿都能独立恢复或废弃。

**Creation Receipt**（会话创建回执）:
用于核对一次新建 **Coding Session** 请求的结果。会话已创建和首条消息已被接收是两个独立事实。首条消息被接收后，智能体仍可能执行失败。

**Session Title**（会话标题）:
用于识别 **Coding Session** 的简短名称，可由用户指定，也可根据用户的首个问题自动生成。

**Steer**（引导）:
用户向 **Coding Session** 中正在执行的轮次追加指令，让该轮次根据新信息继续执行。

**Subagent**（子 Agent）:
由 **Coding Session** 内的主 Agent 直接或间接委派、独立执行部分工作的智能体。它在执行中产生的消息和工具调用属于它自身，主 Agent 采纳结果后撰写的回复属于主 Agent。

**Subagent Session**（子会话）:
一个 **Subagent** 执行委派任务时产生的独立对话与执行记录，归属于发起委派的 **Coding Session** 或上一级 **Subagent Session**。其标题为只读且按委派任务自动确定，优先表达任务内容而非执行器内部代号。

**Delegated Task**（委派任务）:
父 Agent 交给 **Subagent** 的一次工作，有独立的目标、状态和结果。同一 **Subagent Session** 可先后承载多个委派任务并保留对话上下文。

**Native Delegation**（原生委派）:
由 **Harness** 创建并管理 **Subagent** 的委派方式。

**Koto Delegation**（Koto 委派）:
父 Agent 通过 Koto 发起、由 Koto 管理 **Subagent Session** 执行过程的委派方式。父 Agent 可在用户允许的范围内选择 **Harness** 和模型。

**Side Chat**（侧聊）:
用户从一条 **Coding Session** 主动分叉出的对话。它归属于原会话，继承分叉时的上下文，此后独立积累对话历史。

**Session Timeline**（会话时间线）:
**Session** 内的有序记录，涵盖消息、思考过程、工具调用、**Session Plan** 更新、**Context Compaction** 和待处理交互，同一条消息可分多次生成、一次工具调用可经历多个状态。**Coding Session** 向用户展示完整记录并折叠工具调用，而 **Mind Session** 仅展示用户与 **Mind** 的对话消息（含单轮内的中间回复）、**Structured Question** 及必要的异常/中断状态，不展示思考过程、工具调用、**Context Compaction** 和系统消息。

**Time to First Token**（TTFT，首次输出等待时间）:
一次模型请求从发出到首次收到有效输出的时长。一个 **Coding Session** 轮次可以包含多次模型请求，每次请求都有各自的首次输出等待时间。

**Generation TPS**（生成速率）:
模型在 **Coding Session** 中生成输出时每秒产生的 Token 数。计时仅覆盖实际生成输出的时段，排除首个 Token 前的等待、工具执行和等待用户回应的时间。

**Context Window Selection**（上下文长度选择）:
一条 **Coding Session** 为当前模型选用的上下文窗口档位，可跟随执行设备上该模型的默认值，也可指定该 **Harness** 支持的长度。它与当前已用的上下文量、触发 **Context Compaction** 的阈值相互独立。

**Context Compaction**（上下文压缩）:
**Coding Session** 内 **Harness** 自动或经用户指令压缩历史上下文的事件记录，作为独立条目持久保存在 **Session Timeline** 中，记录进行中、完成、失败或中断状态以及可用的压缩前后 Token 数量，不折叠进工具调用分组。

**Timeline Item**（时间线条目）:
**Session Timeline** 中具有独立身份和展示位置的一条记录。同一轮可以包含多条正文，正文续写和工具状态变化都属于各自原有的条目。

**Settled**:
用户主动将 **Coding Session** 标记完成后的可逆状态。会话移入侧栏的已完成分组，释放空闲 **Harness** 与终端资源。单轮回复结束、拒绝审批或停止生成都不会自动完成会话。用户可重新打开会话或发送新消息恢复活跃。
_Avoid_: Archived, Closed, Done

**Session Plan**（会话计划）:
Agent 在一条 **Coding Session** 中维护的有序步骤及其执行进度。步骤全部完成与用户将会话标为 **Settled** 相互独立。
_Avoid_: Task, Todo

**Subscription Usage**（订阅用量）:
执行会话的 **Machine** 上，当前 **Harness** 登录账号在各额度周期内的使用比例与重置时间。同一账号的多个会话共享额度。

**Task**:
由 **Mind** 在其任务看板中维护的自主研究条目或个人待办/复查项，独立于运行在各 **Machine** 上的 **Coding Session**。
_Avoid_: Card, Ticket, Todo

**Handoff**:
当一条 **Coding Session** 需要跨 **Machine** 或在同一 **Machine** 上切换 **Harness** 继续推进时，基于前序规范化转录与变更摘要生成结构化交接简报，并在目标环境开启新 **Coding Session** 同时挂接血缘指针的上下文接力机制。
_Avoid_: Migration, Transfer, Sync Session

**Machine Security Ceiling**:
由目标 **Machine** 持有的硬限制，分别约束 **Mind** 的跨设备操作、所有 **Coding Session** 的执行权限以及 **Mind** 派发会话的额外执行权限。

**Remote Grant**:
独立于 **Machine Security Ceiling** 的跨设备授权，包括 **Mind** 的操作授权和助理会话的执行权限限制。更换 **Mind** 时默认沿用已有授权。

**Dispatch Proposal**:
当 **Mind** 请求向目标 **Machine** 的 **Project** 发起、续写、**Handoff** 或中断 **Coding Session** 且受策略约束需人工审批时，由 **Hub** 持久化生成的带时效异步授权单，供用户在 **Client** 上审阅、微调参数并批准或拒绝。
_Avoid_: Approval Ticket, Action Request, Pending Command

**Structured Question**（结构化提问）:
**Coding Session** 或 **Mind Session** 中由 Agent 明确发起、可逐题作答的一组问题。同步提问挂起当前调用等待用户回应，异步提问允许 Agent 继续工作，发起轮次结束后用户仍可作答。

**Runtime Request**:
当某条 **Coding Session** 内的 **Harness** 尝试执行受策略限制的工具调用、高危命令或发起同步的 **Structured Question** 时，由所属 **Machine** 实时挂起并推送至各在线 **Client** 的会话内交互请求（独立于跨机派发层的 **Dispatch Proposal**）。
_Avoid_: Tool Prompt, Permission Popup, Elicitation Dialog

**Session Command**（会话命令）:
用户在 **Coding Session** 中以 `/` 调用的操作，用于查看会话信息、调整配置或请求 **Harness** 执行特定动作。**Session Command** 与 **Skill** 共用选择入口，前者由 Koto 处理，后者随消息交给 **Harness**。

**Skill**:
由特定 **Harness** 按其原生规则在用户级或 **Project** 级目录中发现的可复用能力说明包（含名称、描述与指令文档），在 **Coding Session** 中以规范化 `$skill-name` 语法显式唤起并由对应 **Harness** 适配执行。
_Avoid_: Plugin, Preset, Prompt Template

**Skill Catalog**:
指定 **Machine** 上的 **Harness** 在给定工作目录中可用的全部 **Skill**，包括用户级和项目级技能。新建 **Coding Session** 时，选定目标后即可确定目录范围，无需先发送消息。

**Session Workspace**:
一条 **Coding Session** 在所属 **Machine** 上实际使用的工作目录，可以是 **Project** 根目录或该会话使用的 Git Worktree。

**User Terminal**:
供用户交互操作的终端实例，可归属一份 **Session Draft** 或一条 **Coding Session**。它与 **Harness** 自行执行命令的环境相互独立。

**Terminal History**:
归属一个 **User Terminal** 的近期屏幕内容与可向上回看的输出。原进程结束后，这些内容仍可供用户查看。
_Avoid_: Shell 命令历史

**Run Action**:
在 **Project** 中定义、可由用户在具体 **Session Workspace** 中重复启动的开发任务，例如启动服务或运行测试。

**Workspace Reference**:
指向当前 **Session Workspace** 内文件或文件夹的行内引用。目标 **Machine** 可直接读取对应路径，引用本身不携带文件内容。

**Code Selection**:
用户从文件中选取的一段代码，包含来源路径、起止行号及选取时的文本快照。与 **Workspace Reference** 不同，文件后续改动不会改变已选内容。

**Message Quote**:
用户在消息中引用的整条消息或选中的一段对话。引用保留来源和引用时的完整原文，可跨主会话与侧聊使用。

**Attachment**:
随消息提供的文件、图片或文本内容。目标 **Machine** 无需访问发送方的原始路径即可读取内容。

**HTML Preview Snapshot**（HTML 预览快照）:
Agent 在 **Session** 中展示交互页面时保存的 HTML 和所需本地资源。快照随会话保留，原文件的修改或删除不会改变已保存的内容。

**Available Desktop Update**:
已公开、适配本机且版本高于当前安装版本的 Koto 桌面正式版。跳过某个版本只关闭该版本的提醒，用户仍可手动发现并安装它。

**Prepared Desktop Update**:
已在本机完成安装准备的 **Available Desktop Update**。本机工作允许重启且准备结果仍然有效时，可直接替换当前应用。
