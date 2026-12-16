# Koto Design System（#131）验收与校准报告

- **所属规格**：[#130 Spec：Koto Design 桌面交互预览与设计系统验收](https://github.com/youranreus/Koto/issues/130) · 阶段 1/5（[#131](https://github.com/youranreus/Koto/issues/131)）
- **调研基线**：Grok Bot `1.11.3`、Cursor `3.34.23`（Grok Build）、Koto `8589299`（附录 A / B / C）
- **核对日期**：2026-12-16
- **数据边界**：全部使用本地虚构数据；保留 `#125` 日常开发入口与 `docs/design/` 历史冻结原型不变；未修改 `packages/design-tokens/tokens.json` 既有色值，确保苹果端与令牌零漂移测试全部保持绿色。

---

## 1. 可复现入口与操作步骤

提供两种可独立打开的 **Koto Design System** 入口，两者共享同一套 `@koto/design` 源码、运行时令牌与交互逻辑：

### 方式 A：本地实时预览服务（推荐用于交互验收与 Playwright 回归）

```bash
pnpm preview:design-system
```

- 启动后在浏览器打开终端输出的地址（默认 `http://127.0.0.1:5176/design-system`）。
- 支持 URL 参数预设场景，例如 `?theme=dark&uiSize=16&msgSize=18`。
- 也兼容在现有开发服务（`pnpm dev:web`）下访问 `/design-system`，不影响 `/`、`/app`、`/review` 与 `/prototypes/*`。

### 方式 B：离线单文件独立 HTML（无需启动服务，可直接双击或 `file://` 打开）

```bash
pnpm preview:build
open apps/desktop/dist/preview/koto-design-system.html
```

- 构建脚本 `apps/desktop/dev/build-preview.ts` 通过 `esbuild` 将全部脚本、样式、令牌与 132 个 Kubai Line SVG 图标内联为单一自包含 HTML 文件（无外链 `<script src>` 或 `<link rel="stylesheet">`）。

### 人工复核建议路径

1. **顶部控制条**：依次切换 `浅色 / 深色`、将界面字号从 `13 px` 调至 `16 px`、将消息字号从 `15 px` 调至 `18 px` 与 `22 px`、将代码字号在 `10–22 px` 间调节，开启 `统一行高` 并切换 `20–36 px` 行高值，切换 `减少动画` 与 `滚动条（跟随系统 / 浮现 / 始终显示）`，再点 `恢复默认`。
2. **一、基础视觉规范**：核对浅深主题中性表面阶梯、令牌实值与 `待校准` 标注，核对实时缩放的代码块字号/行高；在 Kubai Line 图标库搜索 `copy` 并切换 6 档尺寸。
3. **二、基础控件矩阵**：逐一操作 4 类文字按钮（主要/次要/幽灵/危险）、方形与圆形图标按钮（含圆形发送/停止切换）、输入框/搜索框/多行输入/下拉/可交互复选（含半选）/单选组/开关/滑块/分段选择器的全状态及就地 `FieldError`；在底部表单区清空名称触发错误 → 填写保存 → 点击轻提示 `撤销` 恢复 → 修改后点 `取消修改`。
4. **三、菜单与浮层栈**：用 `Tab` + `ArrowDown` + `ArrowRight` 进入多级下拉菜单与级联菜单子菜单（确认级联菜单点击触发器时不自动展开子菜单），按 `Esc` 逐层退出（首次 `Esc` 仅关子菜单并回焦父项，二次 `Esc` 关主菜单并回焦触发按钮）；测试悬停消息操作条打开菜单后跨间隙移动仍保持显示（`data-menu-open`）；右键虚线区展开子菜单并两步 `Esc` 退出；点击右边缘按钮验证视口避让；点击 `会话信息浮层` 后点背景按钮验证外点穿透；点击 `高风险确认弹窗` 验证模态阻断；点击 `多层 Esc 栈测试` 连续打开 3 层后连按 3 次 `Esc` 验证焦点逐层归还。
5. **四、提示、反馈与动效**：悬停同组图标验证 `400ms → 0ms → 100ms 关闭延迟 + 100ms 淡出` 时间分离及 `250ms` 信息预览（同组与单条关闭均记录到时间日志）；点击复制按钮观察原位对勾保持 `2000ms`；点击 `标记完成（可撤销）` 并撤销；确认离线横幅持续保留；切换 `滚动条（跟随系统 / 浮现 / 始终显示）` 与 `减少动画`（验证提示 `data-fade-duration-ms="0.01"`）并对照右侧实时计算样式自检表。

---

## 2. 浅深主题实测色值与 `--koto-*` 令牌映射

所有实测色值由 Chromium Playwright 在 `1280×800` 下通过 `getComputedStyle(document.documentElement)` 采得，与 `packages/design-tokens/tokens.json` 一一对应：

| 语义层级 | CSS 令牌 | 浅色实值 | 深色实值 | 参考产品对照（Build / Bot） | 校准状态 |
|---|---|---|---|---|---|
| 侧栏背景 | `--koto-bg-sidebar` | `#F5F5F5` | `#0E0E0E` | Bot `#F5F5F5` / `#0E0E0E`；Build `3.34.23` 暗色侧栏未复采 | **待校准**（沿用共享令牌） |
| 主画布背景 | `--koto-bg-canvas` | `#FCFCFC` | `#121212` | Build `3.34.14`：`#FCFCFC` / `#141414` | **已知差异**（暗色 `#121212` vs `#141414`，沿用共享令牌） |
| 内嵌面板 / 编辑器 | `--koto-bg-pane` | `#FFFFFF` | `#161616` | Build `3.34.14`：`#FFFFFF` / `#191919` | **已知差异**（暗色 `#161616` vs `#191919`，沿用共享令牌） |
| 浮起卡片 / 菜单表面 | `--koto-bg-elevated` | `#FFFFFF` | `#1F1F1F` | Bot `#FFFFFF` / `#1F1F1F`；Build `3.34.23` 浮层未复采 | **待校准**（沿用共享令牌） |
| 工作台底面 / 选中 | `--koto-bg-workbench` / `-selected` | `#FFFFFF` / `#ECECEC` | `#1B1B1B` / `#393939` | Koto 纯中性阶梯（单测锁定 `R=G=B`） | 已对齐 |
| 高对比主按钮底色 | `--koto-fill-primary` | `#1C1C1C` | `#F5F5F5` | Koto 规格 `#131 §7` 明确要求黑白高对比 | 已对齐（按钮已从旧版蓝底切换为黑白高对比） |
| 柔和次级填充 | `--koto-fill-secondary` | `#1C1C1C0F` (`rgba(28,28,28,0.06)`) | `#F5F5F50A` (`rgba(245,245,245,0.04)`) | 中性柔和底色 | 已对齐 |
| 主文字 / 次文字 | `--koto-text-primary` / `-secondary` | `#1C1C1C` / `#1C1C1CAD` (68%) | `#F5F5F5` / `#F5F5F5A8` (66%) | Build `molten` 次/弱/四级：74% / 62% / 36% | **已知差异**（沿用共享令牌 68%/56%/40% 与 66%/54%/38%） |
| 1px 半透明细边 | `--koto-border-secondary` | `#1C1C1C1F` (12%) | `#F5F5F51A` (10%) | Build 1px 细边（Bot 旧版 0.5px） | 已对齐（`--koto-hairline-width: 1px`） |
| 聚焦边界色 | `--koto-text-quaternary` / `--koto-border-focus` | `#1C1C1C66` / `#1E86FC` | `#F5F5F561` / `#1884FC` | 输入与下拉聚焦采用中性加亮细边（无蓝光晕）；按钮等键盘焦环用 `--koto-border-focus` | 已对齐 |
| 暗色发光外环 | `--koto-elevation-ring` | `#1C1C1C0A` (4%) | `#F5F5F51F` (12%) | 暗色三层阴影 + 12% 发光细环 | 已对齐 |
| 主强调蓝 / 危险红 | `--koto-accent-fill` / `--koto-status-danger` | `#1680F3` / `#E72E3B` | `#116DD2` / `#CF2B35` | Build 链接蓝 `#085AB2` / `#8FBFFF` | **已知差异**（沿用 Koto 共享强调蓝与危险红） |

### 待校准清单（缺少 Build `3.34.23` 实测原始值）

以下尺寸/参数在当前预览中采用 Koto 合理基准值并在界面与本报告中统一标明 **待校准**，待后续对照实机采样微调：

1. Build `3.34.23` 暗色侧栏背景与暗色浮起卡片精确 hex（当前沿用共享令牌 `#0E0E0E` / `#1F1F1F`）。
2. Checkbox 勾选框尺寸与圆角（当前 `16×16px`、`r=4px`）、Radio 外环与内点直径（当前 `16px` / `6px`）、Slider 轨道高度与滑块直径（当前 `4px` / `16px`）。
3. 浮现滚动条静息/悬停/常显宽度（Chromium 经 `@supports selector(::-webkit-scrollbar)` 实现浮现态 `6px`→滑块悬停加粗 `10px`、`always` 模式 `12px` + `scrollbar-gutter: stable`，非 WebKit 引擎经 `@supports not selector(::-webkit-scrollbar)` 回退标准 `scrollbar-width` / `scrollbar-color`；并通过离屏探针自动探测系统常显偏好 `data-scrollbar-preference="system"` → `data-scrollbar="overlay" | "always"`）。
4. 界面字号调节上下限（当前 `12–16px`）与消息字号调节上下限（当前 `15–22px`；代码字号 `10–22px` 已由附录 C `settings.md` 确认）。

---

## 3. 等待延迟与动画过渡分离实测表

严格区分**等待多久才出现/关闭（Wait Delay）**与**可见动画历时（Animation Duration）**：

| 交互行为 | 调研出处 | 等待延迟（预期 / 实测） | 动画过渡（预期 / 实测） | 减少动态效果（媒体查询 & 页面开关实测） | 结论 |
|---|---|---|---|---|---|
| 普通图标提示（首次悬停） | 规格 `#130 §7` · 附录 C | `400 ms` / `400 ms`（`data-wait-delay-ms="400"`） | `100 ms` / `100 ms`（`--koto-motion-fast`） | 等待保留 `400 ms`；过渡 `0.01 ms` | 通过 |
| 同组连续移动提示 | 规格 `#130 §7` | `0 ms` / `0 ms`（`data-wait-delay-ms="0"`） | `100 ms` / `100 ms` | 等待 `0 ms`；过渡 `0.01 ms` | 通过 |
| 信息预览卡片 | 规格 `#130 §7` · Build `popover-trigger` | `250 ms` / `250 ms`（`data-wait-delay-ms="250"`） | `100 ms` / `100 ms` | 等待保留 `250 ms`；过渡 `0.01 ms` | 通过 |
| 提示 / 预览关闭延迟 | 规格 `#130 §7` · 附录 C | `100 ms` / `100 ms`（同组与单条均记录 `onTimingEvent`） | `100 ms` / `100 ms`（`"closing"` 淡出阶段 `opacity: 1→0` 后卸载） | 等待保留 `100 ms`；过渡 `0.01 ms`（`data-fade-duration-ms="0.01"`） | 通过 |
| 悬停与按压颜色 / 微缩 | 规格 `#130 §7` · 附录 C | `0 ms` / `0 ms` | `100 ms` / `100 ms`；按压缩放 `0.98` | `0.01 ms`；按压缩放 `1` | 通过 |
| 菜单轻移 / 弹窗轻缩放 / 折叠 | 规格 `#130 §7`（Koto 确认偏离） | `0 ms` / `0 ms` | `150 ms` / `150 ms`（位移 `±2px` / 缩放 `0.98→1`） | `0.01 ms`；位移 `0px`；缩放 `1` | 通过 |
| 工作台开合 / 拖动调整 | 规格 `#130 §7` | `0 ms` / `0 ms` | `200 ms`（`--koto-motion-panel`） / `0 ms`（`--koto-motion-instant`） | `0.01 ms` / `0 ms` | 通过 |
| 复制原位对勾反馈 | 规格 `#130 §7` · 共享令牌 | `0 ms` / `0 ms` | 保持 `2000 ms` 后恢复（Playwright & Vitest 复测通过） | 保持 `2000 ms`，即时切换 | 通过 |

---

## 4. 组件 × 状态 × 尺寸实测矩阵

在 Chromium（`deviceScaleFactor: 1`, `locale: zh-CN`, `reducedMotion: no-preference`）中采集，截图证据保存在 `apps/desktop/dist/preview/evidence-131/`（构建产物目录，可通过重新运行 Playwright 验证复现）：

| 组件与状态 | 调研出处 | 主题与字号 | 窗口 / 组件实测宽度 | 预期值 | 预览实测值 | 差异原因与结论 |
|---|---|---|---|---|---|---|
| 主要文字按钮（默认） | 规格 `#131 §7` | 浅色 / 界面 `13/18px` | `1280×800` / 实测 `78×32px` | 圆角矩形 `8px`、黑白高对比、高 `32px` | `78×32px`、`r=8px`、`rgb(28,28,28)` 底 / `rgb(252,252,252)` 字 | 一致；深色自动反转为 `rgb(245,245,245)` 底 / `rgb(18,18,18)` 字 |
| 主要文字按钮（字号放大） | 规格 `#131 §1` | 深色 / 界面 `16/22px` | `1280×800` / 实测 `90×36px` | 控件高度联动，中文无裁切 | `90×36px`（高度由 `32px` 增至 `36px`），行高 `22px` 无裁切 | 一致 |
| 次要 / 危险 / 圆形发送停止按钮 | 规格 `#131 §7` | 浅深双主题 / `13/18px` | `1280×800` / 次要 `78×32px`、危险 `78×32px`、圆形 `32×32px` | 次要柔和底、危险红（`移除项目`）、发送/停止圆形 | 次要 `rgba(28,28,28,0.06)`、危险 `rgb(231,46,59)`、圆形 `32×32px (r=9999px)` | 一致；严格收敛为 4 种语义变体与 3 种形状，点击发送可切换为红色圆形停止态 |
| 输入框 / 多行输入（常规 / 错误 / 禁用 / 放大） | 规格 `#131 §7` | 浅深双主题 / `13→16px` | `1280×800` / 实测 `584×32px`（放大 `584×36px`） | 柔和底色、1px 细边、聚焦增强边界、错误就地红边与 `FieldError` | 常规 `584×32px`（放大 `584×36px`）；错误态 `aria-invalid="true"` + 危险红边/底色与就地提示 | 一致；已修复悬停覆盖聚焦/错误边框的层叠问题 |
| 搜索框 / 下拉 / 多选（含半选）/ 单选 / 开关 / 滑块 / 分段选择 | 规格 `#131 §7` · Build | 浅深双主题 / `13/18px` | `1280×800` / 搜索 `584×32px`、下拉 `129×32px`、滑块 `584×22px`、分段 `584×32px` | 全状态与错误态（含 `Select` / 可交互 `Checkbox` / `RadioGroup` 就地 `FieldError`）；分段带滑动选中指示器 | 搜索 `Esc` 清空；错误复选/单选操作后自动清除错误；父级复选 `aria-checked="mixed"`；滑块 `ArrowRight` 步进 `72→74`；分段滑块 `transform` 实测位移 | 通过；勾选框/单选/滑块几何像素标 **待校准** |
| 排版字阶与代码字号（15 / 16 / 18 / 22px；代码 10–22px） | 附录 B `markdown.md §1` & `measurements.txt` | 浅深双主题 | `1280×800` / 助理气泡 `558×36px`（上限 `560px`）、代码块 `558×58px` | 15: 助理 `15/22` 编码 `15/24` H1–H3 `22/28,19/26,17/24`；18: H1–H3 `26/34,23/31,20/29` + 联动行高；统一行高可调 `20–36px`；代码 `12/20px` 随字号联动 | 15: `15/22`, `15/24`, `22/28,19/26,17/24`；18: `18/26`, `18/29`, `26/34,23/31,20/29`；统一行高实测 `28px→32px` 双端同步；代码 `12px/20px → 16px/27px` | 完全一致（Koto 行高联动规则优先于 Build 实验样本的固定 `24px`） |
| Kubai Line 图标库 | `docs/agents/icons.md` · `icons-manifest.json` | 浅深双主题 / 6 档尺寸 | `1280×800` / 图标网格 `1214×360px` | 渲染全部清单图标、线宽 `2`、SVG `<mask>` ID 全局唯一、子菜单箭头亦使用 Kubai `chevron-right` | 实测 `132 / 132` 个图标全部渲染，所有 `<mask>` ID 零冲突，子菜单统一渲染 `<Icon name="chevron-right" size="xs" />` | 注：仓库 `icons-manifest.json` 实际清单数为 132 个（探索笔记误记为 133，已按事实源纠正） |
| 多级下拉 / 级联 / 右键子菜单 / 边缘避让 / 悬停跨菜单 | 规格 `#131 §7` · 附录 C `interaction.md` | 浅色 / `13/18px` | `1280×800` / 触发器 `122×32px`、主菜单 `176×153px` | 方向键入子菜单、两步 `Esc` 逐层回父项再回触发点、级联菜单打开时不自动展子菜单、`data-menu-open` 保留操作条、边缘菜单不出视口 | `DropdownMenu.Sub`、`ContextMenu.Sub`、`CascadeMenu` 均通过两步 `Esc` 逐层关闭与焦点归还；悬停移入菜单时操作条 `opacity === 1`；右边缘子菜单 `left >= 0 && right <= 1280` | 通过 |
| 锚定浮层 / 居中搜索 / 模态阻断 / 三层 Esc 栈 / 滚动条 | 规格 `#131 §7` · 附录 C | 浅深双主题 | `1280×800`（触发器 `124×32px`、弹窗 `431×325px`、滚动盒 `601×180px`） & `440×400` | 普通浮层外点关闭并穿透；模态阻断外点与背景点击；三层 `Esc` 逐层退出归还焦点；滚动条支持 `跟随系统 / 浮现 / 始终显示` | `Popover` 外点触发背景点击计数 `0→1`；`AlertDialog` 外点计数保持 `1`；`Dialog→Popover→Menu` 三次 `Esc` 逐层退回各自触发点；系统探测 `data-scrollbar-preference="system"` 正常解析 | 通过 |

### 六档窗口矩阵实测（浅色 × 深色 × 默认字号 `13/15` 与放大字号 `16/18`）

| 窗口尺寸 | 默认 `13/15`（浅 / 深横向溢出） | 放大 `16/18`（浅 / 深横向溢出） | 关键检查结果 |
|---|---|---|---|
| `1920×1080`（大屏留白） | `0px` / `0px` | `0px` / `0px` | 内容居中限宽 `1280px`，留白均衡 |
| `1440×900`（标准宽屏） | `0px` / `0px` | `0px` / `0px` | 顶部控制条排布紧凑，卡片双栏清晰 |
| `1280×800`（紧凑宽屏） | `0px` / `0px` | `0px` / `0px` | 全量控件与表格无挤压裁切 |
| `1024×768`（面板适配） | `0px` / `0px` | `0px` / `0px` | 网格自适应，表格内部横滚不撑破页面 |
| `800×600`（窄窗适配） | `0px` / `0px` | `0px` / `0px` | 顶部控制条自然折行，操作无遮挡 |
| `440×400`（最小边界） | `0px` / `0px` | `0px` / `0px` | 放大字号下居中搜索弹窗仍完整可见；首次 `Esc` 清空输入，二次 `Esc` 关闭弹窗并归还焦点至触发器 |

### 截图证据清单（本地构建产出）

运行验证脚本后生成的对照截图位于 `apps/desktop/dist/preview/evidence-131/`（位于 git 忽略的 `dist/` 目录，避免仓库膨胀）：

- `light-1280x800-foundations.png`：浅色 `1280×800` 顶部控制条、表面阶梯色卡与令牌映射/校准表
- `dark-1280x800-controls.png`：深色 `1280×800` 按钮、输入、错误态、半选复选框、单选、开关、滑块与分段选择器
- `light-1280x800-overlays-submenu.png`：浅色 `1280×800` 自绘下拉菜单与二级子菜单展开态
- `dark-1280x800-motion-feedback.png`：深色 `1280×800` 提示分组、持续离线横幅、浮现 vs 常显滚动条及实时自检表
- `light-440x400-minimal.png`：浅色 `440×400` 最小窗口布局与折行
- `dark-440x400-search-modal.png`：深色 `440×400` 最小窗口居中搜索模态框与焦点环

---

## 5. 明确决定的偏离单列确认

根据 `#130 §0` 要求，以下属于产品规格明确决定的偏离，不得视为缺陷：

1. **菜单过渡时长 `150ms`（Build/Bot 隔离变量样本为 `100ms`）**：依据 `#130 §7` 正文确认，Koto 菜单轻移、弹窗轻缩放与折叠统一采用 `150ms`，悬停等待延迟另计。
2. **高对比黑白主要文字按钮 + `8px` 圆角矩形（旧版 `@koto/design` 为蓝底胶囊）**：依据 `#131 §7` 正文确认，文字主按钮使用 `--koto-fill-primary` / `--koto-text-inverted` 黑白高对比与圆角矩形（`8px`），按钮变体严格保持 `primary` / `secondary` / `ghost`（`quiet`）/ `danger` 与形状 `rect` / `square` / `circle`。
3. **消息行高随字号联动 & 手动设置后双端统一（Build 隔离样本 `18px` 字号下正文仍保持 `24px` 固定行高）**：依据 `#130 §1` 正文确认，默认状态下助理（`15/22` 比例）与编码（`15/24` 比例）行高随字号联动计算，用户开启统一行高后双端一致。
4. **全局细边统一 `1px`（Bot 历史样本部分使用 `0.5px`）**：依据 `packages/design-tokens/tokens.json` 与 `docs/agents/design-system.md`，桌面端统一采用 `1px` 半透明细边（`--koto-hairline-width: 1px`）。
5. **共享令牌暗色画布/面板维持 `#121212` / `#161616`（Build `3.34.14` 样本为 `#141414` / `#191919`）**：依据 `#131`「沿用共享语义令牌并记录实测差异」，保持跨端令牌单源一致，未在阶段 1 改动 `tokens.json`。

---

## 6. 自动化与人工复核结论

- `pnpm typecheck`：通过（全仓所有包零类型错误）。
- `pnpm lint`：通过（Biome 全仓检查 **0 错误、0 警告**；零裸色字面量与生产隔离守卫单测全部通过）。
- `pnpm vitest run packages/design packages/design-tokens apps/desktop/dev apps/desktop/src/styles-and-copy.test.ts apps/desktop/src/onboarding.test.ts`：全部通过（16 个测试文件、98 项单测全绿，覆盖 `DesignProvider` 系统滚动条探测、`DropdownMenu.Sub` / `CascadeMenu` 两步 `Esc`、`HoverTip` 淡出与减少动效、`Button` 与表单控件）。
- `pnpm preview:build`：通过（离线单文件 `apps/desktop/dist/preview/koto-design-system.html` 构建成功且 `file://` Playwright 交互通过）。
- `pnpm --filter @koto/desktop test:browser` & `pnpm --filter @koto/design test:browser`：全部通过（含 `apps/desktop/browser/design-system.spec.ts` 6 项端到端验收场景、自动生成 6 张对照截图及 Storybook 既有用例零回归）。
- **人工视觉抽检**：已核查 6 张双主题及 `440×400` 最小窗口截图，确认全部控件错误态、子菜单与居中模态框均以完全不透明稳定态呈现，无残影、无横向溢出、中文无裁切。
