# Koto Design 对话体验、执行回放与富内容验收报告 · #133

[阶段 3 需求](https://github.com/youranreus/Koto/issues/133)依据 [#130 §0、§1、§3、§4、§8](https://github.com/youranreus/Koto/issues/130) 与 [附录 A](https://github.com/youranreus/Koto/issues/130#issuecomment-7776558754)、[附录 B](https://github.com/youranreus/Koto/issues/130#issuecomment-7776560046)、[附录 C](https://github.com/youranreus/Koto/issues/130#issuecomment-7776561500)。实施前使用 REA 静态复核本机参考安装包：

- **Grok Build 3.35.4**（`/Applications/Grok Build.app/Contents/Resources/app/molten/dist/renderer`）：REA Evidence `ev_7debb26ae9fba1b4abb8b7ac15fef3a4cdef4938441f524cd72944fbf2b5ff1a`，核对 `render-CXkXDxf4.css`、`startup-shared-3-VZUnY6.js`、`startup-packages-DcyAA18L.js`、`table-sheet-DranDd6h.js`、`context-usage-canvas-copy-C1wOnogo.js`。
- **Grok Bot 1.11.0**（`/Applications/Grok Bot.app/Contents/Resources/app.asar`，因 `jpeg-napi.darwin-arm64.node` 校验差异按 `--integrity-policy record-and-continue` 记录并继续）：REA Evidence `ev_e29419915473618074ff49a1e49a64bcb74817ddf87d9c4231b7a5b1f0a0f1c2`，核对 `index-BvTG1SXc.css` 中连续气泡圆角、间距及三点关键帧。

全部数据为本页虚构数据，不接入真实模型、设备、文件写入、Git、终端或授权。草稿、光标选区与手动折叠选择保存在浏览器 `localStorage`（键 `koto.design.preview.v3`），刷新后恢复；通过「演示控制 → 重置演示数据」清空。

## 预览入口与复现步骤

- **实时预览**：运行 `pnpm preview:design`，打开输出的 `/design` 地址（如 `http://127.0.0.1:5176/design`）。设计系统仍在 `/design-system`，原有 `#125` 与旧版静态预览保持不变。
- **离线单文件**：运行 `pnpm preview:build`，打开 `apps/desktop/dist/preview/koto-design.html`。
- **输入框与草稿恢复**：在默认编码会话中调整窗口使输入框宽度跨越 `499 / 500 / 501 px`；点 `+` 添加文件/图片与引用代码行；输入多行内容展开后删至单字验证保持展开、清空后收回；在设置「对话」切换 `Enter 发送` / `⌘/Ctrl+Enter 发送`；选中部分草稿文本后切换会话、刷新浏览器或通过 `⌘⇧D` 触发「模拟发送失败（保留草稿）」，核对草稿与选区恢复。
- **队列、立即补充、带草稿停止与审批**：在 `⌘⇧D` 将速度调至 `0.5×` 并点击「开始编码流式回放」，执行中依次加入多条排队消息，验证编辑、上移/下移排序、删除、立即补充；输入草稿后直接点圆形停止按钮，验证保留已输出正文且保留草稿。核对首个会话的可靠上下文圆环（`23%`、分类拆解与独立累计用量，无手动压缩）与第二个会话的不可靠容量隐藏圆环；点击待确认卡片「仅允许这次」验证不折叠且不提升长期权限。
- **助理与编码回复差异**：在编码会话点击 `已工作 用时 …` 展开查看 `读取 2 个文件` 与公开中间说明，刷新浏览器验证手动展开选择保留；在设置「对话」开启「公开中间说明始终可见」观察中间正文独立外显。切换到左侧「助理」，核对昨天/今天跨日分隔、连续气泡相接圆角、纯媒体图片、独立链接卡片与零工具过程；触发「开始助理等待与流式回放」观察慢呼吸三点 → 跳动三点 → 正文接替 → 后续慢呼吸等待 → 第二条回复。
- **上滚阅读与 79/80/81px 边界**：在编码或助理会话中上滚至距底 `79 / 80 / 81 px`，核对「回到底部」按钮仅在 `≥ 81 px` 出现；在未钉底状态下通过 `⌘⇧D` 点击「插入图片与后续消息」，核对阅读位置不被拉回底部。
- **富内容与模拟接收端**：对折叠的长用户消息直接悬停复制（核对复制全文）并展开；测试长代码默认折叠（可在设置关闭）、8px 圆角、两位以上行号与 2000ms 复制对勾；测试宽表内部横滚、悬停 TSV/HTML 双格式复制、右键「复制 Markdown 原文」与独立放大浮层（不打开工作台）；点击编码会话的 `src/chart.ts:18` 与 HTML 代码块「预览 HTML」，在右侧工作台「模拟接收端」核对目标会话、设备、路径与行号；点击助理会话 HTML 代码块「预览 HTML」，核对在独立浮层打开并提供刷新、停止与源码切换。

## 实测矩阵与校准记录

自动化校验包含 25 项纯逻辑单元测试（`pnpm vitest run apps/desktop/dev/design/`）与 14 项 Chromium Playwright 端到端用例（`design-app.spec.ts` 9 项 + `design-conversation.spec.ts` 5 项），并在 `apps/desktop/dist/preview/evidence-133/` 生成双主题截图证据（`浅色-编码对话.png`、`深色-编码对话.png`、`浅色-助理对话.png`、`深色-助理对话.png`、`浅色-表格放大浮层.png`、`浅色-助理HTML独立浮层.png`）。

| 组件与状态 | 调研出处 | 主题 / 字号 | 窗口 / 组件宽度 | 预期值 | 实测值 | 证据 / 结论 |
|---|---|---|---|---|---|---|
| 输入框窄宽自动展开 | 附录 A `composer.md` + Build 3.35.4 `B6` | 浅/深，界面 13/18，消息 15/24 | 组件宽 501 / 500 / 499 px | 非空单行「短句」在 501/500 保持紧凑、499 展开，拉宽回 500 仍保持展开直至清空；单行高 24 紧凑 / 25 展开（扣除内边距） | Playwright 实测 `501 -> true`，`500 -> true`，`499 -> false`，带字拉宽回 `500 -> false`，清空后 `true`；单测 24/25、附件增删一致 | 单节点 `<textarea>` + `display: contents`，切换形态不丢焦点、IME 与选区 |
| 中文 IME 与发送快捷键 | 附录 A `composer.md` `vg/Kkr` | 浅色，15/24 | 1280×800 | `isComposing` 或 `keyCode 229` 不误发；`⌘/Ctrl+Enter` 模式下 Enter 换行 | 组合期 Enter 未创建新轮，草稿原样保留；切至组合键发送后 Enter 换行 | Playwright + 单测通过 |
| 草稿、选区与折叠跨刷新恢复 | #133 验收条件 1 & 3 | 浅色，15/24 | 1280×800 | 切换会话、刷新浏览器、发送失败后均保留草稿与 `[2, 6]` 选区；WorkGroup、步骤详情与实时展开选择刷新后保留 | `reload()` 后草稿、引用、`[2, 6]` 选区、`WorkGroup[data-open=true]` 与失败步骤详情全部恢复 | Playwright 通过 |
| 助理气泡与三点等待态 | 附录 A `bot.md` + Bot 1.11.0 `index-BvTG1SXc.css` | 浅/深，消息 15/22 | 1280×800 | 内距 `7×12`，外圆角 `18` / 相接 `6`，三点 `26×22` / 点 `6×6`；working `2.4s`（减少动效 `none` + `0.5`）、typing `1.4s`（减少动效 `1.6s`） | `padding: 7px 12px`，`18px / 6px`，三点 `26×22`，working `2.4s`（reduce 态 `animation-name: none; opacity: 0.5`），typing `1.4s` | Playwright 实测计算样式一致；见 `浅色/深色-助理对话.png` |
| 编码双层分组、失败摘要与公开说明 | 附录 B `agentreply.md` §一至五 | 浅/深，消息 15/24，正文上限 764/1184 | 1280×800 | `R R M` 生成中 `A(R R) M`、完成后 `W(A(R R)) M`；失败保留摘要并默认展开；`showPublicProseAlways` 外露中间说明；待确认不折叠；变更摘要首屏 ≤ 5 文件 | 单测完整覆盖 `group-results.txt` 与失败摘要；Playwright 实测成功默认折叠、失败保留「执行含失败步骤：…」并持久化步骤展开、待确认独立于输入框上方 | 见 `浅色/深色-编码对话.png` |
| 上滚阅读与 79/80/81px 边界 | 附录 C `interaction.md` | 浅色，15/24 | 1280×800 | 近底 `≤ 4px`；回到底部按钮严格 `> 80px`（79/80 隐藏、81 显示）；250ms 用户输入窗口内不抢滚；上滚插入图片与后续消息不拉回底部 | `79/80` 按钮数量 `0`，`81` 按钮可见；插入新图片与工具消息后 `scrollTop` 偏移 `≤ 4px` | Playwright + 单测通过 |
| 长文折叠、代码、宽表与 HTML 接收端 | 附录 B `markdown.md` + 附录 C `measurements.txt` | 浅/深，代码 12/20，表格 14/20 | 容器 360/500/699/700/764/1184 | 长文折叠但复制全文；末行悬停 26–66px 渐隐；代码圆角 `8px`、行号 ≥ 2 位、流式尾行、跨片复制；宽表 6 档容器气泡 `278/400/559/560/560/560`、可视 `254/376/535/536/536/536` 仅表内横滚；TSV+HTML / Markdown / 独立放大；HTML 默认源码，编码进右侧页签、助理进独立浮层 | Playwright 实测 6 档容器宽表 DOM 尺寸、流式未闭合尾行、跨片复制、`src/chart.ts:18` 文件定位与两类 HTML 接收端全部通过 | 见 `浅色-表格放大浮层.png`、`浅色-助理HTML独立浮层.png` |

## 明确决定的偏离与边界说明

1. **无历史编辑重发 / 回溯、无语音、无工作模式、无手动压缩、无输入框权限切换**：按 #130 §3 与 Out of Scope 产品决定排除；执行权限保留在「设置 → 执行权限」，对话中仅处理单次/本会话待确认请求。
2. **表格放大与助理 HTML 预览独立于工作台**：两种会话的表格/图片放大均采用独立居中浮层，不改动工作台页签；助理会话的 HTML 预览同样在独立浮层打开且不唤出工作台。
3. **HTML 沙箱隔离边界**：本期 #133 在模拟接收端验证「默认仅展示源码、点击后发起预览、编码页签与助理浮层分流、刷新/停止/源码切换」；真实 `sandbox` 越界访问拦截与隔离验证按任务分工由 #134 实施并验收。
4. **离线公式与图表渲染**：为保障单文件离线 HTML（`koto-design.html`）零外网依赖且双主题一致，数学公式采用语义化 HTML/CSS 排版，曲线图与流程图采用绑定 `--koto-dv-*` 令牌的离线 SVG。
5. **人工复核待确认项**：自动化验证无法替代真实中文输入法选词手感、流式视觉节奏与双主题微调，需由人工打开 `pnpm preview:design` 复核后确认结项。
