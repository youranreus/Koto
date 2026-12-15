# #114 引导、设置、项目授权与安全停服

依据 [#114](https://github.com/youranreus/Koto/issues/114)、[#97](https://github.com/youranreus/Koto/issues/97) 故事 1、4–6、29、[#89 逐项清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 和 [#95 托管决议](https://github.com/youranreus/Koto/issues/95#issuecomment-7729173736)。[冻结旧端](p0-build.md) 为 `2eb57c5`。KotoSettingsModalView.swift 记录五页设置及 CLI、项目和密钥编辑状态，见 old-source。#89 指出同名普通文件误删和超时重置风险，#95 指出旧 machine.shutdown 返回活跃任务时已安排停机。以上为历史记录，表中各样本的旧端同机实测均待隔离环境。

2026-12-16 在 macOS 27.2.1 arm64、Node 26.15.0、pnpm 12.29.0、Git 2.54.0 下独立克隆检出 `c3f00df`。新端以下自动化通过项的证据位于本机 `~/Library/Application Support/KotoMigration/P5/20261216-c3f00df/`，日志名省略 .log。focus 为 Vitest 详细记录，shell 为 Chromium 交互，local、dual 等以普通 Electron 和临时配置运行，使用钥匙串与剪贴板替身。涉及登录项、命令链接、停服和重置的系统操作仅用隔离目录和替身。额外脚本 timer.mjs 和 reopen.mjs 使用临时 HOME、随机回环端口、独立 Machine 和模拟工具环境，不自动连接 Hub。

## 引导和五页设置

| 入口、样本和操作 | 预期与实测 | 证据 |
| --- | --- | --- |
| 空配置首启，下一步、上一步、跳过，重新启动 | 能进入工作区，不因跳过而注册或配对。Electron 首次点击可见按钮后关闭引导，再开不重复弹出 | shell、local、dual、focus，setup-ui.cjs、workspace.test.ts |
| 从菜单事件调出设置，检查五页，再从通用重开引导 | 依次显示通用、小助、智能体、项目、Hub 与多机。重新探测后完全磁盘访问从拒绝变为允许。切到仅远程后可还原，发起关闭服务后可取消等待 | shell，workspace.spec.ts |
| 在小助页临时改名，模拟组词和系统面板期间按 Esc，最后取消 | 两次 Esc 均未关闭上层，取消重开仍为小助。浅深色下保存按钮在视口内 | shell，images/settings-light.png、images/settings-dark.png |
| 输入测试密钥，更换为无效服务，再指定 anthropic，清除密钥时模拟首次失败，重试后再保存新值 | 切换服务清空输入，目标无效时禁填。失败显示未保存并保留新名字。重试显示未配置，保存新值显示已配置且输入清空。无可信点击、未知字段和冲突服务均被拒绝 | shell、focus，settings.test.ts、preload.test.ts |
| 临时 Hub 配置首次初始化、换服务、显式清除再重开，另测缺服务与专用密钥 | 通用环境密钥只属于初始明确服务，专用值优先。清除和换服务不会把旧值分配给新服务。重启保留已保存的模型、服务和显示名，读取不回传原密钥 | focus，config-store.test.ts |
| 智能体页选择模型一、高，输入 CLI 路径和两行参数，保存后模拟目录刷新失败 | 参数保留为独立的 --flag 和含空格的 a b，明确区分保存成功和刷新失败。另用停用的测试工具写入临时 Machine，重启后逐字段核对路径、两项参数、模型和思考强度 | shell、focus、reopen |

## 项目和设备

| 入口、样本和操作 | 预期与实测 | 证据 |
| --- | --- | --- |
| 在临时项目登记 Example，保存 echo demo 和主目录开关，重启 Machine，先用错误目录再用原目录移除 | 重启后设备和项目标识不变，脚本与主目录策略可回读。错目录被拒绝，正确移除后清单为空，源文件 note.txt 内容未变 | reopen |
| 编辑 pnpm install，取消、重填、首次保存失败再重试，取消移除后再确认 | 取消恢复旧值，失败保留编辑，重试成功。移除须再次确认。另模拟返回成功但未实际更新的服务，回读不符即判失败 | shell、focus，project-settings.spec.ts、workspace.test.ts |
| 从本机切到另一台设备，尝试超限授权、过期目标和篡改字段 | 远端隐藏本机安全上限。项目按生效权限禁用越界选项。主进程拒绝修改本机上限和过期请求，拒绝时无写入，移除回执为假时不显示成功。真实只读上限拒绝自动派发并在重启后保留 | shell、focus、reopen |
| 申请 600 秒配对链接，先返回异源链接，再返回正确链接。取消解绑、确认解绑并重开配置 | 异源未复制，正确链接仅交主进程的复制替身。取消时仍连接，确认后显示配对入口，重读凭据为空、设备列表清空，旧目标不可再用 | shell、focus，project-settings.spec.ts、workspace.test.ts |

## 服务归属、排空和数据保护

| 入口、样本和操作 | 预期与实测 | 证据 |
| --- | --- | --- |
| 模拟安装位置错误、载荷缺失或重定向、待批准、已注册和未知归属 | 检查不会启动服务，已有或待批准注册不会重复创建。仅标签相同不能证明归属。外部登录项、持有的数据库锁或失效身份阻止替换 | focus，managed.test.ts、service-settings.test.ts |
| 用应用托管和 CLI 模式连接同一健康临时 CLI，再确认接管，保留原宿主进程 | 普通连接不弹接管确认。明确确认后走 local_drain，后台停止，测试宿主仍活着，等待约 10 秒仍未注册替代实例。旧 PID 在停服提交前持久化，原进程未退出时再次启用也会拒绝 | focus，managed-service.integration.test.ts |
| 手动停止临时 CLI，尝试接管、显式启用并模拟注册失败，重试 | 无存活目标时接管被拒绝。启用失败提示按原方式恢复，显式重试仅注册一次，保留设备标识并改变实例归属。另验确认时有新任务或提交前换归属会中止 | focus，managed-service.integration.test.ts、managed.test.ts |
| 分别制造执行中任务、待审批、活跃终端、在途请求和不支持排空的旧服务 | 预检不安排停机。工作未完成时默认推迟，旧版不退回 machine.shutdown，远端不能发起本机排空 | focus，app-managed、session-lifecycle、pty 集成测试及 managed.test.ts |
| 显式等待排空，由另一连接尝试取消或发起新工作，再由原连接取消 | 非持有者无法取消，创建、追加、开终端、运行脚本及旧停机请求均冲突。取消或持有者断开释放限制，其他连接断开不释放 | focus，app-managed.integration.test.ts、client-loopback.integration.test.ts |
| 一个未结束任务持续等待 60 秒，超时后在同一连接注册项目 | 实际经过 60,002 ms 返回 timeout。任务数仍为 1，排空标志为假，项目 admission 注册成功 | real-time，timer.mjs |
| 活跃时直接提交，传字符串确认，再单独明确确认中断 | 前两次分别为忙碌和参数错误。布尔确认后接受并断开连接。设置层取消强制操作不会提交 | focus，app-managed.integration.test.ts、service-settings.test.ts |
| 在临时 .local/bin 安装、移除链接，再放置同名普通文件、目录、其他链接，或确认时换入文件 | 只操作直指测试载荷的链接。冲突目标 inode 不变，不跟随重定向的父目录，不覆盖确认期间新建的文件 | focus，service-settings.test.ts |
| 关闭登录启动，另测取消启用或已配对后重启 | 确认退出后才注销，数据库内容不变。取消启用后不自动重试，关闭服务后重启仅重连已配对 Hub | focus，service-settings.test.ts、workspace.test.ts |
| 重置时取消、等待超时、进程未退出、锁被持有、注销失败、再次注册、数据不安全或身份保存失败 | 各项均不清理原数据。取消及超时释放排空，停服受理不能单独触发重置 | focus，service-settings.test.ts |
| 单独确认重置且停服、注销成功，检查回收目录和锁 | 服务数据库移至限本人访问的恢复目录。个人文件未变，锁 inode 保持。桌面仅解除旧本机缓存关联，允许新设备身份 | focus，service-settings.test.ts、workspace.test.ts |

## 失败与复验

- `5249b04` 的根类型检查和两项托管集成测试失败。旧替身缺少登录域检查，且仍假定已退出的 CLI 可以接管。更新为确认停服后核对 PID、手动退出后显式启用，再覆盖重新启动客户端后的重试保护。见同级 `20261216-5249b04/` 的 typecheck、test、root-managed-after 和终验 focus。
- `20a194a` 打包后沙箱检查连续失败。引导弹窗的滚动锁样式被拒绝，测试误把较早的样式违规事件当成文件请求的结果。浏览器还检测到 Zod 动态编译探测。渲染器现为滚动锁传入当前页面的 nonce，在加载协议前禁用动态编译。CSP 不变。探测只接受浏览器产生、确实执行且匹配目标的 connect-src 事件。见同级 `20261216-20a194a/` 的 smoke、smoke-repeat、diagnose-detail、csp-red-detail、csp-green、csp-smoke。终验另检查初始设置和小助页无策略违规，打开弹窗后页面滚动锁生效。
- **原版视觉问题**。1280×800 的小助页，固定操作栏底部为 709，内容区底部为 715，露出下一段文字边缘。滚动后“人格与长期原则”输入区位于 461–619，点击编辑、还原和保持保存按钮完整可见的检查通过。见 scroll、images/scroll114.png。#115 在 `d21848f` 重验滚动前后保存栏区域像素一致，见[对照表](p5-comparison.md) N1。候选截图仍需用户确认。

## 回归与范围

Apple 采用 `20261216-87d3685-apple/` 的十步验证。与终验提交相比，apple、packages/protocol、packages/design-tokens、packages/diff-web 四个目录的 Git 树哈希一致。重新核对 Apple 证据 29 份、Swift 生成文件、schema、黄金向量及五份离线资源，见 apple-trees、changes-after-apple、apple-verify、apple-resources。

无 Node 环境下 KotoProtocol、KotoCore、KotoDesign、KotoDiffWeb 各通过 24、182、131、7 项，共 344 项。六种排空操作和六种回复在 TS、Swift 间往返字段一致。Xcode 27.3 通用模拟器构建覆盖 arm64 与 x86_64，TestFlight 归档演练和离线资源核对通过，见 Apple 目录的 check-drain、simulator-arch、ios、offline-resources。保留 CoreSimulator 版本警告，未启动模拟器，未上传。

| 桌面和共享回归 | 实测 | 日志 |
| --- | --- | --- |
| 锁定安装、类型检查、lint、Vitest 两个 worker | 聚焦 210 项，全仓 958 项通过，跳过一项需要真实 agy 的用例。jsdom 提示缺少画布实现，另有 Chromium 测试覆盖终端 | install、setup、typecheck、lint、focus、test |
| 协议、设计令牌、离线 Diff | 生成与重建后无跟踪差异 | protocol、tokens、diff-web、drift |
| Electron 45.7.0 arm64 打包和独立冒烟 | 以普通 Electron 加载打包内容，菜单、取消退出、重开、IPC、凭据隔离、Node、文件、网络和附件手势检查通过 | package、smoke、gestures |
| 临时双路与本机常规、崩溃、多问题恢复 | 双路直连收发各 2 条，另一端各 3 条，两个终端保留原 PID 后关闭。本机三种模式均只创建一次会话，零次追加 | dual、local、crash、multi |
| Storybook、两包 Playwright 各两轮 | 构建通过，桌面 112 项、设计包 42 项通过，12 张候选截图两轮逐张哈希一致 | storybook、shell、design、screenshots、images/ |

终验 21 步退出码均为零，工作树为空，62 份本地证据校验通过，见 status、tracked、worktree、SHA256SUMS。未操作真实用户服务、剪贴板、密钥或数据，未安装同身份应用。原生输入法和系统面板、物理 ⌘,、真实授权和登录项注册、签名包接管与退出常驻、旧端同机对照仍待隔离环境实测。故事 29 本次仅验停服保护，未演练正式更新、验签、安装及失败恢复。本记录不构成 P5 放行。
