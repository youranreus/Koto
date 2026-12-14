# 编码会话统一使用默认交互模式

macOS、iOS 和助理派发统一执行默认交互模式。用户继续在各入口选择执行权限。隐藏选择后如果继续继承计划模式，历史会话就无法从界面切回，因此由 **Machine** 在新会话及下一轮统一应用 `default`。

保留协议字段与历史记录。旧客户端传入的 `plan` 在新执行路径归一为 `default`，已启动的回合保持原策略。助理派发审批继续选择执行权限。本条更新 [ADR-0004](0004-harness-dual-track-adapter-and-ade-v1-cutline.md)、[ADR-0005](0005-mind-cross-machine-authorization-model.md) 与 [ADR-0013](0013-session-strategy-updates.md) 中面向用户的交互模式策略。
