# Electron M0 测试基线

2026-12-16 在 macOS arm64、Node 26.15.0、pnpm 12.29.0 下，从 `6068257` 开始处理 [#126](https://github.com/youranreus/Koto/issues/126)。复现环境与根命令见 [README](../../README.md#本地验证)。两轮均使用本地构建、测试数据和 Chromium，未启用截图比对或真实模型。

## 同口径验证

| 调整前可运行的命令 | 调整前 | M0 |
| --- | --- | --- |
| `pnpm typecheck`、`pnpm lint` | 均通过 | 均通过 |
| `pnpm test` | 1054 通过，1 跳过 | 1054 通过，1 跳过 |
| `pnpm exec vitest run apps/desktop/src` | 317 通过 | 317 通过 |
| `pnpm --filter @koto/desktop test:browser` | 88 通过，1 失败 | 83 通过 |
| `pnpm --filter @koto/design test:browser` | 21 通过 | 19 通过 |
| `pnpm --filter @koto/desktop smoke` | 通过 | 通过 |

根目录 `pnpm test:all` 退出码为 0。唯一的基线失败在 `terminal-dock.spec.ts`。三击选中输出并请求修复后，5 秒内未观察到包含「已有草稿内容」的更新。原样单跑通过，重复测试可复现间歇失败。拆开空选区提示和已有选区的操作，等待终端可见再注入输出，使用定位器三击，额外核对编辑器从最大化工作台恢复可见。保留草稿、修复提示、错误原文三项断言。选中输出用例连续通过 12 次。复现命令为 `pnpm --filter @koto/desktop exec playwright test terminal-dock -g 'fix selected' --repeat-each=12`，需先构建 Desktop。

## 浏览器用例去向

文件名相对于各包的 `browser/`，数字为 Playwright 用例数。分隔条使用无障碍值验证用户调整的结果。鼠标拖动、选区和滚动锚点仍需读取位置。

| 文件 | 前 → 后 | 删并原因和保留位置 |
| --- | --- | --- |
| Desktop `visual.spec.ts` | 5 → 0 | 删除设置字体、阴影与保存栏像素比较。设置下拉框、Esc 焦点恢复、滚动后保存按钮完整可见、缩放时焦点与草稿转入 `workspace.spec.ts`。浅深两套整窗截图重复了下列引导、会话、文件、变更、终端和助理路径，删除截图脚本与 visual 命令。 |
| `workspace.spec.ts` | 21 → 21 | 合并两套主题下的壳层操作，单列助理设置的滚动和焦点测试，移除坐标、边框和焦点环断言。只切换一次深浅外观验证实时响应。保留拖动、折叠、页签、助理切换、引导、组词、权限和凭证重试。 |
| `welcome-composer.spec.ts` | 4 → 2 | 去掉主题重复与居中、圆角、间距检查。保留时间提示的悬停显示、稍后设置、继续连接、附件、级联选择、文件及技能补全。 |
| `workbench-tabs-files.spec.ts` | 4 → 4 | 去掉行高、字形和浮层宽度。保留临时页签固定、批量关闭、目录浮层、读取和查找。 |
| `diff-review.spec.ts` | 18 → 18 | 去掉工具栏和行高测量，按控件组合选取宽度。保留窄屏导航、分栏切换和只读比较中提交、暂存、取消暂存、丢弃入口均消失。写入授权另由 `src/diff-access.test.ts` 验证。 |
| `terminal-dock.spec.ts` | 5 → 6 | 去掉控件尺寸及字重，分开两种选区。保留键盘调节、停靠往返、原实例、输出缓冲和无新建进程请求。 |
| Desktop 其他 | 32 → 32 | 派发 8、文件阅读 13、项目设置 3、会话选择 5、任务板 2、终端输入 1，原样保留。 |
| Design `design.spec.ts` | 8 → 6 | 删除两套 Storybook 截图、动画样式和基线开关。分栏改查操作状态及恢复值，保留菜单、焦点和模态交互。 |
| Design `reader.spec.ts`、`composer.spec.ts` | 10 + 3 → 10 + 3 | 阅读器取消主题重复与截图，保留两种排版的空格、复制和安全链接。中文组词、撤销和原子节点原样保留。 |

两包仅在失败时截图。工作流和脚本中已无旧截图入口。TS & Codegen 继续执行全仓 Vitest，覆盖协议、去重、隔离和恢复。Desktop CI 的 IPC 与游标检查、打包冒烟仍独立运行。根级完整验证通过全仓 Vitest 覆盖桌面子集一次，默认跳过需要显式开启的真实 agy 端到端测试。视觉验收和真实系统输入法仍需人工体验。

## 额外观察

迁移设置下拉框操作时，在远程模式的初始设置用例中插入打开「思考深度」并按 Esc 的步骤，曾观察到一次 `style-src-elem` CSP 违规。原有的零违规断言保持不变，设置下拉框和焦点恢复仍按原截图用例使用内嵌模式验证。M0 未修改产品或放宽策略，远程模式下该操作的影响尚未确认。
