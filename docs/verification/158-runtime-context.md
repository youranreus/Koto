# #158 会话运行时上下文验证

2026-12-21 在集成提交 `75a52fa` 上验证。自动化用例通过。用户已确认 #158 验收通过。桌面端 Codex 实际会话截图显示，模型能识别 Koto、Harness、模型、系统架构、时区、当前分支及执行权限。该截图未覆盖其他 Harness 的真实回复或跨端链接点击。

## 本机协议与模拟覆盖

仅对两个真实 CLI 在禁网、临时用户目录下通过标准输入输出发送 `initialize`。未登录、创建会话或发送模型请求。

| 接入方式 | 实测范围 |
| --- | --- |
| Codex CLI 0.179.0 | `codex app-server` 返回的 `userAgent` 以 `koto-machine/0.179.0` 开头。上下文替换、显式拒绝后的回退及其他错误传播由模拟服务验证。 |
| Antigravity 1.6.1 | `agy acp` 返回 `agentCapabilities._meta.antigravity.systemPrompt.append = true`。追加内容与旧版回退由模拟服务验证。 |
| Claude | 本机安装的 `@anthropic-ai/claude-agent-sdk` 为 0.3.340。PATH 中未找到独立 Claude CLI。使用 `fake-claude-sdk.ts` 验证预设提示追加及逐轮更新。 |
| 通用 ACP | 未找到独立的 `acp` 命令。使用 `fake-acp-server.mjs` 验证能力声明、特殊输入与失败后的延迟发送、压缩后重发。 |

## 定向测试

Vitest 5.1.2 共 11 个文件、93 项通过。可在仓库根目录用 zsh 复跑。

```sh
pnpm exec vitest run apps/desktop/src/file-access.test.ts \
  apps/machine/src/{session,session-lifecycle,attachment,handoff,runtime-request,worktree}.integration.test.ts \
  apps/machine/src/harness/{skill-dispatch,acp-runtime,antigravity-adapter,adapter-contract}.test.ts
```

桌面端 `file-access.test.ts` 验证项目内路径解析与越界拒绝。对 `#L412-L415` 只断言定位到第 412 行。

Apple 端在 macOS 上以 `swift test --skip-build` 复用本机已有测试产物，未重新编译，也未运行 iOS 模拟器。KotoDesign 的 `SessionPathMarkdownTests` 通过 5 项，覆盖相对链接、行范围、代码块及外部链接。KotoCore 的 `SessionFilesTests` 中 `locationAcceptsWorkspaceLinksAndLineRanges` 和 `workspaceLinksCannotEscapeThroughEncodedParents` 均通过，覆盖范围解析和编码路径越界。

## 补充手工验证清单

- [ ] 在已配置的各接入方式中新建会话，让模型说明当前目录、分支，并引用项目内已有文件的单行和连续多行。与本地实际值核对。
- [ ] 在桌面端、Mac 和 iOS 打开同一回复，分别点击两个链接，记录打开的文件、定位行与高亮范围。
- [ ] 在测试工作区切换分支后继续提问，确认回复采用新分支。恢复会话后检查历史消息，确认用户原文未混入上下文。

## 修复后复测

同日合入 `7829d92` 后，在 `23dfe9f` 上复跑上述 11 个文件，94 项全部通过。新增用例核对 ACP 不支持所请求的思考级别时，上下文采用已确认的设置。原有用例还补充了长标题变化、上下文大小及失败后刷新等断言。`pnpm --filter @koto/machine typecheck` 和 `git diff --check 112124c` 均通过。本次未重跑 Swift 测试或真实 CLI 握手。
