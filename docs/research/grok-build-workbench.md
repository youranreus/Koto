# Grok Build 右侧工作台调研

2026-12-15 · 对照 Koto master `55c4e18` 与 [#70](https://github.com/youranreus/Koto/issues/70)。本文记录观察和候选方案，产品范围仍以 [工作台规格](../spec/ade-workbench.md) 和 [ADR 0011](../adr/0011-session-scoped-ade-workbench.md) 为准。

本机 Grok Build 3.34.23 的资源位于 `/Applications/Grok Build.app/Contents/Resources/app/molten/dist/renderer/assets`。REA 全目录分析超时后，改用页签、文件布局和范围菜单三个模块做静态分析，并逐项检索原包的 JS、CSS 和中文资源。以下按编译资源、用户截图和 Koto 代码分别标注。CSS 数值是组件默认值，具体实例可以覆盖。未在运行中的 Grok Build 测量动画、悬停延迟或键盘行为。

## 页签和工具栏如何分工

- **编译资源**　`strip-tab-items-CHJyjHXD.js` 的默认样式与 CSS 对照得到栏高 40px、页签高 26px、最大宽 130px、左右各 8px、圆角 6px、间隔 1px。另有内联变体。临时预览标题用斜体，选中、预览、拖动占位分别标记。滚动视口与页签内容分开。
- **Koto 现状**　[KotoMacWorkbenchView](https://github.com/youranreus/Koto/blob/b564bf45d631353fceb5901df13437bf4b632dd3/apple/Apps/KotoMac/KotoMacWorkbenchView.swift#L640) 已有横向滚动和选中跟随。标题最大宽 160pt，图钉、关闭与文字争用空间。
- **候选方案**　页签只负责识别与切换。临时文件标题斜体，双击或拖动后恢复正体。图标与关闭按钮复用固定位置，悬停时相邻标签不移动。工具动作留在下一行。长文件名、同名文件、十个页签及终端关闭都要单独验收。

## 文件阅读时如何保留上下文

- **截图 2**　从左到右为后退、前进、文件名、弹性空白、预览与源码切换、更多、查找、目录开关。不可用的历史按钮置灰，选中模式有浅色胶囊底，目录开关另有按下态。正文在左，树在右，细竖线分隔。树顶显示根目录，展开的文件夹换图标，深层名称尾部截断。
- **编译资源**　`file-pane-D4IRmrUg.js` 的 `file-tab-header` 组合历史、路径和当前内容可用的动作。`file-tree-entry-view-BpYlpf-w.js` 的通用行高默认 24px、间隔 1px，调用方可覆盖。`files-shell-BHftVMBX.js` 把剩余宽度分给左侧正文，右侧目录宽度通过 `fileTreeSidebarWidth` 单独保存。
- **Koto 现状**　[KotoSessionFilePaneView](https://github.com/youranreus/Koto/blob/b564bf45d631353fceb5901df13437bf4b632dd3/apple/Apps/KotoMac/KotoSessionFilePaneView.swift#L50) 先排目录再排正文，打开文件后树宽上限 148pt。
- **候选方案**　空页继续展示完整目录。打开文件后正文优先，右树可收起、拖宽。窄窗临时覆盖正文，恢复宽度后遵循用户上次的显隐选择。预览与源码仅对双模式文件显示。目录外获准单文件不得由历史或树入口打开父目录。

## 差异正文从哪里开始

- **截图 1**　首行并列比较范围、增删统计和基线分支。下一行直接显示文件路径和该文件的增删数。相邻文件纵向连续，文件头用细线分开。正文以行号、左缘色条和整行浅底标识增删，行内变化颜色更深。未改动区显示省略行数，左侧有上下两个展开入口。
- **编译资源**　`diff-options-menu-D3lZD5k5.js` 有统一与分栏布局、向上、向下、全部展开、加载失败重试及大文件按需加载。变更树通过 `diffTreeSidebarWidth` 独立调整。需另外验证 Koto 的差异数据能否读取省略行。
- **Koto 现状**　[KotoDiffSidebarView](https://github.com/youranreus/Koto/blob/b564bf45d631353fceb5901df13437bf4b632dd3/apple/Apps/KotoMac/KotoDiffSidebarView.swift#L12) 的标题、范围、筛选、审阅进度、文件列表和选区操作纵向排列。改成连续文件流会改变当前单文件加载、滚动定位和恢复策略。
- **候选方案**　先合并重复标题与工具栏，把目录移到右侧。选区引用随选择出现。保留已审阅计数、未审阅筛选和跳转，分支比较继续只读。连续阅读和单文件阅读需单独定案。

## 二级菜单怎样表达选择

- **截图 1**　当前范围右侧有勾，悬停的父项显示底色和箭头。两者可同时存在。子菜单与父项上沿附近对齐，父菜单仍然可见。标题截断时保留增删数和尾部选择控件。
- **编译资源**　`view-I2DOLplH.js` 中普通范围选后关闭。提交子菜单先显示全部提交与前六条，再用剩余数量展开，展开不关菜单。选中区间超出首批时自动显示完整列表。勾选由连续区间决定，不能据此推断可任意多选。悬停提示包含完整标题与提交标识。
- **KotoDesign 候选职责**　在 [KotoControls](../../apple/Packages/KotoDesign/Sources/KotoDesign/KotoControls.swift#L645) 现有浮层上增加子菜单。组件处理锚点、屏幕边缘翻向、指针斜移保护、键盘进退、焦点恢复和关闭策略。业务提供图标、标题、统计、勾选状态与动作。用长标题、无数据、禁用项、窗口右下角和深浅主题验收。
- **产品边界**　[Koto v1](../spec/koto-v1.md#L129) 已支持工作区筛选与分支比较，明确排除提交历史浏览。可用分支选择验证级联菜单。上一轮、提交区间与省略行加载须分别确认数据能力，避免展示无法兑现的入口。
