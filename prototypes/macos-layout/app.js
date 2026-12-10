/* ==========================================================================
   Koto macOS Client UI Prototype v2 — Converged Grok Bot × T3 Code × Liquid Glass
   ========================================================================== */

(function () {
  const VARIANTS = [
    { key: 'A', name: '图1-4标准版 · Task收于Mind抽屉' },
    { key: 'B', name: '顶栏双卡 · Mind与Task并列' },
    { key: 'C', name: 'macOS 26 浮动玻璃侧栏对照' }
  ];

  let state = window.KOTO_INITIAL_STATE();
  let toasts = [];
  let toastSeq = 0;

  function readVariantFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const q = (params.get('variant') || '').toUpperCase();
    if (VARIANTS.some(v => v.key === q)) return q;
    const hashMatch = window.location.hash.match(/variant=([ABC])/i);
    if (hashMatch) return hashMatch[1].toUpperCase();
    return 'A';
  }

  function writeVariantToUrl(key) {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('variant', key);
      window.history.replaceState(null, '', url.toString());
    } catch (_) {
      window.location.hash = 'variant=' + key;
    }
  }

  function applyVariantDefaults(key) {
    state.variant = key;
    state.sidebarMaterial = key === 'C' ? 'glass' : 'solid';
    writeVariantToUrl(key);
  }

  applyVariantDefaults(readVariantFromUrl());

  // --------------------------------------------------------------------------
  // Selectors & Helpers
  // --------------------------------------------------------------------------
  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  const getMachine = id => state.machines.find(m => m.id === id);
  const getProject = id => state.projects.find(p => p.id === id);
  const getSession = id => state.codingSessions.find(s => s.id === id);
  const getProposal = id => state.proposals.find(p => p.id === id);
  const pendingCount = () => state.proposals.filter(p => p.status === 'pending').length;

  function pushToast(text, tone = 'info') {
    const id = ++toastSeq;
    toasts.push({ id, text, tone });
    render();
    setTimeout(() => {
      toasts = toasts.filter(t => t.id !== id);
      render();
    }, 3000);
  }

  function renderPaAvatar(sizeClass = '') {
    return `
      <div class="pa-avatar ${sizeClass}">
        <div class="pa-eyes">
          <span class="pa-eye"></span>
          <span class="pa-eye"></span>
        </div>
        ${sizeClass === '' ? `<span class="pa-star-badge">★</span>` : ''}
      </div>
    `;
  }

  // --------------------------------------------------------------------------
  // Actions
  // --------------------------------------------------------------------------
  function cycleVariant(delta) {
    const idx = VARIANTS.findIndex(v => v.key === state.variant);
    const next = VARIANTS[(idx + delta + VARIANTS.length) % VARIANTS.length];
    applyVariantDefaults(next.key);
    render();
  }

  function openSession(id) {
    if (!getSession(id)) return;
    state.activeCodingSessionId = id;
    state.activeSurface = 'session';
    render();
  }

  function approveProposal(id) {
    const p = getProposal(id);
    if (!p || p.status !== 'pending') return;
    const m = getMachine(p.targetMachineId);
    if (!m || !m.online) {
      pushToast(`批准失败：${m?.name} 当前离线（绝不静默排队）`, 'error');
      return;
    }
    p.status = 'approved';
    const cs = getSession(p.targetSessionId);
    if (cs) {
      cs.bucket = 'running';
      cs.attentionReason = null;
      cs.controller = 'mind';
      cs.runtimeMode = p.runtimeMode;
      cs.interactionMode = p.interactionMode;
      cs.updatedAt = '刚刚';
      cs.messages.push({
        role: 'mind',
        text: `【已批准 Dispatch Proposal】${p.prompt}（${p.runtimeMode} × ${p.interactionMode}）`
      });
    }
    pushToast(`已批准并派发至 ${m.name} · ${p.harness}`);
    render();
  }

  function rejectProposal(id) {
    const p = getProposal(id);
    if (!p || p.status !== 'pending') return;
    p.status = 'rejected';
    pushToast('已拒绝 Dispatch Proposal');
    render();
  }

  function toggleTakeover(sessionId) {
    const cs = getSession(sessionId);
    const m = cs && getMachine(cs.machineId);
    if (!cs || !m || !m.online) {
      pushToast('目标 Machine 离线，无法切换接管状态', 'error');
      return;
    }
    if (cs.controller === 'mind') {
      cs.controller = 'human';
      cs.messages.push({ role: 'system', text: '你已接管此 Coding Session（Mind 续写暂停）。' });
      pushToast(`已接管「${cs.title}」`);
    } else {
      if (state.panicStopped) {
        pushToast('当前处于 Panic Stop 熔断态，禁止交回 Mind', 'error');
        return;
      }
      cs.controller = 'mind';
      cs.bucket = 'running';
      cs.messages.push({ role: 'system', text: '已交回 Mind 续写，最新 Diff 摘要已同步至 Hub。' });
      state.mindMessages.push({
        role: 'mind',
        text: `已重新接手「${cs.title}」（${m.name}），继续推进并在完成后通知你。`,
        links: [{ label: `${m.name} · ${cs.title}`, sessionId: cs.id }]
      });
      pushToast(`已将「${cs.title}」交回 Mind 续写`);
    }
    render();
  }

  function sendMindMsg() {
    const text = state.mindDraft.trim();
    if (!text && !state.mindChips.length) return;
    const prefix = state.mindChips.length ? `[${state.mindChips.join(' ')}] ` : '';
    state.mindMessages.push({ role: 'user', text: prefix + (text || '请基于上述引用分析') });
    state.mindMessages.push({
      role: 'mind',
      text: '收到。我已经通过 Hub MCP 同步了对应 Machine 的最新上下文与 Diff 摘要，你可以直接点开目标会话核对改动。',
      links: [{ label: '直达当前活跃 Coding Session', sessionId: state.activeCodingSessionId }]
    });
    state.mindDraft = '';
    state.mindChips = [];
    render();
  }

  function sendAdeMsg(sessionId) {
    const cs = getSession(sessionId);
    const m = cs && getMachine(cs.machineId);
    if (!cs || !m || !m.online) {
      pushToast('目标 Machine 当前离线，无法发送指令', 'error');
      return;
    }
    const text = state.adeDraft.trim();
    if (!text && !state.adeChips.length) return;
    const prefix = state.adeChips.length ? `[${state.adeChips.join(' ')}] ` : '';
    cs.messages.push({ role: 'human', text: prefix + text });
    cs.messages.push({ role: 'harness', text: `(${cs.harness}) 已收到指令，正在 ${cs.runtimeMode} 档位执行并更新 Diff…` });
    cs.bucket = 'running';
    cs.controller = 'human';
    cs.updatedAt = '刚刚';
    state.adeDraft = '';
    state.adeChips = [];
    render();
  }

  function triggerPanicStop() {
    state.panicStopped = true;
    state.machines.forEach(m => { m.policyCeiling = 'read-only'; });
    state.proposals.forEach(p => { if (p.status === 'pending') p.status = 'expired'; });
    state.codingSessions.forEach(cs => {
      if (cs.origin === 'mind' && cs.bucket === 'running') {
        cs.bucket = 'attention';
        cs.attentionReason = '已熔断';
        cs.controller = 'human';
        cs.messages.push({ role: 'system', text: '【Panic Stop】已全局熔断：全机降级 read-only，中断 Mind 活跃会话。' });
      }
    });
    pushToast('已触发 Panic Stop 全局熔断', 'error');
    render();
  }

  // --------------------------------------------------------------------------
  // Left Sidebar Renderer (Pic 1 #1 + Pic 2 #1, #2, #3)
  // --------------------------------------------------------------------------
  function renderSessionCard(cs) {
    const proj = getProject(cs.projectId);
    const machine = getMachine(cs.machineId);
    const isActive = state.activeSurface === 'session' && state.activeCodingSessionId === cs.id;

    return `
      <button class="session-card ${isActive ? 'active' : ''}" data-open-session="${cs.id}">
        <div class="sc-row-top">
          <span class="proj-chip">
            <span class="proj-icon" style="background:${proj.color};">${esc(proj.abbr)}</span>
            <span>${esc(proj.name)}</span>
            ${state.prefs.showBranch ? `<span class="badge badge-mono badge-neutral">${esc(cs.branch)}</span>` : ''}
          </span>
          <span>${esc(cs.updatedAt)}</span>
        </div>
        <div class="sc-title">
          ${cs.bucket === 'attention' ? `<span class="dot attention"></span>` : cs.bucket === 'running' ? `<span class="dot running"></span>` : ''}
          <span style="overflow:hidden;text-overflow:ellipsis;">${esc(cs.title)}</span>
        </div>
        <div class="sc-row-bottom">
          <span class="sc-machine">
            ${state.prefs.showMachine ? `
              <span class="dot ${machine.online ? 'online' : 'offline'}"></span>
              <span>${esc(machine.name)}</span>
            ` : ''}
            ${state.prefs.showMindBadge && cs.origin === 'mind' ? `<span class="badge badge-purple">Mind</span>` : ''}
            ${cs.attentionReason ? `<span class="badge badge-amber">${esc(cs.attentionReason)}</span>` : ''}
          </span>
          ${state.prefs.showHarness ? `<span class="harness-pill" title="Harness: ${esc(cs.harness)}">${esc(cs.harnessIcon)}</span>` : ''}
        </div>
      </button>
    `;
  }

  function renderLeftSidebar() {
    const q = state.searchQuery.trim().toLowerCase();
    const filtered = state.codingSessions.filter(cs => {
      if (!q) return true;
      const proj = getProject(cs.projectId);
      const m = getMachine(cs.machineId);
      return cs.title.toLowerCase().includes(q) || proj.name.toLowerCase().includes(q) || m.name.toLowerCase().includes(q);
    });

    const attention = filtered.filter(s => s.bucket === 'attention');
    const running = filtered.filter(s => s.bucket === 'running');
    const completed = filtered.filter(s => s.bucket === 'completed');
    const pCount = pendingCount();

    let listHtml = '';
    if (state.prefs.groupBy === 'status') {
      if (attention.length) {
        listHtml += `<div class="group-heading"><span>需要关注</span><span>${attention.length}</span></div>`;
        listHtml += attention.map(renderSessionCard).join('');
      }
      if (running.length) {
        listHtml += `<div class="group-heading"><span>Agent 进行中</span><span>${running.length}</span></div>`;
        listHtml += running.map(renderSessionCard).join('');
      }
    } else {
      // Optional user setting: group by Machine
      state.machines.forEach(m => {
        const ms = filtered.filter(s => s.machineId === m.id && s.bucket !== 'completed');
        if (!ms.length) return;
        listHtml += `
          <div class="group-heading">
            <span style="display:flex;align-items:center;gap:5px;">
              <span class="dot ${m.online ? 'online' : 'offline'}"></span> ${esc(m.name)}
            </span>
            <span>${ms.length}</span>
          </div>
        `;
        listHtml += ms.map(renderSessionCard).join('');
      });
    }

    return `
      <aside class="left-sidebar">
        <!-- Traffic lights only (no duplicate Settings/New buttons) -->
        <div class="sidebar-top-chrome">
          <div class="traffic-lights">
            <span class="tl red"></span><span class="tl yellow"></span><span class="tl green"></span>
          </div>
        </div>

        <!-- Pic 1 #1: Prominent Independent PA / Mind Tab -->
        <div class="pa-hero-zone">
          <div class="pa-hero-grid">
            <button class="pa-hero-card ${state.activeSurface === 'mind' ? 'active' : ''}" data-nav="mind">
              ${pCount ? `<span class="pa-unread-dot" title="${pCount} 条待审批 Dispatch Proposal">${pCount}</span>` : ''}
              ${renderPaAvatar('')}
              <div class="pa-hero-name">${esc(state.mindName)}</div>
              <div class="pa-hero-sub">Mind · 跨机大脑</div>
            </button>

            ${state.variant === 'B' ? `
              <button class="task-hero-card ${state.activeSurface === 'tasks' ? 'active' : ''}" data-nav="tasks">
                <span style="font-size:20px;">📋</span>
                <span style="font-weight:600;font-size:12px;">Tasks</span>
                <span class="badge badge-neutral">${state.tasks.length}</span>
              </button>
            ` : ''}
          </div>
        </div>

        <!-- Pic 2 #1: Search + Open Project + New Session -->
        <div class="ade-search-row">
          <div class="search-input-wrap">
            <span style="font-size:11px;">🔍</span>
            <input type="text" data-search-input value="${esc(state.searchQuery)}" placeholder="搜索会话 / 项目 / 机器" />
          </div>
          <button class="icon-btn" data-new-ade-session title="新建 Coding Session">✎</button>
        </div>

        <!-- Status-grouped Flat ADE Sessions -->
        <div class="sidebar-scroll">
          ${listHtml || `<div style="padding:18px 8px;text-align:center;color:var(--text-tertiary);font-size:12px;">无匹配会话</div>`}
        </div>

        <!-- Pic 2 #2: Collapsible Completed List -->
        <div class="completed-drawer">
          <button class="completed-toggle" data-toggle-completed>
            <span>已完成</span>
            <span style="display:flex;align-items:center;gap:6px;color:var(--text-tertiary);">
              <span>${completed.length}</span>
              <span>${state.completedExpanded ? '⌄' : '›'}</span>
            </span>
          </button>
          ${state.completedExpanded ? `
            <div class="completed-list">
              ${completed.map(renderSessionCard).join('')}
            </div>
          ` : ''}
        </div>

        <!-- Pic 2 #3: Bottom Utility Bar (Settings / PR / Issue / Usage | Refresh) -->
        <div class="sidebar-utility-bar">
          <div class="utility-left">
            <button class="icon-btn" data-open-settings title="设置（自定义列表与性能监控）">⚙</button>
            <button class="icon-btn ${state.activeSurface === 'prs' ? 'active' : ''}" data-nav="prs" title="PR 列表">⑂</button>
            <button class="icon-btn ${state.activeSurface === 'issues' ? 'active' : ''}" data-nav="issues" title="Issue 列表">⊙</button>
            <button class="icon-btn ${state.activeSurface === 'usage' ? 'active' : ''}" data-nav="usage" title="用量跟踪">📊</button>
          </div>
          <button class="icon-btn" data-refresh-all title="刷新所有 Machine 与 Hub 状态">↻</button>
        </div>
      </aside>
    `;
  }

  // --------------------------------------------------------------------------
  // Mind (PA) Surface + Pic 4 Right Mind Drawer
  // --------------------------------------------------------------------------
  function renderProposalCard(p) {
    const m = getMachine(p.targetMachineId);
    const proj = getProject(p.targetProjectId);
    const badgeMap = {
      pending: ['badge-amber', `待审批 · ${p.ttlText}`],
      approved: ['badge-green', '已批准并派发'],
      rejected: ['badge-neutral', '已拒绝'],
      expired: ['badge-red', '已熔断 / 过期']
    };
    const [cls, txt] = badgeMap[p.status];
    return `
      <div class="proposal-card">
        <div class="proposal-header">
          <span>⚡ Dispatch Proposal · ${esc(m.name)} / ${esc(proj.name)}</span>
          <span class="badge ${cls}">${esc(txt)}</span>
        </div>
        <div class="proposal-body">
          <div style="display:flex;flex-wrap:wrap;gap:5px;">
            <span class="badge badge-neutral"><span class="dot ${m.online ? 'online' : 'offline'}"></span> ${esc(m.name)} (${esc(m.label)})</span>
            <span class="badge badge-accent">Harness: ${esc(p.harness)}</span>
            <span class="badge badge-mono badge-neutral">⎇ ${esc(p.worktreeLabel)}</span>
          </div>
          <textarea class="proposal-textarea" data-prop-prompt="${p.id}" ${p.status !== 'pending' ? 'disabled' : ''}>${esc(p.prompt)}</textarea>
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;">
            <div style="display:flex;gap:6px;">
              <select class="compact-select" data-prop-rt="${p.id}" ${p.status !== 'pending' ? 'disabled' : ''}>
                <option value="approval-required" ${p.runtimeMode === 'approval-required' ? 'selected' : ''}>approval-required</option>
                <option value="auto-accept-edits" ${p.runtimeMode === 'auto-accept-edits' ? 'selected' : ''}>auto-accept-edits</option>
              </select>
              <select class="compact-select" data-prop-im="${p.id}" ${p.status !== 'pending' ? 'disabled' : ''}>
                <option value="default" ${p.interactionMode === 'default' ? 'selected' : ''}>default</option>
                <option value="plan" ${p.interactionMode === 'plan' ? 'selected' : ''}>plan</option>
              </select>
            </div>
            <div style="display:flex;gap:6px;">
              <button class="btn btn-ghost btn-xs" data-open-session="${p.targetSessionId}">查看会话 ↗</button>
              ${p.status === 'pending' ? `
                <button class="btn btn-secondary btn-xs" data-reject-prop="${p.id}">拒绝</button>
                <button class="btn btn-primary btn-xs" data-approve-prop="${p.id}">批准并派发</button>
              ` : ''}
            </div>
          </div>
        </div>
      </div>
    `;
  }

  function renderMindStage() {
    return `
      <main class="main-stage">
        <!-- Pic 1 #2: ONLY centered Liquid Glass PA name + icon pill (click -> Pic 4 drawer) -->
        <div class="stage-top-overlay">
          <button class="pa-top-pill liquid-glass" data-toggle-mind-drawer title="点击打开 Mind 信息、任务与 Machine 侧边栏">
            ${renderPaAvatar('pa-avatar-sm')}
            <span>${esc(state.mindName)}</span>
            <span style="font-size:10px;color:var(--text-tertiary);">›</span>
          </button>
        </div>

        <div class="chat-scroll">
          <div class="chat-column">
            <div class="chat-timestamp">今天 11:42</div>
            ${state.mindMessages.map(msg => msg.role === 'user' ? `
              <div class="bubble-user">${esc(msg.text)}</div>
            ` : `
              <div class="bubble-mind">
                <div>${esc(msg.text)}</div>
                ${msg.links ? `
                  <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;">
                    ${msg.links.map(l => `
                      <button class="uri-chip" data-open-session="${l.sessionId}">↗ ${esc(l.label)}</button>
                    `).join('')}
                  </div>
                ` : ''}
                ${msg.proposalId ? renderProposalCard(getProposal(msg.proposalId)) : ''}
              </div>
            `).join('')}
          </div>
        </div>

        <!-- Pic 1 #3: Minimal Floating Liquid Glass Composer (only + and Send) -->
        <div class="mind-composer-float">
          ${state.mindChips.length ? `
            <div style="display:flex;flex-wrap:wrap;gap:5px;padding-left:10px;">
              ${state.mindChips.map((c, i) => `
                <span class="badge badge-accent liquid-glass" style="padding:3px 8px;">
                  ${esc(c)} <button data-rm-mind-chip="${i}">×</button>
                </span>
              `).join('')}
            </div>
          ` : ''}
          <div class="mind-glass-bar liquid-glass">
            <button class="circle-btn subtle" data-add-mind-ref title="添加附件或 @跨机上下文">＋</button>
            <input
              type="text"
              data-mind-input
              value="${esc(state.mindDraft)}"
              placeholder="给 ${esc(state.mindName)} 发消息"
            />
            <button class="circle-btn send" data-send-mind title="发送 (Enter)">↑</button>
          </div>
        </div>
      </main>

      <!-- Pic 4: Right Mind Info & Settings Sidebar (opened by clicking top Liquid Glass PA pill) -->
      ${state.mindDrawerOpen ? renderMindRightDrawer() : ''}
    `;
  }

  function renderMindRightDrawer() {
    return `
      <aside class="right-drawer">
        <div class="drawer-header">
          <button class="icon-btn" data-open-settings title="Mind 与客户端设置">⚙</button>
          <button class="icon-btn" data-toggle-mind-drawer title="关闭">✕</button>
        </div>
        <div class="drawer-scroll">
          <div class="mind-drawer-hero">
            ${renderPaAvatar('pa-avatar-lg')}
            <div style="font-size:16px;font-weight:700;">${esc(state.mindName)}</div>
            <div class="seg-pills">
              <button class="seg-pill ${state.mindDrawerTab === 'activity' ? 'active' : ''}" data-mind-drawer-tab="activity">动态</button>
              <button class="seg-pill ${state.mindDrawerTab === 'tasks' ? 'active' : ''}" data-mind-drawer-tab="tasks">Task (${state.tasks.length})</button>
              <button class="seg-pill ${state.mindDrawerTab === 'memory' ? 'active' : ''}" data-mind-drawer-tab="memory">资料库</button>
            </div>
          </div>

          ${state.mindDrawerTab === 'activity' ? `
            <div class="drawer-group-label">
              <span>建议与自主任务</span>
              <button style="color:var(--accent);font-size:11px;" data-nav="tasks">全屏看板 ↗</button>
            </div>
            <div class="drawer-card">
              <button class="drawer-card-row" style="width:100%;text-align:left;" data-nav="tasks">
                <span>🕒 查看 Mind 自主研究与复查 Task (${state.tasks.length})</span>
                <span style="color:var(--text-tertiary);">›</span>
              </button>
              <button class="drawer-card-row" style="width:100%;text-align:left;" data-panic-stop>
                <span style="color:var(--red);">⏹ Panic Stop 全局熔断</span>
                <span class="badge ${state.panicStopped ? 'badge-red' : 'badge-neutral'}">${state.panicStopped ? '已触发' : '就绪'}</span>
              </button>
            </div>

            <div class="drawer-group-label">
              <span>已连接电脑 (Machines)</span>
              <span style="font-weight:400;">点击切换在线</span>
            </div>
            <div class="drawer-card">
              ${state.machines.map(m => `
                <button class="drawer-card-row" style="width:100%;text-align:left;" data-toggle-machine="${m.id}">
                  <div>
                    <div style="font-weight:600;display:flex;align-items:center;gap:6px;">
                      <span class="dot ${m.online ? 'online' : 'offline'}"></span>
                      ${esc(m.name)}
                    </div>
                    <div style="font-size:11px;color:var(--text-tertiary);margin-top:2px;">
                      ${m.online ? `${esc(m.label)} · 上限 ${esc(m.policyCeiling)}` : '休眠 / 离线（仅只读历史）'}
                    </div>
                  </div>
                  <span class="badge ${m.online ? 'badge-green' : 'badge-neutral'}">${m.online ? '在线' : '离线'}</span>
                </button>
              `).join('')}
            </div>
          ` : ''}

          ${state.mindDrawerTab === 'tasks' ? `
            <div class="drawer-group-label">
              <span>Mind Task 队列</span>
              <button style="color:var(--accent);font-size:11px;" data-nav="tasks">展开三栏看板 ↗</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${state.tasks.map(t => `
                <div class="task-card">
                  <div style="display:flex;justify-content:space-between;align-items:center;">
                    <span class="badge badge-accent">${esc(t.tag)}</span>
                  </div>
                  <div style="font-weight:600;font-size:12px;">${esc(t.title)}</div>
                  <div style="font-size:11.5px;color:var(--text-secondary);">${esc(t.desc)}</div>
                  <div style="display:flex;gap:6px;margin-top:2px;">
                    <button class="btn btn-secondary btn-xs" data-ask-task="${t.id}">追问 Mind</button>
                    ${t.linkedSessionId ? `<button class="btn btn-primary btn-xs" data-open-session="${t.linkedSessionId}">直达会话 ↗</button>` : ''}
                  </div>
                </div>
              `).join('')}
            </div>
          ` : ''}

          ${state.mindDrawerTab === 'memory' ? `
            <div class="drawer-group-label"><span>长期记忆与内核</span></div>
            <div class="drawer-card">
              <div class="drawer-card-row">
                <span>Mind 内核</span>
                <span class="badge badge-mono badge-neutral">Hermes v1 Sidecar</span>
              </div>
              <div class="drawer-card-row">
                <span>记忆后端</span>
                <span class="badge badge-neutral">Hermes 原生 (v1)</span>
              </div>
              <div class="drawer-card-row">
                <span>跨机索引</span>
                <span class="badge badge-green">Hub SQLite + FTS5</span>
              </div>
            </div>
          ` : ''}
        </div>
      </aside>
    `;
  }

  // --------------------------------------------------------------------------
  // ADE Coding Session Stage (Pic 2 #4, #5, #6 & Pic 3 Top-right Glass Bar)
  // --------------------------------------------------------------------------
  function renderAdeStage() {
    const cs = getSession(state.activeCodingSessionId);
    const proj = getProject(cs.projectId);
    const machine = getMachine(cs.machineId);

    return `
      <main class="main-stage">
        <!-- Top Overlay: Pic 2 #4 Rounded Liquid Glass Title Block + Pic 3 Top-Right Liquid Glass 3-Button Group -->
        <div class="stage-top-overlay">
          <div class="ade-title-pill liquid-glass">
            <span class="proj-icon" style="background:${proj.color};">${esc(proj.abbr)}</span>
            <span style="color:var(--text-secondary);font-weight:500;">${esc(proj.name)}</span>
            <span style="color:var(--text-tertiary);">/</span>
            <span class="ade-title-pill-text">${esc(cs.title)}</span>
          </div>

          <div class="ade-topright-controls liquid-glass" title="功能控制组（Liquid Glass）">
            <button class="glass-ctrl-btn ${state.infoHudOpen ? 'active' : ''}" data-toggle-info-hud title="项目与会话信息浮层开关">☰</button>
            <button class="glass-ctrl-btn ${state.bottomTerminalOpen ? 'active' : ''}" data-toggle-bottom-pty title="底部终端抽屉开关">⬓</button>
            <button class="glass-ctrl-btn ${state.rightPanelOpen ? 'active' : ''}" data-toggle-right-panel title="右侧工作台（Diff / 终端 / 文件）开关">◫</button>
          </div>
        </div>

        <!-- Pic 2 #5: Floating Liquid Glass Project & Session Info HUD -->
        ${state.infoHudOpen ? renderInfoHudPopover(cs, proj, machine) : ''}

        <!-- Conversation Transcript -->
        <div class="chat-scroll" style="padding-bottom:32px;">
          <div class="chat-column" style="${state.infoHudOpen && !state.rightPanelOpen ? 'margin-left:36px;max-width:640px;' : ''}">
            ${!machine.online ? `
              <div class="badge badge-amber" style="padding:7px 12px;border-radius:10px;justify-content:space-between;">
                <span>${esc(machine.name)} 当前离线 · 仅浏览 Hub 缓存的历史转录与 Diff 摘要</span>
                <button class="btn btn-secondary btn-xs" data-toggle-machine="${machine.id}">模拟恢复上线</button>
              </div>
            ` : ''}

            ${cs.messages.map(m => {
              if (m.role === 'human') return `<div class="ade-msg-user">${esc(m.text)}</div>`;
              if (m.role === 'system') return `<div class="badge badge-neutral" style="align-self:center;padding:4px 10px;">${esc(m.text)}</div>`;
              return `
                <div class="ade-msg-assistant">
                  <div style="font-size:11px;font-weight:600;color:var(--text-tertiary);margin-bottom:4px;">
                    ${m.role === 'mind' ? '✦ Mind 派发指令' : `${esc(cs.harnessIcon)} ${esc(cs.harness)}`}
                  </div>
                  <div>${esc(m.text)}</div>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <!-- ADE Bottom Composer + Floating Liquid Glass Stop / Scroll Controls -->
        <div class="ade-composer-dock">
          <div class="floating-action-pills">
            ${cs.bucket === 'running' ? `
              <button class="floating-pill liquid-glass" data-stop-session="${cs.id}">
                <span class="dot running"></span> ⏹ 停止生成
              </button>
            ` : ''}
            <button class="floating-pill liquid-glass" data-scroll-bottom>↓ 回到底部</button>
          </div>

          <div class="ade-composer-card liquid-glass">
            ${state.adeChips.length ? `
              <div style="display:flex;flex-wrap:wrap;gap:5px;">
                ${state.adeChips.map((c, i) => `
                  <span class="badge badge-accent">${esc(c)} <button data-rm-ade-chip="${i}">×</button></span>
                `).join('')}
              </div>
            ` : ''}
            <textarea
              data-ade-input
              ${!machine.online ? 'disabled' : ''}
              placeholder="${machine.online ? `向 ${cs.harness} 发送指令…` : '目标 Machine 离线，写入已禁用'}"
            >${esc(state.adeDraft)}</textarea>
            <div class="ade-composer-footer">
              <div style="display:flex;align-items:center;gap:6px;">
                <button class="icon-btn" data-open-diff-panel title="打开 Diff 审阅">±</button>
                <button class="btn btn-ghost btn-xs" data-ask-mind-cs="${cs.id}">✦ 带此会话问 Mind</button>
              </div>
              <div style="display:flex;align-items:center;gap:8px;">
                <span class="badge badge-neutral" title="1 Coding Session 固定绑定 1 Harness">${esc(cs.harnessIcon)} ${esc(cs.harness)}</span>
                <button class="btn btn-ghost btn-xs" data-open-handoff="${cs.id}" ${!machine.online ? 'disabled' : ''}>⇄ Handoff</button>
                <button class="circle-btn send" style="width:28px;height:28px;" data-send-ade="${cs.id}" ${!machine.online ? 'disabled' : ''}>↑</button>
              </div>
            </div>
          </div>

          <div class="ade-composer-meta-strip">
            <span>📁 ${esc(proj.worktrees.find(w => w.id === cs.worktreeId)?.path || proj.rootPath)}</span>
            <span>⎇ ${esc(cs.branch)} · ${esc(cs.runtimeMode)} × ${esc(cs.interactionMode)}</span>
          </div>
        </div>

        <!-- Pic 3: Bottom Terminal Drawer -->
        ${state.bottomTerminalOpen ? `
          <div class="bottom-pty-drawer">
            <div class="pty-header">
              <span>SwiftTerm PTY · ${esc(machine.name)} (${esc(cs.branch)})</span>
              <button style="color:#93A0B4;" data-toggle-bottom-pty>✕</button>
            </div>
            <div class="pty-body">
              ${cs.terminalLog.map(l => `<div>${esc(l)}</div>`).join('')}
            </div>
          </div>
        ` : ''}
      </main>

      <!-- Pic 2 #6: Right Workbench Sidebar (Launcher / Diff / Terminal / Files) -->
      ${state.rightPanelOpen ? renderAdeRightPanel(cs, machine) : ''}
    `;
  }

  function renderInfoHudPopover(cs, proj, machine) {
    return `
      <aside class="info-hud-popover liquid-glass-hud">
        <!-- Machine & Quick Actions -->
        <div class="hud-section">
          <div class="hud-row">
            <span style="display:flex;align-items:center;gap:6px;font-weight:600;">
              <span class="dot ${machine.online ? 'online' : 'offline'}"></span>
              ${esc(machine.name)}
            </span>
            <button class="badge badge-neutral" data-toggle-machine="${machine.id}" title="点击模拟上线/离线">${machine.online ? '在线' : '离线'}</button>
          </div>
          <button class="hud-row-btn" data-toast-msg="已通过本机协议在 Cursor 中打开 ${esc(proj.rootPath)}">
            <span>⬢ 在 Cursor 中打开</span>
            <span style="color:var(--text-tertiary);">⌄</span>
          </button>
          <button class="hud-row-btn" data-toast-msg="已打开 worktreeSetupCommand 脚本配置">
            <span>＋ 添加项目脚本</span>
          </button>
        </div>

        <!-- Mind Control / Takeover & Handoff -->
        <div class="hud-section">
          <div class="hud-row">
            <span style="color:var(--text-secondary);">控制权</span>
            <span class="badge ${cs.controller === 'mind' ? 'badge-purple' : 'badge-accent'}">
              ${cs.controller === 'mind' ? 'Mind 跟进中' : '人工接管'}
            </span>
          </div>
          <button class="btn ${cs.controller === 'mind' ? 'btn-primary' : 'btn-secondary'} btn-xs" style="width:100%;" data-toggle-takeover="${cs.id}">
            ${cs.controller === 'mind' ? '✋ 我来接管控制' : '✦ 交回 Mind 续写'}
          </button>
        </div>

        <!-- Branch / Worktree / Commit / Diff Stats -->
        <div class="hud-section">
          <div class="hud-row">
            <span>⎇ 分支 / Worktree</span>
            <select class="compact-select" data-switch-wt="${cs.id}" ${!machine.online ? 'disabled' : ''}>
              ${proj.worktrees.map(w => `
                <option value="${w.id}" ${w.id === cs.worktreeId ? 'selected' : ''}>${esc(w.name)}</option>
              `).join('')}
            </select>
          </div>
          <button class="hud-row-btn" data-toast-msg="已唤起 Git 提交并推送确认" ${!machine.online ? 'disabled' : ''}>
            <span>☁ 提交并推送</span>
            <span style="color:var(--text-tertiary);">⌄</span>
          </button>
          <button class="hud-row-btn" data-open-diff-panel>
            <span>± 改动 <span style="color:var(--text-tertiary);font-size:11px;">对比 origin</span></span>
            <span style="font-family:var(--font-mono);font-size:11.5px;">
              <span style="color:var(--green);">+${cs.additions}</span>
              <span style="color:var(--red);margin-left:4px;">-${cs.deletions}</span>
            </span>
          </button>
        </div>

        <!-- Session Todo & Context -->
        <div class="hud-section">
          <div class="hud-row">
            <span>任务进度</span>
            <span style="color:var(--green);font-weight:600;">${cs.todosDone}/${cs.todosTotal} ›</span>
          </div>
          <div class="meter-row">
            <span class="meter-label">上下文</span>
            <div class="meter-bar"><div class="meter-fill" style="width:${cs.contextPct}%;"></div></div>
            <span class="meter-val">${esc(cs.contextUsed)}</span>
          </div>
        </div>

        <!-- Configurable Quotas -->
        ${state.prefs.showQuotas ? `
          <div class="hud-section">
            ${state.quotas.map(q => `
              <div class="meter-row">
                <span class="meter-label">${esc(q.name)}</span>
                <div class="meter-bar"><div class="meter-fill" style="width:${q.pct}%;"></div></div>
                <span class="meter-val">${q.pct}%</span>
              </div>
            `).join('')}
          </div>
        ` : ''}

        <!-- Configurable Machine Telemetry (Pic 2 #5: 可配置开关) -->
        ${state.prefs.showTelemetry ? `
          <div class="hud-section">
            <div class="meter-row">
              <span class="meter-label">CPU</span>
              <div class="meter-bar"><div class="meter-fill" style="width:${machine.cpu}%;"></div></div>
              <span class="meter-val">${machine.cpu}%</span>
            </div>
            <div class="meter-row">
              <span class="meter-label">内存</span>
              <div class="meter-bar"><div class="meter-fill" style="width:68%;"></div></div>
              <span class="meter-val" style="min-width:74px;">${esc(machine.memUsed)}</span>
            </div>
            <div class="meter-row">
              <span class="meter-label">磁盘</span>
              <div class="meter-bar"><div class="meter-fill" style="width:58%;"></div></div>
              <span class="meter-val" style="min-width:74px;">${esc(machine.diskUsed)}</span>
            </div>
          </div>
        ` : `
          <div style="font-size:11px;color:var(--text-tertiary);display:flex;justify-content:space-between;">
            <span>机器性能监控已关闭</span>
            <button style="color:var(--accent);" data-open-settings>开启</button>
          </div>
        `}
      </aside>
    `;
  }

  function renderAdeRightPanel(cs, machine) {
    return `
      <aside class="right-drawer wide">
        <div class="drawer-header">
          <div style="display:flex;align-items:center;gap:4px;">
            <button class="btn btn-xs ${state.rightPanelTab === 'launcher' ? 'btn-secondary' : 'btn-ghost'}" data-rp-tab="launcher" title="打开面板菜单">＋</button>
            <button class="btn btn-xs ${state.rightPanelTab === 'diff' ? 'btn-secondary' : 'btn-ghost'}" data-rp-tab="diff">差异 (${cs.diffs.length})</button>
            <button class="btn btn-xs ${state.rightPanelTab === 'terminal' ? 'btn-secondary' : 'btn-ghost'}" data-rp-tab="terminal">终端</button>
            <button class="btn btn-xs ${state.rightPanelTab === 'files' ? 'btn-secondary' : 'btn-ghost'}" data-rp-tab="files">文件 (${cs.files.length})</button>
          </div>
          <div style="display:flex;align-items:center;gap:4px;">
            ${state.rightPanelTab === 'diff' ? `
              <button class="btn btn-xs ${state.diffMode === 'split' ? 'btn-primary' : 'btn-ghost'}" data-diff-mode="split">Split</button>
              <button class="btn btn-xs ${state.diffMode === 'unified' ? 'btn-primary' : 'btn-ghost'}" data-diff-mode="unified">Unified</button>
            ` : ''}
            <button class="icon-btn" data-toggle-right-panel title="收起右侧栏">✕</button>
          </div>
        </div>

        <div class="drawer-scroll" style="${state.rightPanelTab === 'diff' || state.rightPanelTab === 'terminal' ? 'padding:0;' : ''}">
          ${state.rightPanelTab === 'launcher' ? `
            <div class="panel-launcher">
              <div style="font-weight:600;color:var(--text-secondary);">打开面板</div>
              <div class="panel-launcher-list">
                <button class="launcher-item" data-rp-tab="diff"><span>± 差异 (Split / Unified Diff)</span><span class="kbd">D</span></button>
                <button class="launcher-item" data-rp-tab="terminal"><span>▸_ 终端 (SwiftTerm PTY)</span><span class="kbd">T</span></button>
                <button class="launcher-item" data-rp-tab="files"><span>📄 只读文件树</span><span class="kbd">F</span></button>
                <button class="launcher-item" data-nav="prs"><span>⑂ PR 列表</span><span class="kbd">P</span></button>
                <button class="launcher-item" data-nav="issues"><span>⊙ 已关联 Issue</span><span class="kbd">L</span></button>
                <button class="launcher-item" data-open-handoff="${cs.id}"><span>⇄ Handoff 跨机 / 换 Harness</span><span class="kbd">H</span></button>
              </div>
            </div>
          ` : ''}

          ${state.rightPanelTab === 'diff' ? renderDiffView(cs, machine) : ''}

          ${state.rightPanelTab === 'terminal' ? `
            <div class="bottom-pty-drawer" style="height:100%;border-top:none;">
              <div class="pty-body">
                ${cs.terminalLog.map(l => `<div>${esc(l)}</div>`).join('')}
              </div>
            </div>
          ` : ''}

          ${state.rightPanelTab === 'files' ? `
            <div style="font-size:11.5px;color:var(--text-tertiary);margin-bottom:10px;">
              ADR-0004：只读文件列表与变更统计（不替代 IDE）
            </div>
            ${cs.files.map(f => `
              <div class="drawer-card-row" style="border:1px solid var(--border-subtle);border-radius:8px;margin-bottom:6px;">
                <span style="font-family:var(--font-mono);font-size:11.5px;">${esc(f.path)}</span>
                <span style="font-family:var(--font-mono);font-size:11px;">
                  <span style="color:var(--green);">+${f.additions}</span>
                  <span style="color:var(--red);margin-left:4px;">-${f.deletions}</span>
                </span>
              </div>
            `).join('')}
          ` : ''}
        </div>
      </aside>
    `;
  }

  function renderDiffView(cs, machine) {
    if (!cs.diffs.length) {
      return `<div style="padding:28px;text-align:center;color:var(--text-tertiary);">当前工作区暂无未提交 Diff</div>`;
    }
    return cs.diffs.map(d => `
      <div class="diff-file-card">
        <div class="diff-file-header">
          <div style="display:flex;align-items:center;gap:6px;min-width:0;">
            <span class="badge ${d.staged ? 'badge-green' : 'badge-amber'}">${d.staged ? 'Staged' : 'Unstaged'}</span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(d.file)}</span>
          </div>
          <div style="display:flex;gap:4px;">
            <button class="btn btn-secondary btn-xs" data-stage-file="${esc(d.file)}" data-sid="${cs.id}" ${!machine.online ? 'disabled' : ''}>${d.staged ? 'Unstage' : 'Stage'}</button>
            <button class="btn btn-danger btn-xs" data-discard-file="${esc(d.file)}" data-sid="${cs.id}" ${!machine.online ? 'disabled' : ''}>Discard</button>
          </div>
        </div>
        <div style="padding:4px 10px;font-size:10.5px;color:var(--text-tertiary);border-bottom:1px solid var(--border-subtle);">
          @pierre/diffs · 点击任意行引用追问（Alt+点击直接发给 Mind）
        </div>
        <table class="diff-table">
          <tbody>
            ${d.hunks.map(h => {
              const ln = h.lnNew || h.lnOld || 1;
              if (state.diffMode === 'split') {
                return `
                  <tr class="diff-line ${h.type}" data-quote-line data-file="${esc(d.file)}" data-ln="${ln}">
                    <td class="diff-ln">${h.lnOld ?? ''}</td>
                    <td style="width:46%;border-right:1px solid var(--border-subtle);">${esc(h.type === 'add' ? '' : h.text)}</td>
                    <td class="diff-ln">${h.lnNew ?? ''}</td>
                    <td style="width:46%;">${esc(h.type === 'del' ? '' : h.text)}</td>
                  </tr>
                `;
              }
              return `
                <tr class="diff-line ${h.type}" data-quote-line data-file="${esc(d.file)}" data-ln="${ln}">
                  <td class="diff-ln">${h.lnOld ?? ''}</td>
                  <td class="diff-ln">${h.lnNew ?? ''}</td>
                  <td>${h.type === 'add' ? '+' : h.type === 'del' ? '-' : ' '} ${esc(h.text)}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `).join('');
  }

  // --------------------------------------------------------------------------
  // Secondary Utility Surfaces (Tasks Kanban / PRs / Issues / Usage)
  // --------------------------------------------------------------------------
  function renderUtilityStage() {
    if (state.activeSurface === 'tasks') {
      const cols = [
        { k: 'research', t: '自主研究（Mind 产出）' },
        { k: 'review', t: '待复查' },
        { k: 'todo', t: '个人待办 / 待审批' }
      ];
      return `
        <main class="main-stage">
          <div class="stage-top-overlay">
            <div class="ade-title-pill liquid-glass"><span>📋</span><span class="ade-title-pill-text">Mind Task 看板</span></div>
            <button class="ade-title-pill liquid-glass" data-nav="mind">← 返回 ${esc(state.mindName)}</button>
          </div>
          <div class="chat-scroll">
            <div class="kanban-grid">
              ${cols.map(c => `
                <div class="kanban-col">
                  <div style="font-weight:600;font-size:12px;">${c.t}</div>
                  ${state.tasks.filter(t => t.column === c.k).map(t => `
                    <div class="task-card">
                      <span class="badge badge-accent" style="align-self:flex-start;">${esc(t.tag)}</span>
                      <div style="font-weight:600;font-size:12.5px;">${esc(t.title)}</div>
                      <div style="font-size:12px;color:var(--text-secondary);">${esc(t.desc)}</div>
                      <div style="display:flex;gap:6px;margin-top:4px;">
                        <button class="btn btn-secondary btn-xs" data-ask-task="${t.id}">✦ 转入 Mind 追问</button>
                        ${t.linkedSessionId ? `<button class="btn btn-primary btn-xs" data-open-session="${t.linkedSessionId}">直达会话 ↗</button>` : ''}
                      </div>
                    </div>
                  `).join('')}
                </div>
              `).join('')}
            </div>
          </div>
        </main>
      `;
    }

    if (state.activeSurface === 'prs') {
      return `
        <main class="main-stage">
          <div class="stage-top-overlay">
            <div class="ade-title-pill liquid-glass"><span>⑂</span><span class="ade-title-pill-text">PR 列表</span></div>
          </div>
          <div class="chat-scroll">
            <div class="chat-column">
              ${state.prs.map(pr => `
                <div class="task-card" style="flex-direction:row;align-items:center;justify-content:space-between;">
                  <div>
                    <div style="font-weight:600;">${esc(pr.id)} ${esc(pr.title)}</div>
                    <div style="font-size:11.5px;color:var(--text-tertiary);">${esc(pr.repo)} · Checks: ${esc(pr.checks)}</div>
                  </div>
                  <div style="display:flex;gap:6px;align-items:center;">
                    <span class="badge badge-green">${esc(pr.status)}</span>
                    <button class="btn btn-primary btn-xs" data-open-session="${pr.sessionId}">打开关联会话 ↗</button>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        </main>
      `;
    }

    if (state.activeSurface === 'issues') {
      return `
        <main class="main-stage">
          <div class="stage-top-overlay">
            <div class="ade-title-pill liquid-glass"><span>⊙</span><span class="ade-title-pill-text">Issue 列表</span></div>
          </div>
          <div class="chat-scroll">
            <div class="chat-column">
              ${state.issues.map(iss => `
                <div class="task-card" style="flex-direction:row;align-items:center;justify-content:space-between;">
                  <div>
                    <div style="font-weight:600;">${esc(iss.id)} ${esc(iss.title)}</div>
                    <div style="font-size:11.5px;color:var(--text-tertiary);">${esc(iss.repo)}</div>
                  </div>
                  <div style="display:flex;gap:6px;align-items:center;">
                    <span class="badge badge-accent">${esc(iss.label)}</span>
                    ${iss.sessionId ? `<button class="btn btn-secondary btn-xs" data-open-session="${iss.sessionId}">关联会话 ↗</button>` : ''}
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        </main>
      `;
    }

    // Usage
    return `
      <main class="main-stage">
        <div class="stage-top-overlay">
          <div class="ade-title-pill liquid-glass"><span>📊</span><span class="ade-title-pill-text">Harness 与多机用量跟踪</span></div>
        </div>
        <div class="chat-scroll">
          <div class="chat-column">
            <div class="task-card" style="gap:10px;padding:14px;">
              <div style="font-weight:600;">各 Harness 配额余量</div>
              ${state.quotas.map(q => `
                <div class="meter-row">
                  <span class="meter-label" style="width:140px;">${esc(q.name)}</span>
                  <div class="meter-bar"><div class="meter-fill" style="width:${q.pct}%;"></div></div>
                  <span class="meter-val">${q.pct}%</span>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      </main>
    `;
  }

  // --------------------------------------------------------------------------
  // Modals (Settings, Handoff, State Debug)
  // --------------------------------------------------------------------------
  function renderModal() {
    if (!state.modal) return '';
    if (state.modal.type === 'settings') {
      return `
        <div class="modal-backdrop" data-close-modal>
          <div class="modal-card liquid-glass-hud" onclick="event.stopPropagation()">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong>⚙ 侧栏与信息浮层自定义设置</strong>
              <button data-close-modal>✕</button>
            </div>
            <div class="toggle-row">
              <span>ADE 列表分组方式</span>
              <select class="compact-select" data-pref-group>
                <option value="status" ${state.prefs.groupBy === 'status' ? 'selected' : ''}>按状态（需关注 / 进行中 / 已完成）</option>
                <option value="machine" ${state.prefs.groupBy === 'machine' ? 'selected' : ''}>按 Machine 分组</option>
              </select>
            </div>
            <label class="toggle-row"><span>会话卡片显示 Machine 名称</span><input type="checkbox" data-pref-toggle="showMachine" ${state.prefs.showMachine ? 'checked' : ''} /></label>
            <label class="toggle-row"><span>会话卡片显示 Harness 图标</span><input type="checkbox" data-pref-toggle="showHarness" ${state.prefs.showHarness ? 'checked' : ''} /></label>
            <label class="toggle-row"><span>会话卡片显示 Git 分支名</span><input type="checkbox" data-pref-toggle="showBranch" ${state.prefs.showBranch ? 'checked' : ''} /></label>
            <label class="toggle-row"><span>会话卡片显示 Mind 派发徽章</span><input type="checkbox" data-pref-toggle="showMindBadge" ${state.prefs.showMindBadge ? 'checked' : ''} /></label>
            <hr style="border:none;border-top:1px solid var(--border-subtle);" />
            <label class="toggle-row"><span>右侧信息浮层显示机器性能（CPU / 内存 / 磁盘）</span><input type="checkbox" data-pref-toggle="showTelemetry" ${state.prefs.showTelemetry ? 'checked' : ''} /></label>
            <label class="toggle-row"><span>右侧信息浮层显示 Harness 配额条</span><input type="checkbox" data-pref-toggle="showQuotas" ${state.prefs.showQuotas ? 'checked' : ''} /></label>
            <div style="display:flex;justify-content:flex-end;">
              <button class="btn btn-primary btn-xs" data-close-modal>完成</button>
            </div>
          </div>
        </div>
      `;
    }
    if (state.modal.type === 'handoff') {
      const cs = getSession(state.modal.sessionId);
      return `
        <div class="modal-backdrop" data-close-modal>
          <div class="modal-card liquid-glass-hud" onclick="event.stopPropagation()">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <strong>⇄ 结构化 Handoff（跨机 / 切 Harness）</strong>
              <button data-close-modal>✕</button>
            </div>
            <div style="font-size:12px;color:var(--text-secondary);">
              单条 Coding Session 固定绑定单一 Harness。Handoff 将基于前序转录与 Diff 摘要在目标环境开启挂接血缘指针的新会话。
            </div>
            <select id="ho-machine" class="compact-select">
              ${state.machines.map(m => `<option value="${m.id}" ${!m.online ? 'disabled' : ''}>${esc(m.name)} (${m.online ? '在线' : '离线'})</option>`).join('')}
            </select>
            <select id="ho-harness" class="compact-select">
              <option value="Claude Code">Claude Code</option>
              <option value="Codex">Codex</option>
              <option value="Cursor ACP">Cursor ACP</option>
            </select>
            <div style="display:flex;justify-content:flex-end;gap:8px;">
              <button class="btn btn-secondary btn-xs" data-close-modal>取消</button>
              <button class="btn btn-primary btn-xs" data-confirm-handoff="${cs.id}">发起 Handoff</button>
            </div>
          </div>
        </div>
      `;
    }
    if (state.modal.type === 'state-debug') {
      const snap = {
        variant: state.variant,
        sidebarMaterial: state.sidebarMaterial,
        activeSurface: state.activeSurface,
        mindDrawerOpen: state.mindDrawerOpen,
        infoHudOpen: state.infoHudOpen,
        bottomTerminalOpen: state.bottomTerminalOpen,
        rightPanelOpen: state.rightPanelOpen,
        prefs: state.prefs,
        panicStopped: state.panicStopped
      };
      return `
        <div class="modal-backdrop" data-close-modal>
          <div class="modal-card liquid-glass-hud" onclick="event.stopPropagation()">
            <div style="display:flex;justify-content:space-between;"><strong>Prototype Live State</strong><button data-close-modal>✕</button></div>
            <pre style="font-family:var(--font-mono);font-size:11px;background:var(--bg-code);padding:10px;border-radius:8px;overflow:auto;max-height:300px;">${esc(JSON.stringify(snap, null, 2))}</pre>
          </div>
        </div>
      `;
    }
    return '';
  }

  // --------------------------------------------------------------------------
  // Prototype Bottom Switcher
  // --------------------------------------------------------------------------
  function renderSwitcher() {
    const cur = VARIANTS.find(v => v.key === state.variant) || VARIANTS[0];
    return `
      <button class="proto-nav-btn" data-prev-variant title="上一个 (←)">←</button>
      <div class="proto-label">${cur.key} (${cur.name})</div>
      <button class="proto-nav-btn" data-next-variant title="下一个 (→)">→</button>
      <div class="proto-divider"></div>
      <select class="proto-select" data-set-sidebar-mat title="侧栏材质">
        <option value="solid" ${state.sidebarMaterial === 'solid' ? 'selected' : ''}>侧栏: Grok 实色</option>
        <option value="glass" ${state.sidebarMaterial === 'glass' ? 'selected' : ''}>侧栏: macOS 26 玻璃</option>
      </select>
      <button class="proto-pill-btn" data-toggle-theme>${state.theme === 'light' ? '🌙 深色' : '☀️ 浅色'}</button>
      <button class="proto-pill-btn" data-open-state>State</button>
      <button class="proto-pill-btn" data-reset>重置</button>
    `;
  }

  // --------------------------------------------------------------------------
  // Master Render & Delegated Events
  // --------------------------------------------------------------------------
  function render() {
    document.documentElement.setAttribute('data-theme', state.theme);
    const root = document.getElementById('app-root');
    root.setAttribute('data-sidebar-material', state.sidebarMaterial);

    let mainHtml = '';
    if (state.activeSurface === 'mind') mainHtml = renderMindStage();
    else if (state.activeSurface === 'session') mainHtml = renderAdeStage();
    else mainHtml = renderUtilityStage();

    root.innerHTML = renderLeftSidebar() + mainHtml + `
      <div class="toast-container">
        ${toasts.map(t => `<div class="toast liquid-glass" style="${t.tone === 'error' ? 'color:var(--red);' : ''}">${esc(t.text)}</div>`).join('')}
      </div>
    ` + renderModal();

    document.getElementById('prototype-switcher').innerHTML = renderSwitcher();
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-prev-variant],[data-next-variant],[data-toggle-theme],[data-open-state],[data-reset],[data-nav],[data-open-session],[data-toggle-completed],[data-open-settings],[data-close-modal],[data-new-ade-session],[data-refresh-all],[data-toggle-mind-drawer],[data-mind-drawer-tab],[data-toggle-machine],[data-approve-prop],[data-reject-prop],[data-add-mind-ref],[data-rm-mind-chip],[data-send-mind],[data-toggle-info-hud],[data-toggle-bottom-pty],[data-toggle-right-panel],[data-rp-tab],[data-diff-mode],[data-open-diff-panel],[data-toggle-takeover],[data-stop-session],[data-scroll-bottom],[data-send-ade],[data-rm-ade-chip],[data-ask-mind-cs],[data-ask-task],[data-open-handoff],[data-confirm-handoff],[data-stage-file],[data-discard-file],[data-quote-line],[data-panic-stop],[data-toast-msg]');
    if (!el) return;

    if (el.hasAttribute('data-prev-variant')) return cycleVariant(-1);
    if (el.hasAttribute('data-next-variant')) return cycleVariant(1);
    if (el.hasAttribute('data-toggle-theme')) { state.theme = state.theme === 'light' ? 'dark' : 'light'; return render(); }
    if (el.hasAttribute('data-open-state')) { state.modal = { type: 'state-debug' }; return render(); }
    if (el.hasAttribute('data-reset')) { const v = state.variant; state = window.KOTO_INITIAL_STATE(); applyVariantDefaults(v); pushToast('已重置演示状态'); return render(); }
    if (el.hasAttribute('data-close-modal')) { state.modal = null; return render(); }
    if (el.hasAttribute('data-nav')) { state.activeSurface = el.getAttribute('data-nav'); return render(); }
    if (el.hasAttribute('data-open-session')) return openSession(el.getAttribute('data-open-session'));
    if (el.hasAttribute('data-toggle-completed')) { state.completedExpanded = !state.completedExpanded; return render(); }
    if (el.hasAttribute('data-open-settings')) { state.modal = { type: 'settings' }; return render(); }
    if (el.hasAttribute('data-refresh-all')) return pushToast('已刷新所有 Machine、PR、Issue 与 Hub 增量事件');
    if (el.hasAttribute('data-toggle-mind-drawer')) { state.mindDrawerOpen = !state.mindDrawerOpen; return render(); }
    if (el.hasAttribute('data-mind-drawer-tab')) { state.mindDrawerTab = el.getAttribute('data-mind-drawer-tab'); return render(); }
    if (el.hasAttribute('data-toggle-machine')) {
      const m = getMachine(el.getAttribute('data-toggle-machine'));
      if (m) { m.online = !m.online; pushToast(`${m.name} 已切换为 ${m.online ? '在线' : '离线'}`); render(); }
      return;
    }
    if (el.hasAttribute('data-approve-prop')) return approveProposal(el.getAttribute('data-approve-prop'));
    if (el.hasAttribute('data-reject-prop')) return rejectProposal(el.getAttribute('data-reject-prop'));
    if (el.hasAttribute('data-add-mind-ref')) {
      const ref = '@REUSZENG-MBP/Koto';
      if (!state.mindChips.includes(ref)) state.mindChips.push(ref);
      return render();
    }
    if (el.hasAttribute('data-rm-mind-chip')) { state.mindChips.splice(Number(el.getAttribute('data-rm-mind-chip')), 1); return render(); }
    if (el.hasAttribute('data-send-mind')) return sendMindMsg();
    if (el.hasAttribute('data-toggle-info-hud')) { state.infoHudOpen = !state.infoHudOpen; return render(); }
    if (el.hasAttribute('data-toggle-bottom-pty')) { state.bottomTerminalOpen = !state.bottomTerminalOpen; return render(); }
    if (el.hasAttribute('data-toggle-right-panel')) { state.rightPanelOpen = !state.rightPanelOpen; return render(); }
    if (el.hasAttribute('data-rp-tab')) { state.rightPanelTab = el.getAttribute('data-rp-tab'); return render(); }
    if (el.hasAttribute('data-diff-mode')) { state.diffMode = el.getAttribute('data-diff-mode'); return render(); }
    if (el.hasAttribute('data-open-diff-panel')) { state.rightPanelOpen = true; state.rightPanelTab = 'diff'; return render(); }
    if (el.hasAttribute('data-toggle-takeover')) return toggleTakeover(el.getAttribute('data-toggle-takeover'));
    if (el.hasAttribute('data-stop-session')) {
      const cs = getSession(el.getAttribute('data-stop-session'));
      if (cs) { cs.bucket = 'attention'; cs.attentionReason = '已中断'; pushToast('已停止当前生成'); render(); }
      return;
    }
    if (el.hasAttribute('data-scroll-bottom')) {
      const sc = document.querySelector('.main-stage .chat-scroll');
      if (sc) sc.scrollTo({ top: sc.scrollHeight, behavior: 'smooth' });
      return;
    }
    if (el.hasAttribute('data-send-ade')) return sendAdeMsg(el.getAttribute('data-send-ade'));
    if (el.hasAttribute('data-rm-ade-chip')) { state.adeChips.splice(Number(el.getAttribute('data-rm-ade-chip')), 1); return render(); }
    if (el.hasAttribute('data-ask-mind-cs')) {
      const cs = getSession(el.getAttribute('data-ask-mind-cs'));
      if (cs) {
        state.mindChips.push(`@${cs.title.slice(0, 14)}…`);
        state.activeSurface = 'mind';
        pushToast('已挂载会话上下文并切回 Mind');
        render();
      }
      return;
    }
    if (el.hasAttribute('data-ask-task')) {
      const t = state.tasks.find(x => x.id === el.getAttribute('data-ask-task'));
      if (t) {
        state.mindChips.push(`@Task:${t.title.slice(0, 16)}…`);
        state.activeSurface = 'mind';
        pushToast('已将 Task 注入 Mind 追问');
        render();
      }
      return;
    }
    if (el.hasAttribute('data-open-handoff')) { state.modal = { type: 'handoff', sessionId: el.getAttribute('data-open-handoff') }; return render(); }
    if (el.hasAttribute('data-confirm-handoff')) {
      const src = getSession(el.getAttribute('data-confirm-handoff'));
      const mId = document.getElementById('ho-machine').value;
      const harness = document.getElementById('ho-harness').value;
      const m = getMachine(mId);
      const proj = state.projects.find(p => p.machineId === mId) || state.projects[0];
      const newId = 'cs-' + (state.codingSessions.length + 1);
      state.codingSessions.unshift({
        ...src,
        id: newId,
        title: `[Handoff] ${src.title}`,
        machineId: mId,
        projectId: proj.id,
        harness,
        harnessIcon: harness === 'Codex' ? '⌘' : harness === 'Cursor ACP' ? '◈' : '▲',
        bucket: 'running',
        attentionReason: null,
        controller: 'human',
        updatedAt: '刚刚',
        messages: [{ role: 'system', text: `结构化 Handoff 自 ${src.title} → ${m.name} (${harness})` }]
      });
      state.modal = null;
      openSession(newId);
      pushToast(`已完成 Handoff → ${m.name} (${harness})`);
      return;
    }
    if (el.hasAttribute('data-stage-file')) {
      const cs = getSession(el.getAttribute('data-sid'));
      const f = el.getAttribute('data-stage-file');
      const d = cs?.diffs.find(x => x.file === f);
      if (d) { d.staged = !d.staged; pushToast(`${f} 已 ${d.staged ? 'Stage' : 'Unstage'}`); render(); }
      return;
    }
    if (el.hasAttribute('data-discard-file')) {
      const cs = getSession(el.getAttribute('data-sid'));
      const f = el.getAttribute('data-discard-file');
      if (cs) { cs.diffs = cs.diffs.filter(x => x.file !== f); pushToast(`已 Discard ${f}`); render(); }
      return;
    }
    if (el.hasAttribute('data-quote-line')) {
      const ref = `@${el.getAttribute('data-file')}:${el.getAttribute('data-ln')}`;
      if (e.altKey) {
        state.mindChips.push(ref);
        state.activeSurface = 'mind';
        pushToast(`已将 ${ref} 引用至 Mind`);
      } else {
        state.adeChips.push(ref);
        pushToast(`已引用代码行 ${ref}`);
      }
      return render();
    }
    if (el.hasAttribute('data-new-ade-session')) {
      const id = 'cs-' + (state.codingSessions.length + 1);
      state.codingSessions.unshift({
        id,
        uri: `koto://machine/mac-local/project/proj-koto/session/${id}`,
        title: '新建 ADE Coding Session #' + state.codingSessions.length,
        projectId: 'proj-koto',
        machineId: 'mac-local',
        worktreeId: 'wt-main',
        branch: 'master',
        harness: 'Claude Code',
        harnessIcon: '▲',
        runtimeMode: 'approval-required',
        interactionMode: 'default',
        origin: 'human',
        controller: 'human',
        bucket: 'running',
        attentionReason: null,
        updatedAt: '刚刚',
        additions: 0, deletions: 0, contextUsed: '2k / 1m', contextPct: 2, todosDone: 0, todosTotal: 0,
        messages: [{ role: 'system', text: '已在本机 REUSZENG-MBP · Koto 创建新 Coding Session（Claude Code）。' }],
        files: [], diffs: [], terminalLog: ['$ # ready']
      });
      openSession(id);
      return;
    }
    if (el.hasAttribute('data-panic-stop')) return triggerPanicStop();
    if (el.hasAttribute('data-toast-msg')) return pushToast(el.getAttribute('data-toast-msg'));
  });

  document.addEventListener('change', (e) => {
    const el = e.target;
    if (el.hasAttribute('data-set-sidebar-mat')) { state.sidebarMaterial = el.value; return render(); }
    if (el.hasAttribute('data-pref-group')) { state.prefs.groupBy = el.value; return render(); }
    if (el.hasAttribute('data-pref-toggle')) {
      state.prefs[el.getAttribute('data-pref-toggle')] = el.checked;
      return render();
    }
    if (el.hasAttribute('data-switch-wt')) {
      const cs = getSession(el.getAttribute('data-switch-wt'));
      const proj = cs && getProject(cs.projectId);
      const wt = proj && proj.worktrees.find(w => w.id === el.value);
      if (cs && wt) { cs.worktreeId = wt.id; cs.branch = wt.name; pushToast(`已切换 Worktree → ${wt.name}`); render(); }
      return;
    }
    if (el.hasAttribute('data-prop-rt')) { const p = getProposal(el.getAttribute('data-prop-rt')); if (p) p.runtimeMode = el.value; }
    if (el.hasAttribute('data-prop-im')) { const p = getProposal(el.getAttribute('data-prop-im')); if (p) p.interactionMode = el.value; }
  });

  document.addEventListener('input', (e) => {
    const el = e.target;
    if (el.hasAttribute('data-search-input')) { state.searchQuery = el.value; return render(); }
    if (el.hasAttribute('data-mind-input')) { state.mindDraft = el.value; }
    if (el.hasAttribute('data-ade-input')) { state.adeDraft = el.value; }
    if (el.hasAttribute('data-prop-prompt')) { const p = getProposal(el.getAttribute('data-prop-prompt')); if (p) p.prompt = el.value; }
  });

  document.addEventListener('keydown', (e) => {
    const active = document.activeElement;
    if (active && active.hasAttribute('data-mind-input') && e.key === 'Enter') {
      e.preventDefault();
      return sendMindMsg();
    }
    const tag = (active && active.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (active && active.isContentEditable)) return;
    if (e.key === 'ArrowLeft') { e.preventDefault(); cycleVariant(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); cycleVariant(1); }
  });

  render();
})();
