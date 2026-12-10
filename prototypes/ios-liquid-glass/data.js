/**
 * PROTOTYPE — THROWAWAY DATA (Issue #13: iOS Liquid Glass Prototype)
 * Domain terminology strictly follows GLOSSARY.md & ADR-0003/0004/0005/0006.
 * In-memory only; no persistence.
 */

window.KOTO_VARIANTS = [
  {
    key: 'A',
    name: 'ChatGPT-First 单画布 + 左侧抽屉',
    summary:
      '对标 ChatGPT iOS 26：启动即进 Mind 极简画布；左侧抽屉承载 Task 看板入口与状态分组 Coding Sessions；待审批以顶部 Liquid Glass 胶囊提示并弹出原生审批 Sheet。',
    strengths: 'Mind 对话心智最纯粹，与 macOS 桌面端心智一致；零底栏占位，消息与 Diff 阅读面积最大。',
    tradeoffs: '切换 Task 看板与多机 Coding Session 需要多一次左上角抽屉/手势操作。',
  },
  {
    key: 'B',
    name: 'iOS 26 悬浮玻璃底栏 + 独立审批球',
    summary:
      '采用 iOS 26 原生悬浮 Liquid Glass Tab Bar（Mind / Task / 会话）+ 右侧独立圆形玻璃审批球（有待审批时琥珀/红点呼吸，点击呼出全局审批堆叠 Sheet）。',
    strengths: '单手拇指 1-tap 直达三大核心视图，审批入口常驻且不遮挡主画布；多机实时进展列表直接外显流式摘要。',
    tradeoffs: '底部同时存在玻璃 Tab Bar 与输入框时需要清晰的动效与层级避让。',
  },
  {
    key: 'C',
    name: '态势驾驶舱首页 + 弹层 Mind',
    summary:
      '移动远程指挥台心智：首页按「待你拍板（审批堆叠）→ 运行中 Coding Sessions → Task 脉冲」纵向编排，底部常驻 Liquid Glass Mind 快捷条，点按/上滑展开完整 Mind Session。',
    strengths: '掏出手机 0 次点击即可看到全部阻塞审批与正在跑的机器，适合高频碎片化远程监看与拍板。',
    tradeoffs: '若高频场景以长对话问 Mind 为主，则每次需多一次点击展开 Mind 画布。',
  },
];

window.createInitialKotoState = function createInitialKotoState() {
  return {
    seq: 1,
    hubConnected: true,
    panicStopActive: false,
    machines: [
      {
        id: 'mac-studio',
        name: 'Mac Studio',
        role: '主力开发机',
        online: true,
        localCeiling: 'approve-required',
        mindMaxRuntimeMode: 'auto-accept-edits',
        cpu: 38,
        mem: 64,
        activeSessions: 2,
      },
      {
        id: 'mbp-work',
        name: 'MBP-Work',
        role: '便携工作机',
        online: true,
        localCeiling: 'approve-required',
        mindMaxRuntimeMode: 'approval-required',
        cpu: 21,
        mem: 52,
        activeSessions: 1,
      },
      {
        id: 'cloud-gpu',
        name: 'Cloud-GPU',
        role: '云端训练机',
        online: false,
        localCeiling: 'auto-dispatch',
        mindMaxRuntimeMode: 'auto',
        cpu: 0,
        mem: 0,
        activeSessions: 0,
      },
    ],

    // Pending approvals: both Dispatch Proposal (Mind -> Machine) & RuntimeRequest (Harness tool approval)
    approvals: [
      {
        id: 'dp-901',
        kind: 'dispatch_proposal',
        status: 'pending', // pending | approved | declined | expired
        title: '续写 Koto 协议 Codegen 并补齐 Swift 6 Sendable 校验',
        actionType: 'continue_coding_session',
        actionLabel: '续写 Coding Session',
        machineId: 'mac-studio',
        project: 'Koto',
        branch: 'feat/protocol-codegen',
        dirty: true,
        harness: 'Codex',
        workspaceTarget: '受管 Worktree (~/.koto/worktrees/koto/protocol-codegen)',
        sessionId: 'cs-101',
        sourceMindRef: 'Mind Session · 14:56',
        instruction:
          '检查 packages/protocol 中 DispatchProposalSchema 的可选字段映射，为生成的 Swift 结构体补充 Sendable 与 CodingKeys，并运行 pnpm codegen:check 验证零漂移。',
        runtimeMode: 'auto-accept-edits',
        maxRuntimeMode: 'auto-accept-edits',
        interactionMode: 'default',
        ttlSeconds: 842, // ~14m02s remaining of 15m TTL
        createdAt: '15:06',
        riskNote: '将在受管 Worktree 中修改生成脚本与 Swift 模型文件，不触碰主工作区。',
      },
      {
        id: 'rr-402',
        kind: 'runtime_request',
        status: 'pending',
        title: 'Harness 请求执行高风险 Shell 命令',
        machineId: 'mbp-work',
        project: 'Koto-iOS',
        branch: 'feat/liquid-glass-nav',
        dirty: true,
        harness: 'Claude Code',
        sessionId: 'cs-102',
        toolName: 'Bash',
        command: 'xcodebuild test -scheme KotoCore -destination "platform=iOS Simulator,name=iPhone 16 Pro" && rm -rf .build/tmp-cache',
        riskLevel: 'high',
        reason: '运行单元测试并清理临时构建缓存目录',
        createdAt: '15:07',
      },
    ],

    // Mind Session messages
    mindMessages: [
      {
        id: 'm1',
        role: 'assistant',
        time: '14:52',
        text: '下午好。我刚巡检了你 3 台 Machine 的工作态：`Mac Studio` 上有 2 条活跃 **Coding Session**，`MBP-Work` 有 1 项待你审批的高风险工具调用，`Cloud-GPU` 当前离线。',
        chips: [
          { type: 'session', id: 'cs-101', label: 'Mac Studio · Koto 协议生成' },
          { type: 'task', id: 't-201', label: 'Task · iOS 26 玻璃规范调研' },
        ],
      },
      {
        id: 'm2',
        role: 'user',
        time: '14:55',
        text: '帮我接着 Mac Studio 上那个协议生成的会话，把 Swift 6 Sendable 校验补完，然后跑一下 codegen 检查。',
      },
      {
        id: 'm3',
        role: 'assistant',
        time: '14:56',
        text: '已为 `Mac Studio / Koto` 生成异步 **Dispatch Proposal**（受 `approve-required` 策略约束）。你可以直接审阅并微调指令或档位后放行；等待期间我们可继续聊其他事。',
        approvalId: 'dp-901',
      },
    ],

    // Task Kanban (Hermes native kanban: autonomous research + personal todo/review)
    tasks: [
      {
        id: 't-201',
        title: 'iOS 26 Liquid Glass TabView 与 Sheet 避让规范研究',
        category: '自主研究',
        status: 'review', // research | review | todo | done
        due: '今日 16:00 复查',
        summary: '已整理 Apple HIG 2025/2026 中 glassEffectContainer、底部悬浮导航与键盘弹起时的玻璃融合建议，附 3 项关键避坑结论。',
        uri: 'koto://kanban/t-201',
        updatedAt: '14:40',
      },
      {
        id: 't-202',
        title: '核对 Hermes v1.0.0 gateway.sock 对 kanban WS 的票据鉴权',
        category: '个人待办',
        status: 'todo',
        due: '明日',
        summary: '进入研发前需做最小 PoC 验证 native-http 票据对 /api/plugins/kanban/events 的鉴权行为（ADR-0003 遗留）。',
        uri: 'koto://kanban/t-202',
        updatedAt: '12:15',
      },
      {
        id: 't-203',
        title: '对比 SwiftPM 静态包与 XCFramework 在 KotoDiffWeb 的构建耗时',
        category: '自主研究',
        status: 'research',
        due: 'Mind 后台进行中',
        summary: '正在拉取最新 Xcode 26 构建缓存基准数据并归纳单仓 CI 耗时分布。',
        uri: 'koto://kanban/t-203',
        updatedAt: '15:01',
      },
      {
        id: 't-204',
        title: '复核 ADR-0005 Panic Stop 离线本地截断命令设计',
        category: '个人复查',
        status: 'done',
        due: '已完成',
        summary: '已确认 `koto-machine panic` 在断网时独立中断本机全部 Mind 派发会话并锁死 read-only。',
        uri: 'koto://kanban/t-204',
        updatedAt: '昨日',
      },
    ],

    // Coding Sessions across Machines
    codingSessions: [
      {
        id: 'cs-101',
        title: 'Zod v4 → Swift 6 Codable 生成脚本',
        project: 'Koto',
        machineId: 'mac-studio',
        harness: 'Codex',
        model: 'GPT-5.3 Codex',
        thinkingLevel: 'Medium',
        availableModels: ['GPT-5.3 Codex', 'GPT-5.3 Codex Mini', 'o3-pro'],
        origin: 'mind', // mind | human
        status: 'running', // attention | running | done
        branch: 'feat/protocol-codegen',
        worktree: 'worktrees/koto/protocol-codegen',
        runtimeMode: 'auto-accept-edits',
        interactionMode: 'default',
        supportsSteer: true,
        updatedAt: '刚刚',
        liveSummary: '正在校验 DispatchProposal.swift 的 Sendable 诊断输出…',
        diffStats: { files: 3, add: 84, del: 19 },
        stream: [
          {
            id: 't1',
            role: 'user',
            origin: 'mind',
            time: '15:03',
            text: '检查 packages/protocol 中 DispatchProposalSchema 的可选字段映射，为生成的 Swift 结构体补充 Sendable 与 CodingKeys，并运行 pnpm codegen:check 验证零漂移。',
          },
          {
            id: 't2',
            role: 'assistant',
            time: '15:05',
            text: '我先核对了 `packages/protocol/src/schemas/dispatch.ts` 与现有 Swift 生成模板。发现两处问题：\n1. 生成的 `struct` 缺少 `Sendable` 与 `Equatable` 协议声明；\n2. 可选字段没有根据 `schema.required` 补 `?` 后缀。',
            toolCalls: [
              {
                id: 'tc-101-1',
                tool: 'ReadFile',
                status: 'done',
                title: 'packages/protocol/src/schemas/dispatch.ts',
                detail: '已读取 4 项写原语定义与 15 分钟 TTL 字段（expiresAt, runtimeMode, interactionMode）。',
              },
              {
                id: 'tc-101-2',
                tool: 'EditFile',
                status: 'done',
                title: 'scripts/codegen-swift.ts (+42 -8)',
                detail: '为所有生成的 struct 自动附加 `Codable, Sendable, Equatable` 并按 required 生成可选类型。',
              },
            ],
          },
          {
            id: 't3',
            role: 'assistant',
            time: '15:07',
            streaming: true,
            text: '已更新生成脚本并重新生成 `DispatchProposal.swift`，现在正在运行 `codegen:check` 验证全仓 Swift 产物是否零漂移…',
            toolCalls: [
              {
                id: 'tc-101-3',
                tool: 'Shell',
                status: 'running',
                title: 'pnpm --filter @koto/protocol codegen:check',
                detail: '正在比对 apple/Packages/KotoProtocol 下的 14 个生成文件…',
              },
            ],
          },
        ],
        diffs: [
          {
            path: 'scripts/codegen-swift.ts',
            add: 42,
            del: 8,
            hunks: [
              '@@ -118,8 +118,14 @@ export function emitStruct(name: string, schema: JsonObj) {',
              '-  lines.push(`public struct ${name}: Codable {`);',
              '+  lines.push(`public struct ${name}: Codable, Sendable, Equatable {`);',
              '+  if (schema.description) {',
              '+    lines.unshift(`/// ${schema.description}`);',
              '+  }',
              '   for (const [key, prop] of Object.entries(schema.properties)) {',
              '-    lines.push(`  public let ${camel(key)}: ${swiftType(prop)}`);',
              '+    const opt = schema.required?.includes(key) ? "" : "?";',
              '+    lines.push(`  public let ${camel(key)}: ${swiftType(prop)}${opt}`);',
              '   }',
            ],
          },
          {
            path: 'apple/Packages/KotoProtocol/Sources/DispatchProposal.swift',
            add: 31,
            del: 7,
            hunks: [
              '@@ -4,7 +4,11 @@ import Foundation',
              '-public struct DispatchProposal: Codable {',
              '+/// Hub 持久化生成的带时效异步授权单',
              '+public struct DispatchProposal: Codable, Sendable, Equatable {',
              '   public let id: String',
              '   public let machineId: String',
              '+  public let expiresAt: Date',
              '+  public let runtimeMode: RuntimeMode',
              ' }',
            ],
          },
          {
            path: 'packages/protocol/test/codegen-drift.test.ts',
            add: 11,
            del: 4,
            hunks: [
              '@@ -22,4 +22,11 @@ describe("swift codegen drift", () => {',
              '+  it("emits Sendable conformance on all wire payloads", () => {',
              '+    expect(generatedSwift).toContain(": Codable, Sendable, Equatable");',
              '+  });',
            ],
          },
        ],
      },
      {
        id: 'cs-102',
        title: 'Liquid Glass 审批 Sheet 动效与 detents 适配',
        project: 'Koto-iOS',
        machineId: 'mbp-work',
        harness: 'Claude Code',
        model: 'Claude Sonnet 4.6',
        thinkingLevel: 'High',
        availableModels: ['Claude Opus 4.6', 'Claude Sonnet 4.6', 'Claude Haiku 4.5'],
        origin: 'human',
        status: 'attention',
        branch: 'feat/liquid-glass-nav',
        worktree: 'main',
        runtimeMode: 'approval-required',
        interactionMode: 'default',
        supportsSteer: true,
        approvalId: 'rr-402',
        updatedAt: '1 分钟前',
        liveSummary: '等待批准 Bash 工具调用：运行 KotoCore 单测并清理临时缓存',
        diffStats: { files: 2, add: 56, del: 12 },
        stream: [
          {
            id: 't21',
            role: 'user',
            origin: 'human',
            time: '15:00',
            text: '把 iOS 审批弹窗改成 iOS 26 原生 Liquid Glass 胶囊操作栏，支持 medium / large 两档 detent 拖拽，改完顺手跑一下 KotoCore 单测。',
          },
          {
            id: 't22',
            role: 'assistant',
            time: '15:03',
            text: '已完成 `ApprovalSheetView.swift` 与 `GlassTokens.swift` 的改造：\n• 底部操作栏已包入 `GlassEffectContainer`，按钮采用 `.glassEffect(.regular.interactive(), in: .capsule)`；\n• Sheet 已接入 `.presentationDetents([.medium, .large])`，半高状态下背景列表仍可轻滑预览。',
            toolCalls: [
              {
                id: 'tc-102-1',
                tool: 'EditFile',
                status: 'done',
                title: 'apple/KotoiOS/Views/ApprovalSheetView.swift (+44 -10)',
                detail: '接入 GlassEffectContainer 与 .presentationDetents([.medium, .large])',
              },
              {
                id: 'tc-102-2',
                tool: 'EditFile',
                status: 'done',
                title: 'apple/KotoDesign/Sources/GlassTokens.swift (+12 -2)',
                detail: '补充 #1680F3 强调色 token 与 28pt Sheet 圆角常量',
              },
            ],
          },
          {
            id: 't23',
            role: 'assistant',
            time: '15:07',
            text: '接下来准备在 iPhone 16 Pro 模拟器上运行 `KotoCore` 单元测试并清理旧的 `.build/tmp-cache` 目录。因为命令包含删除目录，受 `approval-required` 策略约束，需要你确认放行：',
            approvalId: 'rr-402',
            toolCalls: [
              {
                id: 'tc-102-3',
                tool: 'Bash',
                status: 'waiting',
                title: 'xcodebuild test -scheme KotoCore && rm -rf .build/tmp-cache',
                detail: '等待人工审批 RuntimeRequest (rr-402)',
              },
            ],
          },
        ],
        diffs: [
          {
            path: 'apple/KotoiOS/Views/ApprovalSheetView.swift',
            add: 44,
            del: 10,
            hunks: [
              '@@ -31,6 +31,14 @@ var body: some View {',
              '   VStack(spacing: 14) {',
              '+    GlassEffectContainer(spacing: 10) {',
              '+      ApprovalActionBar(proposal: proposal)',
              '+        .glassEffect(.regular.interactive(), in: .capsule)',
              '+    }',
              '   }',
              '+  .presentationDetents([.medium, .large])',
              '+  .presentationBackgroundInteraction(.enabled(upThrough: .medium))',
            ],
          },
          {
            path: 'apple/KotoDesign/Sources/GlassTokens.swift',
            add: 12,
            del: 2,
            hunks: [
              '@@ -8,2 +8,12 @@ public enum KotoGlass {',
              '+  public static let accentHex = "#1680F3"',
              '+  public static let sheetCornerRadius: CGFloat = 28',
            ],
          },
        ],
      },
      {
        id: 'cs-103',
        title: 'Hub WSS 重连退避与 seq 增量补齐测试',
        project: 'Koto',
        machineId: 'mac-studio',
        harness: 'Cursor ACP',
        model: 'Claude Sonnet 4.6',
        thinkingLevel: 'Medium',
        availableModels: ['Auto', 'Claude Sonnet 4.6', 'Gemini 2.5 Pro'],
        origin: 'mind',
        status: 'done',
        branch: 'fix/wss-reconnect-seq',
        worktree: 'worktrees/koto/wss-reconnect',
        runtimeMode: 'auto-accept-edits',
        interactionMode: 'default',
        supportsSteer: false,
        updatedAt: '32 分钟前',
        liveSummary: '已完成：全部 14 项断线重连集成测试通过。',
        diffStats: { files: 2, add: 63, del: 9 },
        stream: [
          {
            id: 't31',
            role: 'user',
            origin: 'mind',
            time: '14:28',
            text: '为 WssOutboundAdapter 的重连退避加入随机抖动，并补齐断线后按 lastSeq 增量回放的集成测试。',
          },
          {
            id: 't32',
            role: 'assistant',
            time: '14:35',
            text: '已在 `scheduleReconnect()` 中加入 0–250ms 随机抖动并在重连握手时携带 `lastSeq`。`@koto/transport` 全部 14 项集成测试均已通过，可以随时审阅 Diff 或合并。',
            toolCalls: [
              {
                id: 'tc-103-1',
                tool: 'EditFile',
                status: 'done',
                title: 'packages/transport/src/wss-outbound.ts (+38 -9)',
                detail: '新增随机 jitter 与 lastSeq 断线续传参数',
              },
              {
                id: 'tc-103-2',
                tool: 'Shell',
                status: 'done',
                title: 'pnpm --filter @koto/transport test',
                detail: '14 passed (0 failed)',
              },
            ],
          },
        ],
        diffs: [
          {
            path: 'packages/transport/src/wss-outbound.ts',
            add: 38,
            del: 9,
            hunks: [
              '@@ -91,4 +91,9 @@ private scheduleReconnect() {',
              '+  const jitter = Math.random() * 250;',
              '+  this.reconnectTimer = setTimeout(() => this.connect(this.lastSeq), delay + jitter);',
            ],
          },
        ],
      },
    ],

    // UI transient state
    ui: {
      // Variant A
      aView: 'mind', // mind | task | session
      aDrawerOpen: false,
      // Variant B
      bTab: 'mind', // mind | task | sessions
      bMachineFilter: 'all',
      // Variant C
      cMindSheetOpen: false,
      // Shared detail states
      activeSessionId: 'cs-101',
      sessionSubTab: 'stream', // stream | diff
      sessionSettingsOpen: false,
      expandedDiffFiles: { 'scripts/codegen-swift.ts': true, 'apple/KotoiOS/Views/ApprovalSheetView.swift': true },
      expandedToolCalls: { 'tc-101-3': true, 'tc-102-3': true },
      taskFilter: 'all', // all | review | research | todo | done
      mindDraft: '',
      mindAttachedTask: null,
      sessionDraft: '',
      activeApprovalSheetId: null, // approval id or 'stack'
      approvalDraftInstruction: '',
      approvalDraftRuntime: null,
      approvalDraftInteraction: null,
      runtimeDeclineNote: '',
      showDoneSessions: false,
      toast: null,
      lastAction: '初始化原型状态',
    },
  };
};
