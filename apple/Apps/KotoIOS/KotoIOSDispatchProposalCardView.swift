import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid-surface inline approval card for `KotoDispatchProposal` on iOS 26.
/// Strictly obeys docs/spec/koto-v1.md §5.3 (opaque solid surface, 0.5pt border, zero Liquid Glass)
/// and ADR-0005 (15m TTL live countdown, pre-approval prompt editing, one-step `RuntimeMode × InteractionMode`
/// strictly capped by `mindMaxRuntimeMode`, offline/panic gating, and jump to Coding Session).
struct KotoIOSDispatchProposalCardView: View {
    let proposal: KotoDispatchProposal
    let assistantDisplayName: String
    let isHubConnected: Bool
    let isTargetMachineOnline: Bool
    let isTargetMachinePanicLocked: Bool
    let worktreePath: String?
    let isSubmitting: Bool
    let isFocused: Bool
    let errorMessage: String?
    let onApprove: (
        _ editedPrompt: String?,
        _ runtimeMode: KotoRuntimeMode,
        _ interactionMode: KotoInteractionMode
    ) -> Void
    let onReject: () -> Void
    let onJumpToSession: (() -> Void)?

    @State private var editedPrompt: String
    @State private var selectedRuntimeMode: KotoRuntimeMode
    @State private var selectedInteractionMode: KotoInteractionMode

    init(
        proposal: KotoDispatchProposal,
        assistantDisplayName: String = KotoStore.defaultAssistantDisplayName,
        isHubConnected: Bool,
        isTargetMachineOnline: Bool,
        isTargetMachinePanicLocked: Bool,
        worktreePath: String?,
        isSubmitting: Bool,
        isFocused: Bool = false,
        errorMessage: String?,
        onApprove: @escaping (_ editedPrompt: String?, _ runtimeMode: KotoRuntimeMode, _ interactionMode: KotoInteractionMode) -> Void,
        onReject: @escaping () -> Void,
        onJumpToSession: (() -> Void)?
    ) {
        self.proposal = proposal
        self.assistantDisplayName = assistantDisplayName
        self.isHubConnected = isHubConnected
        self.isTargetMachineOnline = isTargetMachineOnline
        self.isTargetMachinePanicLocked = isTargetMachinePanicLocked
        self.worktreePath = worktreePath
        self.isSubmitting = isSubmitting
        self.isFocused = isFocused
        self.errorMessage = errorMessage
        self.onApprove = onApprove
        self.onReject = onReject
        self.onJumpToSession = onJumpToSession

        let clampedInitialRuntime = KotoStrategyPolicy.clamped(
            proposal.approvedRuntimeMode ?? proposal.requestedRuntimeMode,
            ceiling: proposal.mindMaxRuntimeMode
        )
        self._editedPrompt = State(initialValue: proposal.editedPrompt ?? proposal.prompt)
        self._selectedRuntimeMode = State(initialValue: clampedInitialRuntime)
        self._selectedInteractionMode = State(initialValue: proposal.approvedInteractionMode ?? proposal.requestedInteractionMode)
    }

    private var allowedRuntimeModes: [KotoRuntimeMode] {
        KotoDispatchPolicyPresentation.allowedRuntimeModes(ceiling: proposal.mindMaxRuntimeMode)
    }

    private var canJumpToSession: Bool {
        onJumpToSession != nil && (proposal.dispatchedSessionId != nil || proposal.targetSessionId != nil)
    }

    var body: some View {
        let statusInfo = KotoDispatchProposalPresentation.statusPresentation(for: proposal.status)
        let isPending = (proposal.status == .pending)
        let isInterrupt = (proposal.action == .interruptCodingSession)
        let controlsDisabled = !isHubConnected || isSubmitting

        VStack(alignment: .leading, spacing: 10) {
            // Header
            HStack(alignment: .top, spacing: 8) {
                KotoIcon(
                    KotoDispatchProposalPresentation.actionIcon(for: proposal.action),
                    size: KotoDesignTokens.Icon.Size.sm,
                    variant: KotoDispatchProposalPresentation.actionIconVariant(for: proposal.action),
                    color: statusInfo.tint
                )
                .padding(.top, 2)

                VStack(alignment: .leading, spacing: 2) {
                    Text(KotoDispatchProposalPresentation.actionLabel(for: proposal.action))
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    if let title = proposal.title, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Text(title)
                            .font(.system(size: 12.5, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(2)
                    }
                }

                Spacer(minLength: 6)

                VStack(alignment: .trailing, spacing: 4) {
                    Text(statusInfo.label)
                        .font(.system(size: 10.5, weight: .semibold))
                        .foregroundStyle(statusInfo.tint)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(Capsule().fill(statusInfo.tint.opacity(0.14)))

                    if isPending {
                        TimelineView(.periodic(from: .now, by: 1.0)) { context in
                            let countdown = KotoDispatchProposalPresentation.ttlCountdown(
                                expiresAt: proposal.expiresAt,
                                now: context.date
                            )
                            Text(countdown.text)
                                .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                                .foregroundStyle(
                                    countdown.isExpired || countdown.isUrgent
                                        ? KotoDesignTokens.Colors.statusDanger
                                        : KotoDesignTokens.Colors.statusAttention
                                )
                        }
                    }
                }
            }

            // Target metadata chips
            KotoFlowLayout(horizontalSpacing: 6, verticalSpacing: 6) {
                HStack(spacing: 4) {
                    Circle()
                        .fill(
                            isTargetMachinePanicLocked
                                ? KotoDesignTokens.Colors.statusDanger
                                : (isTargetMachineOnline ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusOffline)
                        )
                        .frame(width: 6, height: 6)
                    Text(proposal.targetMachineName)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    if isTargetMachinePanicLocked {
                        Text("已紧急停止")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    } else if !isTargetMachineOnline {
                        Text("离线")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.statusOffline)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )

                HStack(spacing: 4) {
                    KotoProjectMonogram(
                        projectKey: proposal.targetProjectId,
                        projectName: proposal.targetProjectName,
                        size: 14
                    )
                    Text(proposal.targetProjectName)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    if let branch = proposal.workspace.branch, !branch.isEmpty {
                        Text(branch)
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                    if let dirty = proposal.workspace.dirty {
                        Text(dirty ? (proposal.workspace.changedFilesCount.map { $0 > 0 ? "有 \($0) 处未提交更改" : "有未提交更改" } ?? "有未提交更改") : "工作区干净")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(dirty ? KotoDesignTokens.Colors.statusAttention : KotoDesignTokens.Colors.statusOnline)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )

                if let harnessId = proposal.targetHarnessId {
                    KotoHarnessBadge(harnessId: harnessId, showsLabel: true, iconSize: 13)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 3)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceSubtle)
                        )
                }
            }

            HStack(spacing: 5) {
                KotoIcon(
                    proposal.workspace.target == .main ? .folder : .gitBranch,
                    size: 11,
                    color: KotoDesignTokens.Colors.textTertiary
                )
                Text(KotoDispatchProposalPresentation.workspaceSummary(for: proposal.workspace, worktreePath: worktreePath))
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(2)
            }

            if let reason = proposal.reason, !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text("触发原因：\(reason)")
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }

            if isPending {
                if isInterrupt {
                    if let targetSessionId = proposal.targetSessionId {
                        Text("目标会话：\(targetSessionId)")
                            .font(.system(size: 11.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    }
                    if !proposal.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Text(proposal.prompt)
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                } else {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("派发指令（批准前可微调）")
                            .font(.system(size: 11, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                        TextEditor(text: $editedPrompt)
                            .font(KotoDesignTokens.Typography.bodyCompact)
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .scrollContentBackground(.hidden)
                            .frame(minHeight: 64, maxHeight: 120)
                            .padding(8)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.canvasBackground)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                            )
                            .disabled(controlsDisabled)
                    }

                    // One-step RuntimeMode × InteractionMode selectors capped by mindMaxRuntimeMode
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            Text("一步定档执行策略")
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            Spacer(minLength: 4)
                            HStack(spacing: 3) {
                                KotoIcon(.lock, size: 10, variant: .fill)
                                Text("\(assistantDisplayName)上限：\(KotoStrategyPolicy.displayName(for: proposal.mindMaxRuntimeMode))")
                                    .font(.system(size: 10.5, weight: .medium))
                            }
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }

                        HStack(spacing: 8) {
                            Menu {
                                ForEach(Array(allowedRuntimeModes.enumerated()), id: \.offset) { _, mode in
                                    Button {
                                        selectedRuntimeMode = mode
                                    } label: {
                                        let modeLabel = KotoStrategyPolicy.displayName(for: mode)
                                        if mode == selectedRuntimeMode {
                                            KotoIconLabel(modeLabel, icon: .check, size: KotoDesignTokens.Icon.Size.xs)
                                        } else {
                                            Text(modeLabel)
                                        }
                                    }
                                }
                            } label: {
                                HStack(spacing: 4) {
                                    KotoIcon(KotoStrategyPolicy.icon(for: selectedRuntimeMode), size: 11)
                                    Text(KotoStrategyPolicy.displayName(for: selectedRuntimeMode))
                                        .font(.system(size: 11.5, weight: .medium))
                                    KotoIcon(.chevronsUpDown, size: 10)
                                }
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 6)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                                )
                            }
                            .disabled(controlsDisabled)

                            Menu {
                                ForEach(Array(KotoStrategyPolicy.allInteractionModes.enumerated()), id: \.offset) { _, mode in
                                    Button {
                                        selectedInteractionMode = mode
                                    } label: {
                                        let modeLabel = KotoStrategyPolicy.displayName(for: mode)
                                        if mode == selectedInteractionMode {
                                            KotoIconLabel(modeLabel, icon: .check, size: KotoDesignTokens.Icon.Size.xs)
                                        } else {
                                            Text(modeLabel)
                                        }
                                    }
                                }
                            } label: {
                                HStack(spacing: 4) {
                                    KotoIcon(.sliders, size: 11)
                                    Text(KotoStrategyPolicy.displayName(for: selectedInteractionMode))
                                        .font(.system(size: 11.5, weight: .medium))
                                    KotoIcon(.chevronsUpDown, size: 10)
                                }
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 6)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                                )
                            }
                            .disabled(controlsDisabled)

                            Spacer(minLength: 0)
                        }
                    }
                }

                // Scoped 1s TimelineView for TTL expiry gating & Approve/Reject buttons
                TimelineView(.periodic(from: .now, by: 1.0)) { context in
                    let isExpiredNow = KotoDispatchProposalPresentation.ttlCountdown(
                        expiresAt: proposal.expiresAt,
                        now: context.date
                    ).isExpired
                    let blockReason = KotoDispatchProposalPresentation.approvalBlockReason(
                        isHubConnected: isHubConnected,
                        isTargetMachineOnline: isTargetMachineOnline,
                        isTargetMachinePanicLocked: isTargetMachinePanicLocked,
                        isExpired: isExpiredNow
                    )
                    let canApprove = (blockReason == nil) && !isSubmitting
                    let canReject = isHubConnected && !isExpiredNow && !isSubmitting

                    VStack(alignment: .leading, spacing: 8) {
                        if let errorMessage, !errorMessage.isEmpty {
                            Text(errorMessage)
                                .font(.system(size: 11.5))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        } else if let blockReason {
                            Text(blockReason)
                                .font(.system(size: 11.5))
                                .foregroundStyle(
                                    isTargetMachinePanicLocked
                                        ? KotoDesignTokens.Colors.statusDanger
                                        : KotoDesignTokens.Colors.statusAttention
                                )
                        }

                        HStack(spacing: 10) {
                            Button(role: .destructive) {
                                onReject()
                            } label: {
                                Text("拒绝")
                                    .font(.system(size: 13, weight: .semibold))
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 8)
                            }
                            .buttonStyle(.bordered)
                            .disabled(!canReject)

                            Button {
                                onApprove(editedPrompt, selectedRuntimeMode, selectedInteractionMode)
                            } label: {
                                HStack(spacing: 6) {
                                    if isSubmitting {
                                        ProgressView()
                                            .controlSize(.small)
                                    }
                                    Text(isInterrupt ? "批准并中断" : "批准并派发")
                                        .font(.system(size: 13, weight: .semibold))
                                }
                                .frame(maxWidth: .infinity)
                                .padding(.vertical, 8)
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(isInterrupt ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.accentColor)
                            .disabled(!canApprove)
                        }
                    }
                }
            } else {
                // Historical / resolved state
                Text(proposal.editedPrompt ?? proposal.prompt)
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(3)

                if canJumpToSession, let onJumpToSession {
                    Button {
                        onJumpToSession()
                    } label: {
                        HStack(spacing: 5) {
                            KotoIcon(.squareArrowUpRight, size: KotoDesignTokens.Icon.Size.xs)
                            Text("查看关联会话")
                        }
                        .font(.system(size: 12.5, weight: .semibold))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(
                    isFocused
                        ? KotoDesignTokens.accentColor.opacity(0.75)
                        : (isPending
                            ? KotoDesignTokens.Colors.statusAttention.opacity(0.45)
                            : KotoDesignTokens.Colors.borderSubtle),
                    lineWidth: (isFocused || isPending) ? 1.0 : 0.5
                )
        )
    }
}

/// Reusable `KotoIOSModel`-bound wrapper around `KotoIOSDispatchProposalCardView`
/// shared by `KotoIOSMindTabView` and `KotoIOSApprovalSheetView`.
struct KotoIOSBoundDispatchProposalCardView: View {
    let model: KotoIOSModel
    let proposal: KotoDispatchProposal
    var isFocused: Bool = false
    var phase1MachineOnlineOverride: Bool? = nil

    var body: some View {
        KotoIOSDispatchProposalCardView(
            proposal: proposal,
            assistantDisplayName: model.assistantDisplayName,
            isHubConnected: model.store.isHubConnected,
            isTargetMachineOnline: phase1MachineOnlineOverride
                ?? model.store.isTargetMachineOnlineForDispatch(proposal.targetMachineId),
            isTargetMachinePanicLocked: model.store.isMachinePanicLocked(proposal.targetMachineId),
            worktreePath: model.resolvedWorktreePath(for: proposal),
            isSubmitting: model.inFlightDispatchProposalIds.contains(proposal.proposalId),
            isFocused: isFocused,
            errorMessage: model.dispatchProposalErrorById[proposal.proposalId],
            onApprove: { editedPrompt, runtimeMode, interactionMode in
                model.approveDispatchProposal(
                    proposal,
                    editedPrompt: editedPrompt,
                    runtimeMode: runtimeMode,
                    interactionMode: interactionMode
                )
            },
            onReject: {
                model.rejectDispatchProposal(proposal)
            },
            onJumpToSession: {
                model.jumpToSession(from: proposal)
            }
        )
    }
}
