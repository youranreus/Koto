# 放宽 Coding Session 工作区外回复图片归档与用户文件访问边界

Koto 是单人自建的多机开发工作台，Harness 在执行 **Coding Session** 时常将截图、HTML 预览或临时产物写入 **Session Workspace** 之外（例如 `~/.koto/tmp`、系统临时目录、Harness 产物目录或用户桌面）。此前将回复图片采集、工作台文件阅读、Finder 定位与外部应用打开一律限制在 **Session Workspace** 内，导致合法产物频繁加载或打开失败。

本次明确区分**用户在 Coding Session 内主动查看的媒体/单文件**与**自动扫描/跨机自主读取**两条边界：

1. **回复图片归档（执行端 Machine）**：所有 `RuntimeMode` 下，**Machine** 在轮次结束（含 `completed`、`cancelled`、`failed`）时对已输出正文中的本地图片链接不再限制目录白名单、`birthtimeMs`、隐藏目录（`.` 前缀）或 `nlink`，支持绝对路径、`file://`、`~/`、含 `..` 的相对路径与符号链接（经 `realpath` 解析）。安全边界落在文件本身：仅归档可读的真实普通图片文件（`png` / `jpg` / `jpeg` / `webp` / `gif` / `heic` / `heif`，排除 `svg`），校验 magic bytes、像素上限与单消息体积/数量限制，归档为 **Attachment** 供跨端查看；仅作用于新轮次，不回填历史 **Session Timeline**。
2. **用户工作台单文件阅读（桌面端 Client）**：`project.file.chunk` 与 `project.file.stat` 对本机与远端 **Machine** 均放宽至目标机器上可读的任意普通文件（支持绝对路径、`file://`、`~/` 与相对路径），但显式拒绝 **Mind** 调用。
3. **本机 Finder 定位与外部应用打开（桌面端 Client）**：本机 **Coding Session** 的 `reveal`（用 Finder 打开）放宽至本机任意已存在的文件或目录路径（跟随符号链接）；工作台内已打开并通过 `authorizeFile` 校验的工作区外文件同样允许 `file`（用外部应用/编辑器打开）。左键点击工作区外目录链接时，本机直接用 Finder 显示，远程会话提示暂不支持。远程会话一律禁止触发本机 Finder 或外部应用。

## 保留的边界与权衡

- 放弃「按 `RuntimeMode` 分级白名单」与「固定目录白名单」：不同 Harness 与脚本的产物路径难以穷举，且 Koto 为单人系统，**Attachment** 与工作台内容只服务于用户自己的 **Client** 与 **Hub**。
- **Mind** 的 `project.file.read` 仍严格限定在已注册 **Project** / **Session Workspace** 内，继续受 **Machine Security Ceiling** 与 **Remote Grant** 约束；工作台文件树、搜索与目录监听（`list` / `search` / `watch`）仍限定在 **Session Workspace** 内。
- 暂不更新 **Koto Runtime Context**（沿用 [ADR 0021](0021-harness-runtime-context.md)，待 iOS **Client** 支持回复 `imageRefs` 渲染后再统一声明）。
