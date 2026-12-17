# Koto Design 会话工作台、文件审阅、右侧终端与 HTML 隔离预览验收报告 · #134

[阶段 4 需求](https://github.com/youranreus/Koto/issues/134)依据 [#130 §0、§6、§8](https://github.com/youranreus/Koto/issues/130)、[工作台验收稿](./ade-97-review.md) 与 [附录 C](https://github.com/youranreus/Koto/issues/130#issuecomment-7776561500)。实施前使用 REA 静态复核两款本机参考安装包的一手实现：

- **Grok Build 3.35.4**（`/Applications/Grok Build.app/Contents/Resources/app/molten/dist/renderer`）：REA Evidence `ev_694eddd1474932a7068fe42d5854f367ae3b511ddd3e91e44de8969de417ca94`，核对 `strip-tab-items-mtSw4lOw.js`、`TabEmptyState-wEJLTu9p.js`、`file-pane-B0MxhIl4.js`、`files-shell-BpdUpSdN.js`、`file-tree-entry-view-G-aOFKfK.js`、`diff-options-menu-Ot8zr4mN.js`、`diff-body-CFVVi264.js`、`diff-view-CD9LQm_E.js`、`render-Dxf-gk7u.js`、`render-CXkXDxf4.css`：
  - 页签栏高度 `40px`（`--cursor-spacing-10`），页签高度 `26px`（`--cursor-spacing-6-5`）、圆角 `6px`、常规字重 `400`、临时预览斜体、悬停关闭按钮右置淡入、双击终端页签行内重命名、批量关闭菜单。
  - 文件树行高 `24px`（`--ui-file-tree-row-height: 24px`），文件正文左置、目录右置（`fileTreeSidebarWidth` 与 `diffTreeSidebarWidth` 独立保存），拖动分隔线 `-3px` 嵌入。
  - 变更审阅连续滚动，吸顶文件头 `36px`，文件图标与折叠箭头在 `grid-area: 1/1` 悬停互换，悬停复制路径按钮，增删行弱底（`#14c16f14` / `#fe324114`）与行内加深高亮（`#14c16f33` / `#fe324133`）映射到 Koto 共享令牌。
- **Grok Bot 1.11.0**（`/Applications/Grok Bot.app/Contents/Resources/app.asar`，因原生 `.node` 解包成员校验差异按 `--integrity-policy record-and-continue` 记录并继续）：REA Evidence `ev_a71082478da7bfa5ff01335b0c770c30bc0fb12fb273d01931a8eb784b05d714`，核对 `chunk-html-preview-url-wYert2TE.js` 与 `chunk-visualization-document-DIOgWgL5.js`：
  - HTML 隔离预览采用 `<iframe sandbox="allow-scripts">`（不授予 `allow-same-origin`）叠加严格 CSP（`default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; worker-src 'none'; child-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`），并在捕获阶段转发 `Escape` 按键至宿主关闭浮层。

全部演示数据均为虚构本地数据，不接入真实模型、设备、文件写入、Git、终端或授权。工作台开合、宽度、页签与顺序、目录显隐与宽度、审阅范围与进度、模拟终端实例与草稿均按会话隔离并持久化在浏览器 `localStorage`（键 `koto.design.preview.v3`）；通过 `⌘⇧D` →「重置演示数据」一键还原。

## 预览入口与复现步骤

- **实时预览**：运行 `pnpm preview:design`，打开输出的 `/design` 地址（如 `http://127.0.0.1:5176/design`）。设计系统 `/design-system` 与原有 `#125` 入口保持不变。
- **离线单文件**：运行 `pnpm preview:build`，打开 `apps/desktop/dist/preview/koto-design.html`。
- **空工作台、页签与跨会话恢复**：点击顶栏右侧工作台按钮查看「文件 / 变更审阅 / 终端」纵向列表与快捷键；通过 `+` 菜单或 `⇧⌘E` / `⇧⌘G` / `⌘J` 打开工具；单击目录文件验证斜体临时预览复用，双击或拖动重排验证固定转正体；右键执行「关闭其他 / 关闭右侧 / 关闭全部」验证终端始终保留；点击「最大化工作台」验证保留左侧导航栏；在两台设备的同名项目「潮汐」间切换并刷新浏览器验证各自独立恢复。
- **文件浏览、479/480px 边界与行级引用**：从对话点击 `src/chart.ts:18` 定位源码第 18 行；拖动工作台宽度跨越 `479 / 480 px` 观察目录在浮层（`≤ 80%`，无拖动柄）与停靠（最小 `128px`，正文保留 `≥ 300px`）间切换；双击打开 `src/chart/index.ts` 与 `src/cache/index.ts` 验证同名文件副路径消歧；打开 `docs/tide-chart.md` 切换「预览 / 源码」、查找与「后退 / 前进」历史；选定多行源码点击「引用追问」验证附带路径、行号与完整代码并保留原有草稿。
- **变更审阅与 480 / 620 / 720 / 560px 边界**：打开「变更审阅」拖动宽度跨越 `479/480`（基线与未审阅跳转外露）、`619/620`（仅未审阅筛选与刷新外露）、`719/720` 及正文 `559/560`（自动双栏条件）；验证 36px 吸顶文件头、右侧变更列表点击定位（不隐藏其他补丁）、四种范围切换（分支比较为只读）、旧侧行引用附带 `(old)`、模拟暂存/取消暂存、丢弃更改二次确认弹窗及已审阅进度跨会话恢复。
- **右侧多终端**：在右侧连续创建「终端 1」「终端 2」，分别输入 `pnpm test`（点击 `src/chart.ts:18` 报错链接跳转源码）与 `pwd`；重命名终端；点击「模拟断开」观察警示条并「重新连接」验证输出缓冲保留；确认无底部抽屉、无移到底部菜单、不执行真实命令。
- **HTML 隔离预览与五项沙箱拦截**：确认回复中的 HTML 代码块默认仅显示源码且页面无活跃沙箱 `iframe`；分别在编码会话（右侧独立页签）与助理会话（独立浮层，不打开工作台）点击「预览 HTML」，验证交互按钮与心跳计数生效，点击「运行隔离自检」核对**宿主 DOM / 本地存储 / 宿主接口 / 外部网络 / 本地文件**五项全部拦截；点击「停止」验证 `iframe` 彻底卸载不再更新；验证「查看源码」与「刷新」恢复。

## 实测矩阵与校准记录

自动化校验包含 38 项纯逻辑单元测试（含 `workbench-state.test.ts` 12 项）与 19 项 Chromium Playwright 端到端用例（`design-app.spec.ts` 9 项 + `design-conversation.spec.ts` 5 项 + `design-workbench.spec.ts` 5 项），并在 `apps/desktop/dist/preview/evidence-134/` 生成双主题校准截图。

| 组件与状态 | 调研出处 | 主题 / 字号 | 窗口 / 组件宽度 | 预期值 | 实测值 | 证据 / 结论 |
|---|---|---|---|---|---|---|
| 页签栏与页签几何、预览/固定/拖动/批量关闭 | #130 §6 + Build 3.35.4 `strip-tab-items` | 浅/深，界面 13/18 | 1440×900，面板 480 / 540 | 栏高 `40px`、页签高 `26px`、最大宽 `160px`、圆角 `6px`、字重恒 `400`；单击斜体复用，双击/拖动固定；批量关闭保留终端 | Playwright 实测 `40px` / `26px` / `400`、`italic` → `normal`、拖动重排并固定、`关闭全部`保留终端、中键关闭与跨刷新恢复全部通过 | 见 `浅色-空工作台.png`、`浅色-文件阅读与目录.png` |
| 文件目录 479/480px 边界、同名消歧与源码引用 | #130 §6 + `ade-97-review.md` + Build `files-shell` | 浅/深，代码 12/20 | 面板 479 / 480 px | 479 浮层（`≤ 80%` 无拖动柄），480 停靠（树 `≥ 128`、正文 `≥ 300`）；工具栏 `44px`；同名文件副路径消歧；引用保留原草稿 | 479 `data-tree-mode="overlay"` 且宽 `≤ 383px`、无拖动柄；480 `docked`；`index.ts` 显示 `src/chart` / `src/cache`；引用追加 `src/chart.ts:15-17` 及完整代码且保留草稿 | 见 `浅色-文件阅读与目录.png`、`深色-文件阅读与目录.png` |
| 审阅 480 / 620 / 720 & 正文 560px、吸顶与操作 | #130 §6 + Build `diff-options-menu` / `diff-body` | 浅/深，代码 12/20 | 1600×900，面板 479/480/619/620/719/720/760 | 文件头吸顶 `36px`；480 外露基线/未审阅，620 外露筛选/刷新；719 单栏，720+正文560 自动双栏，720+正文559 回落单栏；分支比较只读；丢弃确认；旧侧标 `(old)` | 全部边界像素级实测通过（`720`+树`160`=正文`560`→`split=true`，树`161`=正文`559`→`split=false`）；文件头 `36px`；旧侧引用含 `(old)`；暂存/取消暂存/丢弃确认/已审阅跨会话恢复通过 | 见 `浅色-变更审阅双栏.png`、`深色-变更审阅双栏.png` |
| 右侧多终端实例、断开重连与边界约束 | #130 §6 + Build `render.js GK` | 浅/深，终端独立字号 | 1440×900，面板 480 | 仅右侧多页签；无底部抽屉与移到底部菜单；两终端输入输出/状态/重命名独立；断开重连保留缓冲；报错路径可定位 | 双终端 `构建日志` 与 `终端 2` 输出完全隔离，断开→重连保留缓冲，点击 `src/chart.ts:18` 定位源码，页面零底部抽屉入口 | 见 `浅色-右侧多终端.png` |
| HTML 隔离预览（编码页签 + 助理浮层） | #134 Q106 + Bot 1.11.0 `chunk-html-preview-url` | 浅/深 | 1440×900 / 1280×800 | 默认仅源码；打开后 CSS/JS 交互有效；停止后不再更新；宿主导访问/存储/接口/外网/本地文件全部拦截 | 两端均使用 `<iframe sandbox="allow-scripts">` + 严格 CSP；交互切换与心跳实测有效；五项自检全部 `data-blocked="true"`；停止后 `iframe` 卸载为 0 | 见 `浅色-编码HTML隔离预览.png`、`浅色-助理HTML隔离浮层.png` |

## 明确决定的偏离与边界说明

1. **变更审阅快捷键映射为 `⇧⌘G`（保留 `⌘⇧D` 给演示控制）**：旧验收稿曾以 `⇧⌘D` 标识变更审阅，但本预览环境已在 #132/#133 将 `⌘⇧D`（`Control+Shift+D`）锁定为隐藏「演示控制」面板入口，故工作台内变更审阅采用 `⇧⌘G`（文件 `⇧⌘E`、终端 `⌘J`），避免快捷键冲突。
2. **页签最大宽度沿用 Koto 规格 `160px`**：Grok Build 3.35.4 实测 `--tab-editor-panel-max-width` 为 `140px`，按 #130 §6 正文优先原则采用 Koto 规定的 `160px`，同时为同名文件保留副目录路径展示空间。
3. **无底部终端与停靠偏好**：严格按 #130 §6 与 #134 验收要求，所有终端实例仅在右侧工作台页签中承载，不提供底部抽屉、移到底部菜单或停靠位置偏好。
4. **人工复核待确认项**：自动化浏览器场景已验证功能、边界与隔离策略，双主题下的视觉密度、滚动手感、拖动流畅度仍需人工打开 `pnpm preview:design` 复核确认。
