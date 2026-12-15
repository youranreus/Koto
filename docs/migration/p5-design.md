# #107 桌面布局与浮层控件

[桌面布局、窗口、菜单与系统入口](https://github.com/youranreus/Koto/issues/107) 的控件子集以 [#92](https://github.com/youranreus/Koto/issues/92#issuecomment-7727825347) 和 [#89](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 为依据。在 macOS 27.2.1 arm64、Node 26.15.0、pnpm 12.29.0、Storybook 11.0.5、Playwright 1.66.0 + Chromium Headless Shell 160.0.8195.19 验证。开发副本基于 f184f31。样本使用生产控件和模拟内容，未读取本机会话。

## 接入

在窗口根挂载一个 `DesignProvider`，用 `systemPanelOpen` 告知系统面板是否打开。组件跟随系统外观和减少动态效果。所有控件通过 `@koto/design` 引入，消费生成的令牌与 Kubai Line 映射。保持层级和工具栏位置的责任在 Desktop。

```tsx
const [pane, setPane] = useState<PaneState>({ size: 420, mode: "split" });
return (
  <DesignProvider systemPanelOpen={choosingFile}>
    <SplitPane label="工作台" side="right" value={pane} onChange={setPane} panel={workbench}>
      {conversation}
    </SplitPane>
  </DesignProvider>
);
```

- `SplitPane` 占满父容器，父级须有可用高度。可嵌套，`side` 支持 left、right、top、bottom。切换 `mode` 为 collapsed、maximized 或 split，保留 `size` 和两侧组件状态。尺寸单位为像素。可选 `minSize`、`maxSize`、`minMain` 约束面板和主区域。窄窗口临时缩小显示值。会话切换和持久化由调用方处理，拖动时同步更新视图，避免每个事件都写盘。
- `Button`、`Input`、`TextArea`、`Keycap` 使用原生元素。图标通过 `<Icon name="panel-right" size="sm" />` 引入，图标按钮由按钮提供中文名称。控件和状态示例见 `packages/design/stories/design.stories.tsx`。
- `Dialog`、`AlertDialog`、`Popover`、`Tooltip`、`DropdownMenu`、`ContextMenu` 和 `Select` 使用 Root、Trigger 和 Content，内部挂载窗口级 Portal。Trigger 可用 asChild 复用 Button。对话框提供 Title 和 Description。普通弹窗可设置 `dismissOnOutside={false}`，警示弹窗外点不可关闭。工具栏、页签和单选组分别组合 `Toolbar.Root`、`Tabs.Root`、`ChoiceGroup.Root`。开关使用 `Switch`。

## 本地复测

```sh
pnpm install --frozen-lockfile
pnpm --filter @koto/design exec playwright install chromium --only-shell
pnpm --filter @koto/design build:stories
pnpm --filter @koto/design test:browser --repeat-each=3
```

测试仅在本机 127.0.0.1 的 6107 端口运行 Storybook。可另行使用 `pnpm --filter @koto/design storybook` 浏览样本。2026-12-15 的 `packages/design/browser/design.spec.ts` 共 8 组，重复 3 轮，24 项通过。下表记录新端结果。冻结版 2eb57c5 同尺寸同机操作与新端签名程序的逐项对照仍待隔离桌面。

| 样本与操作 | 预期与本次实测 |
| --- | --- |
| Layout 拖动右侧分栏，松开前读取宽度，收起、展开、最大化、还原 | 320 → 400 px 即时生效，最大化 1024 px，还原 400 px |
| 查找框输入 index.ts，窗口缩至 380 px 再恢复，收起、展开面板 | 临时宽 220 px，焦点不丢，恢复 320 px，输入保留 |
| 选中下方终端分隔线并按上箭头 | 面板从 200 增到 210 px |
| Layers 打开菜单或信息浮层，单击下层搜索框 | 一次点击同时关闭并聚焦搜索框 |
| 方向键后立即回车，再在新选项聚焦后回车 | 修复焦点切换前误触上一项，只有目标项生效 |
| 设置内 Tab 和反向 Tab，打开项目浮层再按 Esc | 焦点在弹窗内循环，先关内层并恢复到选择按钮 |
| 模拟组词、系统面板期间按 Esc，外点，再正常按 Esc | 弹窗只在最后一步关闭，焦点恢复至设置按钮 |
| 移除项目警示弹窗外点与取消 | 外点保持取消按钮焦点，取消后回到原触发器 |
| Controls 聚焦复制按钮、切换开关、选择、切换页签、右键菜单 | 提示不抢焦点，控件状态更新，菜单可见，同图标遮罩 ID 不重复 |
| 系统浅深色及减少动态效果，截图 Layout、Controls、Layers | 主题跟随、无浮层动画与按钮过渡，每种截图三轮 SHA-256 一致 |

截图固定 1024 × 768、1 倍、zh-CN，生成于 `packages/design/test-results`。首版仅为候选图。用户确认后才能将对应图存为 Playwright 参考图。设置 `KOTO_COMPARE_VISUAL=1` 可开启比对，缺图或差异均报错，默认不自动更新参考图。真实中文输入法、系统文件面板、触控板操作和四个完整业务场景需另验。

重建令牌和离线 Diff 后检查 Apple 产物无差异，KotoDesign 的 131 项 Swift 测试通过。单独在副本运行 `pnpm icons:sync` 发现本机外部 Kubai 数据中 lock、shield-lock、two-factor 的动画字段与冻结资源不同。静态 SVG 和 Swift 枚举一致，已保留 Git 中原始压缩资源，本次无 iOS 变更。
