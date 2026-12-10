/**
 * PROTOTYPE — THROWAWAY CODE (Issue #13: iOS Liquid Glass Interactive Prototype)
 * Implements Variant A, Variant B, Variant C with shared in-memory state,
 * Lock Screen APNs simulation, Approval Sheet, Task -> Mind handoff,
 * and Live Coding Session Stream + Compact Unified Diff.
 */
(function () {
  const VARIANTS = window.KOTO_VARIANTS;
  let state = window.createInitialKotoState();
  let currentVariant = readVariantFromUrl();
  let toastTimer = null;

  const $appRoot = document.getElementById('app-root');
  const $switcher = document.getElementById('prototype-switcher');
  const $stateSurface = document.getElementById('state-surface');
  const $stateSeq = document.getElementById('state-seq');
  const $variantNotes = document.getElementById('variant-notes');
  const $lockscreen = document.getElementById('lockscreen-overlay');
  const $faceidToast = document.getElementById('faceid-toast');
  const $stage = document.getElementById('stage');
  const $themeBtn = document.getElementById('theme-toggle-btn');

  // ---------- URL & Variant Helpers ----------
  function readVariantFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const v = (params.get('variant') || 'A').toUpperCase();
    return VARIANTS.some((x) => x.key === v) ? v : 'A';
  }

  function setVariant(nextKey) {
    currentVariant = nextKey;
    const url = new URL(window.location.href);
    url.searchParams.set('variant', nextKey);
    window.history.replaceState({}, '', url.toString());
    bumpState(`切换原型方案 → Variant ${nextKey}`);
  }

  function cycleVariant(delta) {
    const idx = VARIANTS.findIndex((x) => x.key === currentVariant);
    const nextIdx = (idx + delta + VARIANTS.length) % VARIANTS.length;
    setVariant(VARIANTS[nextIdx].key);
  }

  function bumpState(actionDesc, toastMsg) {
    state.seq += 1;
    state.ui.lastAction = actionDesc;
    if (toastMsg) {
      state.ui.toast = toastMsg;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        state.ui.toast = null;
        render();
      }, 2400);
    }
    render();
  }

  // ---------- Domain Helpers ----------
  function getMachine(id) {
    return state.machines.find((m) => m.id === id);
  }
  function getSession(id) {
    return state.codingSessions.find((s) => s.id === id);
  }
  function getPendingApprovals() {
    return state.approvals.filter((a) => a.status === 'pending');
  }
  function formatTTL(sec) {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  }
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Tick TTL countdown for pending Dispatch Proposals
  setInterval(() => {
    let changed = false;
    state.approvals.forEach((a) => {
      if (a.kind === 'dispatch_proposal' && a.status === 'pending' && a.ttlSeconds > 0) {
        a.ttlSeconds -= 1;
        if (a.ttlSeconds === 0) a.status = 'expired';
        changed = true;
      }
    });
    if (changed && state.ui.activeApprovalSheetId) {
      render();
    }
  }, 1000);

  // ---------- Icons (inline crisp SF-like SVGs) ----------
  const ICON = {
    menu: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M4 7h16M4 12h12M4 17h16"/></svg>`,
    back: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>`,
    send: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`,
    spark: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l2.2 6.2L20 12l-5.8 2.8L12 21l-2.2-6.2L4 12l5.8-2.8L12 3z"/></svg>`,
    kanban: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="10" rx="1.5"/><rect x="17" y="4" width="4" height="13" rx="1.5"/></svg>`,
    terminal: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M8 10l3 2.5L8 15m5 0h3"/></svg>`,
    shield: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l7 3v5c0 5-3.2 8.7-7 10-3.8-1.3-7-5-7-10V6l7-3z"/></svg>`,
    bell: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>`,
    stop: `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>`,
    close: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>`,
    chevron: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>`,
    chevronDown: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`,
    plus: `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
    check: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>`,
    diff: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v7a3.5 3.5 0 0 0 3.5 3.5H15"/><path d="M15 6h2.5A2.5 2.5 0 0 1 20 8.5V15"/></svg>`,
  };

  function harnessGlyphHtml(harness) {
    if (harness === 'Codex') return `<span class="harness-glyph codex">Cx</span>`;
    if (harness === 'Claude Code') return `<span class="harness-glyph claude">C</span>`;
    return `<span class="harness-glyph cursor">Cu</span>`;
  }

  // ---------- Actions ----------
  function openApprovalSheet(idOrStack) {
    const target =
      idOrStack === 'stack'
        ? getPendingApprovals()[0] || state.approvals[0]
        : state.approvals.find((a) => a.id === idOrStack);
    if (!target) return;
    state.ui.activeApprovalSheetId = target.id;
    state.ui.approvalDraftInstruction = target.instruction || '';
    state.ui.approvalDraftRuntime = target.runtimeMode || 'approval-required';
    state.ui.approvalDraftInteraction = target.interactionMode || 'default';
    state.ui.runtimeDeclineNote = '';
    bumpState(`打开审批 Sheet (${target.id})`);
  }

  function closeApprovalSheet() {
    state.ui.activeApprovalSheetId = null;
    bumpState('关闭审批 Sheet');
  }

  function openSession(sessionId) {
    state.ui.activeSessionId = sessionId;
    state.ui.sessionSubTab = 'stream';
    state.ui.aDrawerOpen = false;
    state.ui.cMindSheetOpen = false;
    if (currentVariant === 'A') state.ui.aView = 'session';
    if (currentVariant === 'B') state.ui.bTab = 'session-detail';
    if (currentVariant === 'C') state.ui.cSessionDetailOpen = true;
    bumpState(`打开 Coding Session (${sessionId})`);
  }

  function openTaskAskMind(taskId) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return;
    state.ui.mindAttachedTask = task;
    state.ui.mindDraft = `围绕「${task.title}」展开追问：`;
    state.ui.aDrawerOpen = false;
    if (currentVariant === 'A') state.ui.aView = 'mind';
    if (currentVariant === 'B') state.ui.bTab = 'mind';
    if (currentVariant === 'C') state.ui.cMindSheetOpen = true;
    bumpState(`Task ${task.uri} 一键转入 Mind Session 追问`, `已注入 ${task.uri} 上下文`);
  }

  function toggleTaskDone(taskId) {
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) return;
    task.status = task.status === 'done' ? 'review' : 'done';
    task.due = task.status === 'done' ? '已完成' : '待复查';
    bumpState(`切换 Task ${task.id} 状态 → ${task.status}`, task.status === 'done' ? 'Task 已标记完成' : 'Task 已恢复为待复查');
  }

  function sendMindMessage() {
    const text = (state.ui.mindDraft || '').trim();
    if (!text) return;
    const attached = state.ui.mindAttachedTask;
    state.mindMessages.push({
      id: 'm-' + Date.now(),
      role: 'user',
      time: '刚刚',
      text: attached ? `[引用 ${attached.uri}] ${text}` : text,
    });
    state.ui.mindDraft = '';
    state.ui.mindAttachedTask = null;

    // Immediate prototype reply
    state.mindMessages.push({
      id: 'm-' + (Date.now() + 1),
      role: 'assistant',
      time: '刚刚',
      text: attached
        ? `已载入 **Task**「${attached.title}」（\`${attached.uri}\`）的完整研究摘要与评论上下文。建议先在 iOS 端收敛审批 Sheet 的 detent 高度，再决定是否派发 Coding Session 修改 \`ApprovalSheetView.swift\`。`
        : '收到。我已结合当前 3 台 Machine 的最新态势整理了下一步建议；如需我跨机派发修改，请告诉我目标 Machine 与分支。',
      chips: attached ? [{ type: 'session', id: 'cs-102', label: 'MBP-Work · ApprovalSheetView' }] : [],
    });
    bumpState('发送 Mind Session 消息');
  }

  function approveDispatchProposal(id) {
    const a = state.approvals.find((x) => x.id === id);
    if (!a) return;
    const machine = getMachine(a.machineId);
    if (state.panicStopActive) {
      bumpState('拒绝批准：Panic Stop 生效中', 'Panic Stop 生效中，已锁定 read-only');
      return;
    }
    if (!machine || !machine.online) {
      bumpState(`批准被拒：目标 Machine ${a.machineId} 离线`, '目标 Machine 已离线，按 ADR-0005 直接拒单');
      return;
    }
    a.instruction = state.ui.approvalDraftInstruction || a.instruction;
    a.runtimeMode = state.ui.approvalDraftRuntime || a.runtimeMode;
    a.interactionMode = state.ui.approvalDraftInteraction || a.interactionMode;
    a.status = 'approved';

    const sess = getSession(a.sessionId);
    if (sess) {
      sess.status = 'running';
      sess.runtimeMode = a.runtimeMode;
      sess.interactionMode = a.interactionMode;
      sess.updatedAt = '刚刚';
      sess.liveSummary = `已批准 Mind 派发（${a.runtimeMode}）：正在执行续写指令…`;
      sess.stream.push({
        id: 'st-' + Date.now(),
        role: 'user',
        origin: 'mind',
        time: '刚刚',
        text: a.instruction,
      });
      sess.stream.push({
        id: 'st-' + (Date.now() + 1),
        role: 'assistant',
        time: '刚刚',
        streaming: true,
        text: `已收到经你批准的 Mind 续写指令（\`${a.runtimeMode}\` · \`${a.interactionMode}\`），正在目标 Worktree 中继续执行…`,
        toolCalls: [
          {
            id: 'tc-dp-' + Date.now(),
            tool: 'MindDispatch',
            status: 'running',
            title: `${a.harness} · 执行续写回合`,
            detail: a.instruction,
          },
        ],
      });
    }
    state.ui.activeApprovalSheetId = null;
    bumpState(`批准 Dispatch Proposal ${a.id} → ${machine.name}`, `已派发至 ${machine.name}（多端已同步收起）`);
  }

  function declineApproval(id, customNote) {
    const a = state.approvals.find((x) => x.id === id);
    if (!a) return;
    a.status = 'declined';
    if (customNote) a.declineNote = customNote;
    const sess = getSession(a.sessionId);
    if (sess && a.kind === 'runtime_request') {
      sess.status = 'running';
      sess.liveSummary = customNote ? `已拒绝工具调用并补充指令：${customNote}` : '已拒绝该高风险工具调用，等待 Harness 调整方案';
      sess.stream.push({
        id: 'st-' + Date.now(),
        role: 'user',
        origin: 'human',
        time: '刚刚',
        text: customNote ? `拒绝执行该命令，补充要求：${customNote}` : '拒绝执行该高风险 Shell 命令，请换一个更安全的验证方式。',
      });
      sess.stream.push({
        id: 'st-' + (Date.now() + 1),
        role: 'assistant',
        time: '刚刚',
        text: customNote
          ? `明白，已取消该命令并按你的要求调整：「${customNote}」。我将只执行安全范围内的测试步骤。`
          : '明白，已取消该高风险 Shell 命令。我可以改为只运行只读单测而不删除缓存目录。',
      });
    }
    state.ui.activeApprovalSheetId = null;
    bumpState(`拒绝审批 ${a.id}`, customNote ? '已拒绝并发送补充指令' : '已拒绝该审批单');
  }

  function approveRuntimeRequest(id, scope) {
    const a = state.approvals.find((x) => x.id === id);
    if (!a) return;
    const machine = getMachine(a.machineId);
    if (!machine || !machine.online) {
      bumpState(`批准失败：${a.machineId} 离线`, '目标 Machine 离线，无法放行');
      return;
    }
    a.status = 'approved';
    a.approvedScope = scope;
    const sess = getSession(a.sessionId);
    if (sess) {
      sess.status = 'running';
      sess.updatedAt = '刚刚';
      sess.liveSummary = `已放行 ${a.toolName}（${scope === 'session' ? '本会话允许' : '仅本次'}），正在运行 xcodebuild test…`;
      sess.stream.push({
        id: 'st-' + Date.now(),
        role: 'assistant',
        time: '刚刚',
        streaming: true,
        text: `已获得放行（${scope === 'session' ? '本会话允许' : '仅本次允许'}），正在运行 \`KotoCore\` 单元测试并清理缓存…`,
        toolCalls: [
          {
            id: 'tc-rr-' + Date.now(),
            tool: a.toolName,
            status: 'running',
            title: a.command,
            detail: 'Test Suite KotoCoreTests started on iPhone 16 Pro Simulator…',
          },
        ],
      });
    }
    state.ui.activeApprovalSheetId = null;
    bumpState(`批准 RuntimeRequest ${a.id} (${scope})`, '已放行工具调用，正在流式回传进度');
  }

  function sendSessionIntervention(sessionId) {
    const text = (state.ui.sessionDraft || '').trim();
    if (!text) return;
    const sess = getSession(sessionId);
    if (!sess) return;
    const machine = getMachine(sess.machineId);
    if (!machine || !machine.online) {
      bumpState('干预失败：目标 Machine 离线', '目标 Machine 离线，仅可只读浏览');
      return;
    }
    const modeLabel = sess.supportsSteer ? 'Steer 实时注入' : '排队为下一轮';
    sess.stream.push({
      id: 'st-' + Date.now(),
      role: 'user',
      origin: 'human',
      time: '刚刚',
      text,
    });
    sess.stream.push({
      id: 'st-' + (Date.now() + 1),
      role: 'assistant',
      time: '刚刚',
      streaming: true,
      text: sess.supportsSteer
        ? `收到（已通过 Steer 实时注入当前回合）。我将立即按「${text}」调整当前实现并刷新 Diff。`
        : `收到（当前 Harness 不支持中途 Steer，已自动排队为下一轮）。待本轮收敛后立刻执行。`,
    });
    sess.liveSummary = `${modeLabel}：${text}`;
    sess.status = 'running';
    sess.updatedAt = '刚刚';
    state.ui.sessionDraft = '';
    bumpState(`向 ${sess.id} 发送轻量干预 (${modeLabel})`, `已通过 ${modeLabel} 发送指令`);
  }

  function interruptSession(sessionId) {
    const sess = getSession(sessionId);
    if (!sess) return;
    sess.status = 'attention';
    sess.liveSummary = '已被用户在移动端强制中断（interrupted）';
    sess.stream.push({
      id: 'st-' + Date.now(),
      role: 'assistant',
      time: '刚刚',
      text: '已收到来自 iOS Client 的强制中断指令（`interrupt_coding_session`），当前执行回合已安全停止，工作区改动已保留供你检查。',
    });
    bumpState(`中断 Coding Session ${sess.id}`, '已发送强制中断指令');
  }

  function handoffSessionToMind(sessionId) {
    const sess = getSession(sessionId);
    if (!sess) return;
    state.ui.mindDraft = `请接手并总结 ${sess.project} (${sess.branch}) 的当前进度与 Diff 风险：`;
    if (currentVariant === 'A') state.ui.aView = 'mind';
    if (currentVariant === 'B') state.ui.bTab = 'mind';
    if (currentVariant === 'C') {
      state.ui.cSessionDetailOpen = false;
      state.ui.cMindSheetOpen = true;
    }
    bumpState(`交回 Mind 接管 ${sess.id}`, '已切回 Mind 并带入会话上下文');
  }

  function triggerPanicStop() {
    state.panicStopActive = !state.panicStopActive;
    if (state.panicStopActive) {
      state.approvals.forEach((a) => {
        if (a.status === 'pending') a.status = 'expired';
      });
      state.codingSessions.forEach((s) => {
        if (s.origin === 'mind' && s.status === 'running') {
          s.status = 'attention';
          s.liveSummary = 'Panic Stop 已强制中断并锁定全局 read-only';
        }
      });
      bumpState('触发全局 Panic Stop 熔断', 'Panic Stop 已生效：全部待批提案作废，已锁 read-only');
    } else {
      bumpState('解除 Panic Stop 锁定', '已解除 Panic Stop（各 Machine 恢复 localCeiling）');
    }
  }

  function pushSimulatedStreamTick() {
    const sess = getSession('cs-101');
    if (!sess) return;
    const stepNo = sess.stream.length + 1;
    // Mark previous streaming turn as done
    sess.stream.forEach((t) => {
      if (t.streaming) t.streaming = false;
      (t.toolCalls || []).forEach((tc) => {
        if (tc.status === 'running') tc.status = 'done';
      });
    });
    sess.stream.push({
      id: 'st-tick-' + Date.now(),
      role: 'assistant',
      time: '刚刚',
      text: `验证完成！\`@koto/protocol\` 全部 14 个生成的 Swift 6 结构体均已通过 \`Sendable\` 与零漂移校验（轮次 #${stepNo}），你可以切到 Diff 标签审阅具体改动。`,
      toolCalls: [
        {
          id: 'tc-tick-' + Date.now(),
          tool: 'Shell',
          status: 'done',
          title: `pnpm --filter @koto/protocol codegen:check`,
          detail: '0 schema drift detected across 14 Swift 6 Sendable structs.',
        },
      ],
    });
    sess.diffStats.add += 6;
    sess.diffs[0].add += 6;
    sess.diffs[0].hunks.push('+  // verified zero-drift against Zod v4 JSON Schema');
    sess.liveSummary = `最新进展：codegen:check 零漂移通过（+${sess.diffStats.add} / -${sess.diffStats.del}）`;
    sess.updatedAt = '刚刚';
    bumpState('模拟推送实时流式工具进展与 Diff 增量', 'Mac Studio 推入新流式进展');
  }

  function toggleMacStudioOffline() {
    const m = getMachine('mac-studio');
    if (!m) return;
    m.online = !m.online;
    bumpState(`切换 Mac Studio → ${m.online ? '在线' : '离线'}`, `Mac Studio 已切换为${m.online ? '在线' : '离线'}`);
  }

  // ---------- Lock Screen APNs Simulation ----------
  function showLockScreenAPNs(kind) {
    let target = state.approvals.find((a) => a.kind === kind && a.status === 'pending');
    if (!target) {
      // Re-open one for demo convenience
      target = state.approvals.find((a) => a.kind === kind);
      if (target) {
        target.status = 'pending';
        if (target.kind === 'dispatch_proposal') target.ttlSeconds = 880;
      }
    }
    if (!target) return;
    const machine = getMachine(target.machineId);
    const isDispatch = target.kind === 'dispatch_proposal';

    $lockscreen.innerHTML = `
      <div class="ls-clock">
        <div class="ls-date">12月10日 星期四</div>
        <div class="ls-time">15:08</div>
      </div>
      <div class="ls-notif-card">
        <div class="ls-notif-head">
          <span><strong>Koto</strong> · ${isDispatch ? 'Dispatch Proposal 待审批' : 'Harness 高危审批'}</span>
          <span>现在</span>
        </div>
        <div class="ls-notif-title">${esc(target.title)}</div>
        <div class="ls-notif-body">
          目标：${esc(machine ? machine.name : target.machineId)} / ${esc(target.project)} (${esc(target.harness)})
        </div>
        <div class="ls-policy-note">
          安全基线（ADR-0005）：锁屏通知不提供一键批准，须 Face ID 解锁进端核对指令全文后放行。
        </div>
        <div class="ls-actions">
          <button class="btn btn-primary btn-grow" id="ls-open-review" type="button">打开审阅 (Face ID)</button>
          <button class="btn btn-danger-soft" id="ls-decline" type="button">拒绝</button>
        </div>
      </div>
    `;
    $lockscreen.classList.remove('hidden');

    document.getElementById('ls-open-review').onclick = () => {
      $lockscreen.classList.add('hidden');
      $faceidToast.classList.remove('hidden');
      setTimeout(() => $faceidToast.classList.add('hidden'), 1300);
      openApprovalSheet(target.id);
    };
    document.getElementById('ls-decline').onclick = () => {
      $lockscreen.classList.add('hidden');
      declineApproval(target.id, '锁屏快捷拒绝');
    };
  }

  // ---------- Reusable Sub-Renderers ----------
  function renderPanicBanner() {
    if (!state.panicStopActive) return '';
    return `
      <div class="panic-banner">
        <span><strong>Panic Stop 生效中</strong>：全部跨机写操作已锁死 read-only。</span>
        <button class="btn btn-sm btn-danger" data-action="panic-toggle" type="button">解除</button>
      </div>
    `;
  }

  function renderMindMessagesHtml() {
    return `
      <div class="mind-stream">
        ${state.mindMessages
          .map((m) => {
            const proposal = m.approvalId ? state.approvals.find((a) => a.id === m.approvalId) : null;
            return `
              <div class="msg-row ${m.role}">
                <div class="msg-bubble">${esc(m.text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/`(.+?)`/g, '<code style="font-family:var(--font-mono);font-size:12px;">$1</code>')}</div>
                ${
                  m.chips && m.chips.length
                    ? `<div class="chip-row">
                        ${m.chips
                          .map((c) =>
                            c.type === 'session'
                              ? `<button class="ref-chip" data-action="open-session" data-id="${c.id}" type="button"><span class="chip-tag">Session</span>${esc(c.label)}</button>`
                              : `<button class="ref-chip" data-action="ask-task" data-id="${c.id}" type="button"><span class="chip-tag">Task</span>${esc(c.label)}</button>`
                          )
                          .join('')}
                      </div>`
                    : ''
                }
                ${proposal ? renderInlineApprovalCard(proposal) : ''}
                <div class="msg-meta">${m.role === 'assistant' ? 'Mind · ' : ''}${esc(m.time)}</div>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  }

  function renderInlineApprovalCard(a) {
    const machine = getMachine(a.machineId);
    const statusMap = {
      pending: `<span class="pill-tag amber">待审批 · ${a.ttlSeconds ? formatTTL(a.ttlSeconds) : '阻塞中'}</span>`,
      approved: `<span class="pill-tag green">已批准派发</span>`,
      declined: `<span class="pill-tag red">已拒绝</span>`,
      expired: `<span class="pill-tag gray">已失效</span>`,
    };
    return `
      <div class="inline-proposal-card">
        <div class="ipc-top">
          <span class="pill-tag blue">${a.kind === 'dispatch_proposal' ? 'Dispatch Proposal' : 'RuntimeRequest'}</span>
          ${statusMap[a.status] || ''}
        </div>
        <div class="ipc-title">${esc(a.title)}</div>
        <div class="ipc-meta">
          <span class="status-dot ${machine && machine.online ? 'online' : 'offline'}"></span>
          ${esc(machine ? machine.name : a.machineId)} · ${esc(a.project)} (${esc(a.branch)}) · ${esc(a.harness)}
        </div>
        ${
          a.status === 'pending'
            ? `<div class="ipc-actions">
                <button class="btn btn-primary btn-sm btn-grow" data-action="open-approval" data-id="${a.id}" type="button">审阅并定档</button>
                <button class="btn btn-soft btn-sm" data-action="quick-decline" data-id="${a.id}" type="button">拒绝</button>
              </div>`
            : `<button class="btn btn-soft btn-sm" data-action="open-session" data-id="${a.sessionId}" type="button">查看对应 Coding Session →</button>`
        }
      </div>
    `;
  }

  function renderMindComposerHtml(extraClass = '') {
    const attached = state.ui.mindAttachedTask;
    return `
      <div class="composer-dock ${extraClass}">
        ${
          attached
            ? `<div class="attached-context-pill lg-pill">
                <span>📎 ${esc(attached.uri)}</span>
                <button data-action="clear-task-attach" type="button" aria-label="移除引用">×</button>
              </div>`
            : ''
        }
        <div class="composer-bar lg-pill">
          <input
            class="composer-input"
            id="mind-composer-input"
            type="text"
            placeholder="问 Mind，或跨机指挥你的 Coding Sessions…"
            value="${esc(state.ui.mindDraft)}"
          />
          <button class="composer-send" id="mind-send-btn" type="button" aria-label="发送">${ICON.send}</button>
        </div>
      </div>
    `;
  }

  function renderTaskBoardHtml() {
    const filters = [
      { key: 'all', label: '全部' },
      { key: 'review', label: '待复查' },
      { key: 'research', label: '自主研究' },
      { key: 'todo', label: '个人待办' },
      { key: 'done', label: '已完成' },
    ];
    const list = state.tasks.filter((t) => state.ui.taskFilter === 'all' || t.status === state.ui.taskFilter);
    const statusBadge = {
      review: '<span class="pill-tag amber">待复查</span>',
      research: '<span class="pill-tag purple">自主研究</span>',
      todo: '<span class="pill-tag blue">个人待办</span>',
      done: '<span class="pill-tag green">已完成</span>',
    };

    return `
      <div class="filter-strip">
        ${filters
          .map(
            (f) => `<button class="filter-chip ${state.ui.taskFilter === f.key ? 'active' : ''}" data-action="task-filter" data-key="${f.key}" type="button">${f.label}</button>`
          )
          .join('')}
      </div>
      <div class="card-stack">
        ${list
          .map(
            (t) => `
          <div class="solid-card">
            <div class="task-card-top">
              ${statusBadge[t.status] || ''}
              <span style="font-size:11px;color:var(--ios-text-3);">${esc(t.due)}</span>
            </div>
            <div class="task-title ${t.status === 'done' ? 'done' : ''}">${esc(t.title)}</div>
            <div class="task-summary">${esc(t.summary)}</div>
            <div class="task-footer">
              <span class="task-uri">${esc(t.uri)}</span>
              <div style="display:flex;gap:6px;">
                <button class="btn btn-soft btn-sm" data-action="toggle-task" data-id="${t.id}" type="button">${t.status === 'done' ? '恢复' : '✓ 完成'}</button>
                <button class="btn btn-primary btn-sm" data-action="ask-task" data-id="${t.id}" type="button">转入 Mind 追问</button>
              </div>
            </div>
          </div>
        `
          )
          .join('')}
      </div>
    `;
  }

  function renderSessionCardHtml(s) {
    const m = getMachine(s.machineId);
    const statusDot = s.status === 'attention' ? 'attention' : s.status === 'running' ? 'running' : 'online';
    return `
      <div class="session-card" data-action="open-session" data-id="${s.id}">
        <div class="sc-top">
          <span class="sc-project">
            <span class="status-dot ${m && m.online ? statusDot : 'offline'}"></span>
            ${esc(m ? m.name : s.machineId)} · ${esc(s.project)}
          </span>
          <div style="display:flex;gap:4px;align-items:center;">
            ${s.origin === 'mind' ? '<span class="pill-tag blue">Mind 派发</span>' : ''}
            <span class="pill-tag gray">${esc(s.harness)}</span>
          </div>
        </div>
        <div class="sc-title">${esc(s.title)}</div>
        <div class="sc-live-line">
          <span class="status-dot ${statusDot}"></span>
          <span>${esc(s.liveSummary)}</span>
        </div>
        <div class="sc-bottom">
          <span>${esc(s.branch)} · ${esc(s.updatedAt)}</span>
          <span class="diff-stat-pill">
            <span>${s.diffStats.files} 文件</span>
            <span class="diff-add">+${s.diffStats.add}</span>
            <span class="diff-del">-${s.diffStats.del}</span>
          </span>
        </div>
      </div>
    `;
  }

  function formatProse(text) {
    return esc(text)
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`(.+?)`/g, '<code>$1</code>');
  }

  function renderSessionHeaderHtml(sess, backActionAttrs) {
    const machine = getMachine(sess.machineId);
    const isDiff = state.ui.sessionSubTab === 'diff';
    return `
      <div class="ios-floating-header">
        <div class="cs-header-left">
          <button class="lg-icon-btn" ${backActionAttrs} type="button" aria-label="返回">${ICON.back}</button>
          <div class="cs-header-titles">
            <div class="cs-header-title">${esc(sess.title)}</div>
            <div class="cs-header-sub">${esc(sess.project)} · ${esc(machine ? machine.name : sess.machineId)}${machine && !machine.online ? ' (离线)' : ''}</div>
          </div>
        </div>
        <button class="lg-diff-btn ${isDiff ? 'active' : ''}" data-action="toggle-session-diff" type="button" title="切换简化 Diff">
          ${ICON.diff}
          <span>${isDiff ? '返回对话' : `${sess.diffs.length}`}</span>
        </button>
      </div>
    `;
  }

  function renderSessionDetailContentHtml(sess) {
    if (!sess) return '';
    const isDiff = state.ui.sessionSubTab === 'diff';

    return isDiff
      ? `
          <div style="font-size:11.5px;color:var(--ios-text-3);margin-bottom:10px;">
            简化 Unified Diff（${esc(sess.branch)} · +${sess.diffStats.add} -${sess.diffStats.del}，按文件展开）
          </div>
          ${sess.diffs
            .map((df) => {
              const open = !!state.ui.expandedDiffFiles[df.path];
              return `
                <div class="diff-file-card">
                  <button class="diff-file-head" data-action="toggle-diff-file" data-path="${esc(df.path)}" type="button">
                    <span class="diff-file-path">${open ? '▾' : '▸'} ${esc(df.path)}</span>
                    <span class="diff-stat-pill">
                      <span class="diff-add">+${df.add}</span>
                      <span class="diff-del">-${df.del}</span>
                    </span>
                  </button>
                  ${
                    open
                      ? `<div class="diff-code">${df.hunks
                          .map((line) => {
                            const cls = line.startsWith('@@') ? 'hunk' : line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : '';
                            return `<div class="diff-line ${cls}">${esc(line)}</div>`;
                          })
                          .join('')}</div>`
                      : ''
                  }
                </div>
              `;
            })
            .join('')}
        `
      : `<div class="cs-chat-stream">
          ${sess.stream
            .map((turn) => {
              if (turn.role === 'user') {
                return `
                  <div class="msg-row user">
                    ${turn.origin === 'mind' ? `<span class="cs-origin-tag">✦ 由 Mind 跨机派发</span>` : ''}
                    <div class="msg-bubble">${formatProse(turn.text)}</div>
                    <div class="msg-meta">${esc(turn.time)}</div>
                  </div>
                `;
              }
              const inlineApproval = turn.approvalId
                ? state.approvals.find((a) => a.id === turn.approvalId)
                : null;
              return `
                <div class="msg-row assistant">
                  <div class="cs-assistant-prose">${formatProse(turn.text)}</div>
                  ${
                    turn.toolCalls && turn.toolCalls.length
                      ? `<div class="tool-call-list">
                          ${turn.toolCalls
                            .map((tc) => {
                              const open = !!state.ui.expandedToolCalls[tc.id];
                              const badgeTone =
                                tc.status === 'running' ? 'blue' : tc.status === 'waiting' ? 'amber' : 'gray';
                              const statusIcon =
                                tc.status === 'running' ? '⏳' : tc.status === 'waiting' ? '⚠' : '✓';
                              return `
                                <div class="tool-call-row">
                                  <button class="tool-call-head" data-action="toggle-tool-call" data-id="${tc.id}" type="button">
                                    <span class="tool-call-left">
                                      <span class="pill-tag ${badgeTone}">${statusIcon} ${esc(tc.tool)}</span>
                                      <span class="tool-call-title">${esc(tc.title)}</span>
                                    </span>
                                    <span style="font-size:11px;color:var(--ios-text-3);">${open ? '▾' : '▸'}</span>
                                  </button>
                                  ${open ? `<div class="tool-call-detail">${esc(tc.detail)}</div>` : ''}
                                </div>
                              `;
                            })
                            .join('')}
                        </div>`
                      : ''
                  }
                  ${inlineApproval ? renderInlineApprovalCard(inlineApproval) : ''}
                  ${
                    turn.streaming
                      ? `<div class="streaming-pill"><span class="status-dot running"></span>${esc(sess.harness)} 实时执行中…</div>`
                      : ''
                  }
                  <div class="msg-meta">${esc(sess.harness)} · ${esc(sess.model)} · ${esc(turn.time)}</div>
                </div>
              `;
            })
            .join('')}
        </div>`;
  }

  function renderSessionInterventionBarHtml(sess, extraClass = '') {
    const machine = getMachine(sess.machineId);
    const offline = !machine || !machine.online;
    const hasDraft = (state.ui.sessionDraft || '').trim().length > 0;
    const showStop = !hasDraft && sess.status === 'running' && !offline;

    return `
      <div class="composer-dock ${extraClass}">
        <div class="composer-bar lg-pill">
          <button class="composer-plus-btn" data-action="handoff-mind" data-id="${sess.id}" type="button" title="交回 Mind 接管">${ICON.plus}</button>
          <input
            class="composer-input"
            id="session-composer-input"
            type="text"
            ${offline ? 'disabled' : ''}
            placeholder="${offline ? '目标 Machine 离线，仅只读浏览' : '问点什么，或补充指令…'}"
            value="${esc(state.ui.sessionDraft)}"
          />
          <button class="composer-harness-btn" data-action="open-session-settings" type="button" title="会话设置（模型与运行参数）">
            ${harnessGlyphHtml(sess.harness)}
            ${ICON.chevronDown}
          </button>
          <button
            class="composer-send"
            id="session-action-btn"
            style="${showStop ? 'background:var(--red);' : ''}"
            ${offline ? 'disabled' : ''}
            type="button"
            aria-label="${showStop ? '中断执行' : '发送'}"
            title="${showStop ? '中断当前回合' : '发送'}"
          >${showStop ? ICON.stop : ICON.send}</button>
        </div>
      </div>
    `;
  }

  function renderSessionSettingsSheetHtml() {
    if (!state.ui.sessionSettingsOpen) return '';
    const sess = getSession(state.ui.activeSessionId);
    if (!sess) return '';
    const machine = getMachine(sess.machineId);

    return `
      <div class="sheet-backdrop" data-action="close-session-settings">
        <div class="ios-sheet lg-card" onclick="event.stopPropagation()">
          <div class="sheet-grabber"></div>
          <div class="sheet-header">
            <button class="lg-icon-btn" style="width:34px;height:34px;" data-action="close-session-settings" type="button" aria-label="关闭">${ICON.close}</button>
            <div class="sheet-title">会话设置</div>
            <button class="sheet-confirm-btn" data-action="close-session-settings" type="button" aria-label="完成">${ICON.check}</button>
          </div>

          <div class="field-label" style="margin-bottom:-4px;">
            <span style="display:inline-flex;align-items:center;gap:6px;">${harnessGlyphHtml(sess.harness)} ${esc(sess.harness)} 模型</span>
            <span style="font-weight:500;color:var(--ios-text-3);">单会话固定绑定当前 Harness</span>
          </div>
          <div class="settings-group">
            ${sess.availableModels
              .map(
                (model, idx) => `
                <button class="settings-row" data-action="select-session-model" data-model="${esc(model)}" type="button">
                  <span class="settings-row-left">
                    <span>${esc(model)}</span>
                    ${idx === 0 ? '<span class="settings-default-tag">默认</span>' : ''}
                  </span>
                  <span class="settings-row-right">
                    ${sess.model === model ? `<span style="color:var(--accent);font-weight:700;">✓</span>` : ''}
                  </span>
                </button>
              `
              )
              .join('')}
          </div>

          <div class="field-label" style="margin-bottom:-4px;"><span>选项</span></div>
          <div class="settings-group">
            <button class="settings-row" data-action="cycle-session-thinking" type="button">
              <span class="settings-row-left">Thinking Level</span>
              <span class="settings-row-right"><span>${esc(sess.thinkingLevel)}</span>${ICON.chevron}</span>
            </button>
            <button class="settings-row" data-action="cycle-session-runtime" type="button">
              <span class="settings-row-left">运行权限 (RuntimeMode)</span>
              <span class="settings-row-right"><span>${esc(sess.runtimeMode)}</span>${ICON.chevron}</span>
            </button>
            <button class="settings-row" data-action="cycle-session-interaction" type="button">
              <span class="settings-row-left">交互模式 (InteractionMode)</span>
              <span class="settings-row-right"><span>${esc(sess.interactionMode)}</span>${ICON.chevron}</span>
            </button>
          </div>

          <div class="settings-group">
            <button class="settings-row" data-action="handoff-mind" data-id="${sess.id}" type="button">
              <span class="settings-row-left" style="color:var(--accent);">✦ 交回 Mind 接管或跨 Harness Handoff</span>
              <span class="settings-row-right">${ICON.chevron}</span>
            </button>
          </div>

          <div style="font-size:11px;color:var(--ios-text-3);text-align:center;">
            ${esc(machine ? machine.name : sess.machineId)} · ${esc(sess.branch)} · 上限受本机 localCeiling 约束
          </div>
        </div>
      </div>
    `;
  }

  // ---------- Approval Sheet (Shared Native iOS 26 Liquid Glass Sheet) ----------
  function renderApprovalSheetHtml() {
    const id = state.ui.activeApprovalSheetId;
    if (!id) return '';
    const a = state.approvals.find((x) => x.id === id);
    if (!a) return '';
    const machine = getMachine(a.machineId);
    const offline = !machine || !machine.online;
    const pendingList = getPendingApprovals();

    const isDispatch = a.kind === 'dispatch_proposal';
    const runtimeOptions = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'];
    const maxIdx = runtimeOptions.indexOf(a.maxRuntimeMode || 'auto-accept-edits');

    return `
      <div class="sheet-backdrop" data-action="close-approval-backdrop">
        <div class="ios-sheet lg-card" onclick="event.stopPropagation()">
          <div class="sheet-grabber"></div>
          <div class="sheet-header">
            <div>
              <span class="pill-tag ${isDispatch ? 'amber' : 'red'}">${isDispatch ? 'Dispatch Proposal' : 'Harness RuntimeRequest'}</span>
              ${pendingList.length > 1 ? `<span style="font-size:11px;color:var(--ios-text-3);margin-left:6px;">还有 ${pendingList.length} 项待审批</span>` : ''}
            </div>
            <button class="lg-icon-btn" style="width:30px;height:30px;" data-action="close-approval" type="button">${ICON.close}</button>
          </div>

          ${
            pendingList.length > 1
              ? `<div class="filter-strip" style="padding-bottom:2px;">
                  ${pendingList
                    .map(
                      (p) => `<button class="filter-chip ${p.id === a.id ? 'active' : ''}" data-action="open-approval" data-id="${p.id}" type="button">${p.kind === 'dispatch_proposal' ? 'Mind 派发' : 'Harness 审批'} · ${esc(p.project)}</button>`
                    )
                    .join('')}
                </div>`
              : ''
          }

          <div class="sheet-title">${esc(a.title)}</div>

          <div class="kv-grid">
            <div class="kv-box">
              <div class="kv-label">目标 Machine</div>
              <div class="kv-val"><span class="status-dot ${offline ? 'offline' : 'online'}"></span> ${esc(machine ? machine.name : a.machineId)} ${offline ? '(离线)' : '(在线)'}</div>
            </div>
            <div class="kv-box">
              <div class="kv-label">Project / 分支</div>
              <div class="kv-val">${esc(a.project)} · ${esc(a.branch)}${a.dirty ? ' *dirty' : ''}</div>
            </div>
            <div class="kv-box">
              <div class="kv-label">Harness</div>
              <div class="kv-val">${esc(a.harness)}</div>
            </div>
            <div class="kv-box">
              <div class="kv-label">${isDispatch ? '剩余有效期 (15m TTL)' : '请求工具'}</div>
              <div class="kv-val">${isDispatch ? formatTTL(a.ttlSeconds) : esc(a.toolName)}</div>
            </div>
          </div>

          ${
            offline
              ? `<div class="panic-banner" style="margin:0;">目标 Machine 当前离线：按 ADR-0005 禁止静默排队，批准按钮已禁用。</div>`
              : ''
          }

          ${
            isDispatch
              ? `
                <div>
                  <div class="field-label">
                    <span>工作区目标</span>
                    <span style="font-weight:500;color:var(--ios-text-3);">不触碰主工作区</span>
                  </div>
                  <div class="kv-box" style="font-family:var(--font-mono);font-size:11px;">${esc(a.workspaceTarget)}</div>
                </div>
                <div>
                  <div class="field-label">
                    <span>派发指令正文（批前可微调编辑）</span>
                    <span style="font-weight:500;color:var(--accent);">可编辑</span>
                  </div>
                  <textarea class="sheet-textarea" id="approval-instruction-input">${esc(state.ui.approvalDraftInstruction)}</textarea>
                </div>
                <div class="mode-select-row">
                  <div>
                    <div class="field-label"><span>RuntimeMode (上限 ${esc(a.maxRuntimeMode)})</span></div>
                    <select class="sheet-select" id="approval-runtime-select">
                      ${runtimeOptions
                        .map(
                          (opt, i) => `<option value="${opt}" ${state.ui.approvalDraftRuntime === opt ? 'selected' : ''} ${i > maxIdx ? 'disabled' : ''}>${opt}${i > maxIdx ? ' (超上限)' : ''}</option>`
                        )
                        .join('')}
                    </select>
                  </div>
                  <div>
                    <div class="field-label"><span>InteractionMode</span></div>
                    <select class="sheet-select" id="approval-interaction-select">
                      <option value="default" ${state.ui.approvalDraftInteraction === 'default' ? 'selected' : ''}>default</option>
                      <option value="plan" ${state.ui.approvalDraftInteraction === 'plan' ? 'selected' : ''}>plan (先规划)</option>
                    </select>
                  </div>
                </div>
                <div style="display:flex;gap:8px;margin-top:4px;">
                  <button class="btn btn-soft" data-action="decline-approval" data-id="${a.id}" type="button">拒绝</button>
                  <button class="btn btn-primary btn-grow" data-action="approve-dispatch" data-id="${a.id}" ${offline || state.panicStopActive ? 'disabled' : ''} type="button">批准并派发</button>
                </div>
              `
              : `
                <div>
                  <div class="field-label"><span>待执行命令（高风险）</span><span style="color:var(--red);">需人工确认</span></div>
                  <div class="cmd-box">${esc(a.command)}</div>
                </div>
                <div style="font-size:12px;color:var(--ios-text-2);">原因：${esc(a.reason)}</div>
                <div>
                  <div class="field-label"><span>可选：拒绝时附带补充指令</span></div>
                  <input class="sheet-select" style="font-weight:400;" id="runtime-decline-note" type="text" placeholder="例如：不要删 .build/tmp-cache，只跑单测" value="${esc(state.ui.runtimeDeclineNote)}" />
                </div>
                <div style="display:flex;flex-direction:column;gap:8px;margin-top:2px;">
                  <div style="display:flex;gap:8px;">
                    <button class="btn btn-primary btn-grow" data-action="approve-runtime" data-id="${a.id}" data-scope="once" ${offline ? 'disabled' : ''} type="button">批准本次</button>
                    <button class="btn btn-soft btn-grow" data-action="approve-runtime" data-id="${a.id}" data-scope="session" ${offline ? 'disabled' : ''} type="button">本会话允许</button>
                  </div>
                  <button class="btn btn-danger-soft" data-action="decline-runtime" data-id="${a.id}" type="button">拒绝（如有填写则附带补充指令）</button>
                </div>
              `
          }
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // VARIANT A: ChatGPT-First Single Canvas + Left Drawer
  // ==========================================================================
  function renderVariantA() {
    const pending = getPendingApprovals();
    const view = state.ui.aView; // mind | task | session
    const sess = getSession(state.ui.activeSessionId);

    const centerTitle =
      view === 'mind'
        ? `<span class="mind-avatar-dot">K</span><span class="title-trunc">Mind</span>`
        : view === 'task'
        ? `${ICON.kanban}<span class="title-trunc">Task 看板</span>`
        : `<span class="status-dot ${sess && sess.status === 'attention' ? 'attention' : 'running'}"></span><span class="title-trunc">${esc(sess ? sess.project : 'Session')}</span>`;

    const rightAction =
      view === 'mind'
        ? `<button class="lg-icon-btn" data-action="a-goto" data-view="task" type="button" title="打开 Task 看板">${ICON.kanban}</button>`
        : `<button class="lg-icon-btn" data-action="a-goto" data-view="mind" type="button" title="回到 Mind">${ICON.spark}</button>`;

    const floatingApprovalBanner =
      pending.length > 0 && view !== 'session'
        ? `
          <div class="approval-float-banner lg-card" data-action="open-approval" data-id="${pending[0].id}">
            <div class="afb-left">
              <span class="badge-count ${pending[0].kind === 'runtime_request' ? 'red' : ''}">${pending.length}</span>
              <div style="min-width:0;">
                <div class="afb-title">${esc(pending[0].title)}</div>
                <div class="afb-sub">${pending[0].kind === 'dispatch_proposal' ? 'Mind 跨机派发待批' : 'Harness 高危审批'} · 点击展开审阅</div>
              </div>
            </div>
            <span class="afb-cta">审阅</span>
          </div>
        `
        : '';

    let bodyHtml = '';
    let bottomHtml = '';
    if (view === 'mind') {
      bodyHtml = `${renderPanicBanner()}${floatingApprovalBanner}${renderMindMessagesHtml()}`;
      bottomHtml = renderMindComposerHtml();
    } else if (view === 'task') {
      bodyHtml = `${renderPanicBanner()}${floatingApprovalBanner}${renderTaskBoardHtml()}`;
    } else if (view === 'session' && sess) {
      bodyHtml = `${renderPanicBanner()}${renderSessionDetailContentHtml(sess)}`;
      bottomHtml = renderSessionInterventionBarHtml(sess);
    }

    const drawerHtml = state.ui.aDrawerOpen ? renderVariantADrawer() : '';

    const topHeaderHtml =
      view === 'session' && sess
        ? renderSessionHeaderHtml(sess, `data-action="a-toggle-drawer"`)
        : `
          <div class="ios-floating-header">
            <button class="lg-icon-btn" data-action="a-toggle-drawer" type="button" aria-label="打开侧边抽屉">
              ${ICON.menu}
              ${pending.length > 0 ? `<span class="badge-count badge-corner">${pending.length}</span>` : ''}
            </button>
            <button class="header-center-pill lg-pill" data-action="a-goto" data-view="mind" type="button">
              ${centerTitle}
            </button>
            ${rightAction}
          </div>
        `;

    return `
      ${topHeaderHtml}

      <div class="ios-scroll">
        ${bodyHtml}
      </div>

      ${bottomHtml}
      ${drawerHtml}
    `;
  }

  function renderVariantADrawer() {
    const pending = getPendingApprovals();
    const attention = state.codingSessions.filter((s) => s.status === 'attention');
    const running = state.codingSessions.filter((s) => s.status === 'running');
    const done = state.codingSessions.filter((s) => s.status === 'done');

    const renderGroup = (title, items) =>
      items.length
        ? `<div class="section-heading">${title} <span>${items.length}</span></div>
           ${items
             .map((s) => {
               const m = getMachine(s.machineId);
               return `
                 <button class="drawer-session-item ${state.ui.aView === 'session' && state.ui.activeSessionId === s.id ? 'active' : ''}" data-action="open-session" data-id="${s.id}" type="button">
                   <div class="drawer-session-title">${esc(s.title)}</div>
                   <div class="drawer-session-sub">
                     <span class="status-dot ${m && m.online ? (s.status === 'attention' ? 'attention' : 'running') : 'offline'}"></span>
                     <span>${esc(m ? m.name : s.machineId)} · ${esc(s.harness)}</span>
                     ${s.origin === 'mind' ? '<span style="color:var(--accent);font-weight:600;">Mind</span>' : ''}
                   </div>
                 </button>
               `;
             })
             .join('')}`
        : '';

    return `
      <div class="drawer-backdrop" data-action="a-toggle-drawer"></div>
      <div class="ios-drawer">
        <button class="drawer-nav-item ${state.ui.aView === 'mind' ? 'active' : ''}" data-action="a-goto" data-view="mind" type="button">
          <span class="drawer-nav-left"><span class="mind-avatar-dot">K</span> Mind 主对话</span>
          ${pending.length > 0 ? `<span class="badge-count">${pending.length}</span>` : ''}
        </button>
        <button class="drawer-nav-item ${state.ui.aView === 'task' ? 'active' : ''}" data-action="a-goto" data-view="task" type="button">
          <span class="drawer-nav-left">${ICON.kanban} Task 看板</span>
          <span style="font-size:11px;color:var(--ios-text-3);">${state.tasks.filter((t) => t.status !== 'done').length}</span>
        </button>

        ${renderGroup('需要关注', attention)}
        ${renderGroup('进行中', running)}

        <div class="section-heading" style="cursor:pointer;" data-action="toggle-done-sessions">
          <span>已完成 (${done.length})</span>
          <span>${state.ui.showDoneSessions ? '收起' : '展开'}</span>
        </div>
        ${state.ui.showDoneSessions ? renderGroup('', done) : ''}

        <div style="margin-top:auto;padding-top:12px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;flex-wrap:wrap;gap:5px;">
            ${state.machines
              .map(
                (m) => `<span class="pill-tag ${m.online ? 'green' : 'gray'}"><span class="status-dot ${m.online ? 'online' : 'offline'}"></span>${esc(m.name)}</span>`
              )
              .join('')}
          </div>
          <button class="btn ${state.panicStopActive ? 'btn-danger' : 'btn-danger-soft'} btn-sm" data-action="panic-toggle" type="button">
            ${ICON.shield} ${state.panicStopActive ? '解除 Panic Stop' : 'Panic Stop 熔断'}
          </button>
        </div>
      </div>
    `;
  }

  // ==========================================================================
  // VARIANT B: iOS 26 Floating Liquid Glass Tab Bar + Detached Approval Orb
  // ==========================================================================
  function renderVariantB() {
    const pending = getPendingApprovals();
    const tab = state.ui.bTab; // mind | task | sessions | session-detail
    const sess = getSession(state.ui.activeSessionId);

    let headerHtml = '';
    let bodyHtml = '';
    let bottomExtraHtml = '';

    if (tab === 'mind') {
      headerHtml = `
        <div class="ios-floating-header">
          <button class="header-center-pill lg-pill" type="button">
            <span class="mind-avatar-dot">K</span><span>Mind</span>
          </button>
          <button class="lg-icon-btn" data-action="panic-toggle" type="button" title="Panic Stop 熔断" style="${state.panicStopActive ? 'color:var(--red);' : ''}">${ICON.shield}</button>
        </div>
      `;
      bodyHtml = `${renderPanicBanner()}${renderMindMessagesHtml()}`;
      bottomExtraHtml = renderMindComposerHtml('above-tabbar');
    } else if (tab === 'task') {
      headerHtml = `
        <div class="ios-floating-header">
          <div class="header-center-pill lg-pill">${ICON.kanban}<span>Task 看板</span></div>
          <div class="header-center-pill lg-pill" style="font-size:12px;color:var(--ios-text-2);">${state.tasks.filter((t) => t.status !== 'done').length} 项活跃</div>
        </div>
      `;
      bodyHtml = `${renderPanicBanner()}${renderTaskBoardHtml()}`;
    } else if (tab === 'sessions') {
      const filteredSessions = state.codingSessions.filter(
        (s) => state.ui.bMachineFilter === 'all' || s.machineId === state.ui.bMachineFilter
      );
      headerHtml = `
        <div class="ios-floating-header">
          <div class="header-center-pill lg-pill">${ICON.terminal}<span>多机实时监看</span></div>
          <button class="lg-icon-btn" data-action="panic-toggle" type="button" title="Panic Stop" style="${state.panicStopActive ? 'color:var(--red);' : ''}">${ICON.shield}</button>
        </div>
      `;
      bodyHtml = `
        ${renderPanicBanner()}
        <div class="filter-strip">
          <button class="filter-chip ${state.ui.bMachineFilter === 'all' ? 'active' : ''}" data-action="b-machine-filter" data-key="all" type="button">全部 Machine</button>
          ${state.machines
            .map(
              (m) => `
              <button class="filter-chip ${state.ui.bMachineFilter === m.id ? 'active' : ''}" data-action="b-machine-filter" data-key="${m.id}" type="button">
                <span class="status-dot ${m.online ? 'online' : 'offline'}" style="margin-right:5px;"></span>${esc(m.name)}
              </button>
            `
            )
            .join('')}
        </div>
        <div class="card-stack">
          ${filteredSessions.map((s) => renderSessionCardHtml(s)).join('')}
        </div>
      `;
    } else if (tab === 'session-detail' && sess) {
      headerHtml = renderSessionHeaderHtml(sess, `data-action="b-tab" data-tab="sessions"`);
      bodyHtml = `${renderPanicBanner()}${renderSessionDetailContentHtml(sess)}`;
      bottomExtraHtml = renderSessionInterventionBarHtml(sess);
    }

    const showTabDock = tab !== 'session-detail';

    return `
      ${headerHtml}
      <div class="ios-scroll ${tab === 'mind' ? 'extra-bottom' : ''}">
        ${bodyHtml}
      </div>
      ${bottomExtraHtml}
      ${
        showTabDock
          ? `
            <div class="ios26-tab-dock">
              <div class="ios26-tab-capsule lg-pill">
                <button class="ios26-tab-btn ${tab === 'mind' ? 'active' : ''}" data-action="b-tab" data-tab="mind" type="button">
                  ${ICON.spark}<span>Mind</span>
                </button>
                <button class="ios26-tab-btn ${tab === 'task' ? 'active' : ''}" data-action="b-tab" data-tab="task" type="button">
                  ${ICON.kanban}<span>Task</span>
                </button>
                <button class="ios26-tab-btn ${tab === 'sessions' ? 'active' : ''}" data-action="b-tab" data-tab="sessions" type="button">
                  ${ICON.terminal}<span>会话</span>
                </button>
              </div>
              <button class="ios26-approval-orb lg-pill ${pending.length > 0 ? 'has-pending' : ''}" data-action="open-approval" data-id="stack" type="button" title="全局审批堆叠">
                ${ICON.bell}
                ${pending.length > 0 ? `<span class="badge-count red badge-corner">${pending.length}</span>` : ''}
              </button>
            </div>
          `
          : ''
      }
    `;
  }

  // ==========================================================================
  // VARIANT C: Situation Briefing Deck + Expandable Mind Overlay
  // ==========================================================================
  function renderVariantC() {
    const pending = getPendingApprovals();
    const sess = getSession(state.ui.activeSessionId);

    if (state.ui.cSessionDetailOpen && sess) {
      return `
        ${renderSessionHeaderHtml(sess, `data-action="c-close-session"`)}
        <div class="ios-scroll">${renderPanicBanner()}${renderSessionDetailContentHtml(sess)}</div>
        ${renderSessionInterventionBarHtml(sess)}
      `;
    }

    const activeSessions = state.codingSessions.filter((s) => s.status !== 'done');
    const activeTasks = state.tasks.filter((t) => t.status !== 'done');

    const mindSheetHtml = state.ui.cMindSheetOpen
      ? `
        <div class="sheet-backdrop" data-action="c-close-mind">
          <div class="ios-sheet full-height lg-card" onclick="event.stopPropagation()" style="position:relative;">
            <div class="sheet-grabber"></div>
            <div class="sheet-header" style="padding:4px 16px 8px;">
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="mind-avatar-dot">K</span>
                <span class="sheet-title">Mind Session</span>
              </div>
              <button class="lg-icon-btn" style="width:30px;height:30px;" data-action="c-close-mind" type="button">${ICON.close}</button>
            </div>
            <div class="ios-scroll" style="padding:8px 14px 96px;">
              ${renderMindMessagesHtml()}
            </div>
            ${renderMindComposerHtml()}
          </div>
        </div>
      `
      : '';

    return `
      <div class="ios-floating-header">
        <div class="header-center-pill lg-pill">
          <span class="mind-avatar-dot">K</span><span>Koto 态势</span>
        </div>
        <button class="lg-icon-btn" data-action="panic-toggle" type="button" title="Panic Stop 熔断" style="${state.panicStopActive ? 'color:var(--red);' : ''}">
          ${ICON.shield}
        </button>
      </div>

      <div class="ios-scroll">
        ${renderPanicBanner()}

        <div class="deck-hero-bar">
          ${state.machines
            .map(
              (m) => `
              <div class="machine-pill">
                <span class="status-dot ${m.online ? 'online' : 'offline'}"></span>
                <span>${esc(m.name)}</span>
                <span style="font-size:10px;color:var(--ios-text-3);">${m.online ? `${m.activeSessions} 活跃` : '离线'}</span>
              </div>
            `
            )
            .join('')}
        </div>

        <div class="section-heading">
          <span>待你拍板（阻塞审批）</span>
          <span class="badge-count ${pending.length > 0 ? 'red' : 'blue'}">${pending.length}</span>
        </div>
        ${
          pending.length > 0
            ? `<div class="card-stack">${pending.map((a) => renderInlineApprovalCard(a)).join('')}</div>`
            : `<div class="solid-card" style="font-size:12.5px;color:var(--ios-text-2);">当前无阻塞审批，全部 Machine 平稳运行。</div>`
        }

        <div class="section-heading">
          <span>正在运行的 Coding Sessions</span>
          <span>${activeSessions.length}</span>
        </div>
        <div class="card-stack">
          ${activeSessions.map((s) => renderSessionCardHtml(s)).join('')}
        </div>

        <div class="section-heading">
          <span>Task 看板脉冲</span>
          <span>${activeTasks.length} 项待跟进</span>
        </div>
        <div class="card-stack">
          ${activeTasks
            .map(
              (t) => `
              <div class="solid-card" style="padding:11px 12px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px;">
                  <span class="pill-tag ${t.status === 'review' ? 'amber' : t.status === 'research' ? 'purple' : 'blue'}">${esc(t.category)}</span>
                  <span style="font-size:11px;color:var(--ios-text-3);">${esc(t.due)}</span>
                </div>
                <div class="task-title" style="font-size:13px;margin-bottom:8px;">${esc(t.title)}</div>
                <div style="display:flex;justify-content:flex-end;gap:6px;">
                  <button class="btn btn-soft btn-sm" data-action="toggle-task" data-id="${t.id}" type="button">✓ 完成</button>
                  <button class="btn btn-primary btn-sm" data-action="ask-task" data-id="${t.id}" type="button">↗ 问 Mind</button>
                </div>
              </div>
            `
            )
            .join('')}
        </div>
      </div>

      <button class="c-mind-bar lg-pill" data-action="c-open-mind" type="button">
        <span style="display:inline-flex;align-items:center;gap:8px;font-size:13.5px;color:var(--ios-text-2);">
          <span class="mind-avatar-dot">K</span>问 Mind，或展开对话…
        </span>
        <span style="font-size:11.5px;font-weight:600;color:var(--accent);">展开 ↑</span>
      </button>

      ${mindSheetHtml}
    `;
  }

  // ---------- Master Render ----------
  function render() {
    let html = '';
    if (currentVariant === 'A') html = renderVariantA();
    else if (currentVariant === 'B') html = renderVariantB();
    else html = renderVariantC();

    html += renderApprovalSheetHtml();
    html += renderSessionSettingsSheetHtml();
    if (state.ui.toast) {
      html += `<div class="ios-toast lg-pill">${esc(state.ui.toast)}</div>`;
    }
    $appRoot.innerHTML = html;

    bindDynamicEvents();
    renderSwitcher();
    renderInspector();
  }

  function renderSwitcher() {
    const info = VARIANTS.find((v) => v.key === currentVariant);
    $switcher.innerHTML = `
      <button class="ps-arrow" id="ps-prev" type="button" aria-label="上一个方案">←</button>
      <div class="ps-label"><span class="ps-key">${info.key}</span>(${esc(info.name)})</div>
      <button class="ps-arrow" id="ps-next" type="button" aria-label="下一个方案">→</button>
    `;
    document.getElementById('ps-prev').onclick = () => cycleVariant(-1);
    document.getElementById('ps-next').onclick = () => cycleVariant(1);
  }

  function renderInspector() {
    const info = VARIANTS.find((v) => v.key === currentVariant);
    $variantNotes.innerHTML = `
      <div><strong>${info.key} · ${esc(info.name)}</strong></div>
      <div style="margin-top:4px;">${esc(info.summary)}</div>
      <div style="margin-top:6px;"><strong>优势：</strong>${esc(info.strengths)}</div>
      <div style="margin-top:3px;"><strong>取舍：</strong>${esc(info.tradeoffs)}</div>
    `;
    $stateSeq.textContent = `seq #${state.seq}`;
    const snapshot = {
      variant: currentVariant,
      lastAction: state.ui.lastAction,
      panicStopActive: state.panicStopActive,
      pendingApprovals: state.approvals.map((a) => ({
        id: a.id,
        kind: a.kind,
        status: a.status,
        machine: a.machineId,
        runtimeMode: a.runtimeMode || undefined,
      })),
      machines: state.machines.map((m) => ({
        id: m.id,
        online: m.online,
        ceiling: m.localCeiling,
      })),
      activeRoute:
        currentVariant === 'A'
          ? state.ui.aView
          : currentVariant === 'B'
          ? state.ui.bTab
          : state.ui.cMindSheetOpen
          ? 'deck + mind-sheet'
          : state.ui.cSessionDetailOpen
          ? 'session-detail'
          : 'situation-deck',
      activeApprovalSheet: state.ui.activeApprovalSheetId,
      activeSession: state.ui.activeSessionId,
      openTasks: state.tasks.filter((t) => t.status !== 'done').length,
    };
    $stateSurface.textContent = JSON.stringify(snapshot, null, 2);
  }

  // ---------- Event Binding ----------
  function bindDynamicEvents() {
    $appRoot.querySelectorAll('[data-action]').forEach((el) => {
      el.onclick = (e) => {
        const action = el.dataset.action;
        if (action === 'a-toggle-drawer') {
          state.ui.aDrawerOpen = !state.ui.aDrawerOpen;
          bumpState(state.ui.aDrawerOpen ? '展开左侧抽屉' : '收起左侧抽屉');
        } else if (action === 'a-goto') {
          state.ui.aView = el.dataset.view;
          state.ui.aDrawerOpen = false;
          bumpState(`Variant A 切换视图 → ${el.dataset.view}`);
        } else if (action === 'b-tab') {
          state.ui.bTab = el.dataset.tab;
          bumpState(`Variant B 切换底栏 Tab → ${el.dataset.tab}`);
        } else if (action === 'b-machine-filter') {
          state.ui.bMachineFilter = el.dataset.key;
          bumpState(`筛选 Machine → ${el.dataset.key}`);
        } else if (action === 'c-open-mind') {
          state.ui.cMindSheetOpen = true;
          bumpState('展开 Mind 弹层画布');
        } else if (action === 'c-close-mind') {
          state.ui.cMindSheetOpen = false;
          bumpState('收起 Mind 弹层画布');
        } else if (action === 'c-close-session') {
          state.ui.cSessionDetailOpen = false;
          bumpState('返回态势驾驶舱首页');
        } else if (action === 'open-session') {
          e.stopPropagation();
          openSession(el.dataset.id);
        } else if (action === 'session-subtab') {
          state.ui.sessionSubTab = el.dataset.tab;
          bumpState(`切换 Coding Session 子视图 → ${el.dataset.tab}`);
        } else if (action === 'toggle-diff-file') {
          const p = el.dataset.path;
          state.ui.expandedDiffFiles[p] = !state.ui.expandedDiffFiles[p];
          bumpState(`展开/折叠 Diff 文件 ${p}`);
        } else if (action === 'toggle-tool-call') {
          const tid = el.dataset.id;
          state.ui.expandedToolCalls[tid] = !state.ui.expandedToolCalls[tid];
          bumpState(`展开/折叠工具调用 ${tid}`);
        } else if (action === 'task-filter') {
          state.ui.taskFilter = el.dataset.key;
          bumpState(`Task 筛选 → ${el.dataset.key}`);
        } else if (action === 'toggle-task') {
          toggleTaskDone(el.dataset.id);
        } else if (action === 'ask-task') {
          openTaskAskMind(el.dataset.id);
        } else if (action === 'clear-task-attach') {
          state.ui.mindAttachedTask = null;
          bumpState('移除 Task 引用');
        } else if (action === 'open-approval') {
          e.stopPropagation();
          openApprovalSheet(el.dataset.id);
        } else if (action === 'close-approval' || action === 'close-approval-backdrop') {
          closeApprovalSheet();
        } else if (action === 'approve-dispatch') {
          approveDispatchProposal(el.dataset.id);
        } else if (action === 'decline-approval' || action === 'quick-decline') {
          e.stopPropagation();
          declineApproval(el.dataset.id);
        } else if (action === 'approve-runtime') {
          approveRuntimeRequest(el.dataset.id, el.dataset.scope);
        } else if (action === 'decline-runtime') {
          declineApproval(el.dataset.id, (state.ui.runtimeDeclineNote || '').trim());
        } else if (action === 'interrupt-session') {
          interruptSession(el.dataset.id);
        } else if (action === 'toggle-session-diff') {
          state.ui.sessionSubTab = state.ui.sessionSubTab === 'diff' ? 'stream' : 'diff';
          bumpState(`切换 Coding Session 视图 → ${state.ui.sessionSubTab === 'diff' ? '简化 Diff' : '对话'}`);
        } else if (action === 'open-session-settings') {
          state.ui.sessionSettingsOpen = true;
          bumpState('打开会话设置 Sheet（Harness 模型与参数）');
        } else if (action === 'close-session-settings') {
          state.ui.sessionSettingsOpen = false;
          bumpState('关闭会话设置 Sheet');
        } else if (action === 'select-session-model') {
          const sess = getSession(state.ui.activeSessionId);
          if (sess) {
            sess.model = el.dataset.model;
            bumpState(`切换模型 → ${sess.model}`, `已切换为 ${sess.model}`);
          }
        } else if (action === 'cycle-session-thinking') {
          const sess = getSession(state.ui.activeSessionId);
          if (sess) {
            const levels = ['Low', 'Medium', 'High'];
            sess.thinkingLevel = levels[(levels.indexOf(sess.thinkingLevel) + 1) % levels.length];
            bumpState(`切换 Thinking Level → ${sess.thinkingLevel}`);
          }
        } else if (action === 'cycle-session-runtime') {
          const sess = getSession(state.ui.activeSessionId);
          if (sess) {
            const modes = ['approval-required', 'auto-accept-edits', 'auto'];
            sess.runtimeMode = modes[(modes.indexOf(sess.runtimeMode) + 1) % modes.length];
            bumpState(`切换 RuntimeMode → ${sess.runtimeMode}`);
          }
        } else if (action === 'cycle-session-interaction') {
          const sess = getSession(state.ui.activeSessionId);
          if (sess) {
            sess.interactionMode = sess.interactionMode === 'default' ? 'plan' : 'default';
            bumpState(`切换 InteractionMode → ${sess.interactionMode}`);
          }
        } else if (action === 'handoff-mind') {
          state.ui.sessionSettingsOpen = false;
          handoffSessionToMind(el.dataset.id);
        } else if (action === 'toggle-done-sessions') {
          state.ui.showDoneSessions = !state.ui.showDoneSessions;
          bumpState('展开/收起已完成会话');
        } else if (action === 'panic-toggle') {
          triggerPanicStop();
        }
      };
    });

    const mindInput = document.getElementById('mind-composer-input');
    if (mindInput) {
      mindInput.oninput = (e) => { state.ui.mindDraft = e.target.value; };
      mindInput.onkeydown = (e) => { if (e.key === 'Enter') sendMindMessage(); };
    }
    const mindSend = document.getElementById('mind-send-btn');
    if (mindSend) mindSend.onclick = sendMindMessage;

    const sessInput = document.getElementById('session-composer-input');
    const sessActionBtn = document.getElementById('session-action-btn');
    if (sessInput) {
      sessInput.oninput = (e) => {
        state.ui.sessionDraft = e.target.value;
        const sess = getSession(state.ui.activeSessionId);
        if (sessActionBtn && sess) {
          const isStop = !state.ui.sessionDraft.trim() && sess.status === 'running';
          sessActionBtn.style.background = isStop ? 'var(--red)' : '';
          sessActionBtn.innerHTML = isStop ? ICON.stop : ICON.send;
          sessActionBtn.title = isStop ? '中断当前回合' : '发送';
        }
      };
      sessInput.onkeydown = (e) => { if (e.key === 'Enter') sendSessionIntervention(state.ui.activeSessionId); };
    }
    if (sessActionBtn) {
      sessActionBtn.onclick = () => {
        const sess = getSession(state.ui.activeSessionId);
        if (sess && !state.ui.sessionDraft.trim() && sess.status === 'running') {
          interruptSession(sess.id);
        } else {
          sendSessionIntervention(state.ui.activeSessionId);
        }
      };
    }

    const instInput = document.getElementById('approval-instruction-input');
    if (instInput) instInput.oninput = (e) => { state.ui.approvalDraftInstruction = e.target.value; };
    const rtSel = document.getElementById('approval-runtime-select');
    if (rtSel) rtSel.onchange = (e) => { state.ui.approvalDraftRuntime = e.target.value; };
    const intSel = document.getElementById('approval-interaction-select');
    if (intSel) intSel.onchange = (e) => { state.ui.approvalDraftInteraction = e.target.value; };
    const decNote = document.getElementById('runtime-decline-note');
    if (decNote) decNote.oninput = (e) => { state.ui.runtimeDeclineNote = e.target.value; };
  }

  // ---------- Companion Simulator Controls ----------
  document.querySelectorAll('[data-sim]').forEach((btn) => {
    btn.onclick = () => {
      const sim = btn.dataset.sim;
      if (sim === 'apns-dispatch') showLockScreenAPNs('dispatch_proposal');
      else if (sim === 'apns-runtime') showLockScreenAPNs('runtime_request');
      else if (sim === 'stream-tick') pushSimulatedStreamTick();
      else if (sim === 'toggle-offline') toggleMacStudioOffline();
      else if (sim === 'panic-stop') triggerPanicStop();
      else if (sim === 'reset') {
        state = window.createInitialKotoState();
        $lockscreen.classList.add('hidden');
        bumpState('重置全部原型状态', '已重置为初始演示状态');
      }
    };
  });

  $themeBtn.onclick = () => {
    const next = $stage.dataset.theme === 'light' ? 'dark' : 'light';
    $stage.dataset.theme = next;
    $themeBtn.textContent = next === 'light' ? '深色模式' : '浅色模式';
  };

  // Keyboard shortcuts for floating switcher (per prototype/UI.md)
  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable)) {
      return;
    }
    if (e.key === 'ArrowLeft') cycleVariant(-1);
    if (e.key === 'ArrowRight') cycleVariant(1);
  });

  render();
})();
