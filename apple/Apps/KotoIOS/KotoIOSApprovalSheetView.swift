import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

private struct ReviewItem: Identifiable {
    let id: String
    let title: String
    let source: String
    let category: String
    let icon: KotoIconName
    let created: String
    let result: String?
    var expiry: String?
    var command: KotoMindApproval?
    var proposal: KotoDispatchProposal?
    var question: KotoRuntimeRequest?
    var runtime: KotoRuntimeRequest?
    var session: String?
}

private extension KotoMindApproval {
    var result: String? {
        switch status {
        case .pending: hasExpired ? "已过期" : nil
        case .approved: decision == .always ? "已允许同类操作" : decision == .session ? "已允许本次会话" : "已允许一次"
        case .denied: "已拒绝"
        case .expired: "已过期"
        case .cancelled: "已撤回"
        case .unknown: "不可处理"
        }
    }
}

struct Countdown: View {
    let expiry: String?
    var body: some View {
        if let expiry, let date = KotoStore.parseDispatchISO8601(expiry), date > Date.now {
            Text(timerInterval: Date.now...date, countsDown: true)
                .font(.footnote.monospacedDigit()).foregroundStyle(.orange)
                .multilineTextAlignment(.trailing).frame(width: 66)
        }
    }
}

struct KotoIOSApprovalSheetView: View {
    @Bindable var model: KotoIOSModel
    @Environment(\.dismiss) private var dismiss
    @State private var history = false
    @State private var path: [String] = []
    @State private var height = PresentationDetent.medium
    private var store: KotoStore { model.store }

    private var items: [ReviewItem] {
        var rows: [ReviewItem] = []
        for row in store.mindRequests {
            if let a = row.approval {
                rows.append(.init(id: "mind_approval:" + row.messageId, title: a.title,
                    source: model.assistantDisplayName + " · " + a.target, category: "命令审批", icon: .shieldLock,
                    created: a.createdAt, result: a.result, expiry: a.expiresAt, command: a))
            } else if let q = row.questionRequest {
                rows.append(.init(id: "mind_question:" + row.messageId, title: q.title,
                    source: model.assistantDisplayName, category: "补充提问", icon: .messageSquarePlus,
                    created: q.createdAt, result: outcome(q), question: q))
            }
        }
        for p in store.dispatchProposals {
            let expired = (KotoStore.parseDispatchISO8601(p.expiresAt) ?? .distantPast) <= Date()
            rows.append(.init(id: "dispatch_proposal:" + p.proposalId,
                title: p.title ?? KotoDispatchProposalPresentation.actionLabel(for: p.action),
                source: p.targetMachineName + " · " + p.targetProjectName, category: "跨设备派发", icon: .monitor,
                created: p.createdAt, result: p.status == .pending ? (expired ? "已过期" : nil)
                    : KotoDispatchProposalPresentation.statusPresentation(for: p.status).label,
                expiry: p.expiresAt, proposal: p))
        }
        let stack = model.approvalStackPresentation
        var requests = store.pendingRuntimeRequestsById
        for detail in store.sessionDetailsById.values {
            for entry in detail.transcript {
                if case .runtimeRequest(let q) = entry.kind, q.status != .pending { requests[q.requestId] = q }
            }
        }
        for q in requests.values {
            let session = store.sessionsById[q.sessionId]
            let machine = session.flatMap { store.machinesById[$0.machineId]?.name }
            let ask = q.questionGroup != nil || q.kind == .elicitation
            rows.append(.init(id: "runtime_request:" + q.requestId, title: q.title,
                source: session.map { [machine, $0.title].compactMap { $0 }.joined(separator: " · ") } ?? "开发会话",
                category: ask ? "补充提问" : "权限请求", icon: ask ? .messageSquarePlus : .shield,
                created: q.createdAt, result: outcome(q), runtime: q))
        }
        for session in stack.unloadedRuntimeRequestSessions {
            rows.append(.init(id: "session:" + session.sessionId, title: session.title,
                source: store.machinesById[session.machineId]?.name ?? "设备", category: "会话请求", icon: .shield,
                created: session.updatedAt, result: nil, session: session.sessionId))
        }
        return rows.sorted { $0.created == $1.created ? $0.id < $1.id : $0.created > $1.created }
    }

    private func outcome(_ request: KotoRuntimeRequest) -> String? {
        if request.status == .pending { return nil }
        if request.status == .cancelled { return "已撤回" }
        if request.decision == .decline { return "已拒绝" }
        return request.kind == .elicitation || request.questionGroup != nil ? "已回答" : "已允许"
    }

    var body: some View {
        NavigationStack(path: $path) {
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                inbox(items)
            }
            .navigationTitle("审批中心").navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: { KotoIcon(.x, size: 18, label: "关闭") }
                }
            }
            .navigationDestination(for: String.self) { id in
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    if let item = items.first(where: { $0.id == id }) {
                        review(item).navigationTitle(item.category).navigationBarTitleDisplayMode(.inline)
                    } else {
                        unavailable(id)
                    }
                }
            }
        }
        .presentationDetents([.medium, .large], selection: $height)
        .presentationDragIndicator(.visible)
        .onChange(of: model.apnsCoordinator.activeFocusedTarget?.id, initial: true) { _, id in
            if let id { height = .large; path = [id] }
        }
        .onChange(of: path) { _, next in if !next.isEmpty { height = .large } }
        .onAppear { model.hydrateApprovalSheetData() }
        .onDisappear { model.clearFocusedApprovalWake() }
        .overlay(alignment: .top) { KotoTopFeedback(model: model) }
    }

    private func inbox(_ rows: [ReviewItem]) -> some View {
        let visible = rows.filter { ($0.result != nil) == history }
        return List {
            ForEach(visible) { item in
                NavigationLink(value: item.id) {
                    HStack(spacing: 12) {
                        KotoIcon(item.icon, size: 21, color: .secondary)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(item.title)
                            Text((item.result ?? item.category) + " · " + item.source)
                                .font(.footnote).foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                        if !history { Countdown(expiry: item.expiry) }
                    }.padding(.vertical, 3)
                }
            }
        }.listStyle(.insetGrouped).contentMargins(.top, 12, for: .scrollContent)
        .refreshable { model.hydrateApprovalSheetData() }
        .safeAreaInset(edge: .top) {
            Picker("请求状态", selection: $history) {
                Text("待处理 \(rows.filter { $0.result == nil }.count)").tag(false)
                Text("已处理").tag(true)
            }.pickerStyle(.segmented).padding(.horizontal, 20).padding(.top, 4)
        }
        .overlay {
            if visible.isEmpty {
                if model.isHydratingApprovals { ProgressView() }
                else { Text(!store.isHubConnected ? "离线，暂无缓存记录" : history ? "暂无处理记录" : "没有待处理的请求").foregroundStyle(.secondary) }
            }
        }
    }

    @ViewBuilder private func unavailable(_ id: String) -> some View {
        switch model.apnsCoordinator.focusedApprovalWakePhase {
        case .loadingSnapshot(let target) where target.id == id: ProgressView()
        case .failed(let target, _) where target.id == id:
            Button("重新加载请求") { Task { await model.apnsCoordinator.wakeForApprovalReview(target: target) } }
        case .snapshotReady(let snapshot) where KotoFocusedApprovalTarget(kind: snapshot.kind, approvalId: snapshot.approvalId).id == id:
            List {
                Text(snapshot.runtimeRequest?.title ?? snapshot.sessionTitle ?? "请求详情")
                Text(snapshot.status == .expired ? "已过期" : snapshot.status == .cancelled ? "已撤回" :
                    snapshot.status == .rejected ? "已拒绝" : snapshot.status == .pending ? "请求暂不可用" : "已处理")
            }
        default: Text("该请求已处理或已失效").foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private func review(_ item: ReviewItem) -> some View {
        if let a = item.command {
            MindReview(model: model, request: a)
        } else if let p = item.proposal {
            DispatchReview(model: model, proposal: p)
        } else if let request = item.runtime ?? item.question {
            RequestReview(model: model, request: request, source: item.source, result: item.result, mind: item.question != nil)
        } else if let session = item.session {
            Button("前往会话") { model.jumpToCodingSession(session) }
        }
    }
}

private extension KotoMindApprovalDecision {
    var label: String {
        switch self {
        case .deny: "拒绝"
        case .once: "允许本次"
        case .session: "本会话允许"
        case .always: "始终允许"
        case .unknown: "不可用"
        }
    }
}

struct ReviewButtons: View {
    var reject: (() -> Void)?
    let label: String?
    let disabled: Bool
    var rejectDisabled = false
    let submit: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            if let reject { Button("拒绝", action: reject).buttonStyle(.glass).disabled(rejectDisabled) }
            if let label {
                Button(action: submit) { Text(label).frame(maxWidth: .infinity) }
                    .buttonStyle(.glassProminent).disabled(disabled)
            }
        }.controlSize(.large).padding(.horizontal, 22).padding(.bottom, 10)
    }
}

struct CompactReviewActions<Actions: View>: View {
    let title: String
    @Binding var expanded: Bool
    @ViewBuilder let actions: () -> Actions

    private var disclosure: some View {
        Button { expanded.toggle() } label: {
            CompactActionLabel(title: expanded ? "收起" : title)
        }.foregroundStyle(.secondary)
    }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack { disclosure.fixedSize(); Spacer(); actions().fixedSize() }
            VStack(alignment: .leading, spacing: 0) {
                disclosure
                actions().frame(maxWidth: .infinity, alignment: .trailing)
            }
        }.font(.footnote).tint(.primary)
    }
}

struct CompactActionLabel: View {
    let title: String
    var body: some View {
        Text(title).fixedSize(horizontal: false, vertical: true)
            .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
    }
}

struct CompactPermissionActions: View {
    let reject: (() -> Void)?
    let once: (() -> Void)?
    let session: (() -> Void)?
    let always: (() -> Void)?

    var body: some View {
        HStack {
            if let reject { Button(action: reject) { CompactActionLabel(title: "拒绝") } }
            HStack(spacing: 0) {
                if let once {
                    Button(action: once) {
                        CompactActionLabel(title: "允许本次").padding(.horizontal, 10).contentShape(Rectangle())
                    }
                }
                if session != nil || always != nil {
                    Menu {
                        if let session { Button("本会话允许", action: session) }
                        if let always { Button("始终允许", action: always) }
                    } label: {
                        KotoIcon(.chevronDown, size: 14, label: "更多授权方式")
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                }
            }.foregroundStyle(Color(uiColor: .systemBackground))
                .background {
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.menuRow)
                        .fill(Color.primary).padding(.vertical, 5)
                }
        }
    }
}

struct MindReview: View {
    let model: KotoIOSModel
    let request: KotoMindApproval
    var compact = false
    @State private var expanded = false
    @State private var choice = 0
    @State private var confirm = false
    @State private var error = false
    private var options: [KotoMindApprovalDecision] {
        [.once, .session, .always].filter { request.choices.contains($0) }
    }

    private func submit(_ decision: KotoMindApprovalDecision) {
        error = false
        Task {
            do { try await model.store.respondToMindApproval(request, decision: decision) }
            catch { self.error = true }
        }
    }

    private func decide(_ decision: KotoMindApprovalDecision) {
        if decision == .always { confirm = true } else { submit(decision) }
    }

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let enabled = model.store.canRespond(request)
            if compact {
                if let result = request.result {
                    Text(result + " · " + request.title).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        heading
                        if expanded { command }
                        CompactReviewActions(title: "查看命令", expanded: $expanded) {
                            CompactPermissionActions(
                                reject: request.choices.contains(.deny) ? { submit(.deny) } : nil,
                                once: options.contains(.once) ? { submit(.once) } : nil,
                                session: options.contains(.session) ? { decide(.session) } : nil,
                                always: options.contains(.always) ? { decide(.always) } : nil
                            ).disabled(!enabled)
                        }
                        notice(enabled)
                    }.padding(12).frame(maxWidth: .infinity, alignment: .leading)
                        .overlay(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl).stroke(KotoDesignTokens.Colors.borderSubtle))
                }
            } else {
                List {
                    heading
                    command
                    if let result = request.result { Text(result) }
                    else {
                        if !options.isEmpty {
                            Picker("允许范围", selection: $choice) {
                                ForEach(options.indices, id: \.self) { i in Text(options[i].label).tag(i) }
                            }.disabled(!enabled)
                        }
                        notice(enabled)
                    }
                }.contentMargins(.top, 10, for: .scrollContent)
                .safeAreaInset(edge: .bottom) {
                    if request.result == nil && enabled {
                        let selected = options.indices.contains(choice) ? options[choice] : nil
                        ReviewButtons(reject: request.choices.contains(.deny) ? { submit(.deny) } : nil,
                            label: selected?.label, disabled: false) { if let selected { decide(selected) } }
                    }
                }
            }
        }.confirmationDialog("今后遇到同类操作时将自动允许", isPresented: $confirm, titleVisibility: .visible) {
            Button("始终允许同类操作") { submit(.always) }
            Button("取消", role: .cancel) {}
        }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                if compact { KotoIcon(.shieldLock, color: .orange) }
                Text(request.title).font(compact ? .subheadline.weight(.semibold) : .headline)
                Spacer()
                if request.result == nil { Countdown(expiry: request.expiresAt) }
            }
            Text(request.target + (compact ? " · " + request.impact : "")).font(.footnote).foregroundStyle(.secondary)
            if !compact { Text(request.impact).font(.subheadline) }
        }
    }

    private var command: some View {
        Text(request.command).font(.system(.footnote, design: .monospaced))
            .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
    }

    @ViewBuilder private func notice(_ enabled: Bool) -> some View {
        if error { Text("未能确认处理结果，请刷新后重试").font(.footnote) }
        else if !enabled {
            Text(model.store.isMindOnline ? "等待确认" : "当前离线，仅可查看").font(.footnote).foregroundStyle(.secondary)
        }
    }
}

private struct RequestReview: View {
    let model: KotoIOSModel
    let request: KotoRuntimeRequest
    let source: String
    let result: String?
    let mind: Bool
    @State private var choice = 0
    @State private var note = ""
    @State private var confirmAlways = false
    private var options: [KotoRuntimeRequestDecision] {
        [.accept, .acceptForSession, .acceptAlways].filter { supported($0) }
    }
    private func supported(_ decision: KotoRuntimeRequestDecision) -> Bool {
        request.options.isEmpty ? (decision == .accept || decision == .decline)
            : KotoRuntimeRequestPolicy.matchingOptionId(in: request, for: decision) != nil
    }
    private func submit(_ decision: KotoRuntimeRequestDecision, confirmedAlways: Bool = false) {
        guard supported(decision) else { return }
        guard let decision = KotoRuntimeRequestPolicy.confirmedDecision(decision, confirmedAlways: confirmedAlways) else {
            confirmAlways = true
            return
        }
        model.respondToRuntimeRequest(request, decision: decision,
            selectedOptionId: KotoRuntimeRequestPolicy.matchingOptionId(in: request, for: decision),
            responsePayload: decision == .decline ? KotoRuntimeRequestPolicy.declineResponsePayload(note: note) : nil)
    }

    var body: some View {
        let ask = mind || request.questionGroup != nil || request.kind == .elicitation
        let writable = model.store.isHubConnected && model.store.isSessionWritable(request.sessionId)
            && model.store.pendingRuntimeRequestsById[request.requestId] == request
            && !model.inFlightRuntimeRequestIds.contains(request.requestId)
        List {
            VStack(alignment: .leading, spacing: 6) {
                Text(request.title).font(.headline)
                Text(source).font(.footnote).foregroundStyle(.secondary)
                if let message = request.message { Text(message).textSelection(.enabled) }
            }
            if let call = request.toolCall { KotoToolCallDisclosure(toolCall: call, initiallyExpanded: true) }
            if let result { Text(result) }
            else if !ask {
                if !options.isEmpty {
                    Picker("允许范围", selection: $choice) {
                        ForEach(options.indices, id: \.self) { i in Text(label(options[i])).tag(i) }
                    }.disabled(!writable)
                }
                if supported(.decline) { TextField("拒绝原因（选填）", text: $note) }
                if !writable { Text("当前无法处理，请检查设备连接") }
                if let error = model.runtimeRequestErrorById[request.requestId] { Text(error) }
            }
        }.safeAreaInset(edge: .bottom) {
            if ask || result != nil {
                ReviewButtons(label: result == nil ? "前往会话回答" : "前往会话", disabled: false) {
                    if mind {
                        model.selectedMindQuestionId = request.requestId
                        model.jumpToSourceMindSession(request.sessionId)
                    } else { model.jumpToCodingSession(request.sessionId) }
                }
            } else {
                let selected = options.indices.contains(choice) ? options[choice] : nil
                ReviewButtons(reject: supported(.decline) ? { submit(.decline) } : nil,
                    label: selected.map(label), disabled: !writable, rejectDisabled: !writable) {
                    if let selected { submit(selected) }
                }
            }
        }.confirmationDialog("今后遇到同类操作时将自动允许", isPresented: $confirmAlways, titleVisibility: .visible) {
            Button("始终允许同类操作") {
                if writable && result == nil { submit(.acceptAlways, confirmedAlways: true) }
            }
            Button("取消", role: .cancel) {}
        }
    }

    private func label(_ decision: KotoRuntimeRequestDecision) -> String {
        decision == .accept ? "允许本次" : decision == .acceptAlways ? "始终允许同类操作" : "本会话允许"
    }
}
