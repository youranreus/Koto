# Koto Design 双预览全场景验收、像素校准与差异修复报告 · #135

- **所属规格**：[#130 Spec：Koto Design 桌面交互预览与设计系统验收](https://github.com/youranreus/Koto/issues/130) · 阶段 5/5（[#135](https://github.com/youranreus/Koto/issues/135)）
- **前置阶段报告**：[设计系统 #131](./koto-design-system-131-report.md) · [应用框架 #132](./koto-design-app-132-report.md) · [对话体验 #133](./koto-design-conversation-133-report.md) · [会话工作台 #134](./koto-design-workbench-134-report.md)
- **验收日期**：2026-12-17
- **边界声明**：全量使用本地虚构数据，不接入真实模型、设备、文件写入、Git、终端或授权；保留 `#125` 日常开发入口与历史静态原型（`docs/design/design-system-demo.html`、`koto-design.html`、`swiftui-97-prototype.html`）；未修改 `packages/design-tokens/tokens.json` 既有色值。

---

## 1. 一手参考应用静态分析（REA）与待校准项收口

本次验收直接静态分析本机两款参考应用的最新安装包（零代码执行、按字节读取并校验 SHA-256），核实前期全部「待校准」项并复核最新变更：

| 参考应用 | 版本 | 关键采样文件（SHA-256 前 16 位） | 核心实测结果 |
|---|---|---|---|
| **Grok Build** | `3.35.4` | `render-CXkXDxf4.css` (`bed963f8ab194995`)<br>`startup-packages-DcyAA18L.js` (`8f9b62214808d07d`)<br>`startup-shared-3-VZUnY6.js` (`7918fdfb0299c131`)<br>`schema-DKUf29VM.js`、`sash-DUERi4Hk.css` (`5f29631fb4f7f2f9`) | 1. 暗色表面阶梯：`--cursor-sidebar: #101010`、`--cursor-chrome: #141414`、`--cursor-pane: #191919`、`--cursor-elevated: var(--cursor-pane)`（`#191919`）。<br>2. 滚动条：`--cursor-scrollbar-vertical-size: 8px`、`--cursor-scrollbar-horizontal-size: 8px`、滑块圆角 `9999px`、`1px solid transparent` + `background-clip: padding-box`。<br>3. 表单控件几何：Checkbox `sm 13 / md 14 / lg 15 / card 18px`（`r=4/4.5px`）；Radio `sm 13(dot 5) / md 14(dot 6) / lg 15(dot 7) / large 18(dot 8)px`；Switch `sm 26×16 / regular 30×18 / md 32×20 / lg 38×24px`（`r=9999px`，白滑块 `#fff`）。<br>4. 代码字号：`codeFontSizeCssPx` 范围 `10–22px`、默认 `12px`；宽对话 `780 / 1200px`（扣 16 得 `764 / 1184px`）。 |
| **Grok Bot** | `1.12.1` | `app.asar` 内 `index-DQTFOwe7.css` (`ca0143a9304c66bd`)<br>`index.eager-app-ICbr0WWw.js` (`cc265393fc5bdc77`)<br>`index.eager-platform-BFZF4R0Y.js` (`fd5cff15e06ba347`)<br>`chunk-html-preview-url-wYert2TE.js` (`98b352f396b73e5c`)<br>`chunk-visualization-document-DIOgWgL5.js` (`554f8b1c92cf4ec6`) | 1. 气泡几何与分组：`15/22px`、`padding: 7px 12px`、`border-radius: 18px`（相接 `6px`）、上限 `min(80%, 560px, calc(100% - 82px))` 在 `1.12.1` 保持不变。<br>2. 三点动画：`typing` `1.4s`（`translateY(-2px)`）、`working` `2.4s`（`sand-1tmrjwl-B` `0.3→0.9→0.3`）、减少动效 `typing` `1.6s`（`sand-14ob7dc-B`）与 `working` 静止 `0.5`。<br>3. 阅读位置：`nearBottomThresholdPx: 4`、`userInputWindowMs: 250`、`driftTolerancePx: 1`。<br>4. HTML 隔离预览：`sandbox="allow-scripts"`（无 `allow-same-origin`）+ 严格 CSP（`default-src 'none'`、`connect-src 'none'` 等）+ 捕获阶段转发 `Escape`。 |

---

## 2. 双预览独立入口与复现步骤

### 入口 A：本地实时服务（推荐交互验收与 Playwright 回归）

```bash
pnpm preview:design         # 应用预览：http://127.0.0.1:5176/design
pnpm preview:design-system  # 设计系统：http://127.0.0.1:5176/design-system
```

### 入口 B：离线单文件自包含 HTML（无需启动服务，支持 `file://` 双击直接打开）

```bash
pnpm preview:build
open apps/desktop/dist/preview/koto-design.html
open apps/desktop/dist/preview/koto-design-system.html
```

### 双预览互通与推荐重放顺序

1. 打开 **Koto Design System**（`/design-system` 或 `koto-design-system.html`），切换至深色主题并将字号调为 `界面 16px / 消息 18px / 代码 14px`，确认页面零「待校准」残留；点击顶栏右侧 **「打开应用预览 ↗」**，自动携带主题与字号进入 **Koto Design**。
2. 在 **Koto Design** 中按 `⌘⇧D`（非 Mac 用 `Ctrl+Shift+D`）呼出默认隐藏的「演示控制」面板，可切换场景、速度、异常、重置演示数据，或点击 **「打开设计系统预览」** 返回设计系统页。
3. 在「林间的 MacBook · 潮汐」会话点击 `src/chart.ts:18` 打开工作台，框选 15–17 行点「引用追问」，输入草稿并选中区间 `[2, 7]`，再上滚对话距底 `> 80px`；切至「工作室 Mac mini · 潮汐」确认隔离 → 切至「助理」确认隐藏工作台 → 返回首会话核对路径、草稿、选区、页签、对话阅读位置与焦点全部恢复。
4. 依次重放流式输出、排队、带草稿停止、断线重连、业务/技术失败、重置、右侧双终端断开重连，以及编码/助理双端 HTML 隔离预览的五项沙箱自检。

---

## 3. 本轮发现与修复的差异清单

| # | 问题类别 | 发现现象与根因 | 修复措施与验证 |
|---|---|---|---|
| 1 | **视觉遮挡（截图复核发现）** | `Koto Design System` 顶栏调大界面字号（`13→16px`）重排时，`@koto/design` 的 `<Switch>` 因使用 `motion.span layout="position"` 导致白色滑块位移滞后并遮挡右侧「统一行高 / 减少动画」文字。 | 将 `packages/design/src/widgets.tsx` 与 `widgets.module.css` 中的 `<Switch>` 改为纯 CSS `transform: translateX(0 / 16px)` + `var(--koto-motion-fast)`，零外部布局投影偏移，同时原生兼容减少动态效果；复拍 `design-system-dark-16-18.png` 视觉确认完全对齐。 |
| 2 | **跨设备目录隔离缺陷** | `apps/desktop/dev/design/entry.tsx` 的 `create()` 与 `start("新会话")` 调用 `workspace(row.id)` 时未传入新建会话对象 `row`，导致在「工作室 Mac mini」上新建 Claude 会话误落到 `/Users/lin/tide` 且默认模型为 Codex。 | 修正为 `workspace(row.id, row)` 与 `workspace(fresh.id, fresh)`，使新建会话严格绑定目标项目目录、设备、分支与工具模型；`design-acceptance.spec.ts` 新增回归用例锁定。 |
| 3 | **跨会话阅读位置恢复缺陷** | 切换会话时 `.scroll` 以 `key={active}` 重建并重置 `scrollState`，且切回带工作台会话时 `aside` 200ms 宽度过渡会临时夹断 `scrollTop`。 | 在 `entry.tsx` 新增 `scrollPositionsRef` 按会话记录 `{ scrollTop, caughtUp, distanceFromBottom }`，并在 `useLayoutEffect` + 过渡收尾（无用户介入前提下）精确恢复；实测跨会话返回误差 `≤ 8px` 且「回到底部」按钮状态一致。 |
| 4 | **设置侧栏键盘导航缺失** | 附录 C `settings.md`（Build `settings-sidebar ue`）要求侧栏支持边界钳制的 `ArrowUp / ArrowDown / Home / End` 焦点移动，原设置页未绑定键盘事件。 | 新增 TDD 纯函数 `nextSettingsNavIndex`（`settings-nav.ts` / `settings-nav.test.ts`）并接入 `settings.tsx` `<nav>`，4 项单测与 Playwright 端到端全绿。 |
| 5 | **像素校准与「待校准」收口** | 阶段 1 遗留 5 处「待校准」标注（暗色侧栏/浮层色值、滚动条浮现宽 `10px`、表单控件尺寸、消息字号范围 `13–22` 与设置页 `12–22` 不一致）。 | 依据 Build `3.35.4` 与 Bot `1.12.1` 一手 REA 将 `--koto-scrollbar-size-overlay` 校准为 `8px`（`6px→8px` 悬停加粗），统一双预览消息字号 `12–22px` 与代码字号 `10–22px` 全整数范围，全部 5 处「待校准」更新为实测对比与「已对齐 / 已知差异」；双预览通过 `preview-links.ts` 联通。 |
| 6 | **场景切换残留与断线重连保护** | 切换场景时未清空已打开的放大浮层/助理 HTML 浮层与滚动缓存；流式播放中触发「连接中断」再「重新连接」可能重跑步骤造成编码或助理回复重复条目。 | 在 `start()` 清空全部浮层与滚动记录；在 `PlaybackDriver` 对编码与助理两路流式条目均增加幂等去重判断，且任一非程序滚动（滚轮/触摸/拖动滚动条/键盘）均取消恢复定时器。 |

---

## 4. 44 条用户故事全量回归矩阵

所有 44 条故事均已通过自动化用例与人工视觉抽检复核（覆盖测试套件：`design-system.spec.ts` 6 项、`design-app.spec.ts` 9 项、`design-conversation.spec.ts` 5 项、`design-workbench.spec.ts` 5 项、`design-acceptance.spec.ts` 4 项，合计 **29 项 Playwright 端到端用例** + **69 项单元/组件测试**）：

| 编号 | 用户故事摘要 | 规格 / 调研依据 | 验证证据（测试与实测） | 结论 |
|---|---|---|---|---|
| 1 | 直接打开应用预览，无演示栏遮挡 | #130 §8 | `design-app.spec.ts` + `design-acceptance.spec.ts`（`⌘⇧D` 隐藏入口） | 通过 |
| 2 | 独立浏览设计系统与双主题控件状态 | #130 §1 §7 | `design-system.spec.ts` + `design-acceptance.spec.ts`（零「待校准」） | 通过 |
| 3 | 切换多机、同名项目与多编码工具 | #130 §2 §8 | `design-app.spec.ts` + `design-acceptance.spec.ts`（双机「潮汐」+ 新建目录修复） | 通过 |
| 4 | 控制回放速度、切换异常并重置数据 | #130 §8 | `design-app.spec.ts` + `design-acceptance.spec.ts`（`0.5×–4×` / 断连 / 重置无残留） | 通过 |
| 5 | 固定入口返回助理主对话，不中断编码 | #130 §2 | `design-app.spec.ts` + `design-acceptance.spec.ts`（头像角标 + 切回恢复） | 通过 |
| 6 | 按需要关注、进行中、已完成浏览会话 | #130 §2 | `design-app.spec.ts` + 截图视觉核对 | 通过 |
| 7 | 两行会话卡片展示标题/时间/项目/设备/工具 | #130 §2 | `design-app.spec.ts` + 截图（`251×56px`，Codex/Claude 图标） | 通过 |
| 8 | 搜索历史会话或新建会话 | #130 §2 · Bot 1.12.1 | `design-app.spec.ts`（`⌘K`、`⌘1–9`、消息匹配、焦回归） | 通过 |
| 9 | 导航底部添加项目、检查连接、进设置 | #130 §2 | `design-app.spec.ts` + 截图（底部单行高 34px） | 通过 |
| 10 | 顶栏显示「项目/标题」并按需打开信息面板 | #130 §2 | `design-app.spec.ts`（不含设备，仅信息+工作台两钮） | 通过 |
| 11 | 拖动分栏并在窄窗访问导航继续输入 | #130 §2 · 附录 C | `design-app.spec.ts` + `design-acceptance.spec.ts`（24 组合 + `440×400` 返回输入） | 通过 |
| 12 | 切换会话后恢复原有工作台与阅读审阅 | #130 §2 §6 | `design-workbench.spec.ts` + `design-acceptance.spec.ts`（含对话与文件双阅读位置恢复） | 通过 |
| 13 | 助理连续气泡与不同三点等待态 | #130 §3 · 附录 A | `design-conversation.spec.ts` + `assistant-bubble.test.ts`（`7×12`, `18/6px`, `1.4s/2.4s`） | 通过 |
| 14 | 编码步骤聚合、进行摘要与结束摘要 | #130 §3 · 附录 B | `design-conversation.spec.ts` + `conversation-engine.test.ts` | 通过 |
| 15 | 展开过程并在重启（刷新）后保留选择 | #130 §3 · 附录 B | `design-conversation.spec.ts`（`localStorage` 持久化复核） | 通过 |
| 16 | 输出期间上滚阅读不被拉回底部 | #130 §3 · 附录 C | `design-conversation.spec.ts` + `scroll-follow.test.ts`（`4px` / `250ms` / `79/80/81px`） | 通过 |
| 17 | 停止生成后保留已有正文与状态 | #130 §3 | `design-conversation.spec.ts` + `design-acceptance.spec.ts` | 通过 |
| 18 | 展开长消息并复制历史原文 | #130 §3 · 附录 A | `design-conversation.spec.ts`（12.5 行折叠 + 复制全文） | 通过 |
| 19 | 中文输入法选词不误发与自定义发送键 | #130 §3 · 附录 A | `design-conversation.spec.ts` + `composer-logic.test.ts`（`229` / `isComposing`） | 通过 |
| 20 | 长内容和附件自动展开输入框 | #130 §3 · 附录 A | `design-conversation.spec.ts`（`499/500/501`、`24/25`、删短保持、清空收回） | 通过 |
| 21 | 添加文件/选区/附件并跨会话与刷新保留草稿 | #130 §3 | `design-conversation.spec.ts` + `design-acceptance.spec.ts`（含 `[2, 7]` 选区） | 通过 |
| 22 | 编辑、排序、删除排队消息 | #130 §3 | `design-conversation.spec.ts` | 通过 |
| 23 | 支持时立即补充指令，有草稿也可停止 | #130 §3 | `design-conversation.spec.ts` + `design-acceptance.spec.ts` | 通过 |
| 24 | 输入区上方处理待确认请求（不折叠） | #130 §3 · 附录 B | `design-conversation.spec.ts` + `design-app.spec.ts` | 通过 |
| 25 | 查看模型、推理强度、设备、分支与可靠用量 | #130 §3 · 附录 A | `design-conversation.spec.ts`（可靠 `23%` 圆环 vs 不可靠隐藏，无手动压缩） | 通过 |
| 26 | 折叠长代码并横向查看宽内容 | #130 §4 · 附录 B | `design-conversation.spec.ts`（长代码默认折叠 + 2000ms 复制对勾 + 换行/行号开关） | 通过 |
| 27 | 复制表格到电子表格（TSV+HTML）或 Markdown | #130 §4 · 附录 B | `design-conversation.spec.ts`（`data-last-copy-kind` 双格式与右键 Markdown） | 通过 |
| 28 | 独立浮层放大表格与图片不改工作台 | #130 §4 · 附录 B | `design-conversation.spec.ts`（`ZoomOverlay` 独立于工作台） | 通过 |
| 29 | 阅读链接、公式、图表并沿文件链接定位 | #130 §4 | `design-conversation.spec.ts` + `design-acceptance.spec.ts` | 通过 |
| 30 | 主动打开回复 HTML 并支持停止/刷新/源码/隔离 | #130 §4 · Bot 1.12.1 | `design-workbench.spec.ts` + `design-acceptance.spec.ts`（五项真实沙箱拦截全过） | 通过 |
| 31 | 设置内实时预览并重置字号行高保留焦点 | #130 §5 · 附录 C | `design-app.spec.ts`（失焦回滚 + 重置保留焦点 + 实时预览） | 通过 |
| 32 | 模拟同步偏好与本机覆盖、缺字体降级提示 | #130 §5 · 附录 C | `design-app.spec.ts`（本机覆盖开关 + 「海风体」缺字库提示） | 通过 |
| 33 | 设置内确认授权、校验快捷键与验证连接 | #130 §5 · 附录 C | `design-app.spec.ts` + `design-acceptance.spec.ts`（含侧栏键盘导航） | 通过 |
| 34 | 空工作台通过菜单或快捷键打开工具 | #130 §6 · Build 3.35.4 | `design-workbench.spec.ts`（`5:4` 卡片 + `+` 菜单 + `⇧⌘E/⇧⌘G/⌘J`） | 通过 |
| 35 | 临时预览、固定、重排与批量关闭页签 | #130 §6 · Build 3.35.4 | `design-workbench.spec.ts`（斜体预览、双击固定、拖动重排、中键/批量关闭保终端） | 通过 |
| 36 | 切换目录、源码与预览并按行定位 | #130 §6 · Build 3.35.4 | `design-workbench.spec.ts`（`479/480` 目录浮层/停靠、同名路径消歧、前退查找） | 通过 |
| 37 | 引用完整代码行并保留原草稿 | #130 §6 | `design-workbench.spec.ts` + `design-acceptance.spec.ts` | 通过 |
| 38 | 按范围连续审阅多文件并切换单双栏 | #130 §6 · Build 3.35.4 | `design-workbench.spec.ts`（`480/620/720/560` 断点、36px 吸顶头、分支只读） | 通过 |
| 39 | 模拟暂存、取消暂存、丢弃确认与已审阅标记 | #130 §6 | `design-workbench.spec.ts`（复选框暂存 + 丢弃二次确认 + 进度跨刷新恢复） | 通过 |
| 40 | 右侧切换多终端并模拟重连（无底部抽屉） | #130 §6 | `design-workbench.spec.ts` + `design-acceptance.spec.ts`（双终端输出隔离） | 通过 |
| 41 | 键盘操作子菜单与逐层 Esc 退出 | #130 §7 · 附录 C | `design-system.spec.ts` + `design-acceptance.spec.ts`（3 层 Esc 栈 + 设置侧栏方向键） | 通过 |
| 42 | 减少动态效果与始终显示滚动条偏好 | #130 §7 · Build 3.35.4 | `design-system.spec.ts` + `design-app.spec.ts`（`0.01ms` / `8px` 浮现 / `12px` 常显） | 通过 |
| 43 | 原位复制对勾、轻提示撤销与持续离线提示 | #130 §7 | `design-system.spec.ts` + `design-app.spec.ts` | 通过 |
| 44 | 新会话、无项目、权限不足、断连与失败恢复 | #130 §8 | `design-app.spec.ts` + `design-acceptance.spec.ts` | 通过 |

---

## 5. 临界尺寸、六档窗口 × 双主题 × 双字号矩阵与截图证据

### 核心组件实测参数与动效等待/过渡对照

| 组件与状态 | 调研出处 | 主题 / 字号 | 窗口 / 组件实测宽度 | 预期值 | 实测值 | 结论 |
|---|---|---|---|---|---|---|
| 普通界面 / 助理 / 编码正文 | #130 §1 · 附录 B/C | 浅/深，默认与放大 | `1280×800` / 助理气泡 `558px`（上限 `560px`） | `13/18`、`15/22`、`15/24px`；代码 `12/20px` | `13/18`、`15/22`、`15/24`、`12/20px`（放大 `16/18/14` 得 `16/22`、`18/26`、`18/29`、`14/23px`） | 一致 |
| 助理气泡与三点等待态 | 附录 A `bot.md` · Bot `1.12.1` | 浅/深，`15/22` | `1280×800` / 三点 `26×22px` | 内距 `7×12`、圆角 `18/6`；跳动 `1400ms` / 慢呼吸 `2400ms`（减少动效 `1600ms` / 静止 `0.5`） | `7px 12px`、`18px/6px`、`26×22px`、`1.4s`/`2.4s`（减少动效 `1.6s`/`none`） | 一致 |
| 滚动条浮现与常显 | Build `3.35.4` `render.css` | 浅/深 | `1440×900` / `koto-scroll-area` | 浮现槽宽 `8px`（`6→8px`），常显 `12px` + `scrollbar-gutter: stable` | `--koto-scrollbar-size-overlay: 8px`、`--koto-scrollbar-size-always: 12px` | 已校准 |
| 工作台壳层与审阅文件头 | #130 §6 · Build `3.35.4` | 浅/深，`13/18` | `1440×900` / 默认 `480`、最小 `340px` | 页签栏 `40`、页签 `26`、工具栏 `44`、审阅文件头 `36`、目录 `160px` | `40px` / `26px` / `44px` / `36px` / `160px` | 一致 |
| 提示与浮层等待 / 过渡分离 | #130 §7 · 附录 C | 浅/深，正常 & 减少动效 | `1280×800` | 首次 `400ms` / 同组 `0ms` / 预览 `250ms` / 关闭 `100ms`；淡入淡出 `100ms`、菜单 `150ms`、工作台 `200ms`（减少动效 `0.01ms`） | `400/0/250/100ms` 等待与 `100/150/200ms` 过渡分离实测通过，减少动效 `0.01ms` | 一致 |

### 临界尺寸汇总（全部自动化逐像素跨点实测通过）

| 临界维度 | 实测跨点（px） | 预期与实测结果 | 证据用例 |
|---|---|---|---|
| 输入框窄宽布局 | `499 / 500 / 501` | `499` 强制展开卡片、`500/501` 单行紧凑，拉宽有字维持展开直至清空收回 | `design-conversation.spec.ts` |
| 输入框单行高度 | `24 / 25` | 扣除内边距 `≤24` 紧凑、`≥25` 展开 | `composer-logic.test.ts` |
| 工作台文件目录 | `479 / 480` | `479` 浮层（`≤80%`）、`480` 停靠（`≥128px`，正文 `≥300px`） | `design-workbench.spec.ts` |
| 变更审阅工具与双栏 | `479/480`、`619/620`、`719/720`、`559/560` | 480/620 分级外露，自动双栏同时满足面板 `≥720` 且正文 `≥560` | `design-workbench.spec.ts` |
| 回到底部按钮与近底 | `4`（近底）与 `79 / 80 / 81` | `79/80` 隐藏、`81` 显示；`250ms` 用户窗口内不抢滚 | `design-conversation.spec.ts` |

### 六档窗口 × 双主题 × 默认/放大字号（24 组合）全矩阵

`design-acceptance.spec.ts` 对 `1920×1080`、`1440×900`、`1280×800`、`1024×768`、`800×600`、`440×400` × `{浅色, 深色}` × `{默认 13/15px, 放大 16/18px}` 共 24 组合逐一实测：
- **横向溢出**：24/24 全部 `scrollWidth <= innerWidth + 1`（`0px` 溢出）；`Koto Design System` 6 档窗口放大深色同样 `0px` 溢出。
- **最小边界 `440×400`**：4 种主题 × 字号组合均实测通过「打开工作台覆盖层 → 点击返回对话 → 打开浮层导航 → `Esc` 关闭 → 输入框聚焦并继续输入」。
- **视觉截图证据**（生成于 `apps/desktop/dist/preview/evidence-135/`，已逐张人工目视复核）：
  - `design-system-dark-16-18.png`（修复 `<Switch>` 滑块越界后复拍，零「待校准」、顶栏控件完全对齐）
  - `app-light-default-1440x900.png`、`app-dark-default-1920x1080.png`、`app-dark-default-1280x800.png`、`app-dark-default-1024x768.png`
  - `app-light-default-800x600.png`、`app-dark-large-1440x900.png`
  - `app-light-default-440x400.png`、`app-light-large-440x400.png`、`app-dark-large-440x400.png`

---

## 6. 明确决定的偏离单列确认与剩余差异

以下条目为母规格 `#130` 明确确认的产品偏离或跨端令牌一致性取舍，均已单列供最终验收确认：

1. **暗色中性表面阶梯沿用 `tokens.json`（与 Build 3.35.4 差 2–3 阶）**：Koto 保持跨 Apple/Web 单一令牌源（侧栏 `#0E0E0E` vs Build `#101010`、画布 `#121212` vs `#141414`、面板 `#161616` vs `#191919`、浮层 `#1F1F1F` vs `#191919`），确保暗色 Z 轴四级严格单调提亮且与 Bot 侧栏/浮层一致。
2. **菜单过渡 `150ms`（Build/Bot 隔离变量 `100ms`）**：依据 `#130 §7` 明确决定，菜单轻移、弹窗轻缩放与折叠统一 `150ms`，悬停等待另计（`400/0/250/100ms`）。
3. **表单勾选/单选/开关桌面命中尺寸**：对照 Build `3.35.4`（Checkbox/Radio `13/14/15px`、Switch `26×16–38×24px`），Koto 桌面端统一采用 `16×16px` 勾选/单选与 `38×22px` 开关，保证中文字号放大（`16px`）下的视觉平衡与点击热区。
4. **工作台页签最大宽 `160px`（Build 3.35.4 为 `140px`）与变更审阅快捷键 `⇧⌘G`（保留 `⌘⇧D` 给演示控制）**：依据 `#130 §6` 正文优先原则与无冲突快捷键约束确认。
5. **非目标项排除**：不提供语音、工作模式、历史编辑重发/回溯、手动压缩、设置搜索、底部终端抽屉、左侧导航开关或真实后端联调。

### 用户最终实机验收结论

- [x] **2026-12-17 用户实机验收通过**：已打开 `pnpm preview:design` 与 `pnpm preview:design-system`（及离线 HTML）复核双主题视觉、交互与跨场景恢复，确认无问题并同意结项。
