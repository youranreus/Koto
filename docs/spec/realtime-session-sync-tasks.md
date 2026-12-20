# 三端同步实施清单

[技术设计](realtime-session-sync.md) · [决策](../adr/0020-realtime-session-sync.md) · [实施验证进行中](../verification/session-sync-acceptance.md)。S 编号仅用于本地拆分。每项连同对应回归用例交付，记录协商能力、设备版本及验收证据。阶段按价值排序，依赖列决定何时能开工。

## 任务和验收

| 编号 | 阶段与交付 | 依赖 | 主要入口 | 最小验收 |
|---|---|---|---|---|
| S01 | P0 跨端时间线和基线 | — | apps/machine/src/session-manager.ts、apps/hub/src/daemon.ts、apps/desktop/src/local.ts、KotoStore.swift | 同一操作能定位提交、排队、转发、接收和首个可见帧，输出下方基线 |
| S02 | P0 协议与兼容样例 | — | packages/protocol/src、Swift 生成链 | 新旧握手、可选字段、未知能力、过期代次、空回放、错误响应在 TS/Swift 一致 |
| S03 | P1 可靠订阅确认 | S02 | packages/transport/src/stream-mux.ts、两端 daemon.ts | 区分发送、接受、追平；超时、拒绝、取消、重连均释放等待者，旧调用者保持可用 |
| S04 | P1 状态先提交、清理后置 | S01 | session-manager.ts、Machine 资源管理、hub-sync-client.ts | 注入 2 秒清理延迟，状态仍及时到达；立即重开不误杀新进程；有审批或运行中仍拒绝完成 |
| S05 | P1 调度和背压 | S01、S02 | stream-mux.ts、hub-sync-client.ts、Hub sync-parts.ts | 回填中仍可停止和审批，单流不乱序；慢客户端隔离，低优先级有进展，PTY 不退化 |
| S06 | P1 双端状态反馈与冲突 | S04、S02 | packages/client-core/src/index.ts、local.ts、KotoStore.swift | 模拟响应与广播反序、超时重试、双端审批、旧轮停止；无重复副作用或旧值覆盖 |
| S07 | P2 Machine 主动上行 | S03、S05 | session-manager.ts、apps/machine/src/daemon.ts、hub-sync-client.ts | 零观看者仍推送，轮次切换和重连能重建基线，同轮三类增量次序一致 |
| S08 | P2 Hub 活跃副本 | S07 | apps/hub/src/session-relay.ts、store.ts、daemon.ts | 旁路比对 Machine 正文、思考和工具；重启、丢块、淘汰、离线均标旧并修复，不越权 |
| S09 | P2 每设备独立回放 | S08 | session-relay.ts、daemon.ts | 两台设备不同游标加入，回放中继续产出，按设计示例验证无缺失、无重叠、无提前确认 |
| S10 | P3 Mac 缓存与重放 | S03 | packages/client-core/src/session.ts、apps/desktop/src/local.ts | 用固定帧样例验证快速切换、末帧先到、中文与 emoji、上翻锚点及自动恢复 |
| S11 | P3 iOS 缓存与重放 | S03 | KotoStore+HubSync.swift、HubConnectionRouter.swift、KotoCacheDatabase.swift | 前后台和换网自动恢复，缓存先显，缺失正文多帧重放，状态独立追平，断线不清屏 |
| S12 | P3 用户已读进度 | S02、S10、S11 | apps/hub/src/store.ts、apps/desktop/src/design/navigation.tsx、KotoStore.swift | 手机读完后 Mac 清未读，反向一致；旧设备回连不回退，滚动、草稿和用户互相隔离 |
| S13 | P4 大事件引用与自适应分批 | S02、S05 | hub-sync-client.ts、sync-parts.ts、两端 store.ts、会话读取端 | 分别跨过 1、4、16 MiB，后续事件照常同步，断点恢复后原文可核对，重启不丢待备份项 |
| S14 | P4 分片上传、下载和配额 | S02、S05 | packages/protocol/src/attachment.ts、Machine 与 Hub attachment-manager.ts、hub-attachment-bridge.ts | 中断只补缺片，重复提交幂等，超配额和越权明确失败，旧接口仍可用 |
| S15 | P4 双端预上传与发送门禁 | S14、S13 | packages/client-core/src/attachments.ts、index.ts、KotoIOSModel+CodingSession.swift、AttachmentClient.swift、Machine resolveForTurn | 6 个附件含超过 10 MiB 的文件可发送；上传中、失败、切目标时无发送请求；恢复后仍需手动发送，模型只收齐全输入 |
| S16 | P4 缩略图与异步备份 | S14 | hub-attachment-bridge.ts、Hub attachment-manager.ts、Mac 与 iOS 消息视图 | 消息先于图片到达时预留空间，备份完成自动显示，原图按需，下载失败不阻塞正文 |
| S17 | P4 工作区更新和按需读取 | S02、S05 | project-files.ts、source-page.ts、git-diff-manager.ts、KotoStore+SourcePages.swift、DiffPatchCache.swift、Mac 文件视图 | 写入、重命名和删除刷新目录，跨页变更不混版，离线只读缓存，未打开文件不传正文 |
| S18 | P5 全链路验收与灰度 | S06、S09、S12、S15、S16、S17 | 三端集成环境、docs/verification/ | 完成下方场景与版本矩阵，附基线对照、异常记录、关停与恢复演练 |

Swift 共享文件位于 apple/Packages/KotoCore/Sources/KotoCore/，iOS 应用入口位于 apple/Apps/KotoIOS/。Machine 与 Hub 的相对文件名分别以 apps/machine/src/ 和 apps/hub/src/ 为根。

## 执行顺序

- 先并行 S01 和 S02。基线保留原版本，能力默认关闭。首个用户可感知交付是 S04、S06 的跨端完成和重开。
- S03 完成后双端用同一录制样例开发 S10 和 S11。上游 S07 → S08 → S09 完成后换真实 Hub 联调，未联调前不得默认启用新订阅。
- S05 后并行 S13、S14、S17。S13 与 S14 共用内容存储和鉴权约定，分别负责会话内容引用与字节传输。协议集中由 S02 协调，避免重复修改生成物。
- S18 之前各分支先交付自身的异常用例。首轮灰度只开一台 Machine，出现内容缺失、越权、状态倒退或重复执行立即停用相关新路径并核对来源。

## S01 与 S18 共用测量口径

1. 用户操作用 clientActionId 串联，正文用会话、轮次和相同文本范围关联，合批后仍比较同一段文字。记录操作发起、Machine 收到与提交、Hub 收发、Client 应用、视图首帧。区分本机乐观帧与另一端确认帧。只留匿名关联键、时长、字节量和错误类别，禁录正文、文件内容、令牌和路径。
2. 每端使用单调时钟记录本地耗时。跨端以 Hub 为参考，往返探测估计时钟偏移，前后校准并报告误差；误差足以改变达标判断时以同画面双设备录像复核，禁止直接相减未校准时间戳。
3. 建议首轮正常网固定两段各 30 ms RTT、上下行各 20 Mbps、无人工丢包，另列真实 Wi-Fi 与蜂窝结果。记录硬件、版本、实测 RTT、吞吐和样本量。每场景每方向建议至少 100 次，按组报告 P50、P95、最大值、超时及失败率，失败单列，不能删掉失败样本后宣布通过。
4. 正常网络目标为双向操作到对端可见 P95 ≤ 200 ms，稳态同段正文首帧绝对时间差 P95 ≤ 150 ms，iOS 回前台到目录状态确认追平 P95 ≤ 1 s。分别测空载及并发大文件，审批和停止单列。重连另报首段可见时间、积压播放完成时间和追平后稳态时间差。首次冷启动、弱网结果分列。
5. S01 先记录现状，S18 原条件复测。报告同时给出 CPU、内存峰值、Hub 每活跃会话上行、各级等待时间和后台传输进展。无论网络条件，丢失、重复副作用、错误拼接、跨用户泄露均不得发生。

## 必测场景

| 场景 | 操作与判定 |
|---|---|
| 双端交错 | Mac 完成后立即重开，手机同时发送；两个设备同时审批。结果符合 Machine 的提交顺序，旧清理不影响新任务 |
| 断线重放 | 断开 2 秒、30 秒及超出窗口，分别在生成中和结束后恢复。录屏确认缺失正文分段出现且无回退，最终与 Machine 一致 |
| 多人观看与慢端 | 同一用户两台设备迟加入，其中一台限速。注入重复、漏块和上游拒绝，快端持续输出，慢端自动追平 |
| 资源压力 | 10 条会话并发生成、上传与备份同时进行，模拟上行拥塞及内存淘汰。停止和审批不被文件饿死，恢复后后台任务完成 |
| 进程重启 | 分别重启 Hub、Machine 与 Client，更换 epoch，回放中杀进程。已确认的数据可恢复，旧轮不会复活 |
| 附件边界 | 上传失败后移除、重试、换目标、断网、重复分片、配额耗尽、文件过期和无权限读取。无自动发送、重复文件或永久加载 |
| 版本组合 | 旧三端基线、新 Hub 配旧两端、新 Hub 配单端升级、全新三端、旧 Hub 配新客户端、运行中关闭能力。分别验证 Mac 直连与经 Hub 路径，保留新内容读取能力 |

## 决策覆盖

Q1–2 → S01、S02、S18；Q3 → S04、S06；Q4 → S07–S11；Q5 → S05、S13；Q6–8 → S14、S15；Q9 → S16；Q10 → S17；Q11 → S05、S18；Q12 → S07–S09；Q13–15 → S08–S11；Q16 → S04、S06；Q17 → S12；Q18 → S12、S15。
