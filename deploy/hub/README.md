# 自建 Koto Hub

Hub 单独运行即可管理设备和开发会话。只需 Docker 和 Compose，无需助理、Python 或模型凭据。开发版请从仓库根构建同一版本的镜像。以下命令在 `deploy/hub` 下执行。

```bash
cp .env.example .env
# 修改 KOTO_DOMAIN、KOTO_PUBLIC_URL 和 KOTO_HUB_IMAGE，例如 koto-hub:local
docker compose up -d --build
docker compose exec koto-hub koto-hub doctor --json
docker compose exec koto-hub koto-hub enroll issue --role client
docker compose exec koto-hub koto-hub enroll issue --role machine
```

官方 Hub 1.1.0 镜像 `youranreus/koto-hub:1.1.0` 适用于 `linux/amd64`。接入 Hermes 需要提供「接入智能体」入口的客户端，Mac 版 1.0.11 尚无此入口。

每台客户端和设备分开签发一次性配对码。连接后先注册项目、创建开发会话。升级 Hub 前做完整备份，更新镜像后重建服务，保留原数据卷和 Compose 项目名。

## 反向代理与诊断

默认 Caddy 监听 80/443 并自动管理 TLS。自备反代时用以下命令，只把 Hub 端口映射到宿主机回环地址。

```bash
docker compose -f docker-compose.yml -f docker-compose.bypass.yml up -d koto-hub
```

参考 [Caddy](Caddyfile.bypass) 或 [Nginx](nginx.conf.template) 模板。保持原始路径，转发 `/api/v1/`、`/healthz`，让 `/ws`、`/ws/client`、`/ws/machine` 和 `/mind` 都支持 WebSocket 升级。模板上游端口为 8787。保留 12 MiB 请求上限、300 秒读写超时，禁用缓冲和 WebSocket 压缩。仅信任实际反代地址，核对 `KOTO_TRUSTED_PROXIES` 与代理设置的转发头。

访问 `https://你的域名/healthz` 应返回 `ok`。失败时检查 DNS、证书、容器健康状态及上面的 doctor 输出。只有助理离线时检查反代对 `/mind` 的升级响应和助理所在环境的 `koto-pa status`、`koto-pa doctor`。不要把配对码和凭据贴到日志或工单中。

## 可选接入个人助理

按 [koto-pa 指引](../../apps/pa/README.md) 安装连接器。在客户端生成一次性配对命令，在运行助理的环境执行。Hub、助理、开发设备可以同机或分开部署。使用容器时将连接器与助理放在一起，持久化各自的数据目录，确保连接器可通过 WSS 访问 Hub。无需暴露本地网关或额外注册开发设备。独立升级助理和连接器，重启后以原凭据执行 `koto-pa serve`。

更换助理时新会话沿用现有跨设备授权，包含自动派发。若希望重新授权，先解除配对。原渠道调用工具需单独开启并验证来源。

## 备份与恢复

Hub 仅备份 `/data/hub`，包括配对和授权、会话记录、提问及审计数据。默认略过附件文件，完整演练请加 `--include-attachments`。助理自身的配置、记忆、看板和连接器凭据需独立保护。旧内置助理目录保持原样，不提供迁移或恢复旧混合归档的流程。

```bash
umask 077
backup_dir="$HOME/koto-backups"
mkdir -p "$backup_dir"
backup_file="$backup_dir/hub-$(date +%Y%m%d-%H%M%S).tar.zst"
docker compose exec koto-hub koto-hub backup --include-attachments --output /data/snapshot.tar.zst
docker compose cp koto-hub:/data/snapshot.tar.zst "$backup_file"
chmod 600 "$backup_file"
```

归档保存在仓库外的 `~/koto-backups`。将归档加密保存到异机。恢复会覆盖当前 Hub 数据并回到备份时的授权状态。先保留当前快照，确认归档来源和目标身份。使用同一 Compose 项目，让临时容器挂载相同数据卷。自备反向代理时，在下面的恢复命令前执行 `export COMPOSE_FILE=docker-compose.yml:docker-compose.bypass.yml`，让每一步都保留回环端口映射。下例将宿主机上的归档通过标准输入复制到卷内，避免 UID 10001 无法读取宿主机文件。

```bash
# 在同一终端使用刚生成的 backup_file，或指定已验证的归档绝对路径
test -r "$backup_file" &&
docker compose stop koto-hub &&
docker compose run --rm --no-deps -T koto-hub sh -ec 'cat > /data/restore.tar.zst' < "$backup_file" &&
docker compose run --rm --no-deps -T koto-hub restore /data/restore.tar.zst --json &&
docker compose up -d koto-hub &&
docker compose exec koto-hub koto-hub doctor --json
```

恢复时校验清单并轮换 `epochId`。核对客户端重新同步、设备补传、历史和附件下载，并复核备份后已撤销的身份与授权。确认异机副本可用后可清理本次在卷根生成的两个归档。

## 镜像验收

从仓库根执行 `bash deploy/scripts/verify-container.sh`。复用镜像时设置 `KOTO_HUB_BUILD=0 KOTO_HUB_IMAGE=koto-hub:local`。脚本使用临时卷和隔离网络，检查空白启动、配对、会话同步、热备、离线恢复和重启回读。详见[外置助理验收记录](../../docs/verification/external-mind.md)。

## Optional Apple APNs Direct Push (`.p8` Key)

`koto-hub` connects directly to Apple APNs over HTTP/2 (`node:http2`) with ES256 provider JWT signing and automatic token refresh. **Leaving APNs variables unset gracefully disables push without affecting Hub startup or `/healthz`.**

### Configuration Options

Set these in `.env`:

| Variable | Description |
|---|---|
| `KOTO_APNS_TEAM_ID` | Apple Developer 10-character Team ID |
| `KOTO_APNS_KEY_ID` | Apple APNs Auth Key 10-character Key ID |
| `KOTO_APNS_BUNDLE_ID` | iOS App Bundle ID (`apns-topic`, e.g. `dev.koto.ios`) |
| `KOTO_APNS_ENVIRONMENT` | `production` (default, TestFlight / release) or `sandbox` (Xcode debug) |
| `KOTO_APNS_PRIVATE_KEY_PATH` | Optional path to read-only `.p8` file (defaults to `/run/secrets/apns.p8` when mounted; alias: `KOTO_APNS_KEY_PATH`) |
| `KOTO_APNS_PRIVATE_KEY_BASE64` | Alternative Base64-encoded `.p8` PEM content (alias: `KOTO_APNS_KEY_BASE64`) |

To mount a `.p8` secret file read-only in `docker-compose.yml`, uncomment:

```yaml
volumes:
  - koto_data:/data
  - ./secrets/apns.p8:/run/secrets/apns.p8:ro
```

Ensure the file is readable by the non-root `koto` user (`UID 10001`, e.g. `chmod 0400` owned by `10001:10001`).

### Push Behavior & 1-RTT Approval HTTP(S) Endpoints

- **Human-blocking approvals only**: Hub sends APNs alert pushes exclusively for newly created `pending` **Dispatch Proposals** and live `pending` **Runtime Requests** (never backfill or normal streaming output).
- **Cross-device withdrawal (`apns-collapse-id`)**: Resolving an approval on any **Client**, 15-minute TTL expiration, or **Panic Stop** cancellation immediately sends a background push with the identical `apns-collapse-id` to clear lock-screen banners.
- **Authenticated Client Endpoints** (strict `client` Bearer credential required; `machine` tokens are rejected with `403`):
  - `POST /api/v1/apns/devices` & `DELETE /api/v1/apns/devices[/:token]` (and WS RPCs `apns.device.register` / `apns.device.unregister`)
  - `POST /api/v1/approvals/quick-decline` — 1-RTT lock-screen decline (atomic CAS; approving is strictly forbidden per ADR-0005 / Invariant 9; returns graceful `already_resolved` and triggers collapse-id withdrawal if resolved elsewhere)
  - `GET /api/v1/approvals/:kind/:id` — 1-RTT latest approval snapshot (`dispatch_proposal` or `runtime_request`) with remaining TTL and live target **Machine** online state
