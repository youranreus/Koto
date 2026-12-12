import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid-surface inline approval card for `KotoDispatchProposal` inside the Mind conversation stream.
/// Strictly obeys docs/spec/koto-v1.md §5.3 (solid opaque surface, 0.5pt semantic border, zero Liquid Glass,
/// zero nested translucent cards) and ADR-0005 (15m TTL live countdown, pre-approval prompt editing,
/// one-step `RuntimeMode × InteractionMode` selection capped by `mindMaxRuntimeMode`, offline read-only gating,
/// and bidirectional jump to the resulting Coding Session).
struct KotoDispatchProposalCardView: View {
    let proposal: KotoDispatchProposal
    let isHubConnected: Bool
    let isTargetMachineOnline: Bool
    let isTargetMachinePanicLocked: Bool
    let worktreePath: String?
    let isSubmitting: Bool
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
    @State private var isPromptExpandedInHistory: Bool = false

    init(
        proposal: KotoDispatchProposal,
        isHubConnected: Bool,
        isTargetMachineOnline: Bool,
        isTargetMachinePanicLocked: Bool,
        worktreePath: String?,
        isSubmitting: Bool,
        errorMessage: String?,
        onApprove: @escaping (_ editedPrompt: String?, _ runtimeMode: KotoRuntimeMode, _ interactionMode: KotoInteractionMode) -> Void,
        onReject: @escaping () -> Void,
        onJumpToSession: (() -> Void)?
    ) {
        self.proposal = proposal
        self.isHubConnected = isHubConnected
        self.isTargetMachineOnline = isTargetMachineOnline
        self.isTargetMachinePanicLocked = isTargetMachinePanicLocked
        self.worktreePath = worktreePath
        self.isSubmitting = isSubmitting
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

    private var hasPromptBeenEdited: Bool {
        editedPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
            != proposal.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var canJumpToSession: Bool {
        onJumpToSession != nil && (proposal.dispatchedSessionId != nil || proposal.targetSessionId != nil)
    }

    var body: some View {
        if proposal.status == .pending {
            TimelineView(.periodic(from: .now, by: 1.0)) { context in
                let countdown = KotoDispatchProposalPresentation.ttlCountdown(
                    expiresAt: proposal.expiresAt,
                    now: context.date
                )
                cardContainer(countdown: countdown)
            }
        } else {
            cardContainer(countdown: nil)
        }
    }

    private func cardContainer(countdown: KotoDispatchProposalCountdown?) -> some View {
        let statusInfo = KotoDispatchProposalPresentation.statusPresentation(for: proposal.status)
        let isPending = proposal.status == .pending
        let isExpiredNow = countdown?.isExpired ?? (proposal.status == .expired)
        let blockReason: String? = isPending
            ? KotoDispatchProposalPresentation.approvalBlockReason(
                isHubConnected: isHubConnected,
                isTargetMachineOnline: isTargetMachineOnline,
                isTargetMachinePanicLocked: isTargetMachinePanicLocked,
                isExpired: isExpiredNow
            )
            : nil
        let canApprove = isPending && blockReason == nil && !isSubmitting
        let canReject = isPending && isHubConnected && !isExpiredNow && !isSubmitting

        return VStack(alignment: .leading, spacing: 11) {
            headerRow(statusInfo: statusInfo, countdown: countdown)

            metadataSection

            if let reason = proposal.reason, !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                Text("触发原因：\(reason)")
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }

            if isPending {
                pendingPromptEditor(isDisabled: !isHubConnected || isExpiredNow || isSubmitting)

                if proposal.action != .interruptCodingSession {
                    strategySelectionRow(isDisabled: !isHubConnected || isExpiredNow || isSubmitting)
                }
            } else {
                resolvedSummarySection
            }

            if let errorMessage, !errorMessage.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    Text(errorMessage)
                        .font(.system(size: 11.5))
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                        .fixedSize(horizontal: false, vertical: true)
                }
            } else if let blockReason {
                HStack(spacing: 6) {
                    Image(systemName: isTargetMachinePanicLocked ? "lock.shield.fill" : "wifi.slash")
                        .font(.system(size: 11))
                        .foregroundStyle(
                            isTargetMachinePanicLocked
                                ? KotoDesignTokens.Colors.statusDanger
                                : KotoDesignTokens.Colors.statusAttention
                        )
                    Text(blockReason)
                        .font(.system(size: 11.5))
                        .foregroundStyle(
                            isTargetMachinePanicLocked
                                ? KotoDesignTokens.Colors.statusDanger
                                : KotoDesignTokens.Colors.statusAttention
                        )
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            footerActionRow(
                isPending: isPending,
                canApprove: canApprove,
                canReject: canReject
            )
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .strokeBorder(
                    isPending
                        ? KotoDesignTokens.Colors.statusAttention.opacity(0.45)
                        : KotoDesignTokens.Colors.borderSubtle,
                    lineWidth: isPending ? 1.0 : 0.5
                )
        )
    }

    // MARK: - Header

    private func headerRow(
        statusInfo: (label: String, tint: Color),
        countdown: KotoDispatchProposalCountdown?
    ) -> some View {
        HStack(alignment: .center, spacing: 8) {
            Image(systemName: KotoDispatchProposalPresentation.actionSymbol(for: proposal.action))
                .font(.system(size: 13.5, weight: .semibold))
                .foregroundStyle(statusInfo.tint)

            VStack(alignment: .leading, spacing: 1.5) {
                HStack(spacing: 6) {
                    Text(KotoDispatchProposalPresentation.actionLabel(for: proposal.action))
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    if let title = proposal.title, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        Text("· \(title)")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                    }
                }

                Text("Dispatch Proposal · \(proposal.proposalId)")
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .lineLimit(1)
            }

            Spacer(minLength: 8)

            if let countdown {
                HStack(spacing: 4) {
                    Image(systemName: "clock")
                        .font(.system(size: 10, weight: .semibold))
                    Text(countdown.text)
                        .font(.system(size: 10.5, weight: .semibold, design: .monospaced))
                }
                .foregroundStyle(
                    countdown.isExpired || countdown.isUrgent
                        ? KotoDesignTokens.Colors.statusDanger
                        : KotoDesignTokens.Colors.statusAttention
                )
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(
                    Capsule()
                        .fill(
                            (countdown.isExpired || countdown.isUrgent
                                ? KotoDesignTokens.Colors.statusDanger
                                : KotoDesignTokens.Colors.statusAttention)
                                .opacity(0.12)
                        )
                )
            }

            Text(statusInfo.label)
                .font(.system(size: 10.5, weight: .semibold))
                .foregroundStyle(statusInfo.tint)
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(
                    Capsule()
                        .fill(statusInfo.tint.opacity(0.14))
                )
        }
    }

    // MARK: - Target Context Metadata

    private var metadataSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            KotoFlowLayout(horizontalSpacing: 8, verticalSpacing: 6) {
                // Target Machine + online/panic state
                HStack(spacing: 5) {
                    Circle()
                        .fill(
                            isTargetMachinePanicLocked
                                ? KotoDesignTokens.Colors.statusDanger
                                : (isTargetMachineOnline
                                    ? KotoDesignTokens.Colors.statusOnline
                                    : KotoDesignTokens.Colors.statusOffline)
                        )
                        .frame(width: 6, height: 6)
                    Image(systemName: "desktopcomputer")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Text(proposal.targetMachineName)
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    if isTargetMachinePanicLocked {
                        Text("熔断锁定")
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

                // Target Project + branch + dirty state
                HStack(spacing: 5) {
                    KotoProjectMonogram(
                        projectKey: proposal.targetProjectId,
                        projectName: proposal.targetProjectName,
                        size: 15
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
                        Text(dirty ? "dirty\(proposal.workspace.changedFilesCount.map { $0 > 0 ? " (\($0))" : "" } ?? "")" : "clean")
                            .font(.system(size: 10, weight: .semibold, design: .monospaced))
                            .foregroundStyle(dirty ? KotoDesignTokens.Colors.statusAttention : KotoDesignTokens.Colors.statusOnline)
                    }
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )

                // Target Harness
                if let harnessId = proposal.targetHarnessId {
                    HStack(spacing: 4) {
                        KotoHarnessBadge(harnessId: harnessId, showsLabel: true, iconSize: 13)
                    }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
                }
            }

            // Managed Worktree / Workspace path line
            HStack(spacing: 5) {
                Image(systemName: proposal.workspace.target == .main ? "folder" : "arrow.triangle.branch")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                Text(KotoDispatchProposalPresentation.workspaceSummary(for: proposal.workspace, worktreePath: worktreePath))
                    .font(.system(size: 11, design: .monospaced))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .lineLimit(2)
                    .truncationMode(.middle)
                    .textSelection(.enabled)
            }
        }
    }

    // MARK: - Editable Prompt (Pre-Approval Fine-Tuning)

    private func pendingPromptEditor(isDisabled: Bool) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text(proposal.action == .interruptCodingSession ? "中断附言 / 原因" : "派发指令全文（批准前可直接微调）")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                Spacer(minLength: 4)

                if hasPromptBeenEdited {
                    Text("已微调")
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                    Button("还原") {
                        editedPrompt = proposal.prompt
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .disabled(isDisabled)
                    .kotoPointerCursor(!isDisabled)
                }
            }

            TextEditor(text: $editedPrompt)
                .font(KotoDesignTokens.Typography.bodyCompact)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .scrollContentBackground(.hidden)
                .frame(minHeight: 72, maxHeight: 168)
                .padding(8)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.canvasBackground)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                )
                .disabled(isDisabled)
        }
    }

    // MARK: - One-Step Strategy Selection (Capped by mindMaxRuntimeMode)

    private func strategySelectionRow(isDisabled: Bool) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text("一步定档执行策略")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                Spacer(minLength: 4)
                HStack(spacing: 3) {
                    Image(systemName: "lock.fill")
                        .font(.system(size: 9))
                    Text("Mind 上限：\(KotoStrategyPolicy.displayName(for: proposal.mindMaxRuntimeMode))")
                        .font(.system(size: 10.5, weight: .medium))
                }
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }

            KotoFlowLayout(horizontalSpacing: 8, verticalSpacing: 6) {
                // RuntimeMode selector (strictly <= mindMaxRuntimeMode)
                Menu {
                    ForEach(Array(allowedRuntimeModes.enumerated()), id: \.offset) { _, mode in
                        Button {
                            selectedRuntimeMode = mode
                        } label: {
                            if mode == selectedRuntimeMode {
                                Label(
                                    "\(KotoStrategyPolicy.displayName(for: mode)) — \(KotoStrategyPolicy.shortDescription(for: mode))",
                                    systemImage: "checkmark"
                                )
                            } else {
                                Text("\(KotoStrategyPolicy.displayName(for: mode)) — \(KotoStrategyPolicy.shortDescription(for: mode))")
                            }
                        }
                    }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "shield.lefthalf.filled")
                            .font(.system(size: 10.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.accentColor)
                        Text("权限：\(KotoStrategyPolicy.displayName(for: selectedRuntimeMode))")
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.system(size: 8.5, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5.5)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.Colors.canvasBackground)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                    )
                }
                .menuStyle(.borderlessButton)
                .menuIndicator(.hidden)
                .fixedSize()
                .disabled(isDisabled)
                .kotoPointerCursor(!isDisabled)

                // InteractionMode selector
                HStack(spacing: 2) {
                    ForEach(Array(KotoStrategyPolicy.allInteractionModes.enumerated()), id: \.offset) { _, mode in
                        let isPicked = selectedInteractionMode == mode
                        Button {
                            selectedInteractionMode = mode
                        } label: {
                            Text(KotoStrategyPolicy.displayName(for: mode))
                                .font(.system(size: 11.5, weight: isPicked ? .semibold : .medium))
                                .foregroundStyle(
                                    isPicked
                                        ? KotoDesignTokens.accentColor
                                        : KotoDesignTokens.Colors.textSecondary
                                )
                                .padding(.horizontal, 9)
                                .padding(.vertical, 4.5)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                        .fill(isPicked ? KotoDesignTokens.accentColor.opacity(0.12) : Color.clear)
                                )
                        }
                        .buttonStyle(.plain)
                        .disabled(isDisabled)
                        .kotoPointerCursor(!isDisabled)
                    }
                }
                .padding(2)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.canvasBackground)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                )
            }
        }
    }

    // MARK: - Resolved Historical Summary

    private var resolvedSummarySection: some View {
        let finalPrompt = proposal.editedPrompt ?? proposal.prompt
        return VStack(alignment: .leading, spacing: 6) {
            if !finalPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text(finalPrompt)
                        .font(KotoDesignTokens.Typography.bodyCompact)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(isPromptExpandedInHistory ? nil : 3)
                        .textSelection(.enabled)

                    if finalPrompt.count > 160 {
                        Button(isPromptExpandedInHistory ? "收起指令" : "展开全文") {
                            isPromptExpandedInHistory.toggle()
                        }
                        .buttonStyle(.plain)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                        .kotoPointerCursor()
                    }
                }
            }

            HStack(spacing: 10) {
                if let approvedRuntime = proposal.approvedRuntimeMode,
                   let approvedInteraction = proposal.approvedInteractionMode {
                    Text("已定档：\(KotoStrategyPolicy.displayName(for: approvedRuntime)) · \(KotoStrategyPolicy.displayName(for: approvedInteraction))")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                if let resolutionReason = proposal.resolutionReason, !resolutionReason.isEmpty {
                    Text("说明：\(resolutionReason)")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                }
            }
        }
    }

    // MARK: - Footer Action Buttons

    private func footerActionRow(
        isPending: Bool,
        canApprove: Bool,
        canReject: Bool
    ) -> some View {
        HStack(spacing: 8) {
            if isPending {
                Button {
                    onApprove(editedPrompt, selectedRuntimeMode, selectedInteractionMode)
                } label: {
                    HStack(spacing: 6) {
                        if isSubmitting {
                            ProgressView()
                                .controlSize(.mini)
                                .tint(.white)
                        } else {
                            Image(systemName: "checkmark.shield.fill")
                                .font(.system(size: 11.5, weight: .semibold))
                        }
                        Text(isSubmitting ? "正在派发…" : "批准并派发")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, 13)
                    .padding(.vertical, 6.5)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(canApprove ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textTertiary.opacity(0.38))
                    )
                }
                .buttonStyle(.plain)
                .disabled(!canApprove)
                .kotoPointerCursor(canApprove)

                Button {
                    onReject()
                } label: {
                    Text("拒绝")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(canReject ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.textTertiary)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6.5)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(
                                    canReject
                                        ? KotoDesignTokens.Colors.statusDanger.opacity(0.10)
                                        : KotoDesignTokens.Colors.surfaceSubtle
                                )
                        )
                }
                .buttonStyle(.plain)
                .disabled(!canReject)
                .kotoPointerCursor(canReject)
            }

            Spacer(minLength: 4)

            if canJumpToSession, let onJumpToSession {
                Button {
                    onJumpToSession()
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: "arrow.up.right.square")
                            .font(.system(size: 11, weight: .semibold))
                        Text(proposal.dispatchedSessionId != nil ? "前往新建 Coding Session" : "前往目标 Coding Session")
                            .font(.system(size: 11.5, weight: .semibold))
                    }
                    .foregroundStyle(KotoDesignTokens.accentColor)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5.5)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.accentColor.opacity(0.10))
                    )
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
            }
        }
    }
}
