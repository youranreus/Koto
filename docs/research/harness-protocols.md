# 主流 Coding Harness 接入协议与能力矩阵调研报告

> 调研日期：2026-12-09
> 对应 Ticket：[Issue #2 — 调研主流 Coding Harness 接入协议与能力矩阵](https://github.com/youranreus/Koto/issues/2)
> 术语约定：遵循仓库 [GLOSSARY.md](../../GLOSSARY.md)（**Mind** / **Hub** / **Machine** / **Harness** / **Project** / **Session** / **Coding Session** / **Mind Session** / **Stream**）。引用上游协议原始字段或方法名时保留代码标识符（如 Codex 的 `thread/*`、Cursor 的 `chatId`）。

---

## 1. 调研结论速览

1. **协议格局判断：双轨适配层（原生控制面优先 + ACP 通用底座）是现阶段最优架构。**
   - **ACP（Agent Client Protocol）** 已成为跨编辑器/跨客户端的通用开放标准（v1 已被 Cursor CLI、Antigravity、OpenCode 以及官方维护的 `claude-agent-acp`、`codex-acp` 采用；v2 Preview 正在演进）。
   - 但首批核心 **Harness** 中，**Claude Code**（Agent SDK / `stream-json`）与 **Codex**（`codex app-server` JSON-RPC 2.0）的**原生控制面能力显著强于 ACP v1**（例如运行中 `steer` 插话、细粒度文件检查点回滚、原生 diff 增量流、只读历史投影、托管后台任务等）。业界标杆多 Harness 工作台 **T3 Code**（`pingdotgg/t3code`）的工程选型也印证了这一点：对 Claude Code / Codex / OpenCode / Pi 均走原生协议或官方 SDK，同时构建统一 ACP 运行时承载 Antigravity 及长尾 ACP Harness。
2. **Git Worktree 应由 Koto 的 Machine 侧统一编排，而非依赖各 Harness 私有实现。**
   - Claude Code（`<repo>/.claude/worktrees/<name>`）、Cursor CLI（`~/.cursor/worktrees/<reponame>/<name>`）、OpenCode（内置 `Worktree` 服务）各自维护不同的 worktree 目录布局、锁定策略与清理生命周期；Codex app-server 与 Pi 则完全以 `cwd` 作为工作目录输入。Koto 在 **Machine** 层统一创建/追踪/回收 Git Worktree，再将目录作为 `cwd` 注入各 **Harness**，可彻底消除跨 Harness 路径分裂与锁残留问题。
3. **Mind 消费与接续各 Harness 历史 Coding Session 完全可行，但必须「协议读优先、磁盘解析降级、禁止跨进程直接写原生存储」。**
   - 所有主流 Harness 均支持通过程序化 API 列出、读取或续写（`resume` / `fork`）历史 **Coding Session**；但各家官方文档（尤其是 Claude Code 与 Codex）均明确提示本地 JSONL/SQLite 内部 schema 随版本演进且存在 writer lock，因此 **Mind** 检索与跨机摘要应优先调用各 Harness 的只读协议接口（如 Codex `thread/read`、Claude Agent SDK `listSessions`/`getSessionMessages`、ACP `_session/read` 或 `session/list`+`session/load`、OpenCode `session.view`），离线扫描本机文件仅作为降级只读索引。

---

## 2. 主流 Coding Harness 协议能力总矩阵

| 维度 | Claude Code | OpenAI Codex | Cursor CLI / ACP | OpenCode | Pi Coding Agent | Antigravity (`agy`) | ACP 开放标准 (v1 / v2 Preview) |
|---|---|---|---|---|---|---|---|
| **推荐程序化协议** | Agent SDK (`@anthropic-ai/claude-agent-sdk`) / CLI `stream-json` | `codex app-server` (JSON-RPC 2.0 over stdio / WS / Unix socket) | `cursor-agent acp` (ACP v1) 或 `@cursor/sdk` / CLI `stream-json` | 本地 HTTP + SSE Server (`packages/server`) 或 `opencode acp` | `pi --mode rpc` (JSONL over stdio) 或同进程 TS SDK | `agy acp` (ACP v1) 或 CLI `stream-json` | JSON-RPC 2.0 over stdio (NDJSON) |
| **流式事件粒度** | 文本 delta (`stream_event`)、thinking、tool_use/result、tool_progress、subagent 嵌套、retry、usage | `item/agentMessage/delta`、`item/reasoning/*`、`item/commandExecution/outputDelta`、`item/fileChange/patchUpdated`、`turn/diff/updated`、`turn/plan/updated` | ACP `session/update` 通知；CLI `--stream-partial-output` 输出增量文本 | SSE 全局/会话事件流；ACP `session/update` + 子会话扩展 | `message_update` (文本/thinking/toolCall delta)、`tool_execution_*`、`agent_settled` | ACP `session/update` 通知；CLI `stream-json` | v1: `agent_message_chunk` / `agent_thought_chunk` / `tool_call(_update)` / `diff`；v2 新增 `tool_call_content_chunk` / `terminal_output_chunk` / `replay_complete` |
| **持久化位置与格式** | `~/.claude/projects/<encoded-cwd>/<session-id>.jsonl` | `~/.codex/sessions/YYYY/MM/DD/rollout-<ts>-<id>.jsonl` + SQLite State DB | 本地持久化（`agent ls`/`--resume`，具体存储结构未在公开文档冻结） | SQLite 数据库（默认 `opencode.db`，支持 `OPENCODE_DB`） | `~/.pi/agent/sessions/<cwd-group>/*.jsonl`（v3 树状 `id`/`parentId`） | 本地 SQLite + protobuf metadata（`<profile>/antigravity-acp/conversations/<uuid>.db`） | 协议不规定存储路径，由 Agent 自行管理 |
| **恢复 / 分叉 / 续写** | `resume` / `forkSession` / `resumeSessionAt` / `listSessions` / `getSessionMessages` / `streamInput` | `thread/resume` / `thread/fork` / `thread/revert` / `thread/list` / `thread/read` / `turn/start` | ACP 实测支持 `loadSession` + `session/list`（未宣告 `fork`/`resume`）；CLI `--resume`/`--continue` | HTTP `session.get`/`fork`/`revert.*`/`prompt`；ACP 支持 `load`/`list`/`resume`/`fork`/`close` | CLI `--session`/`--fork`；RPC `switch_session`/`fork`/树导航 `/tree` | ACP 实测完整宣告 `load`/`list`/`resume`/`fork`/`close`；CLI `--resume`/`--continue` | v1 仅 `session/load`（可选）；v2 将 `list`/`resume`/`close`/`fork` 纳入协议体系 |
| **工具权限审批钩子** | SDK `canUseTool` 回调；Hooks `PreToolUse` / `PermissionRequest` | 服务端主动请求 `item/commandExecution/requestApproval`、`item/fileChange/requestApproval`、`item/permissions/requestApproval` | ACP `session/request_permission`；CLI `--auto-review` / `--force` / `--sandbox` | HTTP `permission` handler；ACP `session/request_permission` | 扩展通过 `extension_ui_request` (`select`/`confirm`/`input`/`editor`) 阻塞等待客户端回复 | ACP `session/request_permission`；`_meta.antigravity.autoReview`；CLI `--mode`/`--dangerously-skip-permissions` | Agent → Client 反向 RPC：`session/request_permission`（`allow_once`/`allow_always`/`reject_once`/`reject_always`） |
| **中断与运行中干预** | `Query.interrupt()`（需 streaming input）；`stopTask()` / `backgroundTasks()` | `turn/interrupt` 中断；`turn/steer` 运行中插话 | ACP `session/cancel` | HTTP `session.interrupt`；ACP `session/cancel` | RPC `abort` 中断；`steer` / `follow_up` 队列干预 | ACP `session/cancel` | `session/cancel` 通知 + 通用 `$/cancel_request` |
| **Git Worktree 协作** | 内置 `-w/--worktree`（`.claude/worktrees/<name>`）+ `WorktreeCreate`/`WorktreeRemove` Hooks | 协议层透传 `cwd`，无内置私有 worktree 管理 | CLI 内置 `-w/--worktree`（`~/.cursor/worktrees/<repo>/<name>`）+ `.cursor/worktrees.json` | Core 内置一等 `Worktree` 模块（支持多策略创建/删除） | 透传 `cwd`，无内置 worktree 管理 | 透传 `cwd` + `--add-dir`（支持 `additionalDirectories`） | 通过 `session/new.cwd`（v2/RFD 增加 `additionalDirectories`） |
| **官方/社区 ACP 现状** | 官方 ACP 组织维护 [`@agentclientprotocol/claude-agent-acp`](https://github.com/agentclientprotocol/claude-agent-acp)（支持 v1 + v2 Preview） | 官方 ACP 组织维护 [`@agentclientprotocol/codex-acp`](https://github.com/agentclientprotocol/codex-acp)（基于 App Server） | 原生内置 `cursor-agent acp`（实测 v1） | 原生内置 `opencode acp` | 无官方内置 ACP（原生为自定义 JSONL RPC） | 原生内置 `agy acp`（实测 v1 + 扩展） | 规范仓库 [`agentclientprotocol/agent-client-protocol`](https://github.com/agentclientprotocol/agent-client-protocol) |
| **T3 Code 参考选型** | `@anthropic-ai/claude-agent-sdk` | `codex app-server` (`effect-codex-app-server`) | `@cursor/sdk` (独立 worker 进程) | 本地 HTTP/SSE Server (`OpenCodeRuntime`) | `pi --mode rpc` (严格 LF 帧解析) | `agy acp` (复用统一 `provider-acp`) | 统一 `effect-acp` + `provider-acp-registry` |

---

## 3. 首批重点 Harness 深度核验

### 3.1 Claude Code（Anthropic）

#### 已证实事实
1. **程序化交互接口与传输**：
   - **CLI Headless 模式**：通过 `claude -p --output-format stream-json --verbose` 输出 NDJSON 事件流；配合 `--include-partial-messages` 输出增量内容块；配合 `--input-format stream-json` 可通过 stdin 发送多轮 NDJSON 消息实现长生命周期双向会话，并支持 `--replay-user-messages` 确认输入回放。[一手信源：Claude Code Headless Docs](https://code.claude.com/docs/en/headless.md)、[CLI Reference](https://code.claude.com/docs/en/cli-reference.md)
   - **Claude Agent SDK（TypeScript / Python）**：官方封装了与 CLI 通信的完整双向控制协议（`query()` 返回 `AsyncGenerator<SDKMessage, void>` 扩展接口 `Query`），并提供 `startup()` / `prewarm()` 预热子进程以降低首轮延迟。[一手信源：Agent SDK TypeScript Reference](https://code.claude.com/docs/en/agent-sdk/typescript.md)、[anthropics/claude-agent-sdk-typescript](https://github.com/anthropics/claude-agent-sdk-typescript)
   - **Bare 模式加速与安全隔离**：CLI 提供 `--bare` 标志，跳过 hooks / skills / CLAUDE.md / MCP 自动发现（且不读取 OAuth 凭据，仅用 `ANTHROPIC_API_KEY` 或 `apiKeyHelper`）；注意官方文档明确警告：未加 `--bare` 时，`claude -p` 会在未信任目录静默执行项目 `.claude/settings.json` 中的 hooks 与 `.mcp.json`。[一手信源：Claude Code Headless Docs](https://code.claude.com/docs/en/headless.md)
2. **流式事件结构（`SDKMessage`）**：
   - 联合类型完整覆盖：`system`（含 `init`、`api_retry`、`control_request_progress`、`model_refusal_fallback`）、`assistant`（含 `BetaMessage`、`parent_tool_use_id`、`usage_report`、`context_usage`）、`user`、`result`、`stream_event`（`SDKPartialAssistantMessage`）、`tool_progress`、`tool_use_summary`、`thinking_tokens`、`files_persisted`、`task_started`/`task_progress`/`task_notification`、`hook_started`/`hook_progress`/`hook_response`、`permission_denied`、`prompt_suggestion` 等。[一手信源：Agent SDK TypeScript Reference — `SDKMessage`](https://code.claude.com/docs/en/agent-sdk/typescript.md)
   - 子代理嵌套追踪：每条嵌套消息携带 `parent_tool_use_id`；默认转发 `tool_use`/`tool_result`，启用 `--forward-subagent-text`（或 `CLAUDE_CODE_FORWARD_SUBAGENT_TEXT`）可完整转发文本与 thinking 块。[一手信源：Claude Code Headless Docs](https://code.claude.com/docs/en/headless.md)
3. **Coding Session 持久化、恢复与分叉**：
   - **磁盘路径**：默认存储为 `~/.claude/projects/<project>/<session-id>.jsonl`（`<project>` 为工作目录路径中非字母数字字符替换为 `-`，超 200 字符截断并追加路径哈希）；可通过 `CLAUDE_CONFIG_DIR` 迁移根目录，通过 `cleanupPeriodDays`（默认 30 天）控制保留期。[一手信源：Claude Code Sessions — Where transcripts are stored](https://code.claude.com/docs/en/sessions.md)
   - **官方格式稳定性声明**：文档明确指出 JSONL 内部条目格式随版本变化，不建议外部脚本直接解析，推荐改用 Agent SDK 的 `listSessions()`、`getSessionInfo()`、`getSessionMessages()`、`renameSession()`、`tagSession()`、`forkSession()` 或 Alpha 特性自定义 `sessionStore` 适配器。[一手信源：Sessions Docs](https://code.claude.com/docs/en/sessions.md)、[Agent SDK TypeScript Reference](https://code.claude.com/docs/en/agent-sdk/typescript.md)
   - **跨进程续写与后台冲突处理**：CLI `--resume <id|name|jsonl-path>` 支持跨项目/跨 worktree 查找会话；但若目标会话正在后台运行，带管道/重定向或 `--output-format json` 等标志时 CLI 会以退出码 1 拒绝接管，此时需使用 `--fork-session` 创建副本或先 `claude stop <id>`。[一手信源：Sessions Docs](https://code.claude.com/docs/en/sessions.md)
4. **工具权限审批、中断与文件回滚**：
   - **权限审批**：Agent SDK 提供 `canUseTool` 异步回调（在 `allowedTools` / 规则 / `permissionMode` 未自动放行时触发），并支持运行时 `setPermissionMode()` 与 `setMcpPermissionModeOverride()`；同时 CLI/SDK 支持声明式 Hooks 事件 `PreToolUse`、`PermissionRequest`、`PostToolUse`、`PostToolUseFailure` 等。[一手信源：Agent SDK Reference](https://code.claude.com/docs/en/agent-sdk/typescript.md)、[Hooks Reference](https://code.claude.com/docs/en/hooks.md)
   - **中断与检查点**：`Query.interrupt()`（仅 streaming input 模式可用，CLI ≥ v2.1.205 返回 `SDKControlInterruptResponse` 包含待处理消息回执）；启用 `enableFileCheckpointing: true` 后可调用 `Query.rewindFiles(userMessageId, { dryRun })` 回滚文件变更。[一手信源：Agent SDK Reference — `Query`](https://code.claude.com/docs/en/agent-sdk/typescript.md)
5. **Git Worktree 与 ACP 适配**：
   - CLI 内置 `-w/--worktree [name]` 在 `<repo>/.claude/worktrees/<name>` 创建隔离 worktree，且支持 `WorktreeCreate`/`WorktreeRemove` Hooks；但文档明确指出 `-p` 非交互模式下 Claude **不会自动清理 worktree 且保留 git worktree lock**，必须由外层编排器显式 unlock 并 remove。[一手信源：Claude Code Worktrees Docs](https://code.claude.com/docs/en/worktrees.md)
   - ACP 组织官方维护 [`@agentclientprotocol/claude-agent-acp`](https://github.com/agentclientprotocol/claude-agent-acp)（同时支持 ACP v1 与 ACP v2 Preview，提供独立二进制包及 `_session/read` 只读追尾读取扩展、session cursor fork、幂等 `idempotencyKey`）。

---

### 3.2 OpenAI Codex（`openai/codex`）

#### 已证实事实
1. **程序化交互接口与传输**：
   - **Codex App Server（首选深度集成协议）**：`codex app-server` 实现双向 JSON-RPC 2.0 协议（线上省略 `"jsonrpc":"2.0"` 字段头）。支持 3 种传输层：默认 `stdio://`（NDJSON）、`ws://IP:PORT`（实验性 WebSocket，提供 `/readyz`、`/healthz` 及 `--ws-auth capability-token` / `signed-bearer-token` 鉴权）、`unix://[PATH]`（Unix domain socket 上的 WebSocket Upgrade）。本地实测 `codex-cli 0.175.0` 还提供 `codex app-server daemon`、`proxy`、`generate-ts` 与 `generate-json-schema` 子命令以生成与版本精确绑定的协议绑定。[一手信源：OpenAI Codex App Server Docs](https://developers.openai.com/codex/app-server.md)、[openai/codex `codex-rs/app-server/README.md`](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)、本地 `codex-cli 0.175.0` 实测
   - **Non-interactive CLI (`codex exec`)**：面向脚本/CI，支持 `--json` 输出 JSONL 事件流与 `codex exec resume` 续写；但无交互审批能力，官方明确建议产品级集成使用 `app-server`。[一手信源：`docs/exec.md`](https://github.com/openai/codex/blob/main/docs/exec.md)、[Codex App Server Docs](https://developers.openai.com/codex/app-server.md)
2. **协议方法与流式事件结构**（核验自 [`codex-rs/app-server-protocol/src/protocol/common.rs`](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/src/protocol/common.rs)）：
   - **生命周期与会话管理（`thread/*`）**：`initialize` → `initialized` 握手；`thread/start`、`thread/resume`、`thread/fork`、`thread/revert`、`thread/list`、`thread/read`、`thread/turns/list`、`thread/items/list`、`thread/items/read`、`thread/search`、`thread/compact/start`、`thread/archive`、`thread/delete`、`thread/unsubscribe`、`thread/name/set`、`thread/readState/update`（实验性已读回执）等。
   - **轮次与干预（`turn/*`）**：`turn/start`、`turn/steer`（运行中插话引导）、`turn/interrupt`（中断当前轮次）、`turn/settings/update`。
   - **流式通知（ServerNotification）**：
     - 轮次级：`turn/started`、`turn/completed`、`turn/diff/updated`（实时统一 diff 更新）、`turn/plan/updated`
     - 条目级：`item/started`、`item/completed`、`item/agentMessage/delta`（文本流）、`item/reasoning/summaryTextDelta` & `item/reasoning/textDelta`（推理流）、`item/plan/delta`、`item/commandExecution/outputDelta`（终端实时输出）、`item/fileChange/outputDelta` & `item/fileChange/patchUpdated`（文件变更补丁流）、`item/mcpToolCall/progress`、`item/autoApprovalReview/started|completed`（Guardian 自动审核事件）。
3. **工具权限审批（ServerRequest）**：
   - App Server 反向向客户端发起 JSON-RPC 请求：`item/commandExecution/requestApproval`（含托管策略下的 `kind: "humanCommand"` 强制人工确认检查点）、`item/fileChange/requestApproval`、`item/permissions/requestApproval`、`item/tool/requestUserInput`、`item/tool/call`（动态工具回调）。客户端返回 `accept` / `decline` / `cancel` 等决策；若无具备能力的客户端在线，审批会被安全拒绝并在重连时走审批重放流程。[一手信源：`common.rs`](https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/src/protocol/common.rs)、[`codex-rs/app-server/README.md`](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)
4. **Coding Session 持久化位置**：
   - **Rollout JSONL 文件**：存储于 `~/.codex/sessions/YYYY/MM/DD/rollout-YYYY-MM-DDThh-mm-ss-<thread_id>.jsonl`（归档位于 `archived_sessions` 子目录；revert 后的分支文件名追加 `_<rollout_id>`），每行包含 `timestamp`、`ordinal` 与序列化 `RolloutItem`。[一手信源：`codex-rs/rollout/src/list.rs`](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/list.rs)、[`rollout_file_name.rs`](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/rollout_file_name.rs)
   - **SQLite State DB 索引**：`codex-rs/rollout/src/state_db.rs` 维护本地 SQLite 元数据索引（用于快速 `thread/list`、cwd 过滤与 path 定位），并提供文件系统扫描修复兜底（`useStateDbOnly` 可选）。同时存在 `writer_lock.rs` 防止多进程并发写冲突。[一手信源：`state_db.rs`](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/state_db.rs)、[`writer_lock.rs`](https://github.com/openai/codex/blob/main/codex-rs/rollout/src/writer_lock.rs)
5. **ACP 适配**：
   - 原 `zed-industries/codex-acp` 已正式迁移至 [`@agentclientprotocol/codex-acp`](https://github.com/agentclientprotocol/codex-acp)（基于 `codex app-server` 构建）。支持 ACP v1/v2、`_session/steering`、`_session/read`（不获取 Codex writer lock 的只读历史回放）、`_session/rewind`、cursor fork、MCP-over-ACP 与原生子代理会话。[一手信源：`agentclientprotocol/codex-acp` README](https://github.com/agentclientprotocol/codex-acp/blob/main/README.md)

---

### 3.3 Cursor CLI / Cursor ACP（`cursor-agent` / `agent`）

#### 已证实事实
1. **程序化交互接口（三种形态）**：
   - **ACP 模式 (`cursor-agent acp` / `agent acp`)**：通过本地 `cursor-agent`（版本 `2026.12.04-3564be9`）实测 `initialize`（`protocolVersion: 1`）握手，返回原始能力如下：
     ```json
     {
       "protocolVersion": 1,
       "agentCapabilities": {
         "loadSession": true,
         "mcpCapabilities": { "http": true, "sse": true },
         "promptCapabilities": { "audio": false, "embeddedContext": false, "image": true },
         "sessionCapabilities": { "list": {} }
       },
       "authMethods": [
         {
           "id": "cursor_login",
           "name": "Cursor Login",
           "description": "Authenticate using existing Cursor login credentials. Run 'agent login' first if not logged in."
         }
       ]
     }
     ```
     可见当前 `cursor-agent acp` 实现 **ACP v1**，支持 `session/new`、`session/load`、`session/list`、`session/prompt`、`session/cancel`、图片输入与 HTTP/SSE MCP，但**尚未在 `sessionCapabilities` 中宣告 `fork`、`resume` 或 `close`**。[一手信源：本地 `cursor-agent 2026.12.04-3564be9` 实测]
   - **CLI Print / Stream-JSON 模式**：`agent -p --output-format stream-json --stream-partial-output` 输出增量事件流；支持 `--resume [chatId]`、`--continue`、`agent create-chat`、`agent ls`、`--mode plan|ask`、`--auto-review`（服务端分类器自动审批安全工具调用）、`--sandbox enabled|disabled`、`--force/--yolo`、`--workspace`、`--add-dir`。[一手信源：本地 `cursor-agent --help` 实测]
   - **官方 `@cursor/sdk`**：T3 Code 的 [`@t3tools/provider-cursor`](https://github.com/pingdotgg/t3code/blob/main/packages/provider-cursor/package.json) 直接依赖 `@cursor/sdk@1.5.5`，并通过独立 worker 进程消费 `InteractionUpdate`、`ToolCall`、`RunResult` 与 `SteerAckOutcome`（说明在需要 steering 与细粒度状态控制时，SDK 能力覆盖高于 `cursor-agent acp` v1）。[一手信源：`pingdotgg/t3code` `packages/provider-cursor/src/server/adapter.ts`](https://github.com/pingdotgg/t3code/blob/main/packages/provider-cursor/src/server/adapter.ts)
2. **Git Worktree 与远端 Worker**：
   - CLI 原生支持 `-w, --worktree [name]`（创建于 `~/.cursor/worktrees/<reponame>/<name>`）、`--worktree-base <branch>` 及 `.cursor/worktrees.json` 初始化脚本；另有 `agent persist`（断开终端保活）与 `agent worker`（连接 Cursor Cloud 的本机执行器）。[一手信源：本地 `cursor-agent --help` 实测]
3. **官方文档重定向与品牌/API Key 兼容性注意（重要实测发现）**：
   - 调研当日（2026-12-09）实测 `curl -sI https://cursor.com/docs/cli/acp` 返回 `HTTP/2 308` 跳转至 `https://docs.grok.com/build/cli/headless-scripting#acp`，同时本地 `cursor-agent --help` 的 `--api-key` 提示同时接受 `GROK_BUILD_API_KEY` 与 `CURSOR_API_KEY` 环境变量。在 Koto 适配层中应以实际二进制能力探测（ACP `initialize` 响应 / CLI `--help` / SDK 版本）为准，而非硬编码单一厂商文档假设。

#### 未证实 / 待实测项
- `cursor-agent acp` 在触发工具调用时是否完整发出 `session/request_permission` 与 `diff` 内容块，以及是否支持 ACP v2 协商（需在已登录环境下做一次端到端 prompt Spike）。
- Cursor CLI 本地 chat 会话（`agent ls` / `--resume <chatId>`）的确切磁盘存储路径、格式与跨进程并发读写锁机制（无公开冻结格式文档，待本机抓包/文件观测验证）。
- `@cursor/sdk` 的公开 npm 授权与独立第三方客户端分发许可条款。

---

## 4. ACP 开放标准与扩展候选 Harness 摸底

### 4.1 ACP（Agent Client Protocol）标准自身

#### 已证实事实
- **规范仓库**：[`agentclientprotocol/agent-client-protocol`](https://github.com/agentclientprotocol/agent-client-protocol)，基于 JSON-RPC 2.0，默认通过子进程 `stdio`（NDJSON）通信。[一手信源：ACP v1 Overview](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v1/overview.mdx)
- **ACP v1 核心面**：
  - Client → Agent 方法：`initialize`、`authenticate`（可选 `logout` / `auth/status`）、`session/new`、`session/load`（需 `loadSession` capability）、`session/prompt`、`session/set_mode`；通知：`session/cancel`、`$/cancel_request`。
  - Agent → Client 流式通知：`session/update`，涵盖 `agent_message_chunk`、`agent_thought_chunk`、`tool_call`（含 `toolCallId`、`title`、`name`、`kind`: `read|edit|delete|move|search|execute|think|fetch|switch_mode|other`、`status`、`content`、`locations`、`rawInput`/`rawOutput`）、`tool_call_update`、`plan`、`current_mode_update`、`available_commands_update` 等。
  - Agent → Client 反向回调：`session/request_permission`（选项类型 `allow_once` / `allow_always` / `reject_once` / `reject_always`）、`fs/read_text_file`、`fs/write_text_file`、`terminal/*`。[一手信源：ACP v1 Tool Calls](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v1/tool-calls.mdx)、[Cancellation](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v1/cancellation.mdx)
- **ACP v2（Preview）关键演进**（核验自 [`docs/protocol/v2/migration.mdx`](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v2/migration.mdx) 与 [`docs/protocol/v2/overview.mdx`](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v2/overview.mdx)）：
  - 统一 `initialize` 双向对称结构（`info` 必填 + `capabilities`）；鉴权统一为 `auth/login` + `auth/logout`。
  - 会话管理大幅增强：`session/list`、`session/resume`（配 `replay_complete` 标记回放结束）、`session/close`、`session/fork`（含 cursor 语义）、`session/delete`、`session/set_title` 进入标准/RFD 轨道。
  - 流式增量与终端体验升级：新增 `tool_call_content_chunk`（单条内容块流式增量）、`terminal_update` & `terminal_output_chunk`（Agent 托管的展示终端流）、`tool_call_update` 明确 upsert 语义并新增 `cancelled`/`paused` 状态；移除 `current_mode_update`，统一并入 `config_option_update`。
- **关键缺口**：无论是 ACP v1 还是当前 v2 Preview，**运行中 steering（mid-turn 注入消息）** 与 **只读追尾历史读取（不独占会话锁）** 仍属于各家 `_session/steering`、`_session/read` 私有扩展，尚未成为所有 ACP Agent 的通用基线。

---

### 4.2 OpenCode（`anomalyco/opencode`）

#### 已证实事实
- **双协议架构（HTTP + SSE Server & 原生 ACP）**：
  - **本地常驻 HTTP + SSE Server**：`packages/server/src/handlers/session.ts` 暴露极完整的会话 API，包括 `session.list`、`session.create`、`session.get`、`session.view`、`session.import`/`export`、`session.fork`（支持 `before` 位置分叉）、`session.prompt`、`session.interrupt`、`session.compact`、`session.diff`、`session.revert.stage|clear|commit`、`session.switchAgent`/`switchModel`、`session.contextUsage`，并有独立的 `permission.ts` 与 `event.ts`（SSE 事件总线）handler。[一手信源：`anomalyco/opencode` `packages/server/src/handlers/session.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/server/src/handlers/session.ts)
  - **原生 ACP Server (`opencode acp`)**：`packages/cli/src/acp/agent.ts` 完整实现 `session/load`、`session/list`、`session/resume`、`session/close`、`session/fork`，并通过 `_meta["opencode/child-session-updates"]` 支持子会话事件流，支持 `opencode-login` 终端认证流。[一手信源：`packages/cli/src/acp/agent.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/cli/src/acp/agent.ts)、[`capabilities.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/cli/src/acp/capabilities.ts)、[OpenCode ACP Docs](https://opencode.ai/docs/acp/)
- **持久化与 Worktree**：
  - 统一存储在 SQLite 数据库（`packages/cli/src/database-path.ts`，默认 `opencode.db`，可通过 `OPENCODE_DB` 指定，支持 `:memory:`）。[一手信源：`database-path.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/cli/src/database-path.ts)
  - `packages/core/src/worktree.ts` 提供一等 `Worktree` 管理模块与持久化表 `WorktreeTable`。[一手信源：`packages/core/src/worktree.ts`](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/worktree.ts)

---

### 4.3 Pi Coding Agent（`earendil-works/pi`，原 `badlogic/pi-mono`）

#### 已证实事实
- **协议模式**：提供 **同进程 TypeScript SDK** 与 **跨语言子进程 RPC 模式（`pi --mode rpc`）**，以及一次性脚本流模式（`pi --mode json`）。
  - **RPC 协议特点**：基于严格 LF (`\n`) 分帧的 JSONL 双向协议（文档特别强调**不可使用 Node.js `readline`**，因为 `readline` 会按 `U+2028`/`U+2029` 切行破坏合法 JSON 字符串）。命令带可选 `id` 异步关联响应；`prompt` 仅代表入队，客户端需监听 `agent_settled`（而非单次 `agent_end`）判断含自动重试/压缩/steering 在内的整个运行彻底空闲。[一手信源：`earendil-works/pi` `rpc.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)、[`json.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/json.md)
  - **权限与人工交互钩子**：Pi 核心工具权限确认通过 Extension 机制触发 `extension_ui_request`（阻塞对话框类型 `select` / `confirm` / `input` / `editor`，带可选服务端超时自动回退）→ 客户端返回 `extension_ui_response`；另支持单向通知型 UI 消息（`notify` / `setStatus` / `setTitle`）。[一手信源：`rpc-extension-ui.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-extension-ui.md)
  - **中断与干预**：支持 `abort` 中断、`steer` 与 `follow_up` 队列消息，以及运行中切换模型/思考等级。
- **树状 Session 持久化**：
  - 默认位于 `~/.pi/agent/sessions/`（按工作目录分组，可通过 `--session-dir` 或 `PI_CODING_AGENT_SESSION_DIR` 覆盖）。采用 **v3 树状 JSONL**（首行为 `SessionHeader`，后续每个条目含 `id` 与 `parentId`），天然支持同一文件内 `/tree` 无损分支切换、`/fork` 派生独立新文件（记录 `parentSession` 指针）与 `/clone`。[一手信源：`session-format.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md)、[`sessions.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sessions.md)
- **ACP 状态**：官方未内置 `pi acp` 子命令，接入需走其原生 JSONL RPC 协议（T3 Code 的 `provider-pi` 即采用 `--mode rpc`）。

---

### 4.4 Antigravity（`agy` CLI）

#### 已证实事实
- **本地 CLI 实测（`agy 1.5.27`）**：
  - 原生内置 **`agy acp`**（Agent Client Protocol stdio server），支持 `--process-per-session`（单会话独立 worker 进程隔离）、`--add-dir`、`--sandbox`、`--dangerously-skip-permissions`、`--login`（ACP terminal auth）、`--app-data-dir`。
  - 实测 `agy acp` 的 ACP `initialize` 握手响应显示其实现了当前最完整的 ACP v1 扩展集：
    ```json
    {
      "protocolVersion": 1,
      "agentInfo": { "name": "Antigravity ACP Server", "version": "1.5.27" },
      "agentCapabilities": {
        "loadSession": true,
        "promptCapabilities": { "image": true, "audio": true, "embeddedContext": true },
        "sessionCapabilities": {
          "resume": {}, "close": {}, "load": {}, "list": {},
          "additionalDirectories": {}, "fork": {}
        },
        "mcpCapabilities": { "http": true },
        "auth": { "logout": {} },
        "_meta": {
          "antigravity": { "tier": true, "systemPrompt": { "append": true }, "autoReview": true }
        }
      }
    }
    ```
    认证方式宣告支持 `oauth-personal`、`oauth-business`、`gemini-api-key`、`agent-platform`。
  - 同时 CLI 非交互模式支持 `--print --input-format stream-json --output-format stream-json`、`--conversation`/`--resume`/`--continue`、`--mode (accept-edits, auto, plan)`、`--effort` 与 `agy conversations list|clean|compact`。[一手信源：本地 `agy 1.5.27` `--help`、`agy acp --help` 及实测 ACP 握手]
- **会话持久化（经 T3 Code 一手源码交叉印证）**：
  - T3 Code 的 [`AntigravitySessionFiles.ts`](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/acp/AntigravitySessionFiles.ts) 确认 Antigravity 本地会话数据存于 `<profile>/antigravity-acp/conversations/<uuid>.db`（SQLite 数据库，内含 protobuf 编码的 `TrajectoryMetadata` blob 记录 `sessionId` 与 `workspaceUris`）。

#### 未证实 / 待实测项
- `agy acp` 的公开外部稳定性 SLA 与后续是否原生升级至 ACP v2（目前实测握手为 `protocolVersion: 1`；尚无公开独立外部协议变更日志文档）。

---

## 5. 一手工程参考：T3 Code（`pingdotgg/t3code`）多 Harness 抽象剖析

T3 Code 是目前开源社区中覆盖面最全的多 Harness 工程参考实现（已内置 10 个 Driver：Codex、Claude、Cursor、OpenCode、Antigravity、Pi、Kiro、Fx、Muse 与通用 `AcpRegistryDriver`）。[一手信源：`apps/server/src/provider/builtInDrivers.ts`](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/builtInDrivers.ts)

其架构设计对 Koto 有 4 点关键启示：

1. **「原生优先 + ACP 兜底」的务实协议选型**：
   - Claude Code → `@anthropic-ai/claude-agent-sdk`（[`ClaudeProvider.ts`](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/ClaudeProvider.ts)）
   - Codex → `codex app-server`（自研类型安全客户端 `effect-codex-app-server`，[`CodexProvider.ts`](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/CodexProvider.ts)）
   - Cursor → `@cursor/sdk` 独立 worker 进程（[`packages/provider-cursor`](https://github.com/pingdotgg/t3code/blob/main/packages/provider-cursor/src/server/CursorAgentSdkProcessRunner.ts)）
   - OpenCode → 托管本地 HTTP/SSE Server + 健康检查账本（[`OpenCodeRuntime.ts`](https://github.com/pingdotgg/t3code/blob/main/packages/provider-opencode/src/server/OpenCodeRuntime.ts)）
   - Pi → `pi --mode rpc` 严格 LF 帧解析器（[`packages/provider-pi/src/server/rpc.ts`](https://github.com/pingdotgg/t3code/blob/main/packages/provider-pi/src/server/rpc.ts)）
   - Antigravity & 第三方 ACP Agent → 统一复用 `effect-acp` + `provider-acp`（[`AntigravityProvider.ts`](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/AntigravityProvider.ts)）
2. **解耦「上层会话标识」与「底层原生会话标识」**：
   - [`ProviderAdapter.ts`](https://github.com/pingdotgg/t3code/blob/main/packages/provider-core/src/server/ProviderAdapter.ts) 严格区分 Koto 式的上层对象（`AppThread` / `Run` / `Checkpoint`）与底层 Harness 对象（`ProviderSession` / `ProviderThread` / `ProviderTurn` / `TurnItem`）。这允许在 Harness 进程重启、模型切换甚至跨 Harness Handoff 时保持上层 **Coding Session** 连续。
3. **统一运行时事件与反向审批抽象**：
   - 所有 Harness 的异构事件都被归一化为 `ProviderAdapterV2Event` 流，所有反向人工交互（命令审批、文件写审批、提问表单 `elicitation`）都统一收敛为 `RuntimeRequest` + `respondToRuntimeRequest(requestId, decision / answers)`。
4. **能力显式声明与优雅降级**：
   - 通过 `getCapabilities()`、`needsOwnTurn()`（区分原生支持 `steerTurn` 还是需要排入下一轮）以及可选方法（`compactThread?`、`stopTask?`、`applyModelSelection?`、`unloadThread?`）处理不同 Harness 的能力差异，而非强行求最小公分母抹平高级特性。

---

## 6. 对 Koto 架构的直接设计建议

### 6.1 最小公共能力契约（Koto Harness Adapter Interface）

建议在 Koto **Machine** 侧定义统一的 `HarnessAdapter` 契约，划分为 **Baseline（所有 Harness 必选）** 与 **Capabilities（按能力协商启用）**：

| 层级 | 核心操作 / 事件 | 说明 |
|---|---|---|
| **Baseline 生命周期** | `probe()` / `openSession(projectCwd, policy)` / `closeSession()` | 检测二进制、鉴权状态与支持的能力集；绑定单一 **Project**（或独立 worktree 目录） |
| **Baseline 会话与轮次** | `createSession()` / `resumeSession(nativeId)` / `sendTurn(input)` / `interruptTurn()` | 所有目标 Harness 均具备的最小公共交集 |
| **Baseline 标准化事件流** | `text_delta`、`thinking_delta`、`tool_call_started/updated/completed`、`file_diff`、`turn_started/completed`、`usage_updated`、`error` | 向上推送至 **Hub**，同时驱动 ADE 前端渲染与 **Mind** 增量索引 |
| **Baseline 权限审批通道** | `permission_requested(reqId, kind, detail, options)` ↔ `respondPermission(reqId, decision)` | 覆盖 Codex `requestApproval`、Claude `canUseTool`、ACP `request_permission`、Pi `extension_ui_request`、OpenCode `permission` |
| **Optional 能力扩展** | `listNativeSessions` / `readSessionSnapshot` / `forkSession` / `steerTurn` / `rollbackCheckpoint` / `setModeOrModel` / `compactSession` | 通过 capability flags 暴露给前端与 **Mind**；缺失时由上层优雅降级（如不支持 `steerTurn` 则前端排队为下一 turn） |

### 6.2 首批与扩展 Harness 适配路线图

1. **P0（首批核心原生适配器）**：
   - **Codex Adapter**：直接对接 `codex app-server`（优先 `stdio://` 或本地 `unix://`），利用其原生 `turn/diff/updated`、`turn/steer`、`item/*/requestApproval` 与 `thread/read`，并通过 `codex app-server generate-ts` 锁定协议 schema。
   - **Claude Code Adapter**：优先对接 `@anthropic-ai/claude-agent-sdk`（TypeScript）而非裸拼 CLI 参数，直接获得 `canUseTool`、`interrupt()`、`rewindFiles()`、`listSessions()`/`getSessionMessages()` 与 `prewarm()` 能力（若 Koto Machine 守护进程选用非 Node 运行时如 Go/Rust，可采用轻量 Node/Bun sidecar 或评估 `@agentclientprotocol/claude-agent-acp` v2）。
2. **P0/P1（统一通用 ACP Adapter）**：
   - 构建一个同时兼容 **ACP v1 与 ACP v2 Preview** 的通用 `AcpHarnessAdapter`，一套代码即可一次性覆盖 **Cursor ACP**（`cursor-agent acp`）、**Antigravity**（`agy acp`）、**OpenCode**（`opencode acp`）以及任意遵循 ACP 规范的新 Harness（亦可在原生 SDK 不可用时作为 Claude/Codex 的备选通道）。
3. **P2（按需深度适配器）**：
   - 当需要 Pi 的树状分支/`steer` 能力，或 OpenCode 的 HTTP 持久化多端共享与细粒度 `session.diff`/`revert` 能力，或 Cursor 的运行中 steering 时，再按需补充 `PiRpcAdapter` / `OpenCodeHttpAdapter` / `CursorSdkAdapter`。

### 6.3 Git Worktree 协作边界

- **统一由 Koto Machine 侧管理 Git Worktree**（创建分支/worktree、状态追踪、合并、解锁与回收），禁止在调用 Harness 时透传各家私有 `-w/--worktree` 参数。
- **原因**：
  1. Claude Code 在 `-p`/SDK 模式下创建 worktree 后不会自动清理且保留 git worktree lock；
  2. Cursor CLI 将 worktree 放在 `~/.cursor/worktrees/...`，Claude Code 放在 `<repo>/.claude/worktrees/...`，会导致 **Hub** 与 **Mind** 难以统一归属到同一个 **Project**；
  3. Codex app-server、ACP 与 Pi 本身均以标准 `cwd` 接收目录，由 Machine 统一管理可实现 100% 一致的目录隔离与跨 Harness 切换。

### 6.4 Mind 跨机读取与接续各 Harness 历史 Coding Session 的可行性

按目标操作分为三个层次评估：

1. **层次 A：Mind 只读消费历史上下文（用于全局记忆、跨机搜索、Stream 摘要）—— 高度可行**
   - **首选路径（在线协议读取，无锁/低风险）**：
     - Codex：`codex app-server` 的 `thread/list` + `thread/read`（或 `thread/turns/list` 配合 `itemsView: "summary"`），以及 `codex-acp` 的 `_session/read`（明确声明不获取 writer lock）。
     - Claude Code：Agent SDK `listSessions()` + `getSessionMessages()`；或 `claude-agent-acp` 的 `_session/read`（支持只读追尾正在运行的终端会话）。
     - OpenCode：HTTP `session.list` + `session.view` / `session.export`。
     - ACP Harness（Cursor / Antigravity 等）：支持 `session/list` 与 `session/load`（或 v2 `session/resume` 重放），但需注意 ACP `session/load` 会激活会话实例，不适合高频全量扫描，应由 Machine 侧对活跃/结束事件做增量摘要落库并同步至 **Hub**。
   - **降级路径（离线本机文件只读解析）**：
     - Codex（`~/.codex/sessions/.../*.jsonl` + SQLite）、Claude Code（`~/.claude/projects/.../*.jsonl`）、Pi（`~/.pi/agent/sessions/.../*.jsonl`）、OpenCode（`opencode.db`）、Antigravity（`conversations/<uuid>.db`）均位于本机可读路径；但因 Claude/Codex 明确声明内部文件 schema 无向后兼容保证，仅适合作为 **Machine 侧轻量只读采集器（Watcher）** 的辅助索引，并做好 schema 容错。
2. **层次 B：同一台 Machine 上跨进程续写原有 Coding Session（用户在终端启动，后续从 Koto/Mind 接管）—— 有条件可行**
   - **Codex / OpenCode / Pi / Antigravity**：只要原进程未持有排他写锁（或已退出/通过统一守护进程如 `codex app-server daemon` / `opencode serve` 共享连接），即可无缝 `resume` 续写。
   - **Claude Code**：若原会话已结束，直接通过 `resume: sessionId` 无缝续写；若原会话仍在后台终端运行，则受并发保护限制，Koto 必须先引导 `forkSession: true`（分叉副本继续）或让用户停止原进程后再接管。
   - **Cursor ACP**：当前 `cursor-agent acp` 实测支持 `loadSession: true` 与 `session/list`，但在 CLI 与 ACP 进程间热切换续写的锁行为需实测确认。
3. **层次 C：跨 Machine（A 机器 → B 机器）续写 Coding Session —— 需由 Koto 上层做 Context Handoff**
   - 所有 Harness 的原生会话 ID 与本地存储均强绑定本机路径（`cwd`）与本地文件系统状态，**不存在原生跨机迁移协议**（Claude Code 的 `--teleport` 仅面向 Anthropic 自家云端会话）。
   - 因此跨 Machine 接续应由 **Hub + Mind** 完成：读取 A 机器 **Coding Session** 的规范化事件历史与 Git diff/commit 状态，在 B 机器的对应 **Project** 新建（或 resume）**Coding Session**，将精炼后的 Handoff Context 作为首轮上下文注入。

---

## 7. 已证实事实与未证实 / 待实测项汇总

### 已证实事实（均有官方文档、仓库源码或本机版本实测支撑）
- Claude Code 的 CLI `stream-json`、Agent SDK `SDKMessage`/`Query`/`canUseTool`/`interrupt`/`rewindFiles`/`listSessions`/`getSessionMessages`、`~/.claude/projects/<project>/<session-id>.jsonl` 路径、`-p` 下 worktree 不自动清理行为、以及 `claude-agent-acp` 支持 ACP v1/v2 Preview。
- OpenAI Codex 的 `codex app-server` 完整 JSON-RPC 方法/通知/审批枚举（`thread/*`、`turn/*`、`item/*`）、stdio/WS/Unix socket 传输、`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` + SQLite State DB 存储结构、`codex-acp` 迁移至 `agentclientprotocol/codex-acp`。
- Cursor CLI (`cursor-agent 2026.12.04-3564be9`) 的 `cursor-agent acp` 实际 `initialize` 能力响应（v1、`loadSession: true`、`sessionCapabilities: {list: {}}`、`cursor_login`）、`--output-format stream-json --stream-partial-output`、`-w/--worktree`、`cursor.com/docs/cli/acp` 当前 308 重定向至 `docs.grok.com/build/cli/headless-scripting#acp`，以及 T3 Code 采用 `@cursor/sdk@1.5.5`。
- ACP 规范 v1 核心面与 v2 Preview 迁移变更（`session/list`、`session/resume`+`replay_complete`、`session/fork`、`tool_call_content_chunk`、display terminal）。
- OpenCode 的 HTTP+SSE Server 路由、SQLite 存储（`opencode.db`）、一等 `Worktree` 模块及原生 `opencode acp`。
- Pi Coding Agent (`earendil-works/pi`) 的 `--mode rpc` 严格 LF JSONL 协议、`extension_ui_request/response` 审批子协议、v3 树状 JSONL 会话存储（`~/.pi/agent/sessions/`）。
- Antigravity (`agy 1.5.27`) 的 `agy acp` 实际 `initialize` 能力响应（完整宣告 `load`/`list`/`resume`/`fork`/`close`/`additionalDirectories`）、CLI `stream-json` 与 SQLite+protobuf 会话存储。
- T3 Code (`pingdotgg/t3code`) 的 `ProviderAdapterV2` 抽象与各 Harness 协议选型。

### 未证实 / 待实测项（建议纳入后续接入 Spike 验证）
1. **Cursor ACP 完整 Turn 与审批流实测**：在已登录 `cursor-agent acp` 环境下实测 `session/prompt` 的 `tool_call` / `diff` / `session/request_permission` / `session/cancel` 实际载荷，以及与 CLI 终端会话共享 `session/list` 与并发读写的行为。
2. **Codex `app-server daemon` 多客户端共享实测**：`codex-cli 0.175.0` 出现 `codex app-server daemon` 与 `proxy` 子命令，需实测 Koto Machine 守护进程与本机 Codex CLI/IDE 共享同一 daemon 实例时的锁与事件广播表现。
3. **Claude Code Agent SDK 自定义 `sessionStore`（Alpha）与 `claude-agent-acp` v2 成熟度实测**：若 Koto Machine 侧采用 Go/Rust 实现，需实测直接调用 `claude-agent-acp` v2 与运行轻量 Node/Bun Agent SDK Sidecar 两者在稳定性、内存开销与特性完整度上的权衡。
4. **Antigravity (`agy acp`) 在外部客户端下的长期兼容性与认证续期行为**：实测 `oauth-personal` / `gemini-api-key` 认证流及 `--process-per-session` 的进程生命周期管理。
5. **跨 Harness 只读文件采集性能与锁竞争测试**：在 Codex / Claude Code 高频写盘期间，Machine 侧 Watcher 只读追尾 JSONL 或读取 SQLite（WAL 模式）是否会影响 Harness 正常运行。

---

## 8. 一手信源索引

- **Claude Code / Anthropic**：
  - Headless & 编程运行文档：<https://code.claude.com/docs/en/headless.md>
  - CLI 参考文档：<https://code.claude.com/docs/en/cli-reference.md>
  - 会话管理与持久化路径：<https://code.claude.com/docs/en/sessions.md>
  - Git Worktrees 文档：<https://code.claude.com/docs/en/worktrees.md>
  - Hooks 参考文档：<https://code.claude.com/docs/en/hooks.md>
  - Agent SDK TypeScript 参考：<https://code.claude.com/docs/en/agent-sdk/typescript.md>
  - Agent SDK 仓库：<https://github.com/anthropics/claude-agent-sdk-typescript>、<https://github.com/anthropics/claude-agent-sdk-python>
  - Claude Code ACP 适配器：<https://github.com/agentclientprotocol/claude-agent-acp>
- **OpenAI Codex**：
  - Codex App Server 官方文档：<https://developers.openai.com/codex/app-server.md>
  - App Server 仓库文档：<https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md>
  - App Server 协议定义源码：<https://github.com/openai/codex/blob/main/codex-rs/app-server-protocol/src/protocol/common.rs>
  - Rollout 持久化与 State DB 源码：<https://github.com/openai/codex/blob/main/codex-rs/rollout/src/list.rs>、<https://github.com/openai/codex/blob/main/codex-rs/rollout/src/rollout_file_name.rs>、<https://github.com/openai/codex/blob/main/codex-rs/rollout/src/state_db.rs>
  - Codex ACP 适配器：<https://github.com/agentclientprotocol/codex-acp>（原 `zed-industries/codex-acp` README 注明已迁移）
  - 本地 CLI 实测：`codex-cli 0.175.0`（`codex app-server --help`）
- **Cursor CLI / ACP**：
  - 本地 CLI 与 ACP 握手实测：`cursor-agent 2026.12.04-3564be9`（`cursor-agent --help`、`cursor-agent acp --help`、JSON-RPC `initialize` 实测）
  - 重定向后的 CLI/ACP 文档：<https://cursor.com/docs/cli/acp>（实测 308 → <https://docs.grok.com/build/cli/headless-scripting#acp>）
- **ACP 开放标准**：
  - 官方规范仓库：<https://github.com/agentclientprotocol/agent-client-protocol>
  - v1 协议规范：[overview.mdx](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v1/overview.mdx)、[session-setup.mdx](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v1/session-setup.mdx)、[tool-calls.mdx](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v1/tool-calls.mdx)、[cancellation.mdx](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v1/cancellation.mdx)
  - v2 Preview 协议与迁移指南：[overview.mdx](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v2/overview.mdx)、[migration.mdx](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/protocol/v2/migration.mdx)
- **OpenCode**：
  - 官方仓库：<https://github.com/anomalyco/opencode>
  - ACP 实现：[packages/cli/src/acp/agent.ts](https://github.com/anomalyco/opencode/blob/dev/packages/cli/src/acp/agent.ts)、[capabilities.ts](https://github.com/anomalyco/opencode/blob/dev/packages/cli/src/acp/capabilities.ts)、<https://opencode.ai/docs/acp/>
  - HTTP/SSE Server 与 SQLite/Worktree：[packages/server/src/handlers/session.ts](https://github.com/anomalyco/opencode/blob/dev/packages/server/src/handlers/session.ts)、[packages/cli/src/database-path.ts](https://github.com/anomalyco/opencode/blob/dev/packages/cli/src/database-path.ts)、[packages/core/src/worktree.ts](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/worktree.ts)
- **Pi Coding Agent**：
  - 官方仓库：<https://github.com/earendil-works/pi>
  - RPC 与会话规范：[rpc.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc.md)、[rpc-commands.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md)、[rpc-extension-ui.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-extension-ui.md)、[json.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/json.md)、[session-format.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/session-format.md)、[sessions.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/sessions.md)
- **Antigravity (`agy`)**：
  - 本地 CLI 与 ACP 握手实测：`agy 1.5.27`（`agy --help`、`agy acp --help`、JSON-RPC `initialize` 实测）
  - 第三方工程集成参考：[T3 Code `AntigravityProvider.ts`](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/AntigravityProvider.ts)、[`AntigravitySessionFiles.ts`](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/acp/AntigravitySessionFiles.ts)
- **多 Harness 参考实现（T3 Code）**：
  - 官方仓库：<https://github.com/pingdotgg/t3code>
  - 核心抽象：[ProviderAdapter.ts](https://github.com/pingdotgg/t3code/blob/main/packages/provider-core/src/server/ProviderAdapter.ts)、[builtInDrivers.ts](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/builtInDrivers.ts)、[ClaudeProvider.ts](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/ClaudeProvider.ts)、[CodexProvider.ts](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/provider/CodexProvider.ts)、[packages/provider-cursor](https://github.com/pingdotgg/t3code/tree/main/packages/provider-cursor/src/server)、[packages/provider-opencode](https://github.com/pingdotgg/t3code/tree/main/packages/provider-opencode/src/server)、[packages/provider-pi](https://github.com/pingdotgg/t3code/tree/main/packages/provider-pi/src/server)
