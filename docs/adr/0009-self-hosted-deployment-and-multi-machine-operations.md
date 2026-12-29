# 自建 Hub 单容器部署、用户态 Machine 守护进程与多机升级备份运维架构

> [ADR 0036](0036-external-mind.md) 已取代本文的内置助理、渠道独占和镜像打包方案。现行部署与备份见 [Hub 运维说明](../../deploy/hub/README.md)。

> [ADR 0025](0025-managed-machine-lifetime.md) 已调整应用托管的启动、退出与更新策略。2026-12-22 用户确认验收通过。

> 桌面端依 [ADR 0016](0016-electron-macos-client.md) 由 Electron 接管。`KotoMac.app` 为 Electron 应用包。内嵌托管和升级遵循下节，独立 CLI、Hub 部署与备份规则保留。

Koto v1 的自建 **Hub** 采用多架构单容器 All-in-One 镜像配合 `docker compose` 作为唯一官方部署形态（同一非 root 用户内预烘焙 Node.js 26 Active LTS、按 `hermes-version.lock` 锁定的独立 Python 3.14 运行时与只读 `HERMES_MANAGED_DIR`，持久化状态收口于单一 `/data` 卷），由前置反代（默认随栈附带 Caddy 2 自动续期 443，同时兼容宿主机既有 Nginx / Caddy 旁路反代）统一终结灰云直连 TLS；各台 macOS / Linux **Machine** 保持单一内核与 `~/.koto/userdata/` 统一状态目录，采用「双入口」用户态免 `sudo` 托管——macOS 默认由 `KotoMac.app` 在 Release 包内嵌私有 Node.js 26 与 `koto-machine` 并通过原生 `SMAppService.agent` 后台常驻托管，同时保留 Linux 与旧版/无头 macOS 的 `~/.koto/` 独立 CLI 部署（用户级 `launchd` / `systemd --user`）为一等公民；全网遵循「零公网静态口令的分级一次性配对、禁静默自更新与严禁经 **Hub** 远程触发 **Machine** 自升级（仅限本机 CLI 或 macOS **Client** 用户显式确认触发）、活跃回合 60 秒优雅排空、SQLite 迁移前自动本地快照，以及 `koto-hub backup/restore` 在线热备且恢复时强制轮换 `epochId`」的运维与安全基线。

## Electron 端的服务归属与更新

Electron Main 通过薄原生适配器管理 `dev.koto.machine`。注册前核对安装位置、载荷、注册状态、健康和归属。已有注册、待批准、归属不明或旧实例未确认退出均禁止重复拉起。健康外部实例优先复用，接管需用户明确选择。失败恢复原归属或提示恢复路径，保留现有数据。

只允许用户发起检查、下载与确认安装，验签通过才可替换。兼容的界面更新尽量保留 Machine。需要停服时先无副作用预检，能力不足或有活动回合、待审批、活跃终端默认延期。旧 `machine.shutdown` 会安排停机，禁止用作预检或可取消排空。排空期间拒绝新任务，60 秒超时取消更新并恢复接单，强制中断必须另获明确确认。此规则独立于收到 SIGTERM 后的终止处理。

未确认旧实例退出不得替换。安装失败保留原实例或恢复上一可用 Electron 版本，保护会话和服务数据。首次无可退版本则停止并修复，禁止回切 Swift。

## Considered Options

- **同时维护 Hub 的 Linux 宿主机原生 `systemd` 安装脚本，或由 `koto-hub` 进程内建 ACME / TLS 直监 443**：宿主机裸装需跨发行版同时维护 Node.js 26 原生模块与 Hermes 独占的 Python 3.14 精确锁定环境，极易因依赖漂移或 UID 不一致触发 `gateway.sock` 鉴权故障；由 Node.js 进程自管 ACME 续期、特权端口与 HTTP/2 + WebSocket 边界安全亦远不如成熟反代稳健。鉴于 **Hub** 运行于用户自建 Linux VPS，收敛为单容器 Compose + 前置 Caddy / Nginx 终结 TLS 可最大化降低单人长期维护成本。
- **Machine 依赖全局预装 Node.js 26（`npm install -g`）、编译为 Node SEA 单二进制，或注册为 `root` 系统级守护进程**：开发机常通过 `nvm` / `fnm` / `mise` 在旧版 Node 间切换项目环境，依赖全局 Node 26 极易导致后台守护进程崩溃；Node SEA 对原生模块与外部 **Harness** SDK 子进程兼容性脆弱；`root` 级系统服务既无法在无 `sudo` 权限的受控公司电脑落地，也无法自然继承 `$HOME` 下的外部 **Harness** 登录态、SSH Agent 与 macOS 用户 Keychain，故改为 `~/.koto/` 用户态私有 Node 26 自包含分发 + 纯用户级服务托管。
- **在公网暴露静态管理员主密码（如 `HUB_ADMIN_TOKEN`），或允许已配对 Client 在端内直接签发新 Client 凭证**：公网 443 接口长期挂载静态主口令一旦泄露即导致个人中枢全局失守；若任一已登录 **Client** 可自助派生新 `client` 凭证，设备短暂失窃或借用即可被静默植入永久控制端。因此取消一切公网静态口令，并将高权限 `client` 配对码的签发严格收口至 VPS 本机 `koto-hub` CLI。
- **支持在 Client 一键经由 Hub 远程下发 Machine 自升级指令，或开启后台静默自动升级**：若允许 **Machine** 接受来自 **Hub** 的远程自升级 RPC，一旦公网 **Hub** 失陷，攻击者即可借升级通道替换受控公司机上的守护进程代码，直接击穿 ADR-0005 确立的本机 `localCeiling` 硬上限与 ADR-0008 的 `allowRemoteTerminal: false` 防线；故严格限定 **Machine** 仅可由本机 CLI 或本机 macOS **Client** 在用户显式确认后触发升级（严禁后台静默热替换或远端 **Hub** 下发）。
- **直接裸拷运行中数据卷冷备、引入 Litestream 多库流式复制，或在备份恢复后保留原 `epochId`**：直接 `tar` / `rsync` 运行中的 WAL SQLite（`hub.db` 及 `HERMES_HOME` 下 `state.db`、`kanban.db`）极易产生损坏或跨库事务撕裂；为多套内部 SQLite 编排 Litestream 会显著抬高 v1 部署与时间点对齐复杂度；而回滚历史备份会使服务端 `hubSeq` 倒退至 **Client** / **Machine** 已缓存游标之前，若不强制轮换 `epochId` 将引发增量同步脑裂。

## Consequences

- **Hub 单容器三层目录与密钥注入契约**：
  - 只读镜像层（`/opt/koto`，固定非 root `koto` 用户）：固化 `@koto/hub` + Node.js 26、预构建的 Hermes Python 3.14 环境（锁死 `security.allow_lazy_installs: false`）与只读 `HERMES_MANAGED_DIR=/opt/koto/hermes-managed`（内置零 Fork `koto-context` 插件、禁外部通道并锁定回环 MCP）；
  - 瞬态内存层（`/run/koto`，容器 `tmpfs`、`0700`）：承载 `gateway.sock` 等本地 IPC 套接字，杜绝绑定卷路径长度限制与宿主机断电残留僵尸 socket；
  - 单一持久化卷（`/data`）：统一收口 `/data/hub/`（`hub.db`、`attachments/`、`audit/`）与 `/data/hermes/`（`HERMES_HOME`：仅存 `state.db`、`kanban.db`、`cron/`、`SOUL.md`、长期记忆与用户层 `config.yaml`，不重复落盘数 GB Python 运行时）；
  - 配置解耦：基础设施与可选 Apple APNs 参数（`KOTO_PUBLIC_URL`、`KOTO_TRUSTED_PROXIES`、`KOTO_APNS_*` + `/run/secrets/apns.p8:ro` 或 Base64 注入，未配置时自动降级关闭推送）由 Compose 声明式驱动；**Mind** 模型与 LLM API Key 支持 `.env` 首启种子注入，后续在 **Client** 修改后持久化于 `/data/hermes/` 且重启不倒覆。
- **VPS 灰云前置 TLS 反代基线**：`koto-hub` 仅监听容器内网或 `127.0.0.1:8787` 明文 HTTP/WS；官方默认 Compose 自带预调优 Caddy 2（独占 80/443 自动续期），同时提供旁路模式及宿主机 Nginx / Caddy 标准配置片段。反代契约强制四项基线：请求体上限 **`12 MiB`**（略高于业务层 `10 MiB` 附件限制，规避 Nginx 默认 `1m` 误拦截）、关闭请求与响应代理缓冲、读写超时 **`300s`**（配合 10s Ping / 45s Pong 保活）并禁用 `perMessageDeflate`，且 `koto-hub` 仅在直连源 IP 命中 `KOTO_TRUSTED_PROXIES` 白名单时才信任 `X-Forwarded-For` / `X-Forwarded-Proto`。
- **Machine 用户态自包含目录、内核级单实例锁与环境继承（吸收并补齐 T3 Code 工程实践）**：
  - 二层目录与原子原语：顶层 `~/.koto/`（`0755`）存放 `bin/koto-machine`（软链至 `~/.local/bin/`）、`runtime/{versions/<ver>, current}`、`worktrees/`、`caches/`、`tmp/attachments/` 与保留注释的 `service.env`；敏感运行态统一收进 `~/.koto/userdata/`（每次启动强制 `chmod 0700`，Linux btrfs 自动设 `No_COW`）。`userdata/` 内实行三文件硬隔离——`config.json`（`0600`，含网络/回环 RPC 严格只读的 `localCeiling` 与 `allowRemoteTerminal`，写入前 `realpath` 解析软链并走 `tmp -> fsync -> rename -> dir fsync`；Panic Stop 独立写 `panic.lock`）、`secrets/`（`0700`/`0600`，存放 **Hub** 持久凭证，首次生成 `machine-id` 与密钥采用 `open("wx", 0600) -> fsync -> fs.link()` 防并发冷启动覆写）、`daemon.json`（`0600`，带单次运行 `ownerId` 与一次性 `loopbackToken`，仅在监听与迁移就绪后发布）。_（注：本条将 ADR-0006 中本机发现文件路径 `~/.koto/daemon.json` 细化收口至 `0700` 保护下的 `~/.koto/userdata/daemon.json`，`KotoCore` 与 `koto-machine` 统一按此路径读写。）_
  - 单实例锁与系统服务加固：复用 Node 26 内置 `node:sqlite` 打开永不 `unlink` 的 `userdata/daemon-owner.sqlite` 持有 `BEGIN EXCLUSIVE` 内核文件锁（`SIGKILL` 即时自动放锁，配合 5s `stat` 监控、`< 64 MiB` 磁盘写保护及防服务崩溃风暴的退出码 `78`）；macOS 仅维护单一 `koto-machine` 权威实例，支持双入口托管并共享同一 `~/.koto/userdata/`：macOS 通过 `KotoMac.app` 内嵌私有 Node 26 与 `koto-machine` 并以原生 `SMAppService.agent`（`KotoMac.app/Contents/Library/LaunchAgents/dev.koto.machine.plist`，`ProcessType=Interactive`、`ThrottleInterval=5`、`ExitTimeOut=90`；若 App 不在 `/Applications` 则引导移入，拖入废纸篓卸载自动注销服务并保留 `~/.koto/userdata/`，可选安装 `~/.local/bin/koto-machine` 软链；检测到外部 CLI 实例时温和复用并提供设置页一键接管），旧版/无头 macOS 独立 CLI 部署通过 `~/Library/LaunchAgents/dev.koto.machine.service.plist` 自启；Linux 独立 CLI 部署通过 `systemd --user`（强制 `OOMPolicy=continue` 与 `KillMode=mixed` 防止外部 **Harness** 子进程 OOM 连坐杀死守护进程，自动 `enable-linger` 并兜底 `XDG_RUNTIME_DIR`）自启。
  - 登录态环境秒启缓存与代理补齐：启动时先加载 `userdata/shell-env-cache.json`（`0600`）零阻塞拉起服务，后台异步以 `<shell> -ilc`（`detached` + 清理 `trap - DEBUG` + 行锚定起止标记，兼容 `zsh`/`bash`/`fish`/`nushell`，保留 `__MISE_DIFF` 并清理陈旧 `FNM_MULTISHELL_PATH`）刷新环境；在 T3 Code 基础上显式补齐对 `.zshrc` 中 `HTTP(S)_PROXY` / `ALL_PROXY` / `NO_PROXY`（含小写）及 `SSL_CERT_*` / `NODE_EXTRA_CA_CERTS` / `SSH_AUTH_SOCK` 的统一抓取（可由 `service.env` 覆盖），并植入 Node 26 出站三项稳定性补丁（macOS `setTypeOfService` `EINVAL` 保护、Happy Eyeballs 超时 `>= 1000ms`、保留 `EnvHttpProxyAgent` 的 HTTP/1.1 连接池）。
- **分级一次性配对与滚动升级/回滚护栏**：首次引导及新增 **Client** 必须在 VPS 执行 `koto-hub enroll issue --role client|machine` 签发 10 分钟单次消费配对码（终端支持渲染二维码），已配对 **Client** 仅允许在端内代签受本机 `localCeiling` 封顶的 `machine` 配对码（macOS **Client** 托管模式下支持本地优先无 **Hub** 启动，登录 **Hub** 后可在端内一键完成本机 `enroll` 免敲终端命令）；`POST /api/v1/enroll` 实施源 IP 限流熔断且 **Hub** 仅落盘凭证哈希。v1 禁用后台静默自更新且严禁经 **Hub** 远程触发 **Machine** 升级（新桌面内嵌托管按上文预检、排空与取消规则执行）；同一 `protocolVersion` 内推荐「先 **Hub** → 后滚动升级各 **Machine** / **Client**」；收到 `SIGTERM` 时执行 **60 秒**活跃 Turn 优雅排空（容器 `stop_grace_period` / 服务停止超时均 `>= 70s`，超时按 ADR-0004 落为 `interrupted`）；SQLite 执行升级迁移前自动在本地生成 `.pre-vX.Y.Z.bak` 快照供 `koto-machine rollback` 校验回退，内嵌 Hermes 严禁容器内手动热更，统一随经 CI 契约守门的 `koto-hub` 镜像升级对账。
- **在线热备、`epochId` 强制轮换与零指纹诊断工具链**：`koto-hub backup` 通过 SQLite 在线备份 / `VACUUM INTO` 热安全导出 `hub.db` 与 `HERMES_HOME` 下全部 SQLite，连同配置、记忆与审计日志打包为带校验清单的 `.tar.zst`（默认排除临时缓存与附件，支持 `--include-attachments`）；`koto-hub restore` 在停写态校验恢复并在重拉起前**强制生成全新 `hub` `epochId`**，驱动所有重连 **Client** 与 **Machine** 自动触发 ADR-0008 快照重置与缺口事件幂等回填。公网 `GET /healthz` 严格零指纹（仅返回 `ok` / `degraded`），详细状态收口至鉴权 RPC 与 `koto-hub doctor` / `koto-machine doctor`（含 `koto-machine panic` 断网熔断与全量掩码脱敏的 `bug-report`）；**Hub** 容器 stdout 日志与 **Machine** 本地 `logs/` 均实施定额滚动轮转，并与持久化 `audit/` 审计目录物理隔离。
