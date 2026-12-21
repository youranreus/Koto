# #159 本地 MCP 验证

2026-12-21 在集成提交 `f4e8171` 上运行 Vitest 5.1.2，主组 23 个文件 153 项、补充组 2 个文件 5 项，共 158 项全部通过。评审修复后的复测待补充。本轮未向真实模型发送提示，未验证界面或安装包。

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
