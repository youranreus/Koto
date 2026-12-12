import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Compact, adaptive Project & Session Info panel aligned with T3 Code's `ThreadDetailsCard`
/// and macOS 26 HIG material layering (docs/spec/koto-v1.md §5.1, §5.3 & ADR-0006).
///
/// - Narrow `284pt` single-layer container with `32pt` transparent flat rows (hover-only fill).
/// - Strictly 4 focused groups: Environment & Actions, Git & Changes, Capability-Gated Context, Machine Performance.
/// - Wide screen (no Diff sidebar): quiet solid inline floating card (`kotoInfoInlineCardSurface`).
/// - Narrow screen or Diff sidebar open: restrained `.regularMaterial` popover (`kotoInfoPopoverSurface`).
struct KotoProjectInfoPopoverView: View {
    @Bindable var model: KotoMacWorkbenchModel
    let mode: KotoProjectInfoPresentationMode
    let maxHeight: CGFloat

    @State private var isBranchPanelExpanded: Bool = false
    @State private var isCommitFormExpanded: Bool = false
    @State private var newBranchName: String = ""
    @State private var measuredContentHeight: CGFloat = 0

    var body: some View {
        let needsScroll = measuredContentHeight > maxHeight

        Group {
            if needsScroll {
                ScrollView(.vertical, showsIndicators: false) {
                    measuredPanelContent
                }
                .frame(height: maxHeight, alignment: .top)
            } else {
                measuredPanelContent
            }
        }
        .frame(width: KotoProjectInfoLayoutPolicy.panelWidth, alignment: .top)
        .modifier(PanelSurfaceModifier(mode: mode))
        .onChange(of: model.selectedSession?.sessionId) { _, _ in
            isBranchPanelExpanded = false
            isCommitFormExpanded = false
            newBranchName = ""
        }
    }

    private var measuredPanelContent: some View {
        panelContent
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.size.height
            } action: { newHeight in
                if newHeight > 0 && abs(newHeight - measuredContentHeight) > 0.5 {
                    measuredContentHeight = newHeight
                }
            }
    }

    private var panelContent: some View {
        VStack(alignment: .leading, spacing: 0) {
            environmentGroup

            if model.selectedSession != nil {
                groupDivider
                gitAndChangesGroup
            }

            if model.selectedSession != nil,
               let contextUsage = model.activeSessionTelemetryPresentation.contextUsage {
                groupDivider
                contextUsageGroup(contextUsage)
            }

            if model.isActiveTargetLocalMachine {
                groupDivider
                machinePerformanceGroup
            }
        }
        .padding(.vertical, KotoDesignTokens.Spacing.xs)
        .padding(.horizontal, KotoDesignTokens.Spacing.xs)
    }

    private var groupDivider: some View {
        Rectangle()
            .fill(KotoDesignTokens.Colors.borderSecondary)
            .frame(height: KotoDesignTokens.hairlineWidth)
            .padding(.horizontal, KotoDesignTokens.Spacing.sm)
            .padding(.vertical, KotoDesignTokens.Spacing.xxs)
    }

    // MARK: - 1. Environment & Actions

    private var environmentGroup: some View {
        VStack(alignment: .leading, spacing: 2) {
            machineAndFinderRow
            if model.isActiveTargetLocalMachine && model.defaultExternalEditor != .finder {
                defaultEditorSplitRow
            }

            if model.selectedSession != nil {
                handoffRow
            }
        }
    }

    private var machineAndFinderRow: some View {
        let hasPath = model.activeWorkingDirectoryPath != nil
        let isLocal = model.isActiveTargetLocalMachine
        let machineName = model.activeTargetMachine?.name ?? (isLocal ? "本机 Machine" : (model.activeTargetMachineId ?? "远端 Machine"))

        return HStack(spacing: 8) {
            Circle()
                .fill(machineStatusColor)
                .frame(width: 7, height: 7)
                .padding(.leading, 4)

            Text(machineName)
                .font(.system(size: 12.5, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)

            if !isLocal {
                Text("远端")
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .padding(.horizontal, 5)
                    .padding(.vertical, 1)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
            }

            if model.isActiveTargetReadOnly {
                Text("离线")
                    .font(.system(size: 11, weight: .regular))
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                    .lineLimit(1)
            }

            Spacer(minLength: 4)

            if isLocal {
                Button {
                    model.openInFinder()
                } label: {
                    Image(systemName: "folder")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(
                            hasPath
                                ? KotoDesignTokens.Colors.textSecondary
                                : KotoDesignTokens.Colors.textTertiary.opacity(0.5)
                        )
                        .frame(width: 24, height: 24)
                        .contentShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous))
                }
                .buttonStyle(HoverIconButtonStyle())
                .disabled(!hasPath)
                .kotoPointerCursor(hasPath)
                .help(model.activeWorkingDirectoryPath.map { "在 Finder 中打开：\($0)" } ?? "在 Finder 中打开目录")
            } else if let remotePath = model.activeWorkingDirectoryPath {
                Button {
                    model.copyToPasteboard(remotePath)
                } label: {
                    Image(systemName: "doc.on.doc")
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .frame(width: 24, height: 24)
                        .contentShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous))
                }
                .buttonStyle(HoverIconButtonStyle())
                .kotoPointerCursor()
                .help("复制远端路径：\(remotePath)")
            }
        }
        .padding(.horizontal, 6)
        .frame(height: KotoProjectInfoLayoutPolicy.rowHeight)
    }

    private var defaultEditorSplitRow: some View {
        let hasPath = model.activeWorkingDirectoryPath != nil
        let editor = model.defaultExternalEditor

        return HStack(spacing: 0) {
            Button {
                model.openInDefaultExternalEditor()
            } label: {
                HStack(spacing: 8) {
                    KotoExternalEditorIcon(editor: editor, size: 14)
                        .foregroundStyle(
                            hasPath
                                ? KotoDesignTokens.Colors.textPrimary
                                : KotoDesignTokens.Colors.textTertiary.opacity(0.5)
                        )
                        .frame(width: 16, alignment: .center)

                    Text("在 \(editor.displayName) 中打开")
                        .font(.system(size: 12.5, weight: .medium))
                        .foregroundStyle(
                            hasPath
                                ? KotoDesignTokens.Colors.textPrimary
                                : KotoDesignTokens.Colors.textTertiary
                        )
                        .lineLimit(1)

                    Spacer(minLength: 4)
                }
                .padding(.leading, 8)
                .padding(.trailing, 6)
                .frame(maxWidth: .infinity, minHeight: KotoProjectInfoLayoutPolicy.rowHeight, maxHeight: KotoProjectInfoLayoutPolicy.rowHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(FlatRowButtonStyle(isEnabled: hasPath))
            .disabled(!hasPath)
            .kotoPointerCursor(hasPath)

            Rectangle()
                .fill(KotoDesignTokens.Colors.borderSubtle.opacity(0.75))
                .frame(width: 0.5, height: 14)

            Menu {
                ForEach(model.availableExternalEditors) { item in
                    Button {
                        model.selectAndOpenExternalEditor(item)
                    } label: {
                        if item == editor {
                            Label(item.displayName, systemImage: "checkmark")
                        } else {
                            Text(item.displayName)
                        }
                    }
                }
            } label: {
                Image(systemName: "chevron.down")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(
                        hasPath
                            ? KotoDesignTokens.Colors.textSecondary
                            : KotoDesignTokens.Colors.textTertiary.opacity(0.5)
                    )
                    .frame(width: 28, height: KotoProjectInfoLayoutPolicy.rowHeight)
                    .contentShape(Rectangle())
            }
            .menuStyle(.borderlessButton)
            .menuIndicator(.hidden)
            .fixedSize()
            .disabled(!hasPath)
            .kotoPointerCursor(hasPath)
            .help("切换默认外部编辑器")
        }
        .frame(height: KotoProjectInfoLayoutPolicy.rowHeight)
    }

    private var handoffRow: some View {
        let isEnabled = model.selectedSession.map { model.canHandoffSession($0) } ?? false
        return FlatInfoActionRow(
            icon: "arrow.triangle.swap",
            title: model.isMultiMachineActive ? "跨机 / 跨 Harness Handoff" : "跨 Harness Handoff",
            isEnabled: isEnabled
        ) {
            Image(systemName: "chevron.right")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        } action: {
            if mode == .popover {
                model.closeProjectInfoPopover()
            }
            model.presentHandoffSheet()
        }
    }

    private var machineStatusColor: Color {
        if model.isActiveTargetReadOnly {
            return KotoDesignTokens.Colors.statusAttention
        }
        switch model.activeTargetMachine?.status {
        case .online:
            return KotoDesignTokens.Colors.statusOnline
        case .draining, .degraded:
            return KotoDesignTokens.Colors.statusAttention
        case .offline, .none, .unknown:
            return KotoDesignTokens.Colors.textTertiary
        }
    }

    // MARK: - 2. Git & Changes (Existing Session Only)

    private var gitAndChangesGroup: some View {
        let summary = model.activeDiffSummary
        let indexed = model.activeRemoteIndexedDiffSummary
        let fileCount = summary?.files.count ?? indexed?.files.count ?? model.activeSessionDetail?.latestDiff?.files.count ?? 0
        let additions = summary?.totalAdditions ?? indexed?.totalAdditions ?? model.activeSessionDetail?.latestDiff?.totalAdditions ?? 0
        let deletions = summary?.totalDeletions ?? indexed?.totalDeletions ?? model.activeSessionDetail?.latestDiff?.totalDeletions ?? 0
        let canCommitRowExpand = KotoProjectInfoLayoutPolicy.canExpandCommitForm(
            changedFileCount: fileCount,
            additions: additions,
            deletions: deletions,
            isReadOnly: model.isActiveTargetReadOnly
        )

        return VStack(alignment: .leading, spacing: 2) {
            branchWorktreeRow
            if isBranchPanelExpanded {
                branchWorktreeInlinePanel
            }

            commitRow(canExpand: canCommitRowExpand)
            if isCommitFormExpanded && canCommitRowExpand {
                compactCommitForm
            } else if let statusMsg = model.commitStatusMessage {
                inlineFeedbackText(statusMsg, isError: false)
            }

            changesStatsRow(fileCount: fileCount, additions: additions, deletions: deletions)
        }
    }

    private var branchWorktreeRow: some View {
        let isWorktree = model.selectedSessionWorktree != nil
        let branchTitle = model.selectedSession?.branch ?? "无 Git 分支"
        return FlatInfoActionRow(
            icon: isWorktree ? "square.stack.3d.up" : "arrow.triangle.branch",
            title: branchTitle,
            isMonospacedTitle: model.selectedSession?.branch != nil,
            isEnabled: true
        ) {
            HStack(spacing: 6) {
                if isWorktree {
                    Text("Worktree")
                        .font(.system(size: 10, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.accentColor)
                }
                if model.isSwitchingBranch {
                    ProgressView()
                        .controlSize(.mini)
                } else {
                    Image(systemName: isBranchPanelExpanded ? "chevron.up" : "chevron.down")
                        .font(.system(size: 9.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
            }
        } action: {
            withAnimation(.easeInOut(duration: 0.16)) {
                isBranchPanelExpanded.toggle()
            }
        }
    }

    private var branchWorktreeInlinePanel: some View {
        let localBranches = (model.selectedProjectBranches?.branches ?? []).filter { !$0.isRemote }
        let worktrees = model.selectedProjectWorktrees

        return VStack(alignment: .leading, spacing: 6) {
            if let branchesResult = model.selectedProjectBranches, branchesResult.isGitRepository {
                if !localBranches.isEmpty {
                    VStack(alignment: .leading, spacing: 1) {
                        ForEach(localBranches.prefix(8), id: \.name) { branch in
                            let isCurrent = branch.name == model.selectedSession?.branch
                            Button {
                                guard !isCurrent else { return }
                                model.checkoutBranch(branch.name, createBranch: false)
                                withAnimation(.easeInOut(duration: 0.16)) {
                                    isBranchPanelExpanded = false
                                }
                            } label: {
                                HStack(spacing: 6) {
                                    Image(systemName: isCurrent ? "checkmark" : "arrow.triangle.branch")
                                        .font(.system(size: 10, weight: .semibold))
                                        .foregroundStyle(
                                            isCurrent
                                                ? KotoDesignTokens.accentColor
                                                : KotoDesignTokens.Colors.textTertiary
                                        )
                                        .frame(width: 12)
                                    Text(branch.name)
                                        .font(KotoDesignTokens.Typography.monoCaption)
                                        .foregroundStyle(
                                            isCurrent
                                                ? KotoDesignTokens.Colors.textPrimary
                                                : KotoDesignTokens.Colors.textSecondary
                                        )
                                        .lineLimit(1)
                                    Spacer(minLength: 0)
                                }
                                .padding(.horizontal, 6)
                                .frame(height: 24)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(FlatRowButtonStyle(isEnabled: !model.isActiveTargetReadOnly && !model.isSwitchingBranch))
                            .disabled(model.isActiveTargetReadOnly || model.isSwitchingBranch)
                            .kotoPointerCursor(!model.isActiveTargetReadOnly && !model.isSwitchingBranch && !isCurrent)
                        }
                    }
                }

                HStack(spacing: 6) {
                    TextField("新建分支名…", text: $newBranchName)
                        .textFieldStyle(.plain)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 4)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                        )
                        .disabled(model.isActiveTargetReadOnly || model.isSwitchingBranch)
                        .onSubmit {
                            createNewBranchIfValid()
                        }

                    Button("新建") {
                        createNewBranchIfValid()
                    }
                    .buttonStyle(.plain)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(Color.white)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                            .fill(canCreateNewBranch ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textTertiary.opacity(0.35))
                    )
                    .disabled(!canCreateNewBranch)
                    .kotoPointerCursor(canCreateNewBranch)
                }
            } else {
                Text("当前目录不是 Git 仓库")
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .padding(.horizontal, 6)
            }

            if !worktrees.isEmpty {
                Rectangle()
                    .fill(KotoDesignTokens.Colors.borderSubtle.opacity(0.55))
                    .frame(height: 0.5)
                    .padding(.vertical, 2)

                Text("受管 Worktree")
                    .font(.system(size: 10.5, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .padding(.horizontal, 6)

                VStack(alignment: .leading, spacing: 2) {
                    ForEach(worktrees, id: \.worktreeId) { wt in
                        let isCurrent = model.selectedSession?.worktreeId == wt.worktreeId
                        HStack(spacing: 6) {
                            Image(systemName: isCurrent ? "square.stack.3d.up.fill" : "square.stack.3d.up")
                                .font(.system(size: 10.5, weight: .semibold))
                                .foregroundStyle(isCurrent ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textTertiary)
                                .frame(width: 12)

                            Text(wt.branch)
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .lineLimit(1)

                            Spacer(minLength: 0)

                            if isCurrent {
                                Text("当前")
                                    .font(.system(size: 10, weight: .medium))
                                    .foregroundStyle(KotoDesignTokens.accentColor)
                            } else {
                                Button("切换") {
                                    model.openOrCreateSession(in: wt)
                                }
                                .buttonStyle(.plain)
                                .font(.system(size: 11, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                                .kotoPointerCursor()
                            }

                            Button {
                                model.requestRemoveWorktree(wt.worktreeId, force: false)
                            } label: {
                                Image(systemName: "trash")
                                    .font(.system(size: 10))
                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    .frame(width: 18, height: 18)
                            }
                            .buttonStyle(.plain)
                            .disabled(model.isActiveTargetReadOnly || model.isRemovingWorktree)
                            .kotoPointerCursor(!(model.isActiveTargetReadOnly || model.isRemovingWorktree))
                            .help("回收受管 Worktree")
                        }
                        .padding(.horizontal, 6)
                        .frame(height: 24)
                    }
                }
            }

            if let branchErr = model.branchSwitchErrorMessage {
                inlineFeedbackText(branchErr, isError: true)
            }
        }
        .padding(.leading, 18)
        .padding(.trailing, 6)
        .padding(.vertical, 6)
    }

    private var canCreateNewBranch: Bool {
        !model.isActiveTargetReadOnly
            && !model.isSwitchingBranch
            && !newBranchName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func createNewBranchIfValid() {
        let name = newBranchName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty, !model.isActiveTargetReadOnly, !model.isSwitchingBranch else { return }
        model.checkoutBranch(name, createBranch: true)
        newBranchName = ""
        withAnimation(.easeInOut(duration: 0.16)) {
            isBranchPanelExpanded = false
        }
    }

    private func commitRow(canExpand: Bool) -> some View {
        FlatInfoActionRow(
            icon: "arrow.up.circle",
            title: "提交",
            isEnabled: canExpand
        ) {
            if !canExpand {
                Text(model.isActiveTargetReadOnly ? "离线只读" : "无改动")
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            } else {
                Image(systemName: isCommitFormExpanded ? "chevron.up" : "chevron.down")
                    .font(.system(size: 9.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
        } action: {
            withAnimation(.easeInOut(duration: 0.16)) {
                isCommitFormExpanded.toggle()
            }
        }
    }

    private var compactCommitForm: some View {
        VStack(alignment: .leading, spacing: 6) {
            TextField("提交说明…", text: $model.commitMessageDraft)
                .textFieldStyle(.plain)
                .font(.system(size: 12))
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                        .strokeBorder(KotoDesignTokens.Colors.borderSubtle, lineWidth: 0.5)
                )
                .disabled(model.isActiveTargetReadOnly || model.isCommittingAndPushing)
                .onSubmit {
                    if canCommitAndPush {
                        model.submitCommitAndPush()
                    }
                }

            HStack(spacing: 8) {
                Toggle("全部", isOn: $model.commitStageAll)
                    .toggleStyle(.checkbox)
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                Toggle("Push", isOn: $model.commitShouldPush)
                    .toggleStyle(.checkbox)
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                Spacer(minLength: 0)

                Button {
                    model.submitCommitAndPush()
                } label: {
                    HStack(spacing: 4) {
                        if model.isCommittingAndPushing {
                            ProgressView()
                                .controlSize(.mini)
                        }
                        Text(model.commitShouldPush ? "提交并推送" : "提交")
                            .font(.system(size: 11, weight: .medium))
                    }
                    .foregroundStyle(Color.white)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 4)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                            .fill(canCommitAndPush ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textTertiary.opacity(0.35))
                    )
                }
                .buttonStyle(.plain)
                .disabled(!canCommitAndPush)
                .kotoPointerCursor(canCommitAndPush)
            }

            if let statusMsg = model.commitStatusMessage {
                inlineFeedbackText(statusMsg, isError: false)
            }
            if let errMsg = model.commitErrorMessage {
                inlineFeedbackText(errMsg, isError: true)
            }
        }
        .padding(.leading, 18)
        .padding(.trailing, 6)
        .padding(.vertical, 6)
    }

    private var canCommitAndPush: Bool {
        !model.isActiveTargetReadOnly
            && !model.isCommittingAndPushing
            && !model.commitMessageDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func changesStatsRow(fileCount: Int, additions: Int, deletions: Int) -> some View {
        let hasChanges = fileCount > 0 || additions > 0 || deletions > 0
        return FlatInfoActionRow(
            icon: "plusminus",
            title: fileCount > 0 ? "改动 · \(fileCount)" : "改动",
            isEnabled: true
        ) {
            HStack(spacing: 5) {
                if hasChanges {
                    Text("+\(additions)")
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                    Text("-\(deletions)")
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                } else {
                    Text("+0 -0")
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                Image(systemName: "chevron.right")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
        } action: {
            model.openDiffSidebar()
        }
        .help("打开右侧 Diff 审阅岛")
    }

    // MARK: - 3. Capability-Gated Context Bar

    private func contextUsageGroup(_ usage: KotoContextUsagePresentation) -> some View {
        let fraction = usage.usedFraction ?? 0
        let valueLabel: String
        if let pct = usage.usedFraction {
            valueLabel = "\(Int((pct * 100).rounded()))%"
        } else {
            valueLabel = KotoSessionTelemetryPresentation.formatTokenCount(usage.totalTokens)
        }

        return HStack(spacing: 8) {
            Text("上下文")
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .frame(width: 42, alignment: .leading)

            CompactMetricBar(
                fraction: fraction,
                tint: fraction > 0.85 ? KotoDesignTokens.Colors.statusAttention : KotoDesignTokens.accentColor
            )

            Text(valueLabel)
                .font(KotoDesignTokens.Typography.monoCaption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .frame(minWidth: 38, alignment: .trailing)
        }
        .padding(.horizontal, 8)
        .frame(height: KotoProjectInfoLayoutPolicy.rowHeight)
        .help(usage.summaryText)
    }

    // MARK: - 4. Compact Machine Performance Bars

    private var machinePerformanceGroup: some View {
        let isEnabled = Binding(
            get: { model.isMachineMetricsMonitoringEnabled },
            set: { model.setMachineMetricsMonitoringEnabled($0) }
        )

        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text("本机性能")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                Spacer(minLength: 0)

                Toggle("", isOn: isEnabled)
                    .labelsHidden()
                    .toggleStyle(.switch)
                    .controlSize(.mini)
                    .disabled(model.isTogglingMachineMetrics)
            }
            .padding(.horizontal, 8)
            .frame(height: 24)

            if model.isMachineMetricsMonitoringEnabled {
                if let metrics = model.store.machineMetrics {
                    VStack(alignment: .leading, spacing: 2) {
                        compactPerformanceRow(
                            label: "CPU",
                            percent: metrics.cpuUsagePercent,
                            valueText: String(format: "%.0f%%", min(100, max(0, metrics.cpuUsagePercent))),
                            detail: "\(metrics.cpuCoreCount) 核 · \(String(format: "%.1f%%", metrics.cpuUsagePercent))"
                        )
                        compactPerformanceRow(
                            label: "内存",
                            percent: metrics.memoryUsagePercent,
                            valueText: "\(KotoMetricsByteFormatter.format(bytes: metrics.memoryUsedBytes)) / \(KotoMetricsByteFormatter.format(bytes: metrics.memoryTotalBytes))",
                            detail: String(format: "%.1f%%", metrics.memoryUsagePercent)
                        )
                        compactPerformanceRow(
                            label: "磁盘",
                            percent: metrics.diskUsagePercent,
                            valueText: "\(formatDiskSize(bytes: metrics.diskUsedBytes)) / \(formatDiskSize(bytes: metrics.diskTotalBytes))",
                            detail: "\(metrics.diskMountPath) · \(String(format: "%.1f%%", metrics.diskUsagePercent))"
                        )
                    }
                } else if model.store.isLocalMachineReadOnly {
                    Text("离线只读，暂不可采样")
                        .font(.system(size: 11))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .padding(.horizontal, 8)
                        .frame(height: 22, alignment: .leading)
                } else {
                    HStack(spacing: 6) {
                        ProgressView()
                            .controlSize(.mini)
                        Text("正在采样…")
                            .font(.system(size: 11))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                    .padding(.horizontal, 8)
                    .frame(height: 22, alignment: .leading)
                }
            } else {
                Text("已关闭（零采样开销）")
                    .font(.system(size: 11))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    .padding(.horizontal, 8)
                    .frame(height: 22, alignment: .leading)
            }

            if let err = model.metricsErrorMessage {
                inlineFeedbackText(err, isError: true)
                    .padding(.horizontal, 8)
            }
        }
    }

    private func compactPerformanceRow(label: String, percent: Double, valueText: String, detail: String) -> some View {
        let clamped = min(100, max(0, percent))
        return HStack(spacing: 8) {
            Text(label)
                .font(.system(size: 11.5, weight: .regular))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .frame(width: 30, alignment: .leading)

            CompactMetricBar(
                fraction: clamped / 100.0,
                tint: clamped > 85
                    ? KotoDesignTokens.Colors.statusAttention
                    : KotoDesignTokens.Colors.textSecondary.opacity(0.7)
            )
            .frame(minWidth: 52, maxWidth: .infinity)

            Text(valueText)
                .font(.system(size: 11, weight: .regular, design: .monospaced))
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
                .fixedSize(horizontal: true, vertical: false)
        }
        .padding(.horizontal, 8)
        .frame(height: 22)
        .help("\(label)：\(detail)")
    }

    private func formatDiskSize(bytes: Int) -> String {
        let gb = Double(max(0, bytes)) / 1_073_741_824.0
        if gb >= 100.0 {
            return String(format: "%.0f GB", gb)
        }
        return KotoMetricsByteFormatter.format(bytes: bytes)
    }

    private func inlineFeedbackText(_ text: String, isError: Bool) -> some View {
        Text(text)
            .font(.system(size: 11))
            .foregroundStyle(isError ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.statusOnline)
            .lineLimit(2)
            .padding(.top, 2)
    }
}

// MARK: - Surface & Compact Row Primitives

private struct PanelSurfaceModifier: ViewModifier {
    let mode: KotoProjectInfoPresentationMode

    func body(content: Content) -> some View {
        switch mode {
        case .inline:
            content.kotoInfoInlineCardSurface(cornerRadius: KotoDesignTokens.Radius.xxl)
        case .popover:
            content.kotoInfoPopoverSurface(cornerRadius: KotoDesignTokens.Radius.xxl)
        }
    }
}

private struct FlatInfoActionRow<Trailing: View>: View {
    let icon: String
    let title: String
    var isMonospacedTitle: Bool = false
    var isEnabled: Bool = true
    @ViewBuilder let trailing: () -> Trailing
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: icon)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(
                        isEnabled
                            ? KotoDesignTokens.Colors.textSecondary
                            : KotoDesignTokens.Colors.textTertiary.opacity(0.5)
                    )
                    .frame(width: 16, alignment: .center)

                Text(title)
                    .font(isMonospacedTitle ? KotoDesignTokens.Typography.monoCaption : .system(size: 12.5, weight: .medium))
                    .foregroundStyle(
                        isEnabled
                            ? KotoDesignTokens.Colors.textPrimary
                            : KotoDesignTokens.Colors.textTertiary
                    )
                    .lineLimit(1)

                Spacer(minLength: 4)

                trailing()
            }
            .padding(.horizontal, 8)
            .frame(maxWidth: .infinity, minHeight: KotoProjectInfoLayoutPolicy.rowHeight, maxHeight: KotoProjectInfoLayoutPolicy.rowHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(FlatRowButtonStyle(isEnabled: isEnabled))
        .disabled(!isEnabled)
        .kotoPointerCursor(isEnabled)
    }
}

private struct FlatRowButtonStyle: ButtonStyle {
    let isEnabled: Bool
    @State private var isHovered: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.menuRow, style: .continuous)
                    .fill(backgroundColor(isPressed: configuration.isPressed))
            )
            .onHover { hovering in
                isHovered = hovering
            }
    }

    private func backgroundColor(isPressed: Bool) -> Color {
        guard isEnabled else { return .clear }
        if isPressed {
            return KotoDesignTokens.Colors.fillActive
        }
        if isHovered {
            return KotoDesignTokens.Colors.fillHover
        }
        return .clear
    }
}

private struct HoverIconButtonStyle: ButtonStyle {
    @State private var isHovered: Bool = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(
                        configuration.isPressed
                            ? KotoDesignTokens.Colors.fillActive
                            : (isHovered ? KotoDesignTokens.Colors.fillHover : .clear)
                    )
            )
            .onHover { hovering in
                isHovered = hovering
            }
    }
}

private struct CompactMetricBar: View {
    let fraction: Double
    let tint: Color

    var body: some View {
        GeometryReader { proxy in
            let clamped = min(1.0, max(0.0, fraction))
            ZStack(alignment: .leading) {
                Capsule()
                    .fill(KotoDesignTokens.Colors.fillSecondaryHover)
                Capsule()
                    .fill(tint)
                    .frame(width: max(clamped > 0 ? 3 : 0, proxy.size.width * clamped))
            }
        }
        .frame(height: 5)
    }
}
