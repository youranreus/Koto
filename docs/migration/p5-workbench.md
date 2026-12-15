# #115 工作台恢复与三组对照

按 [#115](https://github.com/youranreus/Koto/issues/115)、[#97](https://github.com/youranreus/Koto/issues/97) 用户故事 1–30 和 [#89 逐项清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 验证。2026-12-16 在 macOS 27.2.1 arm64、Node 26.15.0、pnpm 12.29.0、Git 2.54.0 下独立克隆检出 `cdb75b5`。自动化证据位于本机 `~/Library/Application Support/KotoMigration/P5/20261216-cdb75b5/`，短名对应 .log。focus 为详细 Vitest 记录，shell 为桌面 Chromium 用例，dual 为普通 Electron 加载桌面构建并使用临时服务。

## 对照范围

[逐项对照表](p5-comparison.md) 保留冻结 Swift 版 `2eb57c5` 的已知观察、缺证项及各版自动化依据。核对表格共 410 个独立编号，七列完整，全部标记为待验证，见 matrix。各项仍缺同机签名版对照，本页只补充新端自动化。原先 165 项缺新端观察，其中 163 项已取得完整或部分步骤的证据。19.15 和 19.17 缺用户对首版浅、深色主题的明确确认。暂无批准的删减或例外。

| 组别 | 待验证项 | 本轮复验范围 |
| --- | ---: | --- |
| 对话与任务 | 154 | 助理与编码会话、草稿、附件、审批、交接和看板，含浏览器与临时服务 |
| ADE、Git 和终端 | 114 | 固定页签、恢复位置、版本、双工作树、双终端、差异审阅和写入边界 |
| 设置与系统集成 | 142 | 引导、服务保护、菜单、窗口和深链替身，以及滚动、缩放、焦点和浅深色截图 |

## 工作台恢复

| 样本和操作 | 新端预期与实测 | 证据 |
| --- | --- | --- |
| 在浏览器打开 a.ts、b.ts，固定、左移、收起侧栏，再临时预览 c.ts 并重载 | 重载保留 a.ts、b.ts 顺序和选中 a.ts，丢弃 c.ts，侧栏保持收起。a.ts 不能后退，b.ts 可独立后退和前进。批量关文件后保留项目页 | shell，workspace.spec.ts |
| 从搜索结果定位第 402 行，滚动源码至 4000 像素后立即重载 | 按 rev1 重读，滚动位置误差小于 25 像素。另验 64 次同路径历史后的新行定位和拒绝外部打开 | shell |
| 文件树与变更树各有 4096 条目录记录时，展开 src/new 并折叠 changes | 文件树保留 src 与子目录，变更树淘汰最旧记录。重新打开存储后第 428 行、页签和两个面板完整。直接提交 4097 项被拒绝 | focus，layout.test.ts |
| 同一窗口、设备和渲染进程中来回切换两个会话，分别固定 src/a.ts、src/b.ts，推迟第二会话目录响应和变更摘要 | 第一会话文件树、变更树宽度分别为 170、150，第二会话为 150、170。迟到目录不混入 a.ts，迟到审阅按第二会话关闭。最后另做页面重载，第一会话的宽度、展开与折叠状态恢复 | shell，workspace.spec.ts |
| 临时 Hub 和 Machine，同一仓库 left、right 各有 notes.md，内容为分支名加 926 个换行。重建 DesktopWorkspace | left 恢复文件、差异、项目的固定顺序和选中文件，文件第 402 行、双栏审阅位置 42、版本标记、收起的侧栏和 580 宽右栏一致。验证的是桌面工作台对象重建，未重启签名应用 | focus，tests/client-hub.integration.test.ts |
| 离线、换目标、改版、删除后再取原文件，切向 right 再提交旧布局 | 离线禁用目录与搜索，过期目标、旧版本、缺失文件和旧布局均被拒绝。right 无 left 的固定项，读取同名文件得到 right | focus，同上 |
| 在 left 读取 3 MiB 大文件，累计超过 2 MiB 后注入预览写入失败 | 提示无法预览，不回退到 right 的同名小文件。恢复写入后重试读到完整 3 MiB，原 notes.md 也可读 | focus，同上 |
| 在 left 开两个真实 PTY，重建工作台后移到底部与右侧，批量关文件再输入 | 实例和 shell PID 保持，授权配置不变。关文件保留差异与项目页，两路均输出原 shell PID 和 left 目录，最后显式关闭 | focus，同上 |

## 差异审阅

下列 13 项依次对应 `apps/desktop/browser/diff-review.spec.ts`，用受控文件和传输响应检验生产组件，日志见 shell。早期布局单跑记录见 previous-layout，终验另在新副本跑两轮。

| 序号 | 操作 | 新端预期与实测 |
| ---: | --- | --- |
| 1 | 查看折叠补丁再展开 | 折叠时显示 +2，不挂载正文，展开后显示 after |
| 2 | 标记、重开、切换已暂存与全部，再更新文件 | 依次为 1/2、1/2、0/1、1/2，改版后回到 0/2 |
| 3 | 展开上下文、切双栏、引用新增第 3 行再改版 | 快照仍为 src/a.txt 第 3 行的 next |
| 4 | 查找 024000，跳至第 14500 行后重开 | 末行可见，挂载行少于 300，重开仍定位第 14500 行 |
| 5 | 切换目录折叠、下一未审阅、过滤已审阅项 | 成功项可隐藏，失败文件 bad 仍显示错误 |
| 6 | 在重命名前后引用删除行 | 对话内保留 src/old.txt，未暂存视图使用索引路径 src/a.txt |
| 7 | 搜索 b-only 越过失败传输 | 依次引用 src/b.txt 的第 1、2 行 |
| 8 | 同版本反复展开上下文再换版 | 同版取一次，换版后重新取 |
| 9 | 缓存后撤权，分别重开上下文和折叠补丁 | 拒绝时隐藏旧内容，重新授权并重试后才显示 |
| 10 | 返回截断补丁，正常文件切双栏再切单栏 | 截断项显示错误且不挂载正文，正常文件仍显示 after 和行号 |
| 11 | 在同一滚动区从首文件滚至尾文件 | 首标题吸顶，滚至下一文件后两个标题不重叠 |
| 12 | 阻止 scrollend，滚动 2400 像素时重载 | 重载后文件顶部坐标与重载前一致，按整像素精度比较 |
| 13 | 预置 unavailable 版本及位置 2400，重载、点击目录、滚动再重载 | 首行保持可定位，审阅按钮禁用。两次重载均从首行显示，不保存不可核验的版本 |

## 交互和视觉复验

| 样本和操作 | 新端预期与实测 | 证据 |
| --- | --- | --- |
| [#113](p5-terminal.md) 退场浮层曾挡住“重新启动”。保留正常动效，暂停浮层退场并点击按钮中心 | 第一次点击只发出针对已退出实例的重启请求，按钮保持焦点。另复跑原始 hit.sh，普通 Electron 中按下、松开、点击均命中按钮，未重试。新终端 PID 改变，运行操作写入的标记未被覆盖 | shell、hit，workspace.spec.ts、hit113.cjs |
| [#114](p5-settings.md) 的保存栏下方曾露出文字。滚动助理设置 48 像素，比较从保存按钮顶部至面板底部的截图 | 保存按钮完整可见，滚动前后截取区域逐字节一致 | shell、visual，visual.spec.ts |
| 浅深色窗口分别打开设置，启用减少动态效果，按 Esc，再切换工作台 | 对话框动画关闭，按钮过渡时间归零，焦点回到设置按钮。顶栏、侧栏、编辑区、页签不重叠 | shell、visual |
| 模拟 1280×800 显示器的 125% 与 100% 缩放，分别最大化和还原 | 编辑区保留草稿和焦点，输入与发送按钮仍在视口内。此项用浏览器设备参数模拟 | shell、visual |
| 分别在冷启动和窗口已打开时注入配对、看板和设备深链，模拟系统菜单、组词、关窗和确认退出 | 就绪后各路由只分派一次，配对需确认，失效目标不能改变已保存选择。组词优先，取消退出和确认退出均覆盖 | focus，system-routing.test.ts、system-main.test.ts、workspace.test.ts |

21 步回归后单独执行 `pnpm --filter @koto/desktop visual "$HOME/Library/Application Support/KotoMigration/P5/visual-115"`，4 项通过。打开本机 `~/Library/Application Support/KotoMigration/P5/visual-115/cdb75b527e-4MNgs4/index.html` 可左右对照助理会话、编码会话、工作台、设置。核对版本和 checks.txt 链接，用 Chromium 解码全部 8 张 1280×800 图片，确认每张均链接到对应原图。七张与桌面两轮结果逐字节一致。编码会话深色图与第二轮完全相同，与第一轮只在顶栏 (1090, 27)、(1092, 27) 两个像素有差异，原因未确定。原始结果均保留，见 desktop-results/、visual-sha256、index-check、read-index、index-preview.png 和 diff。

## 回归与待验

| 范围 | 实测 | 日志 |
| --- | --- | --- |
| 锁定安装、类型检查、lint、Vitest 两个 worker | 聚焦 127 项通过，全仓 968 项通过、1 项真实 agy 用例跳过。jsdom 提示缺少画布实现，终端另有浏览器覆盖 | install、setup、focus、typecheck、lint、test |
| 协议、令牌、离线差异页面 | 生成或重建后无跟踪改动 | protocol、tokens、diff-web、drift |
| Storybook 和两个包的 Playwright | 构建通过，桌面两轮共 138 项通过，设计包两轮共 42 项通过 | storybook、shell、design |
| macOS arm64 打包和冒烟 | 普通 Electron 45.7.0 加载打包内容，沙箱、凭据隔离、IPC、文件、网络及附件手势通过 | package、smoke、gestures |
| 临时双路、常规本机、崩溃恢复和多问题 | 双路收发各 2 和 3 条，双终端移动、切设备、重启后保留 PID 并关闭。三种本机启动路径各创建一次会话，无重复追加 | dual、local、crash、multi |

21 步均退出 0，独立截图结束后副本工作树仍干净。执行脚本及校验见 start.sh、verify.sh、status、tracked、worktree 和 SHA256SUMS。Apple 复用 [#114](p5-settings.md) 的 `87d3685` 结果，四包 344 项、通用模拟器构建与 TestFlight 演练通过。本轮核对 apple、packages/protocol、packages/design-tokens 和 packages/diff-web 的 Git 树均相同，并验证 29 份既有证据和当前副本的 Swift 生成文件、schema、黄金向量及五件离线资源，见 apple-trees、apple-verify、apple-resources。

全程使用隔离样本，未操作用户服务、数据、密钥或系统剪贴板，未安装同身份应用。仍需同机签名包对照，实测重启恢复、配对与看板和设备深链、搜索与工作台快捷键、外部打开文件和终端、中文输入法组词、系统面板焦点、连续选择及实际显示器布局。浅深色基线需用户逐项确认，删减或差异须单独处理并复验高风险修复。#115 和 P5 仍待验收。
