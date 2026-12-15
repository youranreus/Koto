# P6 手动更新与既有路径回归

2026-12-16 对 [#116](https://github.com/youranreus/Koto/issues/116) 和 [#97](https://github.com/youranreus/Koto/issues/97) 故事 2、28、29 做隔离回归。使用 `git clone --no-hardlinks` 新副本，检出 [3b6be1f](https://github.com/youranreus/Koto/tree/3b6be1fc74f8cad3c5267a3c1129e48a7efcce07)。环境为 macOS 27.2.1 (26B131) arm64、Node 26.15.0、pnpm 12.29.0、Git 2.54.0、Electron 45.7.0。

**本记录不构成发布许可。** 实际签名包、公证与安装限制见[双版本演练](p6-update-signed.md)。本轮未连接更新源、触发远端 CI、上传或发布，未安装或启动同身份应用。只使用临时服务和数据目录，附件使用内存 IPC 和剪贴板替身。

## 更新与恢复

本机证据位于 `~/Library/Application Support/KotoMigration/P6/20261216-3b6be1f-regression/`。下表对应 focus.log 中的测试文件，均在 apps/desktop/src/ 下，另注明路径者除外。37 项更新测试和 1 项数据恢复测试已计入聚焦及全仓结果。

| 操作与样本 | 预期与实测 | 测试文件 |
| --- | --- | --- |
| 从设置请求检查更新，替身返回 v1.10.0，当前为 1.9.0 | 设置拒绝传入地址或路径。拒绝下载只取一次元数据，确认后按架构下载。四种不可信跳转全部拒绝，内容不足声明长度时不留可用镜像 | settings、update-source |
| 在临时目录模拟签名工具与公证结果，放入无执行位的 Mach-O、框架工具、动态库和两处同名 Claude | 初验及复验拒绝错误签名或缺失运行时保护。离线回退复核本地签名，拒绝变化的签名摘要 | update-verification |
| 模拟一条活跃终端和服务更新，推进虚拟时钟 60 秒 | 载荷相同时不连接停服。变化时等待超时解除排空，保留注册，另行确认强制中断后才提交。旧服务缺排空能力时拒绝 | service-settings |
| 删除发现记录，模拟旧 PID 420 尚未退出，虚拟时钟推进 12 秒后重试 | 首次及重试均受阻，确认原进程退出后才通过。停服提交或解除注册后取消会保留对应进度，提示重新启用，临时数据库原值不变 | service-settings |
| 用替身从 Electron 1.0.0 更新到 1.0.1，模拟拒绝、降级、改包、启动探测失败和丢失备份 | 拒绝时不交换。版本或签名异常时停止。探测失败可换回旧版，交换不明或备份消失时不擅自恢复服务或安排重启 | update |
| 在 macOS 上两次交换临时目录，再读取不同中断记录 | 目录内容互换后可换回。拒绝符号链接与越界备份名。版本号相符仍需确认，交换或回退中断提示结果不明 | update-macos、update-main |
| 独立调用恢复逻辑，分别模拟确认、取消、服务运行、Swift 或未签名、备份替换、版本颠倒、交换后损坏 | 仅确认且复验完整时成功。交换后损坏报告失败，其他拒绝分支未交换。七种情况均未启动应用或恢复服务。未执行指向真实安装位置的[恢复命令](../release/desktop-update-recovery.md) | update |
| 关闭再打开临时 Machine 和桌面存储，分别删库、清空桌面记录 | 代次、序号、项目、会话、排队任务、草稿和未确认发送记录均匹配。两种破坏均被检出 | tests/desktop-update-data.test.ts |

随后 `30c137d` 调整了恢复提示，仅在确认保留或换回的应用后才建议重新启用服务。本页结果限定于 `3b6be1f`，后续提交的整体验证由 #117 集成回归另记。

## 既有路径与 Apple 对照

| 范围 | 实测 | 日志 |
| --- | --- | --- |
| 锁定安装、类型检查、lint、Vitest 两个 worker | 聚焦 17 文件 174 项，全仓 154 文件 1012 项通过。跳过 1 项须真实 agy 登录的用例。jsdom 提示缺少画布实现，另有浏览器覆盖 | install、setup、typecheck、lint、focus、test |
| 协议与令牌生成、离线差异页面重建 | 跟踪文件无变化 | protocol、tokens、diff-web、drift |
| macOS arm64 打包与冒烟 | 普通 Electron 加载打包内容。沙箱、IPC、凭据隔离、Node、文件、网络和附件手势通过 | package、smoke、gestures |
| 临时双路与本机启动 | 双路分别收发 2 条和 3 条，两个终端保留原 PID 后关闭。本机常规、崩溃恢复和多问题三种模式都只创建一次会话，没有重复追加 | dual、local、crash、multi |
| Storybook 和两包 Playwright | 构建成功。各跑两轮，桌面 138 项和设计包 42 项通过。[#115](p5-workbench.md) 索引中的八张浅深色原图与本次两轮对应截图哈希均相同，仍待用户确认 | storybook、shell、design、screenshots、visual-compare |

Apple 对照沿用 [#114](p5-settings.md) 的 `87d3685`。原始记录中 Swift 四包共 344 项通过，模拟器通用构建包含 x86_64 与 arm64，TestFlight 归档演练通过。本轮比对 apple、packages/protocol、packages/design-tokens、packages/diff-web 四棵 Git 树均一致。重新校验 29 份记录、Swift 生成代码、schema、黄金向量和五件离线资源，见 apple-trees、apple-verify 和 apple-resources。本轮没有重新运行 Swift 测试或归档。

21 步退出码均为零，副本工作树干净，53 份本机证据校验通过。执行脚本和记录见 start.sh、verify.sh、status、tracked.log、worktree.log 和 SHA256SUMS。临时副本已清理。

## #117 集成回归

2026-12-16 在同一台 Mac 的独立干净副本检出 [6d180d0](https://github.com/youranreus/Koto/tree/6d180d01dcfbb15d6f75f9384d8c4ea9a04821da)。该提交包含 `30c137d`，两者 apps/desktop/src/ 无差异。证据目录为 `~/Library/Application Support/KotoMigration/P6/20261216-6d180d0-regression/`。环境、检出及步骤见 env.log、head、revision.log、start.sh 和 verify.sh。沿用上节隔离方式，未触发网络更新或发布。

恢复提示在本轮聚焦测试 17 个文件、182 项中复验。用 Electron 对话框、应用路径和签名检查替身模拟 1.0.1 到 1.0.2 失败。在回退抛错、备份丢失、交换前原应用丢失、停服取消后找不到原应用四种情况下，当场提示和重读记录后的提示都要求核验，不建议启用服务。仅在确认换回旧版或停服取消后核验原版成功时提示可启用。交换中、已交换、回退中和无阶段信息的中断记录均提示结果不明，见 focus.log 中 update-main.test.ts 的 11 项。上述验证未执行真实安装或服务注册。

| 范围 | 实测 | 日志 |
| --- | --- | --- |
| 锁定安装、类型检查、lint 和两个 worker 的全仓 Vitest | 155 文件、1024 项通过，1 项真实 agy 用例跳过。jsdom 的画布提示仍在 | install、setup、typecheck、lint、test |
| 共享协议、设计令牌和离线差异页面 | 重建无漂移。与 `87d3685` 对照四棵 Git 树相同，已复核 Apple 29 份记录以及当前副本 8 份生成和离线资源哈希，未重跑 Swift 测试或归档 | protocol、tokens、diff-web、drift、apple-trees、apple-verify、apple-resources |
| 桌面两轮浏览器回归与打包冒烟 | 138 项通过，8 张浅深色截图均与 #115 索引原图两次匹配。macOS arm64 打包和普通 Electron 加载检查通过，含沙箱、凭据、文件、网络与附件手势 | shell、screenshots、visual-compare、package、smoke、gestures |
| 临时双路与本机启动 | 双路收发各 2 条和 3 条，双终端保留 PID 后关闭。本机常规与渲染进程崩溃场景两次启动只写一次，多问题场景无意外写入 | dual、local、crash、multi |
| Storybook 与设计包 | 构建通过，浏览器两轮共 42 项通过 | storybook、design |
| 测量 CLI 和开发启动 | 4 项聚焦测试通过。普通 Electron 加载临时 ASAR，空配置与重开各采一次，按成员重算 RSS 一致，详见[测量记录](p6-measurements.md) | metrics、measure、measure-verify |
| `--outage` | 保持窗口打开，停掉临时 Machine 时回复仍可读。以相同设备和代次启动后点击重新连接，用户消息仍只有一条，退出重开后结果一致 | outage |
| `--lose-receipt` | 在 session.create 返回前关闭客户端，后台完成任务。重开时暂时隐藏发现记录，仍保留待确认状态。恢复连接后显示唯一回复并解除待确认状态 | lose-receipt |

常规 21 步与新增 4 步退出码均为零。测量、断连和丢回执分别独立运行，每次两次启动只创建一次会话、零次追加、一次文件写入。副本工作树干净，采样 PID、验收进程组和副本根目录均未发现遗留进程。65 份证据校验通过，见 status、tracked.log、worktree.log、finish.sh、remaining-group.log、remaining-root.log 和 SHA256SUMS。签名与公证、用户同机亲验及[发布判定](p6-release.md)单独核对。
