# 图标系统（Kubai Icons · Line）

Koto 在 Apple 原生 UI 与设计预览页中统一使用 **Kubai Icons**（`line` 风格，MIT 许可内嵌于 [LICENSE-KUBAI-ICONS.txt](../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/LICENSE-KUBAI-ICONS.txt)）。

## 事实源与同步

- **线宽与尺寸令牌**：[`packages/design-tokens/tokens.json`](../../packages/design-tokens/tokens.json)（`stroke.icon` 与 `iconSize`），经 `pnpm design-tokens:codegen` 输出至 `KotoDesignTokens.Icon` 与 `--koto-icon-stroke`。
- **图标清单与产物**：[`packages/design-tokens/icons-manifest.json`](../../packages/design-tokens/icons-manifest.json) 经 `pnpm icons:sync` 打包为 [`kubai-line.json.deflate`](../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/kubai-line.json.deflate)、强类型枚举 [`KotoIconName`](../../apple/Packages/KotoDesign/Sources/KotoDesign/Generated/KotoIconName.generated.swift) 与静态 SVG 映射 [`kubai-line-svgs.json`](../../packages/design-tokens/generated/kubai-line-svgs.json)。
- **可选图标枚举**：直接查阅 `KotoIconName.generated.swift` 或 `icons-manifest.json`。

## SwiftUI 选型与渲染纪律

- **标准视图与按钮**：使用 `KotoIcon(_:size:variant:strokeWidth:color:motion:label:)`。默认 `size` 取 `KotoDesignTokens.Icon.Size.base`（可用 `.xs`/`.sm`/`.base`/`.lg`/`.xl`/`.hero`），`color: nil` 自动继承 `.foregroundStyle(...)`。
- **强类型展示模型**：所有返回图标名的展示结构体（如 `KotoHarnessDescriptor`、`KotoSettingsTab`、`KotoIOSTab`、`KotoMindReferenceParser`）统一返回 `KotoIconName` 强类型，不用裸字符串或 SF Symbols 名。
- **系统菜单与原生控件**：SwiftUI `Menu`、`contextMenu`、iOS `swipeActions` 以及 `MenuBarExtra` 使用 `KotoIconLabel(_:icon:size:variant:)` 或 `KotoIconImage.nsImage(...)` / `.swiftUIImage(...)`（`@MainActor` 离屏栅格化并缓存为 template `Image`）。
- **全局线宽**：默认透传 `KotoDesignTokens.Icon.strokeWidth`（`2`）。小尺寸对比度通过色彩层级（`iconPrimary` / `iconSecondary` / `textTertiary`）区分，不局部加粗/减细线宽。
- **Variant 纪律**：默认 `.outline`；仅在选中/激活态切换图标，以及关键告警、在线状态、高危停止 CTA 中允许 `.fill`。
- **动效纪律**：高密度列表、侧栏行、菜单与标签栏保持 `motion: .none`；仅在主反馈（如复制完成）或状态切换主视觉中使用 `.trigger(...)` / `.controlled(...)`（自动兼容 `accessibilityReduceMotion`）。

## Demo 与 Web 预览

- 静态 HTML（如 [`docs/design/design-system-demo.html`](../design/design-system-demo.html)）复用 `kubai-line-svgs.json` 导出的 `<svg class="ic" data-koto-icon="...">` 片段，并将 CSS `svg.ic` 的 `stroke-width` 绑定为 `var(--koto-icon-stroke, 2)`。同一页面存在多个带 `<mask id="__K__-...">` 的图标时，渲染脚本需为 `__K__` 注入唯一前缀。

## 保留原生/品牌资源的边界

以下资源保持独立体系，不走 Kubai Line 映射：

- 应用图标 `AppIcon.appiconset`
- 第三方品牌位图 `harness-*`、`editor-*`（`KotoHarnessBadge` / `KotoExternalEditorIcon` 内嵌 PNG）
- `@pierre/diffs`（`packages/diff-web/`）内部源码内置图标

## 新增或替换图标流程

1. 优先从已安装的 `kubai-icons` skill 上游目录（`~/.agents/skills/kubai-icons/icons-line/`）选用语义匹配的既有图标（如 worktree 使用 `git-fork`，handoff 使用 `arrow-left-right`）。
2. 若上游缺失，激活 `kubai-icons` skill 按 `line` 风格绘制并放入 `packages/design-tokens/custom-icons/<kebab-name>.json`，运行 `check.mjs` 验证 `Findings: 无` 后再入库。
3. 将 `<kebab-name>` 加入 `packages/design-tokens/icons-manifest.json`，执行 `pnpm icons:sync` 重新生成 `.deflate`、枚举与 SVG 产物。

## 完成判据

改动图标或包含图标的新界面提交前确保通过：

1. `git grep -n "systemName\|systemImage\|systemSymbolName" -- apple/` 返回空结果。
2. `pnpm icons:sync && pnpm lint && pnpm test` 全部通过。
3. `swift test --package-path apple/Packages/KotoDesign` 通过（校验全部 `KotoIconName` 可加载且 `KotoDesignTokens.Icon.strokeWidth` 与 `tokens.json` 一致）。
