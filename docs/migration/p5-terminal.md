# #113 多终端停靠、运行和重连

按 [#113](https://github.com/youranreus/Koto/issues/113)、[#97](https://github.com/youranreus/Koto/issues/97) 故事 25、26 和 [#89 逐项清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 验证。适用于下表各项的旧端基线为 [2eb57c5](p0-build.md)。旧端 TerminalRecovery.swift 按设备与会话筛选进程记录，不持久化输入、输出或传输流 ID，见 old-source。#89 列出 TerminalRecovery、PtyRouter、RunAction 和双终端实操要求，未提供以下样本的逐项实测结果。旧端同机对照均待验。

2026-12-15 至 16 日在 macOS 27.2.1 arm64、Git 2.54.0、Node 26.15.0、pnpm 12.29.0 下独立克隆并检出 `49d3c21`。下表按操作列出新端自动化通过项。证据目录为本机 `~/Library/Application Support/KotoMigration/P5/20261215-49d3c21/`，短名对应 .log。focus 是 Vitest 详细记录，shell 是桌面 Playwright，dual 是普通 Electron 加载桌面构建、私有 HOME 和临时 Hub、Machine。配对用剪贴板和钥匙串替身。restart、nav、color 是在副本里追加的临时用例，脚本和样本随日志留存。

## 窗口与终端操作

| 前置、入口和操作 | 预期与实测 | 日志与用例 |
| --- | --- | --- |
| 临时直连项目进入编码会话，调用绑定 ⌘J 的菜单，再点新建 | 菜单启用且快捷键为 Command+J。出现两个不同的 PTY 进程。无手势直接请求新建被拒绝 | dual，tests/fixtures/dual-ui.cjs |
| 移至右侧，切回第一个终端，输入算式与 pwd，按回车 | 列数从 80 调整，焦点落入 xterm，输出 KOTO_113。折叠后迟到的尺寸不改变布局，外会话和未知页签请求均被拒绝 | dual |
| 运行项目操作“检查目录”，关闭已退出的操作 | 第三个终端输出 PROBE_OK，probe-result 只含临时项目真实路径及换行，退出标为失效，关闭后保留原两个进程 | dual |
| 折叠，切换设备，重启测试宿主，恢复本机身份后重新展开 | 两个 PID 与切换前一致，仍在右侧且收起。逐个关闭后实例数依次为 1、0 | dual |
| 切换会话后给原终端追加输出，再切回输入 test | 原屏幕同时可见 hello-1 和 hidden-output，输入依序送达。当前设备最多保留四块后台活动屏幕，移除旧屏幕不关闭进程，不承诺重启后回放输出 | shell、focus，workspace.spec.ts、terminal-screens.test.ts |
| 两个终端在线时打开 same.txt，点关闭全部文件 | 文件工具条消失，两个 PID 均未改变且在线，随后仍可切换和输入 | restart，restart113.cjs |
| 运行操作结束后将结果文件改成 original，点击重新启动 | 新建交互终端，页签 ID 和 PID 均改变，结果仍为 original，未再次执行项目命令。结束后用 ps 核对四个 PID 均已退出 | restart、restart-residual |
| 用模拟桥接连续输入两次回车，每次追加 90 行，向上跳两次再向下两次 | 依次定位第二条、第一条、第二条，最后回到底部。移回底部停靠未再新建实例 | nav，nav113.spec.ts、images/nav113.png |
| 停靠布局稳定后点击输出中的 `https://example.org/demo` | 只收到一次打开该网址的请求。另验已确认的本机目标可请求回环地址，远端、失效目标和 file 链接均未触发外部打开。实际浏览器跳转待验 | nav、focus，system-external.test.ts |

## 原实例、目录和授权

| 样本和操作 | 预期与实测 | 日志与用例 |
| --- | --- | --- |
| 回环和 Hub 各开两个真实 PTY。Hub 初始未授权，再由临时本机明确开启远程终端 | 初次远程请求被拒绝，授权后可打开。跨会话输入被拒绝。第一路改成 109 列 36 行，stty、pwd、30 万个 X 和末尾 done 全部吻合 | focus，tests/client-hub.integration.test.ts |
| 两路分别折叠、断线、以原配置新建客户端 | 离线后只连回原 PID，选中项、右侧位置和尺寸恢复。第二路仍可输入，启动记录只有两行。关闭第二路后剩一项，完成会话后归零 | focus，同上 |
| 另建会话尝试接管原实例，恢复已经执行完毕的命令 | 跨会话附着返回 forbidden。重连后交互终端在线，命令仍失效，落盘只有一次。命令不写入恢复记录，实例凭据不进展示状态 | focus，同上 |
| 自定义运行目录指向另一 Worktree、含单引号的子目录或根目录别名，断线前再更换软链接 | 越界时另一目录无标记，合法目录中的标记与实际路径一致。重连仍找到原进程。另验目录被替换后禁止启动，原目录改名后仍能关闭原进程 | focus，同上及 pty.integration.test.ts |
| 附着分别被拒绝、找不到实例，再重连 | 被拒者不可关闭，保留原标识重试后恢复。确认缺失者保持失效 | focus，terminals.test.ts |
| 模拟会话 A 有两个终端，B 有一个。完成 A 期间和完成后再次新建 | 两次均被拒绝，A 的旧实例已找不到，B 仍可改尺寸 | focus，session-lifecycle.integration.test.ts |

## 输入与流控

| 样本和操作 | 预期与实测 | 日志与用例 |
| --- | --- | --- |
| Chromium 输入 a、Ctrl+C、上箭头、回车，模拟组词后提交“中文” | 各按键序列和中文仅送达一次。预加载层另验粘贴换行、括号粘贴、鼠标报告和非可信事件 | shell、focus，terminal-input.spec.ts、terminal-preload.test.ts |
| 查询 xterm 状态、光标位置，在前后台分别单独查询 OSC 10、11、12 | 可见时收到状态和位置，各颜色查询仅返回一次对应 RGB。隐藏时无位置和颜色回写。拆帧、重复回复与已消费的后台请求另以预加载测试验证 | shell、color、focus，color113.spec.ts |
| 将 512 KiB 中文混合文本、再多一个字节的文本、18 万个“中”和“完”连续送入原始模式 PTY | 临时文件内容与四段拼接完全相同，无拆字、丢失或乱序 | focus，client-hub.integration.test.ts |
| 阻塞一条输出消费，另一条继续写，慢流退出前追加尾字节 | 慢流等待消费后才归还额度，另一条仍可读，退出时尾字节送达。另验 xterm 写入完成后确认和渲染进程替换时释放等待项 | focus，terminals.test.ts、terminal-output*.test.ts |
| 用 PTY 替身连续发 240 和 16 KiB，延迟归还额度。另向暂停流突发 600 KiB | 前者暂停后恢复，收到 256 KiB 加后续一字节。后者只关闭阻塞流，另一条仍回应 pong，设备状态在线 | focus，pty.integration.test.ts |
| 关闭窗口，再向替换窗口发送旧来源和新来源的回执 | 旧监听归零并重置等待项，新窗口只有一个监听，只接受自身主框架回执 | focus，system-main.test.ts |

## 回归与待验项

首次检出 `ad7eddd` 的全仓测试在 system-main.test.ts 失败，窗口替身缺少 webContents.ipc，见同级 `20261215-ad7eddd/test.log`。补全替身并增加关窗解绑后重新验收。

| 回归范围 | 实测 | 日志 |
| --- | --- | --- |
| 锁文件安装、类型检查、lint、双 worker Vitest | 聚焦 88 项通过，全仓 896 项通过，跳过一个需显式开启的真实 agy 用例。jsdom 提示未实现画布接口，另用 Chromium 检查 xterm | install、setup、typecheck、lint、focus、test、shell |
| 协议、设计令牌生成和离线 Diff 重建 | 无跟踪变更 | protocol、tokens、diff-web、drift |
| Storybook 构建、两包 Playwright 各两轮 | 桌面 102 项、设计包 42 项通过。10 张候选截图两轮逐图哈希一致 | storybook、shell、design、screenshots、images/ |
| Electron 45.7.0 arm64 打包、沙箱和附件手势 | 使用普通 Electron 加载打包内容，IPC、凭据、Node、文件、网络限制和附件手势检查通过 | package、smoke、gestures |
| 双路、本机常规、崩溃和多问题恢复 | 双路直连收发各 2 条，另一端收发各 3 条。本机三种模式均只创建一次，零次追加。日志有 macOS 进程策略和图形缓冲区错误，未引起断言失败 | dual、local、crash、multi |
| 终验副本与已有 Apple 证据 | 21 步退出码均为零，工作树干净。与 [#112](p5-diff.md) 的 599999d 相比，apple、packages/protocol、packages/diff-web、packages/design-tokens 的 Git 树哈希相同。原 Apple 证据 25 份、当前 Swift 生成文件、schema、黄金向量和五个离线资源均通过 SHA-256 校验，本次未重跑 Swift 或 iOS 构建 | status、tracked、worktree、apple-trees、apple-verify、apple-resources |

**待修复的快速点击问题**。运行操作刚退出时立即点“重新启动”，两次复现首次点击无效。按钮已启用，坐标 (772, 139) 的按下、松开和点击都由退场中的 Radix 浮层外层元素接收。按钮在该元素下方，400 ms 后同坐标点击才命中按钮并创建新终端。见 rapid、hit、hit113.cjs。在隔离副本完成桌面构建后，从仓库根运行证据目录的 `bash hit.sh` 可重做该检查。后续在 [#115](https://github.com/youranreus/Koto/issues/115) 的焦点与外点穿透检查中修复和复验。上表的手动重启通过项仅适用于浮层退场完成后。

链接测试的早期失败另有原因。重新停靠后立即取到的链接中心纵坐标为 1257，超出 800 像素视口，点击时命中元素为空。重新测量得到 762，点击后只发出一次请求。见 quick、images/quick113.png，早期日志保留在首次目录。

仅在隔离临时服务和项目上验证。未安装或启动同身份应用，未使用用户终端或系统剪贴板。签名包实装、物理 ⌘J、原生中文输入法、系统面板、旧端与 iOS 同机对照和视觉确认仍待验。本记录不构成 P5 放行。
