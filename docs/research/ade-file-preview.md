# macOS 文件预览选型

2026-12-14 · 候选方案，基于源码、已安装依赖的类型声明及官方资料，尚未做运行验证。产品范围见 [v1 规格](../spec/koto-v1.md)。

## 首期优先复用

| 场景 | 候选与依据 | 接入前验证 |
| --- | --- | --- |
| 代码、文本、日志、JSON、YAML 和各格式源码 | 复用 [@pierre/diffs](https://diffs.com/docs) 和现有离线 WebView。当前 1.7.3 的 File 支持 setSelectedLines，VirtualizedFile 提供 scrollToLine。[T3 文件面板](https://github.com/pingdotgg/t3code/blob/059bbc149762064b1c2fd6e8ec5f2d74b3948a4c/apps/web/src/components/files/FilePreviewPanel.tsx#L40-L52) 也使用该包。 | 测试离线语法资源、长行、虚拟滚动下跨屏查找、选行快照与跳转。常规文本复用 File，大文件另测虚拟化。 |
| 文件树 | 优先 [NSOutlineView](https://developer.apple.com/documentation/appkit/nsoutlineview)，保持原生快捷键与拖放。[T3 文件树](https://github.com/pingdotgg/t3code/blob/059bbc149762064b1c2fd6e8ec5f2d74b3948a4c/apps/web/src/components/files/FileBrowserPanel.tsx#L1-L10) 使用 [@pierre/trees](https://trees.software)，作为备选。 | 大目录按需加载、定位深层文件、跨页签保持展开状态。比较原生与 WebView 间同步焦点的成本。 |
| Markdown | 复用 KotoDesign 已引入的 [Textual](https://github.com/gonzalezreal/textual)，源码复用代码视图。 | 仓库相对链接和图片需按目标机器目录解析，测试表格、代码块和长文档。 |
| 图片、SVG | [NSImageView](https://developer.apple.com/documentation/appkit/nsimageview) 配合滚动缩放。SVG 先验证系统静态解码，兼容性不足时评估 [resvg](https://github.com/linebender/resvg)。 | SVG 禁用脚本与外部资源，解码失败可看源码。验证大图内存和缩放。 |
| PDF | [PDFKit PDFView](https://developer.apple.com/documentation/pdfkit/pdfview) | 用跨机取得的数据验证多页、缩放、查找和损坏文件。 |
| 后续格式 | Office 等尝试 [QLPreviewView](https://developer.apple.com/documentation/quicklookui/qlpreviewview)，按系统可用能力降级。 | 评估远程临时文件生命周期。Quick Look 不承担代码选行与引用。 |

## 第二期 HTML 产物

评估复用 WebKit 展示单份 HTML 产物。与差异视图分开，预览内容不能调用工作台的原生桥接接口。验证时分别覆盖纯静态报告、包含内联脚本的交互原型、依赖相邻文件的网页。允许内联 CSS 与 JavaScript，隔离登录状态，限制本地文件和网络访问。验证对话代码块无需落盘即可预览，检查相邻资源和网络请求受限时的表现。开发服务交给外部浏览器。

## 数据边界

[现有 Machine 文本读取](../../apps/machine/src/project-reader.ts) 单次从文件开头最多扫描 2 MiB，并限制行数和返回字节，拒绝含 NUL 的内容。不能把截断片段当完整文档，也不能依靠该接口加载任意图片和 PDF。应先核对可复用的二进制传输能力，验证大小上限、取消、离线和版本变更。渲染器只消费授权读取到的内容，不自行扩大目录访问范围。

按 [ADR 0010](../adr/0010-composer-mentions-and-per-harness-skill-dispatch.md) 保留普通文件引用的 Markdown 语义。选行快照需要保存选中当时的文本，不能在发送时按行号重读。具体序列化、超长片段处理与各 Harness 投递方式待定。
