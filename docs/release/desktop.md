# Koto 桌面发布

首版支持 Apple Silicon Mac。首次安装时打开 `KotoMac-arm64.dmg`，将应用拖到「应用程序」。日常升级优先使用 Koto 内置更新。手动覆盖前先停本机后台服务并退出 Koto，替换后按需重新启用。

## 本地命令

| 命令 | 行为 |
| --- | --- |
| `pnpm check` | 根据上游分支和工作区差异运行类型检查、变更文件 Lint 和相关单元测试。涉及生成物时重新生成并检查差异。纯文档跳过 |
| `pnpm verify` | 检查生成物、类型、Lint、全仓单元测试、浏览器测试和桌面启动 |
| `pnpm build:dmg` | 使用本机签名生成 `apps/desktop/dist/KotoMac-arm64.dmg`，不改版本、不公证、不上传 |
| `pnpm release --check` | 只读检查签名身份、Apple 公证凭据及 GitHub 仓库写入权限，不构建或发布 |
| `pnpm release 1.0.0` | 从干净且与 origin 同步的 master 准备指定正式版本，上传 GitHub 草稿后停止 |
| `pnpm release:publish X.Y.Z` | 用户明确确认后公开指定草稿为 Latest，同步官网并验证下载 |
| `pnpm release:sync X.Y.Z` | 只重试当前公开 Latest 的官网同步，保留 GitHub 附件 |

使用 Node 26、仓库指定的 pnpm、Xcode 和 Developer ID Application 证书。先按 [README](../../README.md) 安装依赖及 Chromium。正式发布前自动检查以下三项，任一失败都会在构建前停止。

- 自动选择团队 UT6A2M8G3J 唯一有效的 Developer ID Application 签名身份。多个身份时可用 `DEVELOPER_ID_APPLICATION` 指定唯一的完整证书名称。
- 复用 gh 登录状态，检查仓库是否可写。首次使用可运行 `gh auth login`。
- 使用 `xcrun notarytool store-credentials Koto` 交互保存公证凭据。已有钥匙串配置可用 `KOTO_NOTARY_PROFILE` 指定，凭据不得写入仓库。

## 准备草稿

1. Agent 根据上次正式版本以来的 Git 提交和相关 Issue 写中文说明到 `.koto-dev/releases/v1.0.0/changes.md`，路径随版本变化。只列用户可感知的功能、优化与修复，省略空分类。首版缺省提供产品介绍和安装方法。
2. 运行发布命令。脚本临时更新桌面版本，完整校验，签名应用与镜像，只公证最终 DMG。装订后检查镜像和内含应用，并隔离启动。若上一版在本机留有已验证的正式包且服务输入未变，会核对提交、摘要和签名后复用内嵌服务，否则重新构建。
3. 验证通过才创建版本提交和标签并原子推送。草稿附一个 DMG 和一份 `latest.json`，说明末尾包含 SHA-256。保留版本目录，供重试和后续复用。
4. 首次公开前在实机验证全新安装、内部旧版到新版的更新、服务连续性、项目和会话保留以及实际使用体验。按 [ADR 0033](../adr/0033-desktop-update-discovery.md#实施范围与验收场景) 验证空闲直接安装、后台下载、忙碌或状态未知时取消与强制安装。核对不受影响的服务继续运行、托管服务自动恢复、原先关闭的服务保持关闭。后续更新或服务逻辑变化时重验对应场景。
5. 展示版本、中文说明、安装包大小、签名与公证结果和草稿链接。用户确认后才运行 `pnpm release:publish X.Y.Z`。不得覆盖已公开版本。
6. 公开前确认已登录[官网 EdgeOne 项目](../../apps/website/README.md)，并核对本地官网改动。公开命令会校验版本、说明和两个附件的摘要，将 GitHub 清单写入 `apps/website/public/updates/latest.json`，重新构建并上传整个官网，再核对公开清单和下载文件大小。同步完成后将清单快照纳入版本管理，避免后续部署回退。
7. 若 GitHub 已公开但官网同步失败，核对 Latest 和 EdgeOne 登录状态，运行 `pnpm release:sync X.Y.Z`。无需重建安装包。旧版 1.0.6 没有 JSON 附件，首次部署使用仓库中根据公开记录生成的快照。

## 出错后

修复校验或签名问题后重跑原命令。公证超时保留提交 ID，重跑会继续查询。被拒时查看版本目录内的 `notary.log`。需要修改代码重建时，先保留旧候选目录并移到其他位置，修复提交同步后重新准备。推送或上传中断时保留提交、标签和版本目录，重跑会核对摘要并复用候选包。遇到同名草稿或文件冲突时先核对远端，禁止强推或替换已有文件。

应用内更新失败时参见[手动恢复](desktop-update-recovery.md)。签名排障见[签名检查](desktop-signing.md)。
