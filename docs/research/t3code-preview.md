# T3 Code 如何在会话里展示 HTML

2027-01-01 静态核对 [pingdotgg/t3code 的 54dde33dc86c](https://github.com/pingdotgg/t3code/commit/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f)。以下描述源码路径，未运行客户端。

**会话内的交互页由 Agent 显式发布。** 普通 HTML 代码块、工作区文件、浏览器网址和已发布页面分别处理。判断入口比判断内容长得像不像网页更重要。

## 谁决定展示，何时展示

1. [给 Agent 的指令](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/packages/provider-core/src/server/orchestrationInstructions.ts#L58-L62)要求趋势、对比图和用户要求的可视化先用 `html_preview` 检查，再用 `html_render` 展示，避免为此启动服务。浏览器操作另走 `preview_*`，要求当前请求明确涉及浏览器。[延迟加载工具时](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/packages/provider-core/src/server/orchestrationInstructions.ts#L96-L99)可按名称发现并调用。
2. [预检工具](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/server/src/mcp/toolkits/html/tools.ts#L21-L66)返回 PNG、内容高度、控制台输出等。[发布工具](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/server/src/mcp/toolkits/html/tools.ts#L81-L103)收标题、高度和页面来源，返回带附件 ID 的引用。预检是指令建议的顺序，发布参数中没有预检凭证。[处理器](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/server/src/mcp/toolkits/html/handlers.ts#L45-L71)要求直接传 HTML 或传文件路径二选一，只有全权限会话可以传路径、读取本地图片。
3. [发布服务](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/server/src/htmlRender/HtmlRender.ts#L701-L753)注入页面脚本、内嵌图片、拒绝缺失图片，把当次内容写为会话 HTML 附件。[结果解析](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/packages/shared/src/toolOutput.ts#L296-L308)限定工具名，也兼容 OpenCode 代码模式，并排除错误结果。[时间线投影](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/packages/client-runtime/src/work-log/threadFeed.ts#L3818-L3838)等动态工具完成且拿到有效引用才生成独立的 `html-render` 行。触发点是工具完成，无需等整轮回复结束，也不会逐字执行尚未写完的 HTML。
4. [Web 时间线](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/chat/TimelineAssistantRows.tsx#L438-L476)允许引用选区、把选区带入侧聊。[内嵌框](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/chat/HtmlRenderFrame.tsx#L70-L83)根据宽度和已知高度预留空间，再[按实测修正并支持展开对话框](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/chat/HtmlRenderFrame.tsx#L113-L181)。移动端[识别同类条目](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/mobile/src/features/threads/ThreadFeed.tsx#L2504-L2518)，用[原生 WebView](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/mobile/src/features/threads/HtmlRenderWebView.tsx#L177-L203)承载。

## 为什么预览加载时不容易把正文推走

发布时可[按多种宽度预先测高](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/server/src/htmlRender/HtmlRender.ts#L599-L640)，测量失败仍可发布。Web 端把[环境、附件和显示宽度](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/chat/htmlRenderHeights.ts#L8-L43)作为缓存键。页内[监听根元素、正文、窗口和加载事件](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/packages/shared/src/htmlRender/bootstrap.js#L90-L118)，尺寸变化才上报。宿主[限制高度循环变化](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/packages/shared/src/htmlRender.ts#L329-L385)。移动端[按显示宽度选高度](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/mobile/src/features/threads/HtmlRenderWebView.tsx#L294-L310)，[内嵌时内容溢出才开启内部滚动](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/mobile/src/features/threads/HtmlRenderWebView.tsx#L155-L190)。

建议 Koto 先做按宽度预留空间、实际测量修正和阅读位置保持。是否在执行机器上安装浏览器做预检可独立决定。验收应覆盖图片迟到、明暗切换、手机旋转、用户上翻、刚好溢出一像素和页面高度随容器反复增长。

## 与普通消息、右栏的边界

| 输入 | 对应行为 |
| --- | --- |
| Markdown 中的 HTML | [原始标签经过清洗](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/markdown/wordsHast.ts#L2062-L2069)。[围栏分支](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/ChatMarkdown.tsx#L2307-L2380)单独处理 Mermaid 和可选的 Markdown 预览，HTML 走普通代码高亮。[流式正文](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/ChatMarkdown.tsx#L2675-L2747)在适合拆分时复用已完成块，更新尾部。 |
| 工作区 HTML 文件 | [右栏挂载文件面板](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/chat/RightPanelSurfaceContent.tsx#L211-L240)，[按扩展名识别 htm、html、pdf](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/browser/openFileInPreview.ts#L34)，[HTML 渲染还取决于查看偏好和定位状态](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/files/FilePreviewPanel.tsx#L1929-L1942)。[文件更新时](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/files/BrowserDocumentFrame.tsx#L334-L364)保留原画面，在后方加载新版本，加载后切换，有超时兜底。 |
| 网页地址 | [打开网址](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/browser/openFileInPreview.ts#L61-L95)先找到侧聊对应的宿主右栏，再向环境请求浏览器会话。桌面端[远端 localhost 隧道](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/desktop/src/preview/LoopbackTunnel.ts#L1-L10)保留页面的 localhost 来源。此能力属于浏览器路径。 |

## 隔离与 Koto #211 的差异

- **脚本权限。** [会话内 iframe](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/files/BrowserDocumentFrame.tsx#L603-L619)允许脚本和表单，省略 `allow-same-origin`，页面无法直接读取宿主会话和存储。[普通文件框](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/files/BrowserDocumentFrame.tsx#L340-L355)还允许弹窗和下载。服务端对 HTML 响应[定义沙箱策略](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/server/src/http.ts#L95-L100)并[下发 CSP](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/server/src/http.ts#L155-L166)。
- **网络权限。** [预检用的无头浏览器](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/server/src/htmlRender/headlessChrome.ts#L237-L271)通过代理访问网络，连回环请求也走代理。[该代理负责阻止本地网络访问](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/server/src/htmlRender/headlessChrome.ts#L72-L80)。这只能证明预检路径有此控制。上述客户端 iframe 与响应沙箱本身不能证明用户打开成品后同样阻断内网。
- **多文件引用。** [工具声明](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/server/src/mcp/toolkits/html/tools.ts#L21-L35)要求自包含页面，样式和脚本内联，远端 URL 保留，相对路径不加载。工作区文件传给发布工具后得到快照。Koto 若要运行依赖相邻 JS、CSS 的项目，还需另行设计资源解析和访问范围。

对 Koto 的建议是把“Agent 发布可交互页面”“用户打开文件”“用户访问开发服务”作为三个独立入口。会话正文可先显示代码或生成状态，收到完整引用后再装载页面。验收时分别验证预检和实际查看时的网络权限。

## #211 的其他 P0 预览

- **媒体自动识别**。T3 的[共享媒体类型表](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/packages/shared/src/mediaPreview.ts#L25-L113)覆盖 SVG、音频和视频。其[移动端链接解析](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/mobile/src/lib/markdownMedia.ts#L43-L102)先排除带行号的源码引用，再区分工作区文件和 URL，识别音频、视频、图片及 PDF 等类型。[Web 附件阅读器](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/web/src/components/files/AttachmentFilePreview.tsx#L504-L544)分别选择文档视图、音频和视频播放器。建议 Koto 在解析明确引用时识别类型，加载时校验实际内容，保留普通链接和源码定位。静态 SVG 禁用脚本，可参考 [T3 的 SVG 响应策略](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/apps/server/src/http.ts#L94-L99)。
- **远端开发服务**。T3 将[远端端口转发与浏览器串流](https://github.com/pingdotgg/t3code/blob/54dde33dc86c97f65c5a4d6bcb1e860f8b52c30f/docs/user/remote-access.md#L57-L64)分开。建议 Koto 先支持用户点击后打开执行机器的指定服务。将此操作与 HTML 页面自动发起的网络请求分别授权，避免为打开一个开发端口而给每个预览页开放整个内网。
- **Agent 能力声明**。Koto [目前的运行时提示](../../apps/machine/src/harness/runtime-context.ts#L130)提供了文件和行号链接示例。[ADR 0021](../adr/0021-harness-runtime-context.md)要求验证后再声明跨端媒体能力。建议按实际可用能力提供简短输出示例，区分展示内容、查看源码、打开运行中服务三种意图。验收时用同一组回复覆盖主会话、侧聊、子会话和 iOS，检查能否打开、断线重试和历史回看。
