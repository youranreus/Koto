# 本机安全上限与远程授权独立初始化

本机安全上限从最高档起步，使用户能在目标 **Machine** 上按需选择执行权限。**Hub** 的助理授权独立采用最小权限默认值，避免本机上限提高时自动扩大跨设备访问。本机用户可以通过已认证的回环连接修改上限并立即生效。

## Consequences

- 缺失的本机上限依次默认 `auto-dispatch`、`full-access`、`full-access`。已落盘的显式配置保留。实际远程授权和助理执行权限仍分别受本机与项目限制，未设置的远程授权为 `context-only` 和 `approval-required`，已有显式授权保留。
- 仅目标 **Machine** 的本机设置可通过已认证的回环连接修改上限。**Hub** 和策略 RPC 无法修改上限。修改原子落盘并向 **Hub** 发布最新 Machine 状态。远程终端仍默认关闭，关停后断开现有远程终端。
- 当前轮沿用启动时的配置。新请求立即按最新设置校验，排队回合启动前重新校验执行权限上限。
- 本条更新 [ADR-0005](0005-mind-cross-machine-authorization-model.md) 的初始化规则及 [ADR-0009](0009-self-hosted-deployment-and-multi-machine-operations.md) 的本机回环配置写入规则。[ADR-0008](0008-wire-protocol-and-realtime-sync-engine.md) 的远程终端默认关闭规则保持有效。
