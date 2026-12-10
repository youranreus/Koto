/* ==========================================================================
   Koto macOS Client UI Prototype v2 — Domain Dataset (Converged Layout)
   Status-grouped ADE sessions + Mind (PA) + Task Kanban + Info HUD + Utility Views
   ========================================================================== */

window.KOTO_INITIAL_STATE = function createInitialState() {
  return {
    // Prototype Variant:
    // A: 严格按图 1-4（顶单张 Mind 大卡，Task 内嵌 Mind 右抽屉，Grok 实色侧栏）
    // B: 侧栏顶「Mind 大卡 + Task 独立入口」并列（验证 Task 一级导航）
    // C: macOS 26 浮动玻璃侧栏 + 轻量浮层模式（对比侧栏玻璃化观感）
    variant: 'A',
    theme: 'light',
    sidebarMaterial: 'solid', // 'solid' | 'glass'

    // Active Surface
    activeSurface: 'mind', // 'mind' | 'session' | 'tasks' | 'prs' | 'issues' | 'usage'
    activeCodingSessionId: 'cs-1',
    searchQuery: '',
    completedExpanded: false,

    // Mind Drawer (Pic 4: clicked top Liquid Glass Mind pill)
    mindDrawerOpen: false,
    mindDrawerTab: 'activity', // 'activity' | 'tasks' | 'memory'

    // ADE Right Controls (Pic 2 #5, #6 & Pic 3 top-right Liquid Glass group)
    infoHudOpen: true,        // Pic 2 #5 floating Liquid Glass Project/Session Info card
    bottomTerminalOpen: false,// Pic 3 middle toggle (bottom PTY drawer)
    rightPanelOpen: false,    // Pic 2 #6 right Workbench sidebar (Diff / Terminal / Files / Launcher)
    rightPanelTab: 'launcher',// 'launcher' | 'diff' | 'terminal' | 'files'
    diffMode: 'split',        // 'split' | 'unified'

    // Customizable Sidebar & HUD Preferences (Pic 2 #1 & #5 Settings!)
    prefs: {
      groupBy: 'status',      // 'status' (需关注/进行中/空闲) | 'machine'
      showMachine: true,
      showHarness: true,
      showBranch: false,
      showMindBadge: true,
      showTelemetry: true,    // Pic 2 #5: 机器性能可配置开关 (CPU/内存/磁盘)
      showQuotas: true
    },

    // Drafts & Chips
    mindDraft: '',
    mindChips: [],
    adeDraft: '',
    adeChips: [],
    panicStopped: false,
    modal: null, // null | { type: 'settings' } | { type: 'handoff', sessionId } | { type: 'state-debug' }

    // Machines
    machines: [
      {
        id: 'mac-local',
        name: 'REUSZENG-MBP',
        label: '本机回环',
        online: true,
        policyCeiling: 'auto-dispatch',
        mindMaxRuntimeMode: 'auto-accept-edits',
        cpu: 32,
        memUsed: '26.8 GB',
        memTotal: '36.0 GB',
        diskUsed: '541 GB',
        diskTotal: '926 GB'
      },
      {
        id: 'mac-work',
        name: 'WORK-MACSTUDIO',
        label: 'Hub WSS',
        online: true,
        policyCeiling: 'approve-required',
        mindMaxRuntimeMode: 'approval-required',
        cpu: 18,
        memUsed: '31.2 GB',
        memTotal: '64.0 GB',
        diskUsed: '412 GB',
        diskTotal: '1 TB'
      },
      {
        id: 'mac-cloud',
        name: 'CLOUD-DEV-SG',
        label: 'Hub WSS',
        online: false,
        policyCeiling: 'read-only',
        mindMaxRuntimeMode: 'approval-required',
        cpu: 0,
        memUsed: '—',
        memTotal: '16.0 GB',
        diskUsed: '68 GB',
        diskTotal: '200 GB'
      }
    ],

    // Projects
    projects: [
      {
        id: 'proj-koto',
        name: 'Koto',
        abbr: 'KO',
        color: '#E11D48',
        machineId: 'mac-local',
        rootPath: '~/Code/Projects/Koto',
        worktrees: [
          { id: 'wt-main', name: 'master', path: '~/Code/Projects/Koto' },
          { id: 'wt-ws', name: 'feat/ws-reconnect', path: '~/.koto/worktrees/koto/feat-ws-reconnect' }
        ]
      },
      {
        id: 'proj-billing',
        name: 'billing-gw',
        abbr: 'BG',
        color: '#2563EB',
        machineId: 'mac-work',
        rootPath: '~/Work/billing-gateway',
        worktrees: [
          { id: 'wt-b-main', name: 'main', path: '~/Work/billing-gateway' },
          { id: 'wt-b-fix', name: 'fix/idempotency-key', path: '~/.koto/worktrees/billing/fix-idem' }
        ]
      },
      {
        id: 'proj-hub',
        name: 'koto-hub',
        abbr: 'KH',
        color: '#7C3AED',
        machineId: 'mac-cloud',
        rootPath: '/srv/koto-hub',
        worktrees: [
          { id: 'wt-c-main', name: 'main', path: '/srv/koto-hub' }
        ]
      }
    ],

    // ADE Coding Sessions (grouped by status: attention | running | completed)
    codingSessions: [
      {
        id: 'cs-2',
        uri: 'koto://machine/mac-work/project/proj-billing/session/cs-2',
        title: '排查支付回调幂等键并发竞态',
        projectId: 'proj-billing',
        machineId: 'mac-work',
        worktreeId: 'wt-b-fix',
        branch: 'fix/idempotency-key',
        harness: 'Codex',
        harnessIcon: '⌘',
        runtimeMode: 'approval-required',
        interactionMode: 'plan',
        origin: 'mind',
        controller: 'mind',
        bucket: 'attention', // 'attention' | 'running' | 'completed'
        attentionReason: '待审批',
        updatedAt: '8 分钟',
        additions: 9,
        deletions: 3,
        contextUsed: '54k / 200k',
        contextPct: 27,
        todosDone: 2,
        todosTotal: 3,
        messages: [
          { role: 'human', text: '先按 Plan 模式检查 `callback_handler.ts` 的 Redis 锁粒度，给出最小修复方案，先不要改迁移脚本。' },
          { role: 'harness', text: '发现 `SETNX` 过期时间（5s）短于偶发慢查询（7.2s）导致并发重入。建议改为数据库唯一约束 `(merchant_id, idempotency_key)` 兜底，并把锁续期逻辑收口到事务外。当前有一条来自 Mind 的补单测提案等待你确认。' }
        ],
        files: [
          { path: 'src/webhook/callback_handler.ts', status: 'M', staged: false, additions: 9, deletions: 3 }
        ],
        diffs: [
          {
            file: 'src/webhook/callback_handler.ts',
            staged: false,
            hunks: [
              { lnOld: 88, lnNew: 88, type: 'ctx', text: '  const lock = await redis.set(key, reqId, "NX", "PX", 5000);' },
              { lnOld: 89, lnNew: null, type: 'del', text: '  if (!lock) return { status: "duplicate" };' },
              { lnOld: null, lnNew: 89, type: 'add', text: '  if (!lock) return { status: "in_flight", retryAfterMs: 1200 };' },
              { lnOld: null, lnNew: 90, type: 'add', text: '  // DB unique index guarantees strict once-only commit' }
            ]
          }
        ],
        terminalLog: ['$ git status -sb', '## fix/idempotency-key', ' M src/webhook/callback_handler.ts']
      },
      {
        id: 'cs-1',
        uri: 'koto://machine/mac-local/project/proj-koto/session/cs-1',
        title: 'macOS 桌面端 ADE 与 Mind 融合布局及交互',
        projectId: 'proj-koto',
        machineId: 'mac-local',
        worktreeId: 'wt-ws',
        branch: 'feat/ws-reconnect',
        harness: 'Claude Code',
        harnessIcon: '▲',
        runtimeMode: 'auto-accept-edits',
        interactionMode: 'default',
        origin: 'mind',
        controller: 'mind',
        bucket: 'running',
        attentionReason: null,
        updatedAt: '58 分钟',
        additions: 42,
        deletions: 4,
        contextUsed: '83k / 1m',
        contextPct: 18,
        todosDone: 4,
        todosTotal: 4,
        messages: [
          { role: 'mind', text: '由 Mind 派发：在 `feat/ws-reconnect` worktree 中实现 `WssOutboundAdapter` 的指数退避重连，并在重连后携带 `lastAckSeq` 拉取增量事件。' },
          { role: 'harness', text: '已定位 `packages/transport/src/wss-outbound.ts` 与 `backoff.ts`。正在补充抖动退避（base 500ms, cap 30s）并在 `onOpen` 阶段发送 `sync.resume { lastAckSeq }`。你可以打开右侧 Diff 面板做行级审阅，或直接点信息浮层里的「我来接管」。' }
        ],
        files: [
          { path: 'packages/transport/src/wss-outbound.ts', status: 'M', staged: false, additions: 18, deletions: 4 },
          { path: 'packages/transport/src/backoff.ts', status: 'A', staged: true, additions: 24, deletions: 0 }
        ],
        diffs: [
          {
            file: 'packages/transport/src/wss-outbound.ts',
            staged: false,
            hunks: [
              { lnOld: 41, lnNew: 41, type: 'ctx', text: '  private async handleSocketClose(code: number) {' },
              { lnOld: 42, lnNew: null, type: 'del', text: '    setTimeout(() => this.connect(), 3000);' },
              { lnOld: null, lnNew: 42, type: 'add', text: '    const delayMs = this.backoff.nextDelayMs();' },
              { lnOld: null, lnNew: 43, type: 'add', text: '    this.reconnectTimer = setTimeout(() => this.connect({ resumeFromSeq: this.lastAckSeq }), delayMs);' },
              { lnOld: 43, lnNew: 44, type: 'ctx', text: '  }' }
            ]
          }
        ],
        terminalLog: ['$ pnpm --filter @koto/transport test', ' PASS  src/backoff.test.ts (3 tests) 12ms', ' RUN   src/wss-outbound.test.ts ...']
      },
      {
        id: 'cs-3',
        uri: 'koto://machine/mac-cloud/project/proj-hub/session/cs-3',
        title: 'Caddy TLS 反代与 systemd 守护配置',
        projectId: 'proj-hub',
        machineId: 'mac-cloud',
        worktreeId: 'wt-c-main',
        branch: 'main',
        harness: 'Cursor ACP',
        harnessIcon: '◈',
        runtimeMode: 'approval-required',
        interactionMode: 'default',
        origin: 'human',
        controller: 'human',
        bucket: 'completed',
        attentionReason: null,
        updatedAt: '昨天',
        additions: 4,
        deletions: 1,
        contextUsed: '19k / 200k',
        contextPct: 10,
        todosDone: 3,
        todosTotal: 3,
        messages: [
          { role: 'human', text: '检查 Caddyfile 的 WebSocket flush_interval 配置并输出只读审查摘要。' },
          { role: 'harness', text: '已完成审查：`Caddyfile` 已默认启用 HTTP/1.1 Upgrade 透传，建议显式设置 `transport http { read_timeout 0 }` 防止长连接 60s 空闲断开。' }
        ],
        files: [{ path: 'deploy/Caddyfile', status: 'M', staged: true, additions: 4, deletions: 1 }],
        diffs: [
          {
            file: 'deploy/Caddyfile',
            staged: true,
            hunks: [
              { lnOld: 12, lnNew: 12, type: 'ctx', text: '  reverse_proxy 127.0.0.1:8787 {' },
              { lnOld: null, lnNew: 13, type: 'add', text: '    transport http { read_timeout 0 }' },
              { lnOld: 13, lnNew: 14, type: 'ctx', text: '  }' }
            ]
          }
        ],
        terminalLog: ['[CLOUD-DEV-SG 当前离线 — 仅展示 Hub 缓存的历史转录与 Diff 摘要]']
      },
      {
        id: 'cs-4',
        uri: 'koto://machine/mac-local/project/proj-koto/session/cs-4',
        title: 'ADR-0006 原生 SwiftUI 与 KotoDiffWeb 边界',
        projectId: 'proj-koto',
        machineId: 'mac-local',
        worktreeId: 'wt-main',
        branch: 'master',
        harness: 'Claude Code',
        harnessIcon: '▲',
        runtimeMode: 'auto-accept-edits',
        interactionMode: 'default',
        origin: 'human',
        controller: 'human',
        bucket: 'completed',
        attentionReason: null,
        updatedAt: '2 小时',
        additions: 68,
        deletions: 0,
        contextUsed: '41k / 1m',
        contextPct: 6,
        todosDone: 2,
        todosTotal: 2,
        messages: [
          { role: 'human', text: '汇总 ADR-0006 并提交到 docs/adr/' },
          { role: 'harness', text: '已写入 `docs/adr/0006-native-swiftui-client-and-shared-apple-core.md` 并同步更新总图。' }
        ],
        files: [],
        diffs: [],
        terminalLog: ['$ git log -1 --oneline', 'a92d14e docs: add ADR-0006 native SwiftUI client']
      }
    ],

    // Mind (PA) Conversation (Pic 1)
    mindName: '小R',
    mindMessages: [
      {
        role: 'mind',
        text: '我看了一圈所有 Machine：本机 REUSZENG-MBP 上我派发的「WSS 断线重连」已经改完 2 个文件，正跑单测；公司机 WORK-MACSTUDIO 上的支付幂等键排查处于待审批状态。',
        links: [{ label: 'REUSZENG-MBP · Koto / WSS 断线重连', sessionId: 'cs-1' }]
      },
      {
        role: 'mind',
        text: '另外我夜间自主研究完了 @pierre/diffs 的大文件内存基线，记在了 Task 看板里。公司机策略上限是 approve-required，下面这条补单测的 Dispatch Proposal 需要你点一下批准：',
        proposalId: 'prop-1'
      }
    ],

    // Dispatch Proposal
    proposals: [
      {
        id: 'prop-1',
        status: 'pending',
        action: 'continue_coding_session',
        targetMachineId: 'mac-work',
        targetProjectId: 'proj-billing',
        targetSessionId: 'cs-2',
        harness: 'Codex',
        worktreeLabel: 'fix/idempotency-key (1 dirty)',
        ttlText: '14:22 后过期',
        runtimeMode: 'approval-required',
        interactionMode: 'default',
        prompt: '基于上一轮 Plan，在 src/webhook/callback_handler.test.ts 中补充并发重入与慢查询超时 2 条单测，不触碰数据库迁移。'
      }
    ],

    // Mind Tasks (Autonomous Research + Personal Review/Todo)
    tasks: [
      {
        id: 'task-1',
        column: 'research',
        tag: '自主研究',
        title: '@pierre/diffs 5,000 行大文件虚拟滚动基线',
        desc: 'WKWebView 峰值内存 48MB，建议默认按文件懒挂载。',
        linkedSessionId: null
      },
      {
        id: 'task-2',
        column: 'review',
        tag: '待复查',
        title: '复查 Koto WSS 断线重连 Diff 并决定是否接管',
        desc: 'Mind 派发至 REUSZENG-MBP 的会话已有 2 个文件改动。',
        linkedSessionId: 'cs-1'
      },
      {
        id: 'task-3',
        column: 'todo',
        tag: '待审批',
        title: '审批 WORK-MACSTUDIO 补单测提案',
        desc: '存在 1 条待审批 Dispatch Proposal（14 分钟后过期）。',
        linkedSessionId: 'cs-2'
      }
    ],

    // Utility views (Pic 2 #3: PR / Issue / Usage)
    prs: [
      { id: '#18', repo: 'youranreus/Koto', title: 'feat(transport): add jittered backoff & seq resume', status: 'Open', checks: 'Passing', sessionId: 'cs-1' },
      { id: '#42', repo: 'work/billing-gateway', title: 'fix(webhook): guard idempotency race condition', status: 'Draft', checks: 'Pending', sessionId: 'cs-2' }
    ],
    issues: [
      { id: '#12', repo: 'youranreus/Koto', title: '探索 macOS 桌面端 ADE 与 Mind 融合布局及核心交互', label: 'wayfinder:prototype', sessionId: 'cs-1' },
      { id: '#13', repo: 'youranreus/Koto', title: '探索 iOS 移动端 Liquid Glass 下的 Mind、Task 看板与远程监看交互', label: 'wayfinder:prototype', sessionId: null },
      { id: '#16', repo: 'youranreus/Koto', title: '确定端到端通信协议细节与实时同步机制', label: 'wayfinder:grilling', sessionId: null }
    ],
    quotas: [
      { name: 'Claude Code · 5h', pct: 92 },
      { name: 'Codex · Weekly', pct: 84 },
      { name: 'Gemini / ACP', pct: 96 }
    ]
  };
};
