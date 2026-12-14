# T3 Code Beta 剪贴板图片的发送和存储

调研日期 2026-12-14。证据来自 `/Applications/T3 Code (Beta).app/Contents/Resources/app.asar`，包内 `package.json` 标明版本 `0.1.16`、提交 `64fe9a63cd58`。以下路径均相对于包内 `apps/server/dist/`。`@` 后为解码后的 JS 文本字符偏移，可用所列符号或字符串定位。仅静态检查安装包，没有读取私人对话、访问本机消息数据库或向模型发请求。

## 从粘贴到消息

1. `client/assets/ChatView-CJEK4jYa.js` 的 `sf`（@619559）读取 `ClipboardEvent.clipboardData`。它调用的 `I0` 来自 `client/assets/ServerUpdateAction-DPHMg1w5.js`（`getAsFile` @308695），从 `DataTransfer.items` 提取 `File`，没有 items 时使用 `DataTransfer.files`。如果系统声明有图片、但暂时拿不到 `File`，界面提示稍后重试。处理器也检查纯文本、HTML 是否只有图片、是否混有正文，再决定接管粘贴或保留文本编辑行为。
2. 发送前，`ServerUpdateAction-DPHMg1w5.js` 的 `H_`（@114510）等待上传并用 `wg`（@94937）整理 `{type,id,name,mimeType,sizeBytes,source?}`。如果连接不支持附件上传，`H_` 仍可把图片 `File` 编为 `dataUrl` 随消息提交。`ChatView-CJEK4jYa.js`（@128480 附近，搜索 `attachments:En.value`）将附件数组和 `role: user`、文本、上下文并列传给发送操作。附件和正文能够独立存在，分支聊天路径也有附件单发时使用的默认提示（@116944）。

## 存储和清理

- `runtimeLayer-BeCQm5lQ.mjs` 的 `AttachmentUpload.issueUrl`、`validateToken`、`store`（@4442138 起）为 `/api/attachments/upload` 签发和校验上传凭证，按声明字节数校验上传并保存于 `attachmentsDir`。`WorkflowStore-BAl6dwS9.mjs` 的 `createPendingAttachmentId`、`planAttachmentClaim`（@117541、@119915）区分待发送 ID 和会话归属 ID。`server-CEv32-zf.mjs` 的 claim 路径（`copyFile(o.currentPath,o.finalPath)` @483343）将待发送字节复制到正式路径，替换消息附件 ID，失败清理本次已创建路径。内联兼容路径由 `ws.assets.persistChatAttachment`（@2130695）校验 MIME、Base64 和长度后写盘，返回不含 `dataUrl` 的元数据。
- 消息投影的 `projection_thread_messages.attachments_json` 持有附件元数据，`attachmentsFor` 负责反序列化（`WorkflowStore-BAl6dwS9.mjs` @1225795、@1229514）。二进制由同包 `resolveAttachmentPath` 根据附件 ID 和扩展名解析。前端用 `xg` 构造资源 URL（`ServerUpdateAction-DPHMg1w5.js` @93707）。
- 前端移除或丢弃草稿时，`Eg`/`vg` 发起待发送上传清理（`ServerUpdateAction-DPHMg1w5.js` @92903、@95433、@159572），并释放草稿图片的 `blob:` URL（@159572）。服务器 `AttachmentUpload.deletePending` 只处理待发送 ID（`runtimeLayer-BeCQm5lQ.mjs` @4445371）。`sweepStalePendingAttachments` 按文件 mtime 清除超过 24 小时的待发送文件、超过 1 小时的 `.part`（`WorkflowStore-BAl6dwS9.mjs` @120791）。该上传签发入口每目录至多每 15 分钟顺带触发一次扫描（`AttachmentUpload.issueUrl`）。正式附件由 `attachment.cleanup` 效果清理。删除会话路径会安排该效果（`WorkflowStore-BAl6dwS9.mjs` @1252332），带 `skipReferenced` 的清理会保留仍被引用的附件，并检查活动分叉中可见的引用（`runtimeLayer-BeCQm5lQ.mjs` @4396849）。

## 交给模型的格式

`runtimeLayer-BeCQm5lQ.mjs` 中的 `providerMessageTextWithAttachmentPaths`（@895717）为正文补上附件名和保存路径，找不到文件时写出不可用说明。发送适配器另按协议组织原生图片内容。

| 适配器 | 安装包证据 |
| --- | --- |
| Codex | `server-CEv32-zf.mjs` 的 `CodexAdapterV2.toCodexInput`（@812505）读取已落盘图片并产生 `{type: 'image', url: 'data:…;base64,…'}`（@811770 附近）。 |
| Grok Build | `server-CEv32-zf.mjs` 的 `CursorAdapterV2.startTurn` 前的输入构造（@1009003）读取原生图片，组成 `{text, images: [{data, mimeType}]}`。此段由 `Grok Build turn requires non-empty text or attachments` 标识。 |
| OpenCode | `server-CEv32-zf.mjs` 的 `isOpenCodeNativeFilePart` 调用处（@1299283）将符合条件的附件转换成 `{type: 'file', mime, filename, url}`，URL 来自 `pathToFileURL`。 |
| ACP | `runtimeLayer-BeCQm5lQ.mjs` 的 `di`/`fi`（@1076937、@1077492）可把原生图片读成 Base64 内容块，也支持驱动自定义 `buildAttachmentPrompt`，将握手返回的 `promptCapabilities` 传入。 |

这份取证能确认客户端和适配器如何构造输入。具体模型是否支持图片及服务端如何处理图片，未做运行验证。
