# #159 本地 MCP 验证

2026-12-21 在集成提交 `f4e8171` 上运行 Vitest 5.1.2，主组 23 个文件 153 项、补充组 2 个文件 5 项，共 158 项全部通过。本轮未向真实模型发送提示，未验证界面或安装包。

## 桌面端验收

2026-12-21 用户确认 #159 验收通过。桌面端 Codex 会话的时间线显示已调用 `koto_capabilities`，回复列出了能力查询、项目列表、项目详情、会话列表、会话读取和会话搜索六个只读工具，并展示了当前权限范围。截图能确认工具发现和能力查询，其他五个工具的调用结果见自动化覆盖。

## 自动化覆盖

- `mcp/service.test.ts` 使用真实 MCP SDK 客户端通过 stdio 验证原生工具、代理调用和动态发现三种模式。
- `mcp.integration.test.ts` 使用模拟 Harness 和真实 SDK 客户端，在同一连接上依次验证普通轮次可跨项目查询、PA 委派轮次仅可搜索和读取当前项目、下一普通轮次恢复权限。会话结束后连接失效。
- `harness/koto-mcp.test.ts` 使用模拟 Codex、ACP 服务和模拟 Claude SDK，检查四种适配器的注册、恢复、拒绝注册时的回退，以及工具事件中不包含正文或游标。

查询结果应按以下约定解读。会话没有持久化的叙述摘要，读取摘要时返回 `summary: null`。搜索每个会话最多返回一条命中。单页扫描额度耗尽时可能返回空页，只要有 `nextCursor`，就应带上它继续查询。

在仓库根目录用 zsh 复跑两组测试。

```sh
pnpm exec vitest run apps/machine/src/{mcp,session,session-lifecycle,worktree,handoff,attachment,hub-attachment,runtime-request,dispatch-security}.integration.test.ts \
  apps/machine/src/worktree-manager.test.ts apps/machine/src/mcp/*.test.ts apps/machine/src/harness/*.test.ts
pnpm exec vitest run apps/machine/src/harness-catalog.integration.test.ts tests/cross-machine-handoff.integration.test.ts
```

## 隔离环境中的真实客户端

| 客户端 | 实测范围与限制 |
| --- | --- |
| Codex CLI 0.179.0 | 使用临时 `HOME`、`CODEX_HOME` 和内存数据库，运行真实 `CodexHarnessAdapter` 与 `LocalMcpService`。到 `createSession` 返回时，本地服务已收到 `tools/list`，个人服务也被发现。 |
| Claude Agent SDK 0.3.340，内置 Claude Code 2.1.340 | 禁网隔离运行，使用 `mcpServersDelivery: "initialize"` 时，测试服务与个人服务均被发现。另测发现同名 `koto` 会冲突，因此需为内置服务使用独立别名。 |
| Antigravity 1.6.1 | 仅允许本机回环通信。`agy acp` 的 `initialize` 成功，`session/new` 在注册前返回 `-32000`，要求认证。未验证真实客户端注册或调用业务工具。 |

## 评审修复后的适配边界

- Claude 为每次加载分配独立的 `koto_<随机后缀>` 服务名，工具名不变。启动参数遭拒后，首次提示尝试通过 SDK 动态注册一次。Codex 与 ACP 在发现同名配置时保留用户服务，跳过内置服务及其时间线摘要。
- 通用 ACP 和 Antigravity 默认使用固定列表代理。仅当初始化返回 `agentCapabilities._meta.koto.mcpListChanged: true` 才启用动态发现。仅信任当前会话中由适配端按实际服务填写的 `toolCall._meta.koto.mcp`（`server`、`tool`）。服务在线且工具属于内置只读目录时才代选 `allow_once`。未提供这些扩展的客户端沿用原有审批流程。这两项扩展仅经模拟客户端验证。
- 本地回环连接中断后，stdio 桥最多重试三次，仅恢复协议初始化和工具列表，未完成的调用报错。动态发现需重新搜索。首次发现前中断、桥进程退出、重试耗尽或客户端拒绝注册时，保留现有聊天，等待客户端自行重连或会话重新加载。Codex、ACP 和 Antigravity 无法在已加载会话中安全替换注册配置。

## 修复后复测

2026-12-21 在 `066d5fd` 上合并运行上述两组 Vitest 用例，25 个文件、162 项全部通过。`pnpm --filter @koto/machine typecheck`、相对 `26fbb73` 变更的 19 个 TypeScript 和 MJS 文件的 Biome 检查以及 `git diff --check 26fbb73` 均通过。

另用真实 Claude Agent SDK 0.3.340 在禁网隔离环境复测独立别名。用户配置的 `koto`、`other` 与注入的 `koto_<随机后缀>` 三个服务均已连接，均能发现工具。此次只验证连接与工具发现，未向模型发送提示。
