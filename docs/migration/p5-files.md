# #111 文件检索、全文阅读与预览恢复

按 [#111](https://github.com/youranreus/Koto/issues/111)、[#97](https://github.com/youranreus/Koto/issues/97) 的故事 21、22、30 和 [#89 逐项清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 验证。[旧端](p0-build.md) 冻结于 `2eb57c5`。#89 记录了旧版 SessionFiles、SourcePage、WorkbenchTabs 和 ProjectSearch 的入口与异常清单，未给出下列样本的同机逐项结果。每行的旧端复测仍待隔离桌面。

## 定位、读取与恢复

2026-12-15 在 macOS 27.2.1 arm64、Node 26.15.0、pnpm 12.29.0 上干净检出 `d172954`。浏览器使用打包页面和受控桥接。桌面双路脚本使用原版 Electron 和临时目录，连接临时 Hub、两台 Machine 与测试工具。表中的日志名对应证据目录下的同名 .log 文件。

| 新端样本、前置与操作 | 预期与实测 | 证据 |
| --- | --- | --- |
| 活跃会话从文件菜单和正文打开目录、绝对路径及相对链接 | 受控菜单事件打开该会话文件树，目录展开，文件跳至指定行。文件与目录引用插入草稿，保留相对路径。⇧⌘E 的菜单映射见 system-access.ts，真实按键待验 | shell，workspace.spec.ts |
| 从消息打开排在 90 条记录后的目录，删除后再次打开 | 首次滚到该目录并选中。重访时移除旧行，提示目录已删除 | shell，workspace.spec.ts |
| 两台设备分别写入 Folder/notes.md，查找 folder/not、casesensitive 和 CaseSensitive | 路径命中原大小写文件。小写内容不命中，原样查询定位第 401 行。两台各自取回带本机标识的内容 | focus，client-hub.integration.test.ts |
| 受控页面搜索 Change，命中长行 28,000 个汉字之后。另测单独 CR 与跨缓冲区的 CRLF | 第 402 行字节偏移 84,005 处的命中进入视口。按 UTF-8 偏移定位，行号与阅读器一致。无结果和部分结果有提示，过长摘要转义后也能在单帧内返回 | shell、focus，workspace-search.test.ts |
| 同一仓库的两份 Worktree，同名 README.md 内容不同，分别按会话读取，互换目录后再读 | 各会话读取自己的文件，错误目录被拒绝。传输 5 MiB 的 huge.md 期间改变内容或缺少后续版本号时拒绝拼接 | focus，worktree.integration.test.ts |
| 本机和远端读取同名文本、缺失文件、上级路径，切换后重用旧目标 | 会话对应的标识一致，缺失文件报告错误，越界与旧目标均被拒。切换会话前发出的异步读不能返回到新目标 | dual、focus |
| 注册项目或 Worktree，重启前换成同路径下另一实体目录，放置同名文件 | 重启后目录列表、搜索和分块读取均拒绝。换回原目录后再次取得原内容 | focus，project-reader.test.ts |
| 替换会话根或其父目录为另一检出的符号链接，再用 Finder 或外部编辑器打开。读取拒绝或编辑器降级时撤权 | 文件读取与外部打开均拒绝。正常本机打开和降级使用替身，未实际唤起应用。远端无 Finder 入口 | focus，project-reader.test.ts、system-external.test.ts、shell |
| 直连和 Hub 读取 926 行、CRLF 的 Markdown。第一行以 262,143 个 ASCII 字符、一个跨块表情和 150 万个汉字组成 | 超过单帧和 2 MiB 仍返回原始字节数与完全相同的文本。改版后用旧版本重读被拒。错序、缺块、中断和非法 UTF-8 均不得当作完整正文 | focus，workspace-files.test.ts |
| 在只读代码页从第 399 行拖至 401 行并引用，跳到第 926 行 | 引用保存首尾行及原文中的 CRLF，末行可见。合成复制事件全选另一份 2,590,008 字符的长文档，首尾及长度一致 | shell，file-reader.spec.ts |
| 在含 70,000 字符长行的大文档中全文查找尾部，再反向找首行并引用 | 两次选区分别为末行和首行的准确文本，能跨视口定位 | shell |
| 临时预览、⌘ 点击固定、后退、前进、固定后重载，再批量关文件 | 保存固定顺序和选中项，临时预览不落盘，重载重新请求已保存的版本。批量关闭后项目信息页仍在。64 条历史已满时，同路径跳转仍能到新行号。终端实例另验 #113 | shell、focus，shell.test.ts、layout.test.ts |
| 读取未完成时返回目录，再让旧响应携带预览地址返回 | 取消请求带原读取编号，迟到的地址未被请求 | shell，workspace.spec.ts |
| Markdown 切换源码和预览，长文滚动并重建。PDF 翻到第 2 页再重建 | Markdown 保留模式和阅读位置，长文仅挂载附近的顶层块，能到达末节。650 个标题的长文在末尾重建，最后一节的纵向偏移变化小于 2 像素。一个超长顶层块仍保留完整。PDF 恢复第 2 页 | shell |

## 旧记录与兼容边界

`d172954` 在登记项目或 Worktree 时保存可用目录的设备号及 inode。已有记录若缺少这组信息，或登记时目录不可用，第一次带 `expectedCwd` 的访问才会绑定当时的目录实体。**首次绑定前的同路径实体替换无法追溯。** 绑定后重启再替换目录会被拒绝。测试还核对了移除后重新登记时旧请求失效、新请求读到新内容，见 focus.log 中的 project-reader.test.ts。

原生 iOS 不传 `expectedCwd` 的旧读取路径不变。旧接口的 400 行截断、按字节翻页、失效页拒绝仍通过测试。旧版二进制预览在 2 MiB 处正常返回，多一个字节时仍拒绝，见 focus.log 中的 worktree.integration.test.ts。桌面使用独立的同版本分块请求，不把旧接口的截断片段当成全文。

## 预览与权限边界

- 在两台临时 Machine 上打开同名 2,200,000 个字符加设备标识的文本。正文未放入 IPC 响应，读取受限 URL 得到各自末尾的标识。同名 PNG 的类型和长度符合实际文件，未内嵌 Base64。同名 PDF 成功渲染出预期像素，见 dual.log 及 tests/fixtures/dual-ui.cjs。
- 在 Chromium 中读取不匹配的 MIME 和非法 URL，未生成活动预览。SVG 仅重建白名单静态几何，脚本、事件和外部引用被移除，含实体声明的文档未显示图形。PDF 样本用画布显示，不创建跳转链接。独立 Markdown 没有可点击的外链、外图或嵌入框架，见 shell.log。另核对 `20261215-741d234-reader` 的 13 份证据，隔离 Electron 旧探针仅请求本地资源，像素为红色。
- preview-store.test.ts 用 32 块、每块 256 KiB 的样本验证单次文本 URL 和撤权后中断。未传完的二进制资源不提供预览，完整资源在淘汰后返回 403。浏览器仍需持有完整文本。
- `20261215-2fb12d2-preview` 的独立 Node 探针用同一 64 MiB 合成文本比较两条主进程读取路径。各三次，兼容整文件模式峰值 388,000–390,624 KiB，分块模式 177,984–192,144 KiB，消费字节数均为 67,108,864。此结果仅反映该探针下的峰值，不代表整组 Electron 进程的占用。

## 回归范围与证据

首轮在 `5e97802` 通过全仓 826 项和桌面浏览器两轮 72 项。设计包两轮均有一项失败，文件图标占据了原测试选取的第一个 span。`78b14c7` 改为定位带 Markdown 源位置的文件名节点，保留原有断言。复跑两次均准确复制文件名片段和完整链接，见首轮 design.log、design-probe.log 及 reader.patch。终验包含该修复、`0fdced0` 和 `d172954`。各版本日志保存在 `~/Library/Application Support/KotoMigration/P5/20261215-<短提交号>/`，含 verify.sh、status、截图与 SHA256SUMS。终验 21 步通过，44 份证据校验一致。

| 终验操作 | 实测 | 日志 |
| --- | --- | --- |
| 依锁文件安装、类型检查、lint、两名 worker 跑全仓 Vitest | 77 项聚焦测试通过。全仓 829 项通过，跳过需真实登录的 agy 用例 | install、setup、focus、typecheck、lint、test |
| 协议与令牌生成、离线 Diff 重建 | Git 无差异，无新增文件 | protocol、tokens、diff-web、drift、tracked |
| 构建 Storybook 和桌面页面，两包 Playwright 各两轮 | 桌面 78 项、设计包 42 项均通过。10 张候选图逐图哈希两轮一致 | storybook、design、shell、screenshots、images/ |
| 打包桌面、沙箱与手势冒烟 | Electron 45.7.0 打包成功，IPC、文件、网络、弹窗与动态脚本均受限 | package、smoke、gestures |
| 隔离双路与本机常规、崩溃、多问题恢复 | 直连收发各 2 条，另一端各 3 条，旧访问范围拒绝对应预设负例。三种本机恢复均只创建一次、零次追加 | dual、local、crash、multi |

`b3e28cf` 的 Apple 回归日志在同一目录下的 `20261215-b3e28cf-apple`。核对 `b3e28cf` 与 `d172954` 的 apple 和 packages/protocol 两棵 Git 树完全相同。重新校验 16 份 Apple 证据和三个协议产物的 SHA-256 均匹配，见 trees-before.log、trees-after.log、check-b3e28cf-apple.log、protocol-apple-hashes.log。无 Node 环境的四个 Swift 包分别通过 23、182、131、7 项测试，共 343 项，通用 iOS 模拟器构建包含 arm64 和 x86_64，TestFlight 归档演练与离线资源比对通过。CoreSimulator 版本较旧，未启动模拟器或上传。

未使用远端 CI。未安装同身份应用，未读写日常剪贴板。真实 Finder 与编辑器打开、系统快捷键、签名包重启与真实 iOS 同屏对照、用户视觉确认仍待隔离环境或用户验收。本记录不构成 P5 放行。
