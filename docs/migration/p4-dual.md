# P4 双路与离线冷启动联验

对应 [#104](https://github.com/youranreus/Koto/issues/104) 和 [#89 核对表](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 中的首次配对、复用外部 CLI、仅远程、双路并用、断网冷启和恢复连接。验收范围以 [#97](https://github.com/youranreus/Koto/issues/97) 为准。

2026-12-15 在 macOS 27.2.1、Node 26.15.0、Electron 45.7.0 上实测。仓库按锁文件安装依赖并备妥 Electron 后，在根目录运行 `node tests/desktop-dual.ts`。驱动将桌面源码和构建脚本复制到临时目录，自行构建，使用同一个临时配置依次启动五个独立的 Electron 进程。

## 样本与边界

- `tests/desktop-dual.ts` 启动一个 HubDaemon 和两个 MachineDaemon，用随机回环端口和临时证书进行 HTTPS 配对与 WSS 通信。网关中断时关闭已有连接并拒绝新流量。仅测试进程信任临时证书。
- 两台设备显示同名，项目分别位于临时目录下的 `direct/project`、`other/project`。外部 CLI 模式复用前者的本机发现文件。Codex 适配器由可重复的测试实现替代，检查工作目录，向各自的 `result.txt` 追加输入并流式回复。
- `tests/fixtures/dual-ui.cjs` 驱动沙箱页面的按钮和输入框，通过正常的 Main 与预加载桥读取状态。用临时链接、确认框替身和 AES-256-GCM 临时密钥替代系统剪贴板、人工确认与系统密钥存储。退出时删除临时目录，单次 Electron 上限 45 秒，整组上限 120 秒。

## 操作与结果

| 操作 | 预期 | 实测 |
| --- | --- | --- |
| 从默认应用托管切到仅远程，粘贴配对链接，在 other 发送 one，再切换同名设备并编辑不同的草稿 | 只经 Hub 连接，选中项目与会话隔离，私有配置和页面状态不含明文凭证 | 两个同名设备的路径分别正确，direct 未出现 other 正文。配置无组或其他用户权限，明文凭证和配对链接均未出现在所查配置与页面状态 |
| 换用无法解密的临时密钥重新启动 | 提示重新配对，项目正文和草稿保留 | 看到重新配对、原回复和 draft，将草稿改成 locked draft |
| 恢复原密钥，断网后冷启动 | 可读正文、可改草稿，发送禁用。联网后只发送明确提交的内容 | 显示 done other one 和 locked draft。离线写入 two，联网后同进程恢复，点击发送后收到对应回复。以上阶段本机直连计数未增加 |
| 重启并切到外部 CLI，在本机发 alpha，切回 other 后切断网关 | 本机只出现一次，Hub 失联时本机可继续工作 | 共两个设备，其中本机一个。远程断连后切回本机，beta 发送成功 |
| 恢复网关，重启，切到 other 后关闭本机 Machine | 本机离线时远程可继续工作 | 页面状态显示本机断开，other 发送 three 成功 |

Machine 在 RPC 去重前记录请求。两台各收到一次创建会话请求，首条输入随创建请求提交。本机另收到一次直连追加请求，远端另收到两次 Hub 追加请求。两份文件分别精确包含 alpha、beta 和 one、two、three，次数和顺序均符合预期。成功日志为 `HTTPS pairing, offline cold start, drafts, CLI/Hub isolation and exact writes passed`。

本项没有执行同身份安装、真实系统密钥存储、系统服务注册或接管、权限授权、跨物理机联网或真实模型调用。应用托管只核对默认选择，签名安装与系统服务仍需隔离桌面验收。共享事件样例另见 [P4 事件回放](p4-replay.md)。
