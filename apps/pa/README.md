# koto-pa

在已有 Hermes 的 macOS 或 Linux 环境安装 Node.js 26 和仓库指定的 pnpm。保留仓库目录，在仓库根目录执行以下命令，确保 `~/.local/bin` 在 PATH 中。

```sh
pnpm --filter @koto/pa... install --frozen-lockfile
mkdir -p ~/.local/bin
ln -s "$PWD/apps/pa/src/cli.ts" ~/.local/bin/koto-pa
koto-pa doctor
```

使用与 Hermes 网关相同的系统用户。未启动时执行 `hermes gateway run`。在 Koto 中生成一次性配对命令并执行，例如

```sh
koto-pa connect --hub https://hub.example.org --code <一次性配对码>
koto-pa status
```

连接器从 `HERMES_HOME` 和 `~/.hermes` 查找已启动的本地网关。多个候选时按提示选择，非交互终端使用 `--home <网关目录>`。默认选择 default，可在 connect 或 doctor 后加 `--adapter hermes --profile work`。只使用该配置的会话与模型，不修改原渠道、密钥或记忆设置。基础文字会话无需额外插件。

配对成功后连接器在后台运行，主动通过 WSS 连接 Hub 的 `/mind`，仅本机回环地址支持明文。无需开放入站端口。请保护 `~/.koto-pa` 下的配对凭据。网络中断后自动重连。主机或容器重启后用 `koto-pa serve` 在前台恢复连接，可由服务管理器托管。容器需要持久化连接器目录，连接器须能访问同一用户的 Hermes 本地套接字和网关回环地址。

运行 `koto-pa disconnect` 撤销配对。若 Hub 不可访问，请恢复连接后重试或在 Koto 中解除配对。

## 隔离验收

在安装了 Hermes v1.0.0、无真实渠道凭据和模型密钥的独立测试容器中，从仓库根执行 `node tests/pa-hermes-smoke.ts`，再执行 `node tests/pa-hermes-smoke.ts work` 验证指定配置。脚本启动真实 Hermes 网关，接入 Hub 的会话中继并在回环地址提供固定模型响应，检查配对、重连、两轮消息、上下文延续和解配。
