# Koto PA

在运行 Hermes 网关的机器上安装独立命令行工具。适用于 macOS 和使用 glibc 的 Linux，支持 arm64 和 x64。需要 Hermes 0.23.3 或更高版本，无需另装 Node.js 或下载 Koto 源码。

## 安装

在 [GitHub Releases](https://github.com/youranreus/Koto/releases/tag/pa-v1.1.3) 下载对应的压缩包和同名 `.sha256` 文件。先用 `uname -sm` 查看系统。Apple 芯片选 `darwin-arm64`，Intel Mac 选 `darwin-x64`。Linux 的 `x86_64` 选 `linux-x64`，`aarch64` 选 `linux-arm64`。

在下载目录执行以下命令，把第一行改为实际文件名。Linux 上可以用 `sha256sum -c` 代替 `shasum -a 256 -c`。校验失败请停止安装。

```sh
file=koto-pa-1.1.3-linux-x64.tar.gz
shasum -a 256 -c "$file.sha256" && tar -xzf "$file" koto-pa &&
  mkdir -p "$HOME/.local/bin" && install -m 755 koto-pa "$HOME/.local/bin/koto-pa"
export PATH="$HOME/.local/bin:$PATH"
koto-pa --version
koto-pa doctor
```

请把 `~/.local/bin` 加入常用终端和后台服务的 PATH。若已安装过旧版本，先阅读下方的升级说明。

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

等待当前回复结束，备份 `~/.koto-pa` 和 Hermes 配置，停止旧进程或托管服务。保留配对目录，无需执行 `disconnect`。从源码版迁移时，请先核对并移走自己创建的旧命令软链接。按上方步骤安装新版，执行 `command -v koto-pa` 和 `koto-pa --version` 确认路径和版本，并更新托管服务的启动路径。

重新启动原服务或执行 `koto-pa serve`。启动时连接器会检查标有 `.koto-pa` 的插件，内容有变化时自动覆盖并通知网关重载。其他来源的同名插件会保留。另开终端执行 `koto-pa status` 确认在线。

## 从源码构建与验证

构建机使用 Node.js 26.15.0 和仓库指定的 pnpm。安装仓库依赖后执行 `pnpm package:pa` 构建当前平台，或在 Mac 上运行 `pnpm package:pa darwin-arm64 darwin-x64 linux-arm64 linux-x64`。产物、许可证和校验文件位于 `.koto-dev/releases/pa-v<版本>/`。设置 `KOTO_PA_SIGN_IDENTITY` 可使用 Developer ID 签名，否则 macOS 产物仅作本机测试。对外分发前对签名产物提交 Apple 公证，并在 GitHub 创建独立的 `pa-v<版本>` 草稿，保留桌面版为 Latest。

执行 `bash deploy/scripts/verify-pa.sh <可执行文件路径>`，用模拟网关验证独立命令、后台启动和插件安装。此检查需要构建机的 Node.js。

## 隔离验收

在安装了 Hermes v1.0.0、无真实渠道凭据和模型密钥的独立测试容器中，确认 PATH 中的 `python3` 能导入 Hermes 的 `gateway.session_context` 后，从仓库根执行 `node tests/pa-hermes-smoke.ts`，再执行 `node tests/pa-hermes-smoke.ts work` 验证指定配置。脚本启动真实 Hermes 网关，接入 Hub 的会话中继并在回环地址提供固定模型响应，检查配对、流式回复中断线恢复、上下文延续、同步和异步提问、停止回复、附件、从 Hermes CLI 创建的任务与会话关联、实时摘要、设备查询和解配。可信渠道开关测试使用 Hermes 会话上下文模拟发送者，不连接外部消息服务。

## Hermes 定时任务投递到主私聊

建议使用 Hub 和连接器 1.1.3，旧版 1.1.0 不含投递命令。先升级 Hub，再切换 Hermes 主机上的 CLI。沿用已确认的配对、现有 /mind 地址和 koto-context 扩展，无需重新配对、修改反代或证书。用原系统用户运行 `koto-pa status`，对照 Koto 当前主私聊，人工把末尾的会话 ID 固定在任务配置中。禁止执行时自动取最新 ID，换绑后必须重新核对。仅允许可信本地任务以该账号运行，保护 ~/.koto-pa（目录 0700、凭据 0600），不要开放 HTTP 转发、把令牌传给模型或给群聊开放 shell。

在任务的成功或失败回调中，把最终通知以 UTF-8 纯文本写入标准输入。失败摘要先脱敏。不要把命令放进模型提示或消息监听器。保留 Telegram 群聊原路由。下面的变量由任务配置提供，RUN 是原计划运行时间或稳定的运行编号，重试不可重新生成。

```sh
# 每次日记任务只选对应的一个分支
printf '%s\n' '今日日记已归档。' | koto-pa deliver --session "$CHAT" --key "diary:$RUN:ok"
printf '%s\n' '日记归档失败，请检查同步状态。' | koto-pa deliver --session "$CHAT" --key "diary:$RUN:failed"
koto-pa deliver --session "$CHAT" --key "research:$RUN" < "$SUMMARY_FILE"
printf '%s\n' '请复查上周的研究结论。' | koto-pa deliver --session "$CHAT" --key "review:$RUN"
```

正文非空，最多 16000 个 UTF-16 单元，不含 NUL。键长 1–128，ASCII 字母或数字开头，其余允许字母、数字及 `._:-`。标准输出为 JSON。

- 退出 0，accepted 或 duplicate。按绑定、会话和键保存唯一消息，返回原 messageId、turnId、bindingId、sessionId 和 key。回执证明 Hub 已落库，不保证手机送达。移动通知遵守原有偏好，失败摘要也是正常助理消息。入库后若进程在事件发布前崩溃，重新加载历史可见，重试不会补推。
- 退出 75，busy 表示正在回复或结果待确认，unavailable 表示连接失败、超时或回执不确定。连接器长连接离线时，只要 Hub 可达且会话空闲仍可写入。CLI 不保留队列。由调度器持久保存原目标、键和原文（包括末尾换行），例如按 1、5、15、60 分钟重试，耗尽后告警。不要改键重发。
- 退出 1，denied、invalid 或 conflict。停止自动重试，检查配对、参数、版本或同键正文差异。不要自动换目标。私聊追问时现有扩展可从实时摘要读取最近三条提醒，每条最多 1500 个 UTF-16 单元，受扩展总长度限制。

### 隔离私聊验收与回滚

仅在已配对的测试账号运行，确认 CHAT 是测试私聊。连续两次执行应返回同一 messageId，双端仅一条助理消息，开启全部通知的测试手机至多一次通用提醒，点入同一私聊。重开后追问「刚才的验收编号是什么」，检查上下文。回复中换新键应返回 75，结束后原样重试。

```sh
koto-pa status
CHAT='<已核对的测试会话 UUID>'
for attempt in 1 2; do
  printf '%s\n' '复查提醒，验收编号 R731。' | koto-pa deliver --session "$CHAT" --key review:smoke:R731
done
```

回滚时先暂停新增的任务回调和重试，切回原 CLI 和 Hub 镜像。没有新增数据库结构，保留配对、历史和已成功的回执，不执行 disconnect。恢复前核对待重试任务。
