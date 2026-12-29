# koto-pa

目前仅支持 Hermes 0.23.3 及以上版本。在运行 Hermes 的 macOS 或 Linux 环境安装 Node.js 26 和 pnpm 12.29.0，确保 `~/.local/bin` 在 PATH 中。下载 [Hub 1.1.0 发布页](https://github.com/youranreus/Koto/releases/tag/hub-v1.1.0) 中的连接器和同名校验文件，在下载目录执行以下命令。使用仓库源码时可从仓库根目录直接执行安装步骤。

```sh
shasum -a 256 -c koto-pa-1.1.0.tar.gz.sha256 && tar -xzf koto-pa-1.1.0.tar.gz
cd koto-pa-1.1.0
```

保留解压目录，在其中安装并创建命令链接。

```sh
pnpm --filter @koto/pa... install --prod --frozen-lockfile
mkdir -p ~/.local/bin
ln -s "$PWD/apps/pa/src/cli.ts" ~/.local/bin/koto-pa
koto-pa doctor
```

使用与 Hermes 网关相同的系统用户。未启动时执行 `hermes gateway run`。在 Koto 中生成一次性配对命令并执行，例如

```sh
koto-pa connect --hub https://hub.example.org --code <一次性配对码>
koto-pa status
```

连接器从 `HERMES_HOME` 和 `~/.hermes` 查找已启动的本地网关。多个候选时按提示选择，非交互终端使用 `--home <网关目录>`。默认选择 default，可在 connect 或 doctor 后加 `--adapter hermes --profile work`。只使用该配置的会话与模型，不修改原渠道、密钥或记忆设置。

`connect` 会把随连接器发布的 `koto-context` 安装到所选配置目录的 `plugins/koto-context`，调用 `hermes plugins enable koto-context` 并通知网关重新加载。若已有其他来源的同名扩展，连接器会停止安装，保留原目录。首次启用扩展可能触发 Hermes 的依赖安装。离线容器请在准备镜像时安装好 Hermes 的依赖，或在原有 `config.yaml` 的 `plugins.enabled` 列表中加入 `koto-context`，保留已有条目。

扩展通过同用户的本地套接字调用连接器。只在当前 Koto 会话的回合内注入实时摘要。模型可用 `koto` 工具的 `tools/list` 查看 Hub 提供的工具和参数。在客户端开启可信渠道后，Telegram、Discord、Slack、飞书、微信仍须由 Hermes 提供当前发送者身份，工具权限和审批继续由 Hub 核验。文本中的身份声明无效。Hermes 的原生长期记忆仍可能跨渠道共享。

连接器把附件临时放在本机独立目录，回合结束后删除。Koto 会显示所选配置的主看板，包括其他渠道创建的任务。

配对成功后连接器在后台运行，主动通过 WSS 连接 Hub 的 `/mind`，仅本机回环地址支持明文。无需开放入站端口。请保护 `~/.koto-pa` 下的配对凭据。网络中断后自动重连。主机或容器重启后用 `koto-pa serve` 在前台恢复连接，可由服务管理器托管。容器需要持久化连接器目录，连接器须能访问同一用户的 Hermes 本地套接字和网关回环地址。

运行 `koto-pa disconnect` 撤销配对。若 Hub 不可访问，请恢复连接后重试或在 Koto 中解除配对。

## 保留配对升级

在新目录安装依赖，停止旧连接器并保留 `~/.koto-pa`。将原命令链接或服务启动路径指向新目录。已配对的 `serve` 不会重装扩展，需要在网关所在主机同步扩展。以下命令使用默认配置，其他配置请替换为对应的配置目录。若目录中没有 `.koto-pa` 标记，请先核对扩展来源，避免覆盖同名文件。

```sh
plugin_dir="${HERMES_HOME:-$HOME/.hermes}/plugins/koto-context"
test -f "$plugin_dir/.koto-pa" && cp apps/pa/src/hermes/koto-context/__init__.py apps/pa/src/hermes/koto-context/plugin.yaml "$plugin_dir/"
```

确认复制成功后重载扩展或重启 Hermes 网关，运行 `koto-pa doctor`，再通过原服务管理器或 `koto-pa serve` 恢复运行。用 `koto-pa status` 检查是否在线。

## 隔离验收

在安装了 Hermes v1.0.0、无真实渠道凭据和模型密钥的独立测试容器中，确认 PATH 中的 `python3` 能导入 Hermes 的 `gateway.session_context` 后，从仓库根执行 `node tests/pa-hermes-smoke.ts`，再执行 `node tests/pa-hermes-smoke.ts work` 验证指定配置。脚本启动真实 Hermes 网关，接入 Hub 的会话中继并在回环地址提供固定模型响应，检查配对、流式回复中断线恢复、上下文延续、同步和异步提问、停止回复、附件、从 Hermes CLI 创建的任务与会话关联、实时摘要、设备查询和解配。可信渠道开关测试使用 Hermes 会话上下文模拟发送者，不连接外部消息服务。
