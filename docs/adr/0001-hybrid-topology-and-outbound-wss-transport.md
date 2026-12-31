# 混合互联拓扑、可信 Hub 边界与出站 WSS 传输架构

Koto 采用「本机直连 + 跨机与大脑经由 **Hub**」的混合互联拓扑，并将 **Hub** 定义为承载 **Mind** 的可信中枢：macOS **Client** 通过本机回环直连本机 **Machine** 操作本机 **Project** 与 **Coding Session**，同时直连 **Hub** 访问 **Mind**、**Task** 看板及远端 **Machine**；所有 **Machine** 独立维持一条主动出站的 443 HTTPS/WSS 长连接连向自建 **Hub**，在物理连接之上通过 `StreamMux` 做单连接多路复用。

## Considered Options

- **纯星型经由 Hub 路由（无本机直连快路径）**：所有流量（包括 macOS **Client** 访问本机 **Machine**）统一绕行远端 **Hub**。虽能减少客户端直连逻辑，但会导致本机 ADE 强依赖公网连通性且引入额外公网 RTT，违背本地开发工作台离线可用与低延迟诉求，故放弃。
- **盲中继 E2EE（Paseo Relay + Noise NK 模式）**：要求中继节点对业务帧零知识转发。但 Koto 的 **Hub** 必须直接读取并索引各 **Machine** 的 **Project** 与 **Coding Session** 上下文（并承载 **Task** 看板）以驱动 **Mind**，架构语义属于可信中枢（Paseo Hub 模式）而非盲中继。v1 采用外层强 TLS 1.2/1.3 + 每设备独立凭证，仅在传输契约保留安全装饰器扩展位，留待未来「内网 **Hub** + 第三方不可信中继」场景再叠加 Noise NK。
- **SSH 反向隧道 / FRP / Tailscale 作为 v1 默认传输**：SSH 反向隧道在多机场景下存在僵尸端口窗口、每机端口/反代线性运维与企业网 22 端口受限问题；FRP 在公司电脑落地易触发安全禁令；Tailscale 受限于 iOS 单 VPN 限制无法手机零 VPN 直连。因此 v1 默认内置 `WssOutboundAdapter` 与 `LocalLoopbackAdapter`，SSH 隧道留待 v2 按需插件化，FRP / Tailscale 作为外部透明网络选项不强绑定。

## Consequences

- 每台 **Machine** 是自身 **Project** 与 **Coding Session** 的唯一写入权威；macOS **Client** 必须按 `localMachineId` 显式互斥分流（本机走回环直连，远端经 **Hub** 路由；订阅端由原 `excludeMachineIds` 过滤改为客户端本地按 `localMachineId` 分流，见 [ADR 0042](0042-unified-remote-machine-hub-path.md)），以消除双路重复事件。
- **Hub** 需以独立 VPS（DNS 仅解析灰云直连 + 443 TLS 终结）部署以规避 CDN 代理超时与边缘重启断流；v1 假设 **Hub** 所在主机完全归用户本人掌控且可信。
- **Machine** 离线时，远程与 **Mind** 的实时执行指令直接失败报错（不做静默离线队列），只读查询继续命中 **Hub** 缓存快照。
