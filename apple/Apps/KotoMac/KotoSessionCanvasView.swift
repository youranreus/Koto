import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid high-whitespace Coding Session canvas for KotoMac local ADE workbench.
/// Liquid Glass is strictly reserved for the top-left floating header capsule and bottom floating composer.
struct KotoSessionCanvasView: View {
    private static let topbarCapsuleHeight: CGFloat = 38

    @Bindable var model: KotoMacWorkbenchModel
    @Namespace private var composerNamespace
    @State private var canvasSize: CGSize = .zero
    @State private var bottomInsetHeight: CGFloat = 156
    @State private var scrollFollowState = KotoStreamScrollFollowState()
    @State private var isUserScrollDragging = false
    @State private var scrollToBottomRequestToken = 0

    private var infoPanelMode: KotoProjectInfoPresentationMode {
        KotoProjectInfoLayoutPolicy.presentationMode(
            canvasWidth: canvasSize.width,
            isDiffSidebarOpen: model.isDiffSidebarOpen
        )
    }

    private var infoPanelMaxHeight: CGFloat {
        KotoProjectInfoLayoutPolicy.maxPanelHeight(
            canvasHeight: canvasSize.height > 0 ? canvasSize.height : 640,
            composerReservedHeight: bottomInsetHeight
        )
    }

    var body: some View {
        let currentInfoMode = infoPanelMode
        let currentInfoMaxHeight = infoPanelMaxHeight

        ZStack(alignment: .topLeading) {
            KotoDesignTokens.Colors.canvasBackground
                .ignoresSafeArea()

            Group {
                if let session = model.selectedSession {
                    sessionStream(for: session)
                } else if let pending = model.pendingNewSessionLaunch {
                    pendingSessionStream(for: pending)
                } else {
                    KotoNewSessionSurfaceView(model: model, composerNamespace: composerNamespace)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            if model.isProjectInfoPopoverOpen && currentInfoMode == .popover {
                Color.clear
                    .contentShape(Rectangle())
                    .ignoresSafeArea()
                    .onTapGesture {
                        model.closeProjectInfoPopover()
                    }
            }

            topLeftFloatingHeader
                .padding(.top, 10)
                .padding(.leading, 16)
                .padding(.trailing, 16)

            if model.isProjectInfoPopoverOpen {
                HStack(alignment: .top) {
                    Spacer(minLength: 0)
                    KotoProjectInfoPopoverView(
                        model: model,
                        mode: currentInfoMode,
                        maxHeight: currentInfoMaxHeight
                    )
                }
                .padding(.top, KotoProjectInfoLayoutPolicy.topHeaderClearance)
                .padding(.trailing, 16)
                .transition(.opacity)
            }
        }
        .overlay(alignment: .bottom) {
            if model.selectedSession != nil && scrollFollowState.showsScrollToBottomButton {
                scrollToBottomFloatingButton
                    .padding(.bottom, 2)
                    .transition(.scale(scale: 0.85).combined(with: .opacity))
            }
        }
        .modifier(
            KotoPopoverEscapeDismissModifier(
                isActive: model.isProjectInfoPopoverOpen
                    && currentInfoMode == .popover
                    && !model.isRenamingTopbarTitle
                    && !model.isHandoffSheetPresented
                    && model.pendingSessionDeletion == nil
                    && model.previewingAttachment == nil,
                onEscape: {
                    model.closeProjectInfoPopover()
                }
            )
        )
        .animation(.easeInOut(duration: 0.2), value: model.store.lastNotice)
        .animation(.easeInOut(duration: 0.2), value: model.settledUndoToast)
        .animation(.easeInOut(duration: 0.18), value: model.isProjectInfoPopoverOpen)
        .animation(.easeInOut(duration: 0.2), value: currentInfoMode)
        .animation(.easeInOut(duration: 0.16), value: scrollFollowState.showsScrollToBottomButton)
        .onChange(of: model.store.connectionState.isConnected) { wasConnected, isConnected in
            if !wasConnected && isConnected {
                model.clearAttachmentLoadFailures()
            }
            model.syncMachineMetricsSubscription()
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            VStack(spacing: KotoDesignTokens.Spacing.sm) {
                if let notice = model.store.lastNotice {
                    transientNoticeToast(notice)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }

                if let toast = model.settledUndoToast {
                    settledUndoToastView(toast)
                        .transition(.move(edge: .bottom).combined(with: .opacity))
                }

                if model.isShowingConversationCanvas {
                    HStack {
                        Spacer(minLength: 0)
                        KotoFloatingComposerView(model: model, showsContextStrip: true)
                            .matchedGeometryEffect(id: "ade-composer-card", in: composerNamespace)
                        Spacer(minLength: 0)
                    }
                }
            }
            .padding(.horizontal, KotoDesignTokens.Spacing.xl)
            .padding(.bottom, model.isShowingConversationCanvas ? KotoDesignTokens.Spacing.md : KotoDesignTokens.Spacing.lg)
            .padding(.top, model.isShowingConversationCanvas ? KotoDesignTokens.Spacing.md : KotoDesignTokens.Spacing.xs)
            .background {
                if model.isShowingConversationCanvas {
                    LinearGradient(
                        stops: [
                            .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0), location: 0.0),
                            .init(color: KotoDesignTokens.Colors.canvasBackground.opacity(0.82), location: 0.38),
                            .init(color: KotoDesignTokens.Colors.canvasBackground, location: 0.72),
                        ],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                    .allowsHitTesting(false)
                }
            }
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.height
            } action: { newHeight in
                if newHeight > 0 {
                    bottomInsetHeight = newHeight
                }
            }
        }
        .animation(.spring(response: 0.34, dampingFraction: 0.88), value: model.isShowingConversationCanvas)
        .onGeometryChange(for: CGSize.self) { proxy in
            proxy.size
        } action: { newSize in
            canvasSize = newSize
        }
        .sheet(isPresented: $model.isHandoffSheetPresented, onDismiss: {
            model.handoffSourceSessionId = nil
        }) {
            KotoHandoffSheetView(model: model)
        }
        .sheet(item: $model.pendingSessionDeletion) { pending in
            KotoDeleteSessionConfirmationSheet(
                pending: pending,
                shouldRemoveWorktree: $model.deleteShouldRemoveWorktree,
                isDeleting: model.isDeletingSession,
                onCancel: {
                    model.cancelDeleteSession()
                },
                onConfirm: {
                    model.confirmDeleteSession()
                }
            )
        }
        .alert(
            "受管 Worktree 存在未提交改动",
            isPresented: Binding(
                get: { model.pendingDirtyWorktreeSessionDelete != nil },
                set: { if !$0 { model.pendingDirtyWorktreeSessionDelete = nil } }
            ),
            presenting: model.pendingDirtyWorktreeSessionDelete
        ) { _ in
            Button("取消", role: .cancel) {
                model.pendingDirtyWorktreeSessionDelete = nil
            }
            Button("强制删除并回收 Worktree", role: .destructive) {
                model.confirmForceDeleteWithDirtyWorktree()
            }
        } message: { dirty in
            let summary = dirty.conflict.dirtySummary.isEmpty ? "" : "\n\n\(dirty.conflict.dirtySummary)"
            Text("分支 \(dirty.conflict.branch) 上有 \(dirty.conflict.changedFilesCount) 处未提交变更，继续操作将永久删除该会话并丢弃未提交工作区内容。\(summary)")
        }
        .sheet(
            item: Binding(
                get: { model.previewingAttachment.map(AttachmentPreviewSheetItem.init) },
                set: { if $0 == nil { model.previewingAttachment = nil } }
            )
        ) { item in
            KotoAttachmentPreviewSheet(
                attachment: item.attachment,
                data: model.attachmentDataCacheById[item.attachment.attachmentId],
                isExpired: item.attachment.status == .expired
                    || model.attachmentExpiredIds.contains(item.attachment.attachmentId),
                loadFailure: model.attachmentLoadFailuresById[item.attachment.attachmentId],
                isOffline: model.isActiveTargetReadOnly
            )
        }
        .alert(
            "受管 Worktree 存在未提交改动",
            isPresented: Binding(
                get: { model.pendingDirtyWorktreeConflict != nil },
                set: { if !$0 { model.pendingDirtyWorktreeConflict = nil } }
            ),
            presenting: model.pendingDirtyWorktreeConflict
        ) { conflict in
            Button("取消", role: .cancel) {
                model.pendingDirtyWorktreeConflict = nil
            }
            Button("强制回收 Worktree", role: .destructive) {
                model.requestRemoveWorktree(conflict.worktreeId, force: true)
            }
        } message: { conflict in
            let summary = conflict.dirtySummary.isEmpty ? "" : "\n\n\(conflict.dirtySummary)"
            Text("分支 \(conflict.branch) 上有 \(conflict.changedFilesCount) 处未提交变更，继续强制回收将丢弃未提交工作区内容。\(summary)")
        }
    }

    // MARK: - Top-Left Floating Liquid Glass Header Capsule

    private var topLeftFloatingHeader: some View {
        KotoFloatingGlassGroup(spacing: KotoDesignTokens.Spacing.sm) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                unifiedHeaderTitlePill
                    .layoutPriority(1)

                if let session = model.selectedSession, session.origin == .mind {
                    mindProvenanceBadge(for: session)
                        .layoutPriority(0.6)
                }

                if let session = model.selectedSession,
                   let sourceSessionId = session.handoffFromSessionId {
                    handoffSourceBadge(for: session, sourceSessionId: sourceSessionId)
                        .layoutPriority(0.5)
                }

                if !model.selectedSessionDerivedHandoffs.isEmpty {
                    derivedHandoffsBadge(model.selectedSessionDerivedHandoffs)
                        .layoutPriority(0.5)
                }

                Spacer(minLength: 4)

                topRightThreeButtonControlGroup
                    .fixedSize(horizontal: true, vertical: false)
                    .layoutPriority(3)
            }
        }
    }

    private var unifiedHeaderTitlePill: some View {
        let projectName = model.selectedProject?.name ?? "未选择 Project"
        let projectKey = model.selectedProject?.projectId ?? projectName
        let isRemote = !model.isActiveTargetLocalMachine
        let remoteMachineName = model.activeTargetMachine?.name ?? model.activeTargetMachineId

        return HStack(spacing: 8) {
            if model.selectedProject != nil {
                KotoProjectMonogram(
                    projectKey: projectKey,
                    projectName: projectName,
                    size: 18
                )
            }

            if isRemote, let remoteMachineName {
                HStack(spacing: 4) {
                    Circle()
                        .fill(model.isActiveTargetReadOnly ? KotoDesignTokens.Colors.statusOffline : KotoDesignTokens.Colors.statusOnline)
                        .frame(width: 5.5, height: 5.5)
                    Text(remoteMachineName)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(
                    Capsule()
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )
                .fixedSize()
            }

            Text(projectName)
                .font(KotoDesignTokens.Typography.headerCapsuleSubtitle)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .lineLimit(1)
                .truncationMode(.tail)

            Text("/")
                .font(KotoDesignTokens.Typography.headerCapsuleSubtitle)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .fixedSize()

            if let session = model.selectedSession, model.isRenamingTopbarTitle {
                KotoInlineRenameField(
                    text: $model.renameDraftTitle,
                    font: KotoDesignTokens.Typography.headerCapsuleTitle,
                    horizontalPadding: 6,
                    onCommit: {
                        model.commitRename(forSessionId: session.sessionId)
                    },
                    onCancel: {
                        model.cancelRename()
                    }
                )
                .frame(minWidth: 100, idealWidth: 180, maxWidth: 280)
            } else {
                Text(headerSessionTitle)
                    .font(KotoDesignTokens.Typography.headerCapsuleTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .onTapGesture(count: 2) {
                        model.beginTopbarRename()
                    }
                    .help(
                        model.selectedSession != nil && !model.isActiveTargetReadOnly
                            ? "双击重命名会话"
                            : headerSessionTitle
                    )
            }

            if model.isActiveTargetReadOnly {
                HStack(spacing: 4) {
                    Circle()
                        .fill(KotoDesignTokens.Colors.statusAttention)
                        .frame(width: 5.5, height: 5.5)
                    Text("只读")
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(
                    Capsule()
                        .fill(KotoDesignTokens.Colors.statusAttention.opacity(0.12))
                )
                .fixedSize()
            }
        }
        .padding(.horizontal, 14)
        .frame(height: Self.topbarCapsuleHeight)
        .kotoFloatingControlGlass(interactive: false)
    }

    /// Top-right Liquid Glass icon-only control bar.
    /// Strictly hides remote interactive terminal button when `allowRemoteTerminal: false` (ADR-0004 / §2 Invariant 9).
    private var topRightThreeButtonControlGroup: some View {
        let hasSession = model.selectedSession != nil
        let canUseTerminal = model.canShowTerminalForSelectedSession
        return HStack(spacing: 3) {
            KotoTopRightControlButton(
                systemImage: "square.grid.2x2",
                isActive: model.isProjectInfoPopoverOpen,
                isDisabled: false,
                badgeCount: nil,
                helpText: "项目与会话信息浮层"
            ) {
                model.toggleProjectInfoPopover()
            }

            if !hasSession || canUseTerminal {
                KotoTopRightControlButton(
                    systemImage: "terminal",
                    isActive: model.isTerminalDrawerOpen && canUseTerminal,
                    isDisabled: !canUseTerminal,
                    badgeCount: nil,
                    helpText: "底栏交互式终端"
                ) {
                    model.toggleTerminalDrawer()
                }
            }

            KotoTopRightControlButton(
                systemImage: "sidebar.right",
                isActive: model.isDiffSidebarOpen && hasSession,
                isDisabled: !hasSession,
                badgeCount: hasSession && model.activeDiffFileCount > 0 ? model.activeDiffFileCount : nil,
                helpText: "右侧 Diff 审阅岛"
            ) {
                model.toggleDiffSidebar()
            }
        }
        .padding(.horizontal, 5)
        .frame(height: Self.topbarCapsuleHeight)
        .kotoFloatingControlGlass(interactive: true)
    }

    private var headerSessionTitle: String {
        if let session = model.selectedSession {
            return session.title.isEmpty ? "未命名会话" : session.title
        }
        if let pending = model.pendingNewSessionLaunch {
            return pending.title
        }
        return "新建对话"
    }

    private func mindProvenanceBadge(for session: KotoCodingSession) -> some View {
        let sourceMindTitle: String? = session.sourceMindSessionId
            .flatMap { model.store.mindSessionsById[$0]?.title }
            .flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }

        return Button {
            model.jumpToMindSession(fromCodingSession: session)
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "sparkles")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                Text(sourceMindTitle != nil ? "Mind 派发 · \(sourceMindTitle!)" : "Mind 派发")
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                    .frame(maxWidth: 180, alignment: .leading)
                Image(systemName: "arrow.up.right")
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .padding(.horizontal, 12)
            .frame(height: Self.topbarCapsuleHeight)
            .kotoFloatingControlGlass(interactive: true)
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
        .help(
            sourceMindTitle != nil
                ? "点击跳回源 Mind Session：\(sourceMindTitle!)"
                : "由 Mind 跨机派发创建，点击跳回源 Mind Session"
        )
    }

    private func handoffSourceBadge(
        for session: KotoCodingSession,
        sourceSessionId: String
    ) -> some View {
        let sourceSession = model.selectedSessionHandoffSource
        let sourceTitle = sourceSession?.title ?? session.handoffSource?.title ?? "源会话"
        let sourceHarness = sourceSession?.harnessId ?? session.handoffSource?.harnessId
        let isCrossMachine = model.store.isCrossMachineHandoff(for: session)
        let sourceMachineName = model.store.handoffSourceMachineName(for: session)
        let labelText = isCrossMachine && sourceMachineName != nil
            ? "来自 \(sourceMachineName!) · \(sourceTitle)"
            : "来自 \(sourceTitle)"
        let canJump = sourceSession != nil

        return Button {
            guard canJump else { return }
            model.selectSession(sourceSessionId)
        } label: {
            HStack(spacing: 5) {
                Image(systemName: "arrow.turn.down.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                if let sourceHarness {
                    KotoHarnessBadge(harnessId: sourceHarness, showsLabel: false)
                }
                Text(labelText)
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .padding(.horizontal, 12)
            .frame(height: Self.topbarCapsuleHeight)
            .kotoFloatingControlGlass(interactive: canJump)
        }
        .buttonStyle(.plain)
        .disabled(!canJump)
        .kotoPointerCursor(canJump)
        .help(canJump ? "点击跳回源 Coding Session：\(labelText)" : "源会话不在当前目录缓存中")
    }

    @ViewBuilder
    private func derivedHandoffsBadge(_ derived: [KotoCodingSession]) -> some View {
        if derived.count == 1, let child = derived.first {
            Button {
                model.selectSession(child.sessionId)
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "arrow.up.right.square")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                    KotoHarnessBadge(harnessId: child.harnessId, showsLabel: false)
                    Text("下游 Handoff")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                .padding(.horizontal, 12)
                .frame(height: Self.topbarCapsuleHeight)
                .kotoFloatingControlGlass(interactive: true)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("跳转到衍生 Handoff 会话：\(child.title)")
        } else {
            Menu {
                ForEach(derived, id: \.sessionId) { child in
                    Button {
                        model.selectSession(child.sessionId)
                    } label: {
                        Text("\(child.title) (\(KotoHarnessDescriptor.descriptor(for: child.harnessId).displayName))")
                    }
                }
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "arrow.up.right.square")
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                    Text("\(derived.count) 条 Handoff")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                }
                .padding(.horizontal, 12)
                .frame(height: Self.topbarCapsuleHeight)
                .kotoFloatingControlGlass(interactive: true)
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .kotoPointerCursor()
            .help("查看并跳转到从此会话衍生的下游 Handoff 会话")
        }
    }

    private func settledUndoToastView(_ toast: SettledUndoToast) -> some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Image(systemName: "checkmark.circle.fill")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.statusOnline)

            Text("已将「\(toast.sessionTitle)」设为完成")
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)

            Button {
                model.undoLastSettle()
            } label: {
                Text("撤销")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(
                        Capsule()
                            .fill(KotoDesignTokens.accentColor.opacity(0.12))
                    )
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("重新打开该会话")

            Button {
                model.dismissSettledUndoToast()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("关闭提示")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
        .kotoFloatingControlGlass(interactive: true)
    }

    private func transientNoticeToast(_ notice: TransientNotice) -> some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Image(systemName: "info.circle.fill")
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.accentColor)
            Text(notice.message)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
            Button {
                model.dismissTransientNotice()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("关闭提示")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .kotoFloatingControlGlass(interactive: true)
        .task(id: notice.message) {
            try? await Task.sleep(for: .seconds(4))
            if !Task.isCancelled && model.store.lastNotice == notice {
                model.dismissTransientNotice()
            }
        }
    }

    // MARK: - Optimistic Launching Session Stream

    private func pendingSessionStream(for pending: PendingNewSessionLaunch) -> some View {
        let harnessName = KotoHarnessDescriptor.descriptor(for: pending.harnessId).displayName

        return ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.lg) {
                KotoUserMessageRowView(
                    text: pending.prompt,
                    deliveryState: .confirmed(seq: 0),
                    isReadOnly: model.isActiveTargetReadOnly,
                    offlineSubject: model.activeTargetOfflineSubject,
                    isRetrying: false,
                    onRetry: {}
                ) {
                    if !pending.attachments.isEmpty {
                        messageAttachmentsGrid(pending.attachments)
                    }
                }

                switch pending.phase {
                case .starting:
                    KotoHarnessLaunchingIndicator(
                        harnessId: pending.harnessId,
                        message: pending.worktreeMode == .createNew
                            ? "正在创建 Worktree 并启动 \(harnessName)…"
                            : "正在启动 \(harnessName)…"
                    )

                case .failed(let errorMessage):
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: "xmark.octagon.fill")
                                .font(.system(size: 13))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                .padding(.top, 1)
                            VStack(alignment: .leading, spacing: 3) {
                                Text("启动 \(harnessName) 失败")
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                Text(errorMessage)
                                    .font(KotoDesignTokens.Typography.bodyCompact)
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                    .textSelection(.enabled)
                            }
                        }

                        HStack(spacing: 8) {
                            Button {
                                model.retryPendingNewSessionLaunch()
                            } label: {
                                Label("重试", systemImage: "arrow.clockwise")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(.white)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 5)
                                    .background(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                            .fill(KotoDesignTokens.accentColor)
                                    )
                            }
                            .buttonStyle(.plain)
                            .kotoPointerCursor()

                            Button {
                                model.restorePendingLaunchToDraft()
                            } label: {
                                Text("返回编辑草稿")
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 5)
                                    .background(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                            .fill(Color.primary.opacity(0.06))
                                    )
                            }
                            .buttonStyle(.plain)
                            .kotoPointerCursor()
                        }
                    }
                    .padding(12)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                            .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.08))
                    )
                }

                Color.clear
                    .frame(height: 12)
            }
            .frame(maxWidth: 760, alignment: .leading)
            .padding(.horizontal, KotoDesignTokens.Spacing.xl)
            .padding(.top, 76)
            .padding(.bottom, KotoDesignTokens.Spacing.xl)
            .frame(maxWidth: .infinity)
        }
    }

    // MARK: - Active Coding Session Stream

    private var scrollToBottomFloatingButton: some View {
        Button {
            scrollFollowState.userDidTapScrollToBottom()
            scrollToBottomRequestToken += 1
        } label: {
            Image(systemName: "arrow.down")
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .frame(width: 32, height: 32)
                .kotoFloatingControlGlass(interactive: true)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
        .help("回到底部")
    }

    private func sessionStream(for session: KotoCodingSession) -> some View {
        let timeline = model.timelinePresentation
        let scrollSignature = TimelineScrollContentSignature(timeline: timeline)
        let latestPendingUserEntryId = Self.latestPendingUserEntryId(in: timeline.entries)

        return ScrollViewReader { proxy in
            ScrollView(.vertical) {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.lg) {
                    if timeline.items.isEmpty && timeline.activeStream == nil {
                        emptySessionHint(for: session)
                    } else {
                        ForEach(timeline.items) { item in
                            timelineItemView(item)
                                .id(item.id)
                        }

                        if let stream = timeline.activeStream {
                            activeStreamView(stream)
                                .id("active-stream-\(stream.turnId)")
                        }
                    }

                    ForEach(timeline.pendingRuntimeRequests, id: \.requestId) { request in
                        KotoRuntimeRequestCardView(
                            request: request,
                            isReadOnly: model.isActiveTargetReadOnly,
                            isSubmitting: model.inFlightRuntimeRequestIds.contains(request.requestId)
                        ) { decision, optionId, responsePayload in
                            model.respondToRuntimeRequest(
                                request,
                                decision: decision,
                                optionId: optionId,
                                responsePayload: responsePayload
                            )
                        }
                        .id("runtime-req-\(request.requestId)")
                    }

                    Color.clear
                        .frame(height: 12)
                        .id("session-bottom")
                }
                .frame(maxWidth: 760, alignment: .leading)
                .padding(.horizontal, KotoDesignTokens.Spacing.xl)
                .padding(.top, 76)
                .padding(.bottom, KotoDesignTokens.Spacing.xl)
                .frame(maxWidth: .infinity)
            }
            .onScrollPhaseChange { _, newPhase in
                isUserScrollDragging = (newPhase == .interacting || newPhase == .tracking)
            }
            .onScrollGeometryChange(for: KotoScrollGeometrySnapshot.self) { geo in
                KotoScrollGeometrySnapshot(
                    contentOffsetY: geo.contentOffset.y,
                    contentHeight: geo.contentSize.height,
                    visibleHeight: geo.visibleRect.height,
                    topInset: geo.contentInsets.top,
                    bottomInset: geo.contentInsets.bottom
                )
            } action: { oldSnapshot, snapshot in
                scrollFollowState.handleGeometryChange(
                    snapshot,
                    isUserDragging: isUserScrollDragging
                )
                if scrollFollowState.isPinnedToBottom
                    && !isUserScrollDragging
                    && snapshot.contentHeight > oldSnapshot.contentHeight + 1
                    && snapshot.distanceFromBottom > 1 {
                    proxy.scrollTo("session-bottom", anchor: .bottom)
                }
            }
            .onAppear {
                resetScrollForSessionSwitch(proxy: proxy)
            }
            .onChange(of: session.sessionId) { _, _ in
                resetScrollForSessionSwitch(proxy: proxy)
            }
            .onChange(of: latestPendingUserEntryId) { _, newPendingId in
                guard newPendingId != nil else { return }
                scrollFollowState.userDidSendMessage()
                withAnimation(.easeOut(duration: 0.2)) {
                    proxy.scrollTo("session-bottom", anchor: .bottom)
                }
            }
            .onChange(of: scrollToBottomRequestToken) { _, _ in
                withAnimation(.easeOut(duration: 0.22)) {
                    proxy.scrollTo("session-bottom", anchor: .bottom)
                }
            }
            .onChange(of: scrollSignature) { _, _ in
                guard scrollFollowState.isPinnedToBottom else { return }
                proxy.scrollTo("session-bottom", anchor: .bottom)
            }
        }
    }

    private func resetScrollForSessionSwitch(proxy: ScrollViewProxy) {
        scrollFollowState.resetForSessionSwitch()
        proxy.scrollTo("session-bottom", anchor: .bottom)
        Task { @MainActor in
            await Task.yield()
            if scrollFollowState.isPinnedToBottom {
                proxy.scrollTo("session-bottom", anchor: .bottom)
            }
        }
    }

    private static func latestPendingUserEntryId(in entries: [TranscriptEntry]) -> String? {
        for entry in entries.reversed() {
            if case .userMessage(_, _, _, .pending) = entry.kind {
                return entry.id
            }
        }
        return nil
    }

    @ViewBuilder
    private func timelineItemView(_ item: KotoTimelineItem) -> some View {
        switch item {
        case .entry(let entry):
            transcriptEntryView(entry)
        case .toolCallGroup(_, let toolCalls):
            KotoToolCallGroupDisclosure(toolCalls: toolCalls)
        }
    }

    @ViewBuilder
    private func transcriptEntryView(_ entry: TranscriptEntry) -> some View {
        switch entry.kind {
        case .userMessage(let text, let attachments, _, let deliveryState):
            KotoUserMessageRowView(
                text: text,
                deliveryState: deliveryState,
                isReadOnly: model.isActiveTargetReadOnly,
                offlineSubject: model.activeTargetOfflineSubject,
                isRetrying: model.retryingMessageEntryIds.contains(entry.id),
                onRetry: {
                    model.retryFailedUserMessage(entryId: entry.id)
                }
            ) {
                if !attachments.isEmpty {
                    messageAttachmentsGrid(attachments)
                }
            }

        case .assistantMessage(let text):
            KotoAssistantMessageRowView(text: text)

        case .thinking(let text):
            KotoThinkingDisclosure(text: text, isStreaming: false)

        case .toolCall(let summary):
            KotoToolCallDisclosure(toolCall: summary)

        case .turnStatus(let status, let stopReason, let errorMessage):
            if status == .failed || status == .interrupted || status == .cancelled {
                turnStatusChip(status: status, stopReason: stopReason, errorMessage: errorMessage)
            }

        case .handoffReceived(let brief):
            KotoHandoffLineageCardView(brief: brief)

        case .runtimeRequest, .strategyUpdated, .harnessLifecycle:
            EmptyView()
        }
    }

    // MARK: - Message Stream Attachment Previews & Expired Placeholders

    private func messageAttachmentsGrid(_ attachments: [KotoAttachmentMetadata]) -> some View {
        VStack(alignment: .trailing, spacing: 6) {
            ForEach(attachments, id: \.attachmentId) { attachment in
                messageAttachmentCard(attachment)
            }
        }
    }

    @ViewBuilder
    private func messageAttachmentCard(_ attachment: KotoAttachmentMetadata) -> some View {
        let isExpired = attachment.status == .expired
            || model.attachmentExpiredIds.contains(attachment.attachmentId)
        let cachedData = model.attachmentDataCacheById[attachment.attachmentId]

        if isExpired {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "clock.badge.exclamationmark")
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .padding(.top, 2)

                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Text(attachment.filename)
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                            .truncationMode(.middle)

                        Text("已过期")
                            .font(KotoDesignTokens.Typography.rowMeta)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1)
                            .background(
                                Capsule()
                                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
                            )
                    }

                    Text("\(KotoAttachmentComposerPolicy.formatByteSize(attachment.sizeBytes)) · 本地附件超过 7 天已回收，仅保留元数据占位")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    if let preview = attachment.textPreview, !preview.isEmpty {
                        Text(preview)
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(2)
                            .padding(.top, 2)
                    }
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: 360, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
            )
        } else if attachment.kind == .image {
            let loadFailure = model.attachmentLoadFailuresById[attachment.attachmentId]
            Button {
                model.loadAttachmentDataIfNeeded(for: attachment)
                model.previewingAttachment = attachment
            } label: {
                VStack(alignment: .leading, spacing: 6) {
                    if let cachedData, let nsImage = NSImage(data: cachedData) {
                        Image(nsImage: nsImage)
                            .resizable()
                            .scaledToFit()
                            .frame(maxWidth: 260, maxHeight: 180)
                            .clipShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous))
                    } else if let loadFailure {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: model.isActiveTargetReadOnly ? "wifi.slash" : "exclamationmark.triangle")
                                .font(.system(size: 14, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                .padding(.top, 2)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(model.isActiveTargetReadOnly ? "离线暂不可预览" : "图片预览不可用")
                                    .font(KotoDesignTokens.Typography.caption)
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                Text(loadFailure)
                                    .font(KotoDesignTokens.Typography.rowMeta)
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    .lineLimit(2)
                            }
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .frame(maxWidth: 260, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceSubtle)
                        )
                    } else {
                        HStack(spacing: 6) {
                            ProgressView()
                                .controlSize(.mini)
                            Text("加载图片预览…")
                                .font(KotoDesignTokens.Typography.rowMeta)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        }
                        .frame(width: 180, height: 80)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceSubtle)
                        )
                    }

                    HStack(spacing: 6) {
                        Image(systemName: "photo")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        Text(attachment.filename)
                            .font(KotoDesignTokens.Typography.rowMeta)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                        Text(KotoAttachmentComposerPolicy.formatByteSize(attachment.sizeBytes))
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                }
                .padding(8)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceElevated)
                )
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .onAppear {
                model.loadAttachmentDataIfNeeded(for: attachment)
            }
            .onChange(of: model.store.connectionState.isConnected) { _, isConnected in
                if isConnected {
                    model.loadAttachmentDataIfNeeded(for: attachment)
                }
            }
        } else {
            Button {
                model.loadAttachmentDataIfNeeded(for: attachment)
                model.previewingAttachment = attachment
            } label: {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: attachment.kind == .text ? "doc.text.fill" : "paperclip")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                        .padding(.top, 2)

                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(attachment.filename)
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .lineLimit(1)
                                .truncationMode(.middle)

                            Text(KotoAttachmentComposerPolicy.formatByteSize(attachment.sizeBytes))
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }

                        if let preview = attachment.textPreview, !preview.isEmpty {
                            Text(preview)
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                                .lineLimit(3)
                        } else {
                            Text(attachment.mimeType)
                                .font(KotoDesignTokens.Typography.rowMeta)
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(maxWidth: 360, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceElevated)
                )
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
        }
    }

    private func activeStreamView(_ stream: KotoActiveStreamPresentation) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            if !stream.thinking.isEmpty {
                KotoThinkingDisclosure(
                    text: stream.thinking,
                    isStreaming: stream.isRunning,
                    initiallyExpanded: false
                )
            }

            if stream.toolCalls.count > 1 {
                KotoToolCallGroupDisclosure(
                    toolCalls: stream.toolCalls,
                    initiallyExpanded: false
                )
            } else if let singleToolCall = stream.toolCalls.first {
                KotoToolCallDisclosure(toolCall: singleToolCall)
            }

            KotoStreamingMarkdownView(
                markdown: stream.markdown,
                isStreaming: stream.isRunning
            )
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func turnStatusChip(
        status: KotoTurnStatus,
        stopReason: String?,
        errorMessage: String?
    ) -> some View {
        let color: Color = status == .failed
            ? KotoDesignTokens.Colors.statusDanger
            : KotoDesignTokens.Colors.statusAttention
        let label: String
        switch status {
        case .failed:
            label = errorMessage ?? "回合执行失败"
        case .interrupted:
            label = errorMessage ?? "回合已中断"
        case .cancelled:
            label = stopReason ?? "回合已取消"
        default:
            label = ""
        }

        return HStack(spacing: 6) {
            Image(systemName: status == .failed ? "xmark.octagon.fill" : "pause.circle.fill")
                .font(.system(size: 12))
                .foregroundStyle(color)
            Text(label)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(color)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(color.opacity(0.1))
        )
    }

    private func emptySessionHint(for session: KotoCodingSession) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            Text("会话已就绪")
                .font(KotoDesignTokens.Typography.pageTitle)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            Text("在下方输入框发送指令，即可通过 \(KotoHarnessDescriptor.descriptor(for: session.harnessId).displayName) 开始执行。")
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        }
        .padding(.top, KotoDesignTokens.Spacing.xl)
    }
}

private struct KotoTopRightControlButton: View {
    let systemImage: String
    let isActive: Bool
    let isDisabled: Bool
    let badgeCount: Int?
    let helpText: String
    let action: () -> Void

    @State private var isHovered = false

    private var foregroundColor: Color {
        if isDisabled {
            return KotoDesignTokens.Colors.textTertiary
        }
        if isActive {
            return KotoDesignTokens.accentColor
        }
        return isHovered ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.textSecondary
    }

    private var backgroundColor: Color {
        if isDisabled {
            return .clear
        }
        if isActive {
            return KotoDesignTokens.accentColor.opacity(isHovered ? 0.20 : 0.14)
        }
        return isHovered ? Color.primary.opacity(0.09) : .clear
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: systemImage)
                    .font(.system(size: 13.5, weight: .semibold))
                if let badgeCount {
                    Text("\(badgeCount)")
                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                }
            }
            .foregroundStyle(foregroundColor)
            .frame(minWidth: 34, minHeight: 30)
            .padding(.horizontal, badgeCount == nil ? 0 : 8)
            .background(
                Capsule()
                    .fill(backgroundColor)
            )
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .disabled(isDisabled)
        .onHover { hovering in
            withAnimation(.easeInOut(duration: 0.12)) {
                isHovered = hovering
            }
        }
        .kotoPointerCursor(!isDisabled)
        .help(helpText)
    }
}

private struct TimelineScrollContentSignature: Equatable {
    struct ToolCallKey: Equatable {
        let id: String
        let status: KotoToolCallStatus
        let title: String
    }

    let entriesCount: Int
    let activeTurnId: String?
    let activeMarkdownCount: Int
    let activeThinkingCount: Int
    let activeToolCalls: [ToolCallKey]
    let pendingRuntimeRequestIds: [String]

    init(timeline: KotoTimelinePresentation) {
        self.entriesCount = timeline.entries.count
        self.activeTurnId = timeline.activeStream?.turnId
        self.activeMarkdownCount = timeline.activeStream?.markdown.count ?? 0
        self.activeThinkingCount = timeline.activeStream?.thinking.count ?? 0
        self.activeToolCalls = timeline.activeStream?.toolCalls.map {
            ToolCallKey(id: $0.toolCallId, status: $0.status, title: $0.title)
        } ?? []
        self.pendingRuntimeRequestIds = timeline.pendingRuntimeRequests.map(\.requestId)
    }
}

private struct KotoUserMessageRowView<AttachmentsContent: View>: View {
    let text: String
    let deliveryState: TranscriptDeliveryState
    let isReadOnly: Bool
    let offlineSubject: String
    let isRetrying: Bool
    let onRetry: () -> Void
    @ViewBuilder let attachmentsContent: AttachmentsContent

    @State private var isHovered = false
    @State private var isCopyFeedbackActive = false

    private var hasCopyableText: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        HStack {
            Spacer(minLength: 64)
            VStack(alignment: .trailing, spacing: 5) {
                attachmentsContent

                if hasCopyableText {
                    Text(text)
                        .font(KotoDesignTokens.Typography.body)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .textSelection(.enabled)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xxl, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                        )
                }

                HStack(spacing: 8) {
                    if hasCopyableText {
                        KotoCopyFeedbackButton(
                            text: text,
                            label: "复制",
                            helpText: "复制消息全文",
                            onCopiedStateChange: { active in
                                isCopyFeedbackActive = active
                            }
                        )
                        .opacity(isHovered || isCopyFeedbackActive ? 1.0 : 0.0)
                        .allowsHitTesting(isHovered || isCopyFeedbackActive)
                    }

                    switch deliveryState {
                    case .pending:
                        HStack(spacing: 4) {
                            ProgressView()
                                .controlSize(.mini)
                            Text("发送中…")
                                .font(KotoDesignTokens.Typography.rowMeta)
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                    case .confirmed:
                        EmptyView()
                    case .failed(let error):
                        HStack(spacing: 6) {
                            Image(systemName: "exclamationmark.circle.fill")
                                .font(.system(size: 11))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                            Text("发送失败：\(error.message)")
                                .font(KotoDesignTokens.Typography.rowMeta)
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                .lineLimit(2)

                            Button {
                                onRetry()
                            } label: {
                                HStack(spacing: 3) {
                                    if isRetrying {
                                        ProgressView()
                                            .controlSize(.mini)
                                    } else {
                                        Image(systemName: "arrow.clockwise")
                                            .font(.system(size: 10, weight: .semibold))
                                    }
                                    Text(isRetrying ? "重试中…" : "重试")
                                        .font(.system(size: 11, weight: .semibold))
                                }
                                .foregroundStyle(isReadOnly ? KotoDesignTokens.Colors.textTertiary : KotoDesignTokens.accentColor)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2.5)
                                .background(
                                    Capsule()
                                        .fill(
                                            isReadOnly
                                                ? KotoDesignTokens.Colors.surfaceSubtle
                                                : KotoDesignTokens.accentColor.opacity(0.12)
                                        )
                                )
                            }
                            .buttonStyle(.plain)
                            .disabled(isReadOnly || isRetrying)
                            .kotoPointerCursor(!isReadOnly && !isRetrying)
                            .help(isReadOnly ? "\(offlineSubject)，暂不可重试" : "重新发送此条消息")
                        }
                    }
                }
                .frame(minHeight: 20)
            }
        }
        .onHover { hovering in
            withAnimation(.easeInOut(duration: 0.14)) {
                isHovered = hovering
            }
        }
    }
}

private struct KotoAssistantMessageRowView: View {
    let text: String
    @State private var isHovered = false
    @State private var isCopyFeedbackActive = false

    private var hasCopyableText: Bool {
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            KotoStreamingMarkdownView(markdown: text, isStreaming: false)

            if hasCopyableText {
                HStack(spacing: 6) {
                    KotoCopyFeedbackButton(
                        text: text,
                        label: "复制",
                        helpText: "复制回复全文",
                        onCopiedStateChange: { active in
                            isCopyFeedbackActive = active
                        }
                    )
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 20)
                .opacity(isHovered || isCopyFeedbackActive ? 1.0 : 0.0)
                .allowsHitTesting(isHovered || isCopyFeedbackActive)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onHover { hovering in
            withAnimation(.easeInOut(duration: 0.14)) {
                isHovered = hovering
            }
        }
    }
}

private struct AttachmentPreviewSheetItem: Identifiable {
    let attachment: KotoAttachmentMetadata
    var id: String { attachment.attachmentId }
}

private struct KotoDeleteSessionConfirmationSheet: View {
    let pending: PendingSessionDeletion
    @Binding var shouldRemoveWorktree: Bool
    let isDeleting: Bool
    let onCancel: () -> Void
    let onConfirm: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.lg) {
            HStack(alignment: .top, spacing: KotoDesignTokens.Spacing.md) {
                Image(systemName: "trash.circle.fill")
                    .font(.system(size: 28, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.statusDanger)

                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
                    Text("永久删除会话")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    Text("确定要永久删除「\(pending.title)」吗？该会话的消息转录、回合与审批记录将被彻底删除且无法恢复。")
                        .font(KotoDesignTokens.Typography.bodyCompact)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if pending.isRunningOrPendingApproval {
                HStack(alignment: .top, spacing: KotoDesignTokens.Spacing.sm) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 13))
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                        .padding(.top, 1)
                    Text("该会话正在运行中或存在待审批请求，确认删除后将强制中止当前回合与关联进程。")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(KotoDesignTokens.Spacing.md)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.statusAttention.opacity(0.12))
                )
            }

            if let worktree = pending.exclusiveWorktree {
                VStack(alignment: .leading, spacing: 4) {
                    Toggle(isOn: $shouldRemoveWorktree) {
                        Text("同时回收受管 Worktree（\(worktree.branch)）")
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    }
                    .toggleStyle(.checkbox)

                    Text(worktree.path)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .padding(.leading, 20)
                }
                .padding(KotoDesignTokens.Spacing.md)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )
            }

            HStack {
                Spacer(minLength: 0)
                Button("取消", role: .cancel) {
                    onCancel()
                }
                .keyboardShortcut(.cancelAction)
                .disabled(isDeleting)

                Button(role: .destructive) {
                    onConfirm()
                } label: {
                    if isDeleting {
                        HStack(spacing: 6) {
                            ProgressView()
                                .controlSize(.small)
                            Text("正在删除…")
                        }
                    } else {
                        Text("永久删除")
                    }
                }
                .buttonStyle(.borderedProminent)
                .tint(KotoDesignTokens.Colors.statusDanger)
                .keyboardShortcut(.defaultAction)
                .disabled(isDeleting)
            }
        }
        .padding(KotoDesignTokens.Spacing.xl)
        .frame(width: 440)
        .background(KotoDesignTokens.Colors.canvasBackground)
    }
}

private struct KotoAttachmentPreviewSheet: View {
    let attachment: KotoAttachmentMetadata
    let data: Data?
    let isExpired: Bool
    let loadFailure: String?
    let isOffline: Bool
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Image(systemName: attachment.kind == .image ? "photo" : "doc.text")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                VStack(alignment: .leading, spacing: 2) {
                    Text(attachment.filename)
                        .font(KotoDesignTokens.Typography.headerCapsuleTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text("\(attachment.mimeType) · \(KotoAttachmentComposerPolicy.formatByteSize(attachment.sizeBytes))")
                        .font(KotoDesignTokens.Typography.rowMeta)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
                Spacer(minLength: 0)
                Button("关闭") {
                    dismiss()
                }
                .keyboardShortcut(.escape, modifiers: [])
                .kotoPointerCursor()
            }

            if isExpired {
                VStack(spacing: KotoDesignTokens.Spacing.sm) {
                    Image(systemName: "clock.badge.exclamationmark")
                        .font(.system(size: 28))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    Text("本地附件已过期（7 天回收）")
                        .font(KotoDesignTokens.Typography.body)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    if let preview = attachment.textPreview, !preview.isEmpty {
                        Text(preview)
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .textSelection(.enabled)
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
                            )
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if attachment.kind == .image {
                if let data, let nsImage = NSImage(data: data) {
                    ScrollView([.horizontal, .vertical]) {
                        Image(nsImage: nsImage)
                            .resizable()
                            .scaledToFit()
                            .frame(maxWidth: 720, maxHeight: 520)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let loadFailure {
                    unavailablePlaceholder(reason: loadFailure)
                } else {
                    ProgressView("正在拉取图片…")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else if attachment.kind == .text {
                if let data, let text = String(data: data, encoding: .utf8) {
                    ScrollView {
                        Text(text)
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(12)
                    }
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
                } else if let preview = attachment.textPreview, !preview.isEmpty {
                    ScrollView {
                        Text(preview)
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(12)
                    }
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
                } else if let loadFailure {
                    unavailablePlaceholder(reason: loadFailure)
                } else {
                    ProgressView("正在拉取文本内容…")
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            } else {
                VStack(spacing: KotoDesignTokens.Spacing.sm) {
                    Image(systemName: "paperclip")
                        .font(.system(size: 28))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Text("二进制附件：\(attachment.filename)")
                        .font(KotoDesignTokens.Typography.body)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text("SHA-256: \(attachment.sha256)")
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .textSelection(.enabled)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .padding(KotoDesignTokens.Spacing.xl)
        .frame(minWidth: 520, minHeight: 380)
        .background(KotoDesignTokens.Colors.canvasBackground)
    }

    private func unavailablePlaceholder(reason: String) -> some View {
        VStack(spacing: KotoDesignTokens.Spacing.sm) {
            Image(systemName: isOffline ? "wifi.slash" : "exclamationmark.triangle")
                .font(.system(size: 28))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            Text(isOffline ? "离线暂不可预览" : "附件预览不可用")
                .font(KotoDesignTokens.Typography.body)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            Text("\(attachment.filename) · \(KotoAttachmentComposerPolicy.formatByteSize(attachment.sizeBytes))")
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            Text(reason)
                .font(KotoDesignTokens.Typography.rowMeta)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, KotoDesignTokens.Spacing.lg)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private struct KotoPopoverEscapeDismissModifier: ViewModifier {
    private static let escapeKeyCode: UInt16 = 53

    let isActive: Bool
    let onEscape: @MainActor () -> Void

    @State private var monitorToken: Any?

    func body(content: Content) -> some View {
        content
            .onAppear {
                updateMonitor(active: isActive)
            }
            .onChange(of: isActive) { _, active in
                updateMonitor(active: active)
            }
            .onDisappear {
                removeMonitor()
            }
    }

    @MainActor
    private func updateMonitor(active: Bool) {
        if active {
            guard monitorToken == nil else { return }
            let handler = onEscape
            monitorToken = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
                guard event.keyCode == Self.escapeKeyCode else { return event }
                MainActor.assumeIsolated {
                    handler()
                }
                return nil
            }
        } else {
            removeMonitor()
        }
    }

    @MainActor
    private func removeMonitor() {
        if let token = monitorToken {
            NSEvent.removeMonitor(token)
            monitorToken = nil
        }
    }
}

private struct KotoHarnessLaunchingIndicator: View {
    let harnessId: KotoHarnessId
    let message: String

    @State private var isPulsing: Bool = false

    var body: some View {
        HStack(spacing: 8) {
            KotoHarnessBadge(
                harnessId: harnessId,
                showsLabel: false,
                iconSize: 15
            )
            .opacity(isPulsing ? 0.55 : 1.0)

            ProgressView()
                .controlSize(.small)
                .scaleEffect(0.8)

            Text(message)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        }
        .padding(.vertical, 4)
        .onAppear {
            withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) {
                isPulsing = true
            }
        }
    }
}
