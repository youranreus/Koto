# Antigravity 使用独立的 Harness 适配器

[ADR-0004](0004-harness-dual-track-adapter-and-ade-v1-cutline.md) 将 Antigravity 纳入通用 ACP 适配器，但仅传递 Koto 权限元数据无法保证工具审批按会话设置执行。Machine 为 Antigravity 单独实现 HarnessAdapter，负责权限、交互模式、模型、会话恢复及专属扩展，与通用适配器共享 ACP 通信、进程管理和基础事件解析。此决定仅替代 ADR-0004 中 Antigravity 的适配器归属。

## Consequences

- 沿用四档 RuntimeMode 和 Machine、Project 权限上限。同一 Coding Session 调高或调低权限都从下一轮生效，保留上下文。
- 由适配器按当前轮次的有效权限响应工具审批请求，避免进程级免审批参数使后续降级失效。完全访问自动批准允许范围内的工具请求，结构化追问仍由用户回答。
- 计划模式优先限制操作范围，即使完全访问也禁止修改文件和执行有副作用的命令。
- 以 T3 Code 为参照逐项核对能力差异，优先验收权限行为。核对范围还包括交互模式、模型与思考等级、会话恢复、工具状态、系统指令注入、MCP、Skills 与斜杠命令。
- 沿用 `antigravity` 标识、Koto 会话 ID 和原有 Harness 会话 ID。升级后直接恢复历史与上下文，失败时明确提示，禁止静默新建替代会话。
- 根据 CLI 版本和模型能力隐藏不支持的选项。无法保证权限或计划模式生效时，禁用相关选择并说明原因，已保存的不兼容配置不得静默执行。
