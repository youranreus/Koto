# 调研报告：Paseo 自建 Relay 与多机传输适配器方案

> 关联 Ticket：[#4 调研 Paseo 自建 Relay 与多机传输适配器方案](https://github.com/youranreus/Koto/issues/4)  
> 适用范围：Koto 多机通信传输层架构选型、**Machine ↔ Hub** 与 **Client ↔ Hub** 互联方案、可插拔 `TransportAdapter` 抽象契约设计。

---

## 核心结论（Executive Summary）

1. **Paseo 提供了两套值得分别借鉴的出站长连接范式，但 Koto 的架构前提决定了加密边界不同**：
   - **Paseo Relay** 面向「**第三方不可信盲中继（Untrusted Relay）**」场景：采用 v2 控制面/数据面分离（单条 Daemon 控制 WSS + 按客户端按需拉起的独立数据 WSS）+ `Noise_NK_25519_ChaChaPoly_SHA256` 端到端加密（E2EE），中继节点只转发密文帧。
   - **Paseo Hub** 面向「**可信控制面编排多机**」场景：Daemon 通过一次性注册令牌换取独立 Bearer 凭证，直接向 Hub 发起**单条出站 WSS 长连接**（10s 协议层 Ping / 45s Pong 超时），并基于幂等执行 ID 处理断线恢复。
   - **对 Koto 的启示**：Koto 的核心是用户自建常驻 **Hub** 承载统一 **Mind**，需要跨多台 **Machine** 聚合 **Project**、**Coding Session** 与 **Stream** 上下文。因此 Koto 的 **Hub** 本身是可信中枢而非盲中继——**传输层主拓扑应采纳「Machine 主动出站 HTTPS/WSS 443 反向长连接直连自建 Hub + 单连接多路复用」**，同时吸收 Paseo Relay 的协议层心跳、半开连接探测、背压限流与分层 Transport 装饰器设计；将 Noise E2EE 保留为未来接入第三方不可信中继时的可选装饰层。
2. **四类传输方案横向对比结论**：在「受限企业网络（零入站端口、禁 FRP、SSH 受限）」、「中国大陆直连稳定性（规避 CDN 代理超时与边缘重启断流）」、「手机零 VPN 直连」与「低运维复杂度」四项约束下，**自建 VPS（DNS 仅解析直连，不套 Cloudflare 橙云代理）+ Caddy/Nginx 443 终结 TLS + Machine 主动出站 WSS 反向长连接** 综合表现最优。
3. **v1 最简默认适配器推荐**：**`WssOutboundAdapter`（基于标准 RFC 6455 WSS over TCP 443，支持系统/企业 HTTP 代理穿透）**，配合同机零开销的 `LocalLoopbackAdapter`；SSH 反向隧道与不可信中继 E2EE 留待 v2 按需以插件适配器形态扩展。

---

## 一、Paseo 自建 Relay 与 Hub 架构深度剖析

本节所有事实均核验自 Paseo 官方文档（[paseo.sh](https://paseo.sh/docs/security.md)）、官方 Monorepo（[getpaseo/paseo](https://github.com/getpaseo/paseo)）与官方分布式 Relay 仓库（[getpaseo/paseo-relay](https://github.com/getpaseo/paseo-relay)）。

### 1.1 官方与社区自建实现版图

| 实现 | 技术栈 | 定位与特点 | 一手信源 |
| :--- | :--- | :--- | :--- |
| **Cloudflare DO 参考实现** | TypeScript + Cloudflare Workers / Durable Objects | 早期官方托管版，按 `relay-v{version}:{serverId}` 隔离 DO 实例，利用 WebSocket Hibernation 降低空载计费 | [cloudflare-adapter.ts](https://github.com/getpaseo/paseo/blob/main/packages/relay/src/cloudflare-adapter.ts) |
| **官方自建分布式 Relay** | Elixir/OTP + Cowboy 原生 `:cowboy_websocket` + `:syn` | 脱离云厂商绑定，支持单机或 BEAM 集群部署；内置背压控制、Ingress 字节配额与 cgroup v2 OOM Guard；单节点实测可稳定承载 15,000 活跃 WebSocket | [getpaseo/paseo-relay](https://github.com/getpaseo/paseo-relay) / [TDD.md](https://github.com/getpaseo/paseo-relay/blob/main/TDD.md) |
| **社区 Go 单二进制 Relay** | Go + YAML + `SIGHUP` 证书热重载 | 完整兼容 Paseo v1/v2 协议，支持 200 帧晚到缓冲、两阶段半开探测与 5 分钟空闲会话回收，适合单台 VPS 极简部署 | [keepmind9/paseo-relay](https://github.com/keepmind9/paseo-relay) |
| **社区 Node.js 自建 Relay** | Node.js (`ws`) + Docker / PM2 | 轻量级直连 VPS 替换方案，降低国内/特定区域绕行边缘节点的延迟 | [chenmijiang/paseo-relay-selfhost](https://github.com/chenmijiang/paseo-relay-selfhost) |

Daemon 侧通过 `daemon.relay.endpoint` / `PASEO_RELAY_ENDPOINT` 与 `daemon.relay.useTls` / `PASEO_RELAY_USE_TLS`（支持区分内网连接地址与对外配对公告地址 `publicEndpoint`）即可无缝切换至任意自建 Relay（[config.ts](https://github.com/getpaseo/paseo/blob/main/packages/server/src/server/config.ts)）。

### 1.2 控制面与数据面分离（v1 → v2 协议演进）

Paseo Relay 早期 v1 协议在每个 `serverId` 下仅维护一对 `server` / `client` WebSocket，新连接会以 `1008 Replaced by new connection` 踢掉旧连接，无法支持多客户端并发接入。

当前默认的 **v2 协议** 通过统一端点 `/ws?v=2&serverId=<id>&role=<server|client>[&connectionId=<cid>]` 将连接拆分为三种形态（[daemon-endpoints.ts](https://github.com/getpaseo/paseo/blob/main/packages/protocol/src/daemon-endpoints.ts)、[connection.ex](https://github.com/getpaseo/paseo-relay/blob/main/lib/paseo_relay/connection.ex)）：

1. **Daemon 控制通道（`role=server`，无 `connectionId`）**：每个 `serverId` 仅维持一条持久出站 WSS，专职传递轻量 JSON 控制信令（`sync` / `connected` / `disconnected`），控制消息上限锁定为 `64 KiB`（[protocol.ex](https://github.com/getpaseo/paseo-relay/blob/main/lib/paseo_relay/protocol.ex)）。
2. **Client 数据通道（`role=client`，不携带 `connectionId`）**：由 Relay 服务端生成唯一 `connectionId`（如 `conn_<16hex>`），防止客户端自选冲突。
3. **Daemon 数据通道（`role=server&connectionId=<cid>`）**：Daemon 收到控制通道的 `connected` 或 `sync` 通知后，主动出站建立一条与该客户端一对一绑定的数据 WSS；在此之前的早到客户端密文帧会在 Relay 暂存（DO 版上限 **200 帧**，Elixir 版通过 `PASEO_RELAY_DATA_ATTACH_TIMEOUT_MS=15000` 控制等待超时），待 Daemon 数据通道就绪后按序冲刷转发。

```mermaid
sequenceDiagram
    participant Daemon as Paseo Daemon (内网零入站端口)
    participant Relay as 自建 Paseo Relay (443 WSS)
    participant Client as 手机 / 桌面客户端

    Daemon->>Relay: 出站 WSS /ws?v=2&serverId=S&role=server (控制通道)
    Note over Daemon,Relay: 每 10s RFC 6455 Ping/Pong 保活，30s 无响应自愈重连

    Client->>Relay: 出站 WSS /ws?v=2&serverId=S&role=client
    Relay-->>Relay: 分配 connectionId = conn_xxxx
    Relay->>Daemon: [控制通道] {"type":"connected","connectionId":"conn_xxxx"}
    Client->>Relay: e2ee_hello (Noise NK Msg 1，若数据通道未就绪则暂存缓冲)

    Daemon->>Relay: 出站 WSS /ws?v=2&serverId=S&role=server&connectionId=conn_xxxx
    Relay->>Daemon: 冲刷缓冲帧 (e2ee_hello)
    Daemon->>Relay: e2ee_ready (Noise NK Msg 2)
    Relay->>Client: 盲转发 e2ee_ready

    loop 端到端加密业务流 (ChaCha20-Poly1305)
        Client->>Relay: 密文帧
        Relay->>Daemon: 原样转发密文帧（零解密）
        Daemon->>Relay: 密文帧
        Relay->>Client: 原样转发密文帧（零解密）
    end
```

### 1.3 Daemon 主动出站注册、保活与断线重连机制

结合 [relay-transport.ts](https://github.com/getpaseo/paseo/blob/main/packages/server/src/server/relay-transport.ts) 与 [cloudflare-adapter.ts](https://github.com/getpaseo/paseo/blob/main/packages/relay/src/cloudflare-adapter.ts)，Paseo 在解决移动网与 NAT 环境下长连接「假活（Half-open）」问题上有四项关键工程实践：

- **默认本地回环 + 全出站代理感知**：Daemon 默认仅监听 `127.0.0.1:6767`，所有对 Relay 的连接均通过 `webSocketProxyAgent(url)` 主动出站发起，原生支持企业 HTTP/HTTPS 代理，禁用 `perMessageDeflate`（避免已加密密文压缩徒耗 CPU 且防压缩侧信道），并设置 `handshakeTimeout: 10_000` 与 `autoSelectFamilyAttemptTimeout: 5_000`（防止高延迟多栈路由下 Node.js Happy Eyeballs 过早取消建连）。
- **协议层 Ping/Pong 替代应用层 JSON 心跳**：Daemon 每 **10 秒**发送 RFC 6455 WebSocket 协议层 `ping` 帧，每次收到 `pong` 或控制消息即刷新 `controlLastSeenAt`；超过 **30 秒**无响应则直接 `socket.terminate()` 强制断开触发重连；建连后 **8 秒**内未收到服务端控制消息同样判定 `ready` 超时终止。采用协议层 Ping 在 Cloudflare DO 场景下可由边缘自动应答而不唤醒休眠实例，在自建 VPS 场景下也能无痛穿越各类反代。
- **Relay 侧两阶段半开探测（Nudge & Reset）**：针对「TCP 写缓冲仍接受写入但 Daemon 实际已掉线」的半开场景，当客户端连入后若 **10 秒**内未见对应的 `server-data` socket 接入，Relay 会向控制通道重发全量 `{"type":"sync","connectionIds":[...]}`；若再过 **5 秒**仍无响应，Relay 主动以 `1011 Control unresponsive` 关闭控制通道，迫使 Daemon 侧感知断开并重建。
- **连接断开的级联语义与退避重连**：
  - Client 断开 → Relay 关闭对应的 `server-data` socket（`1001 Client disconnected`）并向控制通道发 `disconnected`，确保 Daemon 及时回收资源。
  - Daemon 数据通道断开 → Relay 向客户端发 `1012 Server disconnected`，强制客户端重连并重新执行 E2EE 握手（避免密钥状态错位）。
  - Daemon 控制通道重连目前采用线性退避 `min(30_000, 1_000 * attempt)`（Koto 实践建议改进为**指数退避 + 随机抖动**，防止 Hub 重启时多台 Machine 同步重连造成惊群）。

### 1.4 设备配对、握手鉴权与 E2EE / TLS 边界

依据 [Paseo Security 文档](https://paseo.sh/docs/security.md)、[relay-endpoint-security.md](https://github.com/getpaseo/paseo/blob/main/docs/relay-endpoint-security.md) 与 [secure-channel.ts](https://github.com/getpaseo/paseo/blob/main/packages/relay/src/secure-channel.ts)：

1. **身份密钥与配对信任锚**：
   - Daemon 首次启动生成持久化 Curve25519 密钥对，落盘 `$PASEO_HOME/daemon-keypair.json`（Unix 权限 `0600`）。
   - 配对信息以 `ConnectionOfferV2`（包含 `serverId`、`daemonPublicKeyB64`、`relay.endpoint`、`relay.useTls`、`minimumSecurityMode: "protected"`）编码在二维码或 URL **Fragment**（`https://app.paseo.sh/#offer=...`）中。由于浏览器不会将 `#` 之后的片段发送给 HTTP 服务器，托管 Web 前端无法窥探配对公钥。
2. **Noise NK 端到端加密（Protected Mode，v0.19.0 起默认强制）**：
   - 协议套件：`Noise_NK_25519_ChaChaPoly_SHA256`（[Noise Protocol Framework Rev 34](https://noiseprotocol.org/noise.html)），Prologue 为 ASCII 字符串 `paseo-relay-e2ee/1`。
   - 1-RTT 握手：客户端已知 Daemon 静态公钥，发送 `e2ee_hello`（携带 `-> e, es` 与协商参数）；Daemon 校验并通过 `e2ee_ready` 返回 `<- e, ee`。双方派生独立收发 `CipherState`，使用 64-bit 单调递增 Nonce 计数器，彻底杜绝旧版 NaCl `box` 存在的重放攻击（[#359](https://github.com/getpaseo/paseo/issues/359)）。
   - 记录分片与防降级：应用帧按最大 `65,513` 字节明文分块加密；客户端首次成功完成 `protected` 握手后，按 Daemon 公钥永久 Pin `minimumSecurityMode: "protected"`，并交叉核对 `server_info.features.relayProtectedSecurity`，若遭遇中间人降级则以 `4002` 中止且拒绝自动重连。
   - 附加前置校验：官方 Elixir Relay 在转发前会对 `hello`/`e2ee_hello` 中的 X25519 公钥做合法性校验（拒绝弱点/低阶点与非规范坐标，见 [handshake_validation.ex](https://github.com/getpaseo/paseo-relay/blob/main/lib/paseo_relay/handshake_validation.ex)），缓解畸形握手报文放大。
3. **加密边界与访问控制**：
   - **链路层（TLS 1.2/1.3）**：保护 Client↔Relay 与 Daemon↔Relay 的外层传输，隐藏 HTTP 查询参数（`serverId`、`connectionId`）免遭中间网络嗅探。
   - **端到端层（Noise NK）**：Relay 节点不可信，无法读取代码、命令或伪造消息；仅可见源 IP、连接时序、帧大小与路由元数据。
   - **应用层准入**：若用户设置 Daemon 密码，密码仅在 Noise 加密隧道就绪后的应用层 `hello` 帧中发送，防止配对链接泄露导致未授权接入。

> **关键对比：Paseo Hub 的可信中枢连接模式**  
> 在 Paseo 的自动化中枢 **Paseo Hub**（[Daemons in Hub](https://paseo.sh/docs/hub/daemons.md) 与 [relationship-remote.ts](https://github.com/getpaseo/paseo/blob/main/packages/server/src/server/hub/relationship-remote.ts)）中，因为 Hub 需要解析事件、发现 Provider 并下发执行任务，Daemon 并**不走**盲中继 E2EE，而是采用：
> 1. 通过 CLI 登录态或 API Key 请求短生命周期一次性注册令牌（Enrollment Token）；
> 2. Daemon 调 `POST /api/daemons/enroll` 换取**独立于用户登录态的持久关系凭证**（支持单机吊销，登出 CLI 不误伤 Daemon）；
> 3. Daemon 直接向 Hub 发起单条**出站 WSS 连接**，在升级请求头携带 `Authorization: Bearer <credential>`、`x-paseo-daemon-id` 与 `x-paseo-session-protocol: 1`；
> 4. 心跳采用 10s 协议层 Ping / 45s Pong 超时，HTTP 401/403 明确识别为凭证失效而非网络抖动，停止无意义重连。
>
> **这一对比直接指明了 Koto 的设计归属**：Koto 的 **Hub** 承载统一 **Mind**，架构语义上对应 Paseo Hub 而非盲转发 Relay。

### 1.5 多机路由与背压/内存防护

- **路由归属（Ownership）**：单机部署时，Relay 内存维护 `serverId -> Owner` 映射即可完成多台 Machine 的路由隔离。在分布式场景下，[getpaseo/paseo-relay](https://github.com/getpaseo/paseo-relay/blob/main/lib/paseo_relay/ownership.ex) 用 `:syn` 注册全局唯一 `serverId` Owner；当连接落在非归属节点时，节点返回 `HTTP 409` + `x-reroute-target` 响应头，由前端代理将 WebSocket 升级请求重路由到 Owner 节点，保证**数据帧永远在单个节点内部流转、零跨节点 RPC 拷贝**。
- **单帧上限与背压隔离**：官方 Elixir Relay 设定最大合法消息负载 `32 MiB - 14 B`（严格对齐 32 MiB 线缆上限），采用 Cowboy 原生 `{active, false}` 挂起快发送端读操作、同时保持反向全双工写入不死锁，并辅以全节点加权 Ingress 字节预算与 `/proc/meminfo` + cgroup v2 OOM Guard（超阈值时返回 `1013 Relay memory pressure` 优雅降载）。这对 Koto 未来承载大文件 Diff、终端高频输出流具有重要参考价值。

---

## 二、多机传输后端横向对比

本节结合 Koto 单人多机使用场景，对比四种主流远程接入架构：

1. **出站 HTTPS/WSS 反向长连接（Machine → 自建 Hub，443 直连）**
2. **SSH 反向隧道（参考开源实践 [T3CodeRelay](https://github.com/youranreus/T3CodeRelay)：自建 VPS + `sshd` 受限隧道账号 + Caddy/Nginx 443 反代 + `launchd`/`systemd`）**
3. **FRP（[fatedier/frp](https://github.com/fatedier/frp)：`frps` + `frpc`，含 `transport.protocol = "wss"` 模式）**
4. **Tailscale（WireGuard Mesh + [DERP HTTPS/443 回退](https://tailscale.com/kb/1232/derp-servers)）**

### 2.1 多维能力对比矩阵

| 评估维度 | 出站 HTTPS/WSS 反向长连接（自建 Hub） | SSH 反向隧道（T3CodeRelay 模式） | FRP（`frps` + `frpc`） | Tailscale（WireGuard + DERP） |
| :--- | :--- | :--- | :--- | :--- |
| **Machine 零入站端口** | ✅ 仅主动出站 TCP 443 | ✅ 仅主动出站（默认 22 或复用 443） | ✅ `frpc` 主动出站 | ✅ NAT 打洞或出站 DERP 443 |
| **受限企业网穿透（禁 FRP、禁非 443、需走代理）** | **✅ 最优**：标准 TLS/HTTPS 443，天然兼容企业 HTTP `CONNECT` 代理，无特殊第三方二进制 | **⚠️ 受限**：TCP 22 常被拦截；改 443 仍具 SSH 协议特征易被 DPI 识别，且穿透 HTTP 代理需额外配置 `ProxyCommand` | **❌ 高风险**：虽支持 `transport.protocol = "wss"`（[frp 文档](https://gofrp.org/en/docs/features/common/network/)），但公司电脑落地 `frpc` 二进制常触发企业安全禁令 / EDR 告警 | **⚠️ 受限**：需安装系统级虚拟网卡/VPN 客户端，受企业 MDM/管理员权限限制；UDP 被禁后退化至 DERP |
| **中国大陆直连稳定性（避免 CF 断流）** | **✅ 优秀**：VPS 灰云直连（DNS-only）+ 15s 协议层 Ping，彻底规避 Cloudflare 代理超时与边缘重启 | **✅ 优秀**：同为 VPS 灰云直连 + `ClientAliveInterval 15`，但断网瞬间易触发旧端口残留（最长 45s 恢复） | **✅ 良好**：自建国内/近岸 VPS 灰云直连 + `tcpMuxKeepaliveInterval`，链路稳定 | **⚠️ 一般**：官方 DERP 均在境外，NAT 打洞失败时回退高延迟；要稳定需自建国内 `derper` |
| **手机零 VPN 直连** | **✅ 原生支持**：HTTPS/WSS 443 直连 Hub 域名 | **✅ 支持**：手机走 VPS 443 反代直连，免 VPN | **✅ 支持**：手机走 VPS 443 反代直连，免 VPN | **❌ 不可用**：iOS/Android 系统强制仅允许单一活跃 VPN（[Tailscale 官方确认](https://tailscale.com/kb/1105/other-vpns)），与代理/企业 VPN 冲突 |
| **多台 Machine 汇聚扩展性** | **✅ 原生多机**：所有 Machine 复用同一 `wss://<hub>/ws/machine` 端点，Hub 原生感知在线状态与能力路由 | **⚠️ 较差**：每台 Machine 需分配独立 VPS 回环端口（如 13773/13774）、独立 `PermitListen`、独立反代路由与独立 `launchd` Profile | **⚠️ 中等**：需在 `frpc.toml` / `frps.toml` 维护多机代理映射表与端口/子域名分配 | **✅ 良好**：每台机器自动分配 Tailnet IP 与 MagicDNS，但仍需在应用层自行做服务发现与鉴权 |
| **多路复用与流控** | **✅ 应用层统一可控**：单条 WSS 上按 `streamId` 多路复用控制指令、**Coding Session** 流与 **Stream**，可做细粒度背压与断点续传 | **⚠️ 仅 L4 字节流透传**：SSH 多路复用对上层透明，缺乏业务流级别背压与断点续传语义，需上层再套协议 | **⚠️ L4 透传（yamux）**：`transport.tcpMux = true` 提供底层流复用，但不感知 Koto 业务消息边界 | **✅ L3 虚拟网卡**：承载任意 TCP/WSS，但背压与重连续传仍需上层 WebSocket 自行实现 |
| **安全模型与凭证粒度** | **✅ 细粒度**：每台 Machine 独立高熵凭证 / 公钥，支持 Hub 侧一键吊销与最小权限边界 | **✅ 较强**：受限账号（`nologin` + `AllowTcpForwarding remote` + `PermitListen` 精确回环端口）+ 专用 ed25519 密钥 | **⚠️ 较粗**：默认全局共享 Token（需额外配置 OIDC/子凭证才能实现单机吊销） | **✅ 强**：基于 WireGuard 密钥 + ACL 策略，但依赖外部协调服务器（除非再自建 Headscale） |
| **双端运维复杂度** | **✅ 极低**：仅维护 Koto Hub（+ Caddy/Nginx）与 Koto Machine Daemon，零额外网络组件 | **⚠️ 中等**：需维护 VPS `sshd_config.d`、受限用户、`authorized_keys`、Caddy/Nginx 与本机 `launchd` 脚本 | **⚠️ 中高**：需额外部署、升级、监控 `frps` 与每台机器上的 `frpc` 双端进程 | **⚠️ 中高**：需多端安装 Tailscale，大陆稳定使用往往还需自建 DERP 甚至 Headscale |

### 2.2 关键约束的实证细节分析

#### 1. Cloudflare 代理断流与大陆直连（为何强调灰云直连）
依据 Cloudflare 官方连接限制文档（[Connection limits](https://developers.cloudflare.com/fundamentals/reference/connection-limits/)、[Error 524](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/) 与 [Cloudflare WebSockets](https://developers.cloudflare.com/network/websockets/)）：
- Cloudflare 橙色云朵代理对源站存在不可调整（非 Enterprise 套餐）的 **Proxy Read Timeout（当前默认 125 秒，历史上长期为 100 秒，超时即返 Error 524）** 与 **Proxy Write Timeout（30 秒）**；
- Cloudflare 官方明确提示：**全球边缘网络发布新版本时会重启边缘节点并直接中断所有活跃 WebSocket 连接**；
- 免费/标准套餐下，中国大陆客户端访问橙云域名往往被路由至北美或欧洲 Anycast PoP，导致往返延迟高、丢包率上升、长对话流频繁卡顿重连。

正如 [T3CodeRelay](https://github.com/youranreus/T3CodeRelay) 的生产实践所验证的：**将 Hub 域名设为仅 DNS 解析（灰云直连）指向低延迟自建 VPS，由 Caddy（自动 HTTPS）或 Nginx（配置 `proxy_read_timeout 3600s`）在 443 端口直接终结 TLS**，配合应用/协议层 15s 心跳，即可彻底消除 CDN 中间件引发的空闲断连与意外重置。

#### 2. SSH 反向隧道（T3CodeRelay 模式）的适用边界
[T3CodeRelay](https://github.com/youranreus/T3CodeRelay) 是「为**不可修改源码的现成本地后端**提供私有公网接入」的典范：通过 `ssh -NT -R 127.0.0.1:<vps_port>:127.0.0.1:<local_port>` 配合 OpenSSH `ClientAliveInterval 15` / `ClientAliveCountMax 3`（[sshd_config(5)](https://man.openbsd.org/sshd_config)）与 `Match User` 最小权限锁定（`AllowTcpForwarding remote`、`GatewayPorts no`、`PermitOpen none`、`PermitListen 127.0.0.1:<port>`），做到了零依赖与本机零公网暴露。

但将其直接作为 Koto 的默认多机传输层存在三处结构性错配：
1. **僵尸端口窗口**：Machine 突然断网或合盖休眠后，VPS `sshd` 需等待 `ClientAliveInterval × ClientAliveCountMax`（如 45 秒）才会释放旧端口；在此期间重连会触发 `remote port forwarding failed`，恢复速度慢于 WSS 的即刻覆盖注册。
2. **多机线性运维膨胀**：每新增一台 **Machine** 都要在 VPS 分配端口、追加 `PermitListen`、新增反代路径并同步给 **Hub**，而 Koto 本身控制 Hub 与 Machine 两端代码，完全不需要绕道 L4 端口映射。
3. **企业网络兼容性弱于 443 WSS**：许多受限办公网会直接封禁出站 TCP 22 或对非 HTTP 协议做深度包检测。

不过，SSH 隧道（包括 Paseo 客户端采用的正向 `ssh -T -o BatchMode=yes -W 127.0.0.1:<port> <host>` stdio 管道模式，见 [ssh-transport.ts](https://github.com/getpaseo/paseo/blob/main/packages/protocol/src/ssh-transport.ts) 与 [ssh-tunnel.ts](https://github.com/getpaseo/paseo/blob/main/packages/client/src/node/ssh-tunnel.ts)）作为**可选 Transport Adapter** 依然极具价值——适用于用户仅有内网跳板机 SSH 权限、或不想部署独立公网 443 Hub 的特定拓扑。

#### 3. 手机零 VPN 直连与 Tailscale 的硬性冲突
Tailscale 在内网 P2P 组网与零信任 ACL 上极为成熟，但其官方文档明确记载（[Using Tailscale with other VPNs](https://tailscale.com/kb/1105/other-vpns)）：**iOS 与 Android 操作系统强制同一时刻只能激活一个 VPN 配置**。对需要同时使用手机日常网络代理或企业 VPN 的用户而言，Tailscale 无法做到无感常驻；而基于 HTTPS/WSS 443 的方案在手机浏览器、PWA 或原生 App 中均可零 VPN 直接访问。

---

## 三、可插拔 Transport Adapter 抽象契约设计

参考 Paseo 客户端将底层传输抽象为极简的 `DaemonTransport` 接口、再通过装饰器模式透明叠加 E2EE 或 SSH 隧道（[daemon-client-transport-types.ts](https://github.com/getpaseo/paseo/blob/main/packages/client/src/daemon-client-transport-types.ts)、[node/transport.ts](https://github.com/getpaseo/paseo/blob/main/packages/client/src/node/transport.ts)），Koto 应将 **传输层（Transport Layer）** 与 **业务会话复用层（Session / Stream Multiplexing Layer）** 彻底解耦。

### 3.1 分层架构与多路复用定位

```mermaid
flowchart TB
    subgraph Upper["Koto 协议与业务层（传输无关）"]
        M["Mind / Hub 路由调度"]
        Mux["逻辑流多路复用层 (StreamMux)<br/>streamId · seq · ack · cursor 续传"]
        M <--> Mux
    end

    subgraph Security["可选安全装饰层（Decorator）"]
        Dec["v1: 直通（信赖外层 TLS + Hub 身份认证）<br/>v2+: NoiseNKDecorator（接入第三方不可信中继时启用）"]
    end

    subgraph Adapter["可插拔 TransportAdapter（最小公共传输契约）"]
        A1["WssOutboundAdapter<br/>(v1 默认：443 WSS + 代理感知)"]
        A2["LocalLoopbackAdapter<br/>(v1 同机：Unix Socket / 127.0.0.1)"]
        A3["SshTunnelAdapter<br/>(v2 可选：ssh -W / 反向隧道 + 长度前缀成帧)"]
        A4["Frp / CustomAdapter<br/>(v2 可选：外部透明隧道接入)"]
    end

    Mux <--> Dec
    Dec <--> A1
    Dec <--> A2
    Dec <--> A3
    Dec <--> A4
```

**为什么选择「单条长连接 + 应用层逻辑流多路复用」，而非 Paseo Relay v2 的「每客户端独立数据 WebSocket」？**
- Paseo Relay v2 拆分多条数据 Socket，是因为每个客户端与 Daemon 之间需要独立的 Noise E2EE 密钥会话，且 Relay 节点完全不理解业务载荷；
- Koto 的 **Hub** 是 **Machine** 与 **Mind** 之间的统一汇聚点（所有客户端先连 Hub，Hub 再路由到对应 Machine）。每台 Machine 与 Hub 之间仅维持 **1 条长连接**，在之上通过轻量 `streamId` 多路复用控制 RPC、多条 **Coding Session** 实时输出、文件读写与 **Stream** 采集事件，可获得：
  1. 零额外 WebSocket 握手 RTT（新建 Coding Session 即刻开流）；
  2. 更低的文件描述符与 TLS 握手开销；
  3. 无论底层换成 WSS、SSH stdio 还是 Unix Socket，多路复用逻辑只需实现一次。

### 3.2 最小公共传输契约（五大正交语义）

任何 Koto 传输适配器只需实现以下 5 项最小公共语义，即可无缝接入 **Machine ↔ Hub** 通信总线：

1. **连接建立与端点描述（Connect & Addressing）**
   - 统一由配置对象（如 `type: "wss" | "loopback" | "ssh"` + 目标地址与代理选项）驱动异步建连，支持传入 `AbortSignal` 与 `connectTimeoutMs`。
   - 明确标注 `isLocal: boolean`（标识流量是否离开本机，决定是否豁免 TLS 校验）。
2. **有序帧收发与背压边界（Framing & Backpressure）**
   - 契约层面向**保留消息边界的离散帧（`Uint8Array | string`）**而非原始字节流：
     - `WssOutboundAdapter` 原生复用 RFC 6455 帧边界；
     - 基于裸字节流的适配器（如 `SshTunnelAdapter`、`UnixSocket`）在适配器内部封装 4 字节大端长度前缀（Length-Prefixed Framing），向上暴露完全一致的帧接口。
   - 声明 `maxFrameBytes`（建议默认 `4 MiB`，单条超大文件通过上层分块协议流式切分，防止单帧阻塞控制信令），并通过 `send()` 的异步 `Promise<void>` / `bufferedAmount` 反馈背压水位，避免慢消费端引发 OOM。
3. **心跳保活与半开检测（Liveness & Keepalive）**
   - 适配器负责维护链路活性：优先使用底层原生保活（如 WSS 协议层 Ping/Pong 15s 间隔、40s 超时；SSH `ServerAliveInterval=15` + `ServerAliveCountMax=3`）；若底层传输不支持带外 Ping，则在适配器内部注入轻量 Keepalive 帧。
   - 任一方向超过 `livenessTimeoutMs` 未收到对端活性反馈，适配器必须主动销毁底层连接并触发 `close` 事件，绝不让调用方永久挂死在半开连接上。
4. **身份认证与安全边界（Authentication & Security Boundary）**
   - 建连阶段通过 `AuthProvider` 注入凭证：
     - **首次配对（Enrollment）**：通过一次性短期令牌（或扫码/CLI 确认）交换该 **Machine** 专属的高熵持久凭证（或注册 Machine Ed25519 公钥），与用户客户端登录态彻底隔离，支持 Hub 侧按 Machine 粒度随时吊销。
     - **日常建连**：WSS 模式通过 `Authorization: Bearer <machine_credential>` + `X-Koto-Machine-Id` 在 HTTPS/WSS 升级阶段鉴权（强制 TLS 1.2+，非 loopback 拒绝明文 `ws://`）；SSH 模式可复用 SSH 公钥认证并在建连首帧校验 Machine 身份。
   - 传输适配器与安全装饰器解耦：若未来需要穿越第三方不可信中继，仅需在 `TransportConnection` 外层包裹 `NoiseNKDecorator`，无需改动上层复用与业务代码。
5. **错误分类、重连退避与游标续传（Reconnect & Resumption）**
   - 适配器必须将关闭原因归一化为结构化 `CloseReason`，至少区分两类：
     - **可重试（`retryable: true`）**：网络抖动、DNS 临时失败、休眠唤醒、反代/Hub 重启（WS `1006` / `1012` / `1013`）、心跳超时。
     - **致命不可重试（`retryable: false`）**：凭证被吊销或无效（HTTP `401` / `403`）、协议不兼容（`1008`）、安全降级检测失败（`4002`）。
   - 重连调度器统一放在适配器之上的 `ConnectionManager` 中（避免每个适配器重复造轮子）：采用 **指数退避 + Full Jitter**（初始 `1s`，倍率 `2`，上限 `30s`），并支持外部事件（如 macOS 休眠唤醒、网络接口变更）主动触发 `reconnectNow()`。
   - **会话续传语义**：每个逻辑流（如 **Coding Session** 输出）维护单调递增 `seq` 游标；重连成功后双方在 `hello/resume` 握手中交换各活跃流的 `lastAckedSeq`，从 Machine 本地环形缓冲区补发断线期间遗漏的增量帧，并保证控制指令（如启动 **Harness** 任务）携带幂等 `requestId`。

### 3.3 最小参考契约接口（TypeScript 草案）

```ts
export type TransportFrame = string | Uint8Array;

export type CloseCategory =
  | "normal"            // 正常主动关闭
  | "network_lost"      // 断网 / 1006 / 1012 / 1013 / 心跳超时 -> 可重试
  | "auth_rejected"     // 401 / 403 凭证无效或已吊销 -> 停止重连
  | "protocol_error"    // 帧非法 / 版本不兼容 / 安全策略拒绝 -> 停止重连
  | "capacity_shed";    // 对端过载限流 -> 延长退避后重试

export interface TransportCloseEvent {
  category: CloseCategory;
  retryable: boolean;
  code?: number;
  reason?: string;
}

export interface TransportConnection {
  readonly adapterId: string;
  readonly isLocal: boolean;
  readonly maxFrameBytes: number;
  /** 发送单帧；底层写缓冲超过高水位时可延迟 resolve 以传递背压 */
  send(frame: TransportFrame): Promise<void>;
  close(code?: number, reason?: string): void;
  onFrame(handler: (frame: TransportFrame) => void): () => void;
  onClose(handler: (event: TransportCloseEvent) => void): () => void;
  onError(handler: (error: Error) => void): () => void;
}

export interface ConnectContext {
  endpoint: string;
  machineId: string;
  /** 动态读取当前有效凭证（支持令牌轮换或签名挑战） */
  getAuthHeaders?: () => Promise<Record<string, string>>;
  pingIntervalMs: number;      // 推荐默认 15_000
  livenessTimeoutMs: number;   // 推荐默认 40_000
  connectTimeoutMs: number;    // 推荐默认 10_000
  signal?: AbortSignal;
}

export interface TransportAdapter {
  readonly id: string;         // 例如 "wss-outbound" | "local-loopback" | "ssh-tunnel"
  connect(ctx: ConnectContext): Promise<TransportConnection>;
}
```

---

## 四、v1 最简默认适配器推荐与演进路线

### 4.1 v1 默认推荐：`WssOutboundAdapter`（出站 HTTPS/WSS 443 直连自建 Hub）

综合第一、二节的实证证据，**Koto v1 应将 `WssOutboundAdapter` 作为默认多机传输适配器**（辅以同机模式的 `LocalLoopbackAdapter`）：

- **拓扑极简**：自建一台轻量 VPS 运行 Koto **Hub** + Caddy（自动签发 TLS 证书，或 Nginx 显式配置 WebSocket 升级与 `proxy_read_timeout 3600s`），域名采用 **DNS 仅解析（灰云直连）**。
- **全场景通吃**：
  - 所有 **Machine**（家用电脑、受限公司电脑、云服务器）统一主动出站连接 `wss://<hub-domain>/ws/machine`，**本机零监听公网端口**，支持读取 `HTTPS_PROXY` 穿透企业代理，无 FRP 违规风险，无 SSH 22 端口封锁问题；
  - 手机与远程桌面端直接通过 HTTPS/WSS 443 访问同一个 **Hub** 域名，**零 VPN 直连**，无 iOS/Android 单 VPN 冲突；
  - 15s 协议层 Ping + 40s 超时自愈 + 指数抖动退避 + `seq` 游标续传，在大陆移动网络切换与笔记本合盖唤醒场景下均可数秒内无感恢复。
- **与 Koto 核心定位完全一致**：**Hub** 作为可信个人中枢直接汇聚所有 **Machine** 的上下文以驱动 **Mind** 与 **Stream**，无需在 v1 引入盲中继 E2EE 带来的密钥同步与 Mind 无法读上下文的架构矛盾。

### 4.2 明确不在 v1 默认引入的方案与演进边界

| 能力 | v1 策略 | 原因与演进触发条件 |
| :--- | :--- | :--- |
| **`LocalLoopbackAdapter`** | **v1 纳入** | 单机开发或 Hub 与 Machine 同机部署时免配置域名与 TLS，走 `127.0.0.1` 或 Unix Domain Socket 零网络开销。 |
| **`SshTunnelAdapter`** | **v2 可选插件** | 面向「仅有跳板机 SSH 权限、无法在公网部署 443 Hub」或「复用现有 SSH 信任链」的进阶用户；实现时复用上述 `TransportAdapter` 接口 + 长度前缀成帧即可，不影响上层代码。 |
| **FRP / Tailscale** | **作为外部透明网络选项，不强绑定** | 若用户已有 Tailnet 或私有 FRP，可直接把 `WssOutboundAdapter` 的目标地址指向 Tailscale IP 或 FRP 映射地址，无需为其维护专用协议适配层。 |
| **Noise NK E2EE 装饰层** | **v2+ 按需扩展** | 仅当未来出现「**Hub 部署在家庭内网无公网 IP，需借道第三方不可信公网中继**」场景时，以 `NoiseNKDecorator` 透明包裹 `TransportConnection`（参考 Paseo `Noise_NK_25519_ChaChaPoly_SHA256` 规范）。 |

---

## 五、一手参考信源索引

### Paseo 官方文档与源码
1. Paseo 官方安全架构文档（E2EE、Noise NK、Hub 身份隔离）：<https://paseo.sh/docs/security.md>
2. Paseo 官方连接方式文档（SSH、Relay、Tailscale）：<https://paseo.sh/docs/connectivity.md>
3. Paseo Hub Daemon 注册与幂等恢复文档：<https://paseo.sh/docs/hub/daemons.md>
4. Paseo Relay 端到端安全详细设计（Noise NK 映射、分片格式、防降级 Pin）：<https://github.com/getpaseo/paseo/blob/main/docs/relay-endpoint-security.md>
5. Paseo Cloudflare Durable Objects Relay 参考实现（v1/v2 协议、200 帧缓冲、半开两阶段探活）：<https://github.com/getpaseo/paseo/blob/main/packages/relay/src/cloudflare-adapter.ts>
6. Paseo Daemon 出站 Relay 客户端实现（10s 协议层 Ping、30s stale 超时、代理感知）：<https://github.com/getpaseo/paseo/blob/main/packages/server/src/server/relay-transport.ts>
7. Paseo Daemon 出站 Hub 长连接实现（Enrollment Token 换取独立凭证、Bearer WSS）：<https://github.com/getpaseo/paseo/blob/main/packages/server/src/server/hub/relationship-remote.ts>
8. Paseo Relay 安全通道实现（`openClientSecureChannel` / `openDaemonSecureChannel`）：<https://github.com/getpaseo/paseo/blob/main/packages/relay/src/secure-channel.ts>
9. Paseo 客户端可插拔传输接口与 SSH 隧道实现：
   - <https://github.com/getpaseo/paseo/blob/main/packages/client/src/daemon-client-transport-types.ts>
   - <https://github.com/getpaseo/paseo/blob/main/packages/client/src/node/transport.ts>
   - <https://github.com/getpaseo/paseo/blob/main/packages/protocol/src/ssh-transport.ts>
   - <https://github.com/getpaseo/paseo/blob/main/packages/client/src/node/ssh-tunnel.ts>
10. Paseo 官方分布式自建 Relay（Elixir/OTP + Cowboy 背压、`:syn` 路由归属与 OOM Guard）：
    - <https://github.com/getpaseo/paseo-relay>
    - <https://github.com/getpaseo/paseo-relay/blob/main/TDD.md>
    - <https://github.com/getpaseo/paseo-relay/blob/main/lib/paseo_relay/ownership.ex>
    - <https://github.com/getpaseo/paseo-relay/blob/main/lib/paseo_relay/protocol.ex>
    - <https://github.com/getpaseo/paseo-relay/blob/main/lib/paseo_relay/handshake_validation.ex>
11. Paseo 社区自建 Relay 参考实现：<https://github.com/keepmind9/paseo-relay>

### 协议标准与传输后端官方文档
12. IETF RFC 6455 — The WebSocket Protocol（Ping/Pong 控制帧与帧边界规范）：<https://datatracker.ietf.org/doc/html/rfc6455>
13. Noise Protocol Framework（Revision 34，NK 握手模式）：<https://noiseprotocol.org/noise.html>
14. Cloudflare WebSockets 官方文档（代理兼容性、边缘节点重启断连与 Keepalive 建议）：<https://developers.cloudflare.com/network/websockets/>
15. Cloudflare Connection Limits & Error 524（Proxy Read Timeout 125s / Proxy Write Timeout 30s / DNS-only 灰云建议）：
    - <https://developers.cloudflare.com/fundamentals/reference/connection-limits/>
    - <https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/>
16. T3CodeRelay（SSH 反向隧道 + Caddy/Nginx 443 反代 + `launchd` 多机实践参考）：<https://github.com/youranreus/T3CodeRelay>
17. OpenSSH `sshd_config(5)` / `ssh_config(5)` 手册（`ClientAliveInterval`、`PermitListen`、`AllowTcpForwarding`）：
    - <https://man.openbsd.org/sshd_config>
    - <https://man.openbsd.org/ssh_config>
18. frp 官方网络层文档（`transport.protocol` 支持 `tcp`/`kcp`/`quic`/`websocket`/`wss` 与 `tcpMux`）：<https://gofrp.org/en/docs/features/common/network/>
19. Tailscale 官方文档（DERP HTTPS/443 中继机制与 iOS/Android 单 VPN 限制）：
    - <https://tailscale.com/kb/1232/derp-servers>
    - <https://tailscale.com/kb/1105/other-vpns>
