import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Floating Liquid Glass Project & Session Info Popover (docs/spec/koto-v1.md §5.1, §5.3).
///
/// Sits strictly on the floating functional layer (`kotoFloatingPopoverGlass`) above the
/// solid session canvas, with rounded surface cards and generous whitespace instead of
/// harsh horizontal dividers.
struct KotoProjectInfoPopoverView: View {
    @Bindable var model: KotoMacWorkbenchModel

    @State private var isAddingScript: Bool = false
    @State private var newScriptName: String = ""
    @State private var newScriptCommand: String = ""
    @State private var newScriptWorkingDirectory: String = ""
    @State private var isCreatingBranch: Bool = false
    @State private var newBranchName: String = ""
    @State private var expandedScriptResultId: String?

    var body: some View {
        ScrollView(.vertical, showsIndicators: false) {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
                machineAndProjectCard

                if model.selectedSession != nil {
                    branchAndWorktreeCard
                    commitAndPushCard
                } else if model.selectedProject != nil {
                    worktreesOnlyCard
                }

                if let project = model.selectedProject {
                    quickScriptsCard(for: project)
                }

                let telemetry = model.activeSessionTelemetryPresentation
                if telemetry.showsTodoSection {
                    sessionTodoCard(telemetry)
                }
                if telemetry.showsContextOrQuotaSection {
                    sessionContextQuotaCard(telemetry)
                }

                machineMetricsCard
            }
            .padding(KotoDesignTokens.Spacing.md)
        }
        .frame(width: 356)
        .frame(maxHeight: 680)
        .kotoFloatingPopoverGlass(cornerRadius: KotoDesignTokens.Radius.pill)
        .shadow(color: Color.black.opacity(0.14), radius: 22, x: 0, y: 10)
    }

    // MARK: - 1. Machine Status, External Editor & Handoff

    private var machineAndProjectCard: some View {
        popoverCard {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    Circle()
                        .fill(machineStatusColor)
                        .frame(width: 8, height: 8)

                    VStack(alignment: .leading, spacing: 2) {
                        Text(model.store.machine?.name ?? "本机 Machine")
                            .font(KotoDesignTokens.Typography.headerCapsuleTitle)
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .lineLimit(1)

                        Text(machineSubtitle)
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                    }

                    Spacer(minLength: 0)

                    Text(machineStatusLabel)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(machineStatusColor)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(
                            Capsule().fill(machineStatusColor.opacity(0.12))
                        )
                }

                if let path = model.activeWorkingDirectoryPath {
                    Text(path)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }

                HStack(spacing: KotoDesignTokens.Spacing.xs) {
                    Menu {
                        ForEach(model.availableExternalEditors) { editor in
                            Button {
                                model.openInExternalEditor(editor)
                            } label: {
                                Label(editor.displayName, systemImage: editor.systemImage)
                            }
                        }
                    } label: {
                        HStack(spacing: 5) {
                            Image(systemName: "arrow.up.forward.app")
                                .font(.system(size: 11, weight: .semibold))
                            Text("外部编辑器打开")
                                .font(KotoDesignTokens.Typography.caption)
                        }
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                        )
                    }
                    .menuStyle(.borderlessButton)
                    .disabled(model.activeWorkingDirectoryPath == nil)
                    .kotoPointerCursor(model.activeWorkingDirectoryPath != nil)

                    if model.selectedSession != nil {
                        Button {
                            model.isProjectInfoPopoverOpen = false
                            model.presentHandoffSheet()
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: "arrow.triangle.swap")
                                    .font(.system(size: 11, weight: .semibold))
                                Text("跨 Harness Handoff")
                                    .font(KotoDesignTokens.Typography.caption)
                            }
                            .foregroundStyle(
                                model.store.isReadOnly
                                    ? KotoDesignTokens.Colors.textTertiary
                                    : KotoDesignTokens.Colors.textPrimary
                            )
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceElevated)
                            )
                        }
                        .buttonStyle(.plain)
                        .disabled(model.store.isReadOnly)
                        .kotoPointerCursor(!model.store.isReadOnly)
                    }

                    Spacer(minLength: 0)
                }
            }
        }
    }

    private var machineStatusColor: Color {
        if model.store.isReadOnly {
            return KotoDesignTokens.Colors.statusAttention
        }
        switch model.store.machine?.status {
        case .online:
            return KotoDesignTokens.Colors.statusOnline
        case .draining, .degraded:
            return KotoDesignTokens.Colors.statusAttention
        case .offline, .none, .unknown:
            return KotoDesignTokens.Colors.textTertiary
        }
    }

    private var machineStatusLabel: String {
        if model.store.isReadOnly {
            return "离线只读"
        }
        switch model.store.machine?.status {
        case .online: return "在线"
        case .draining: return "排空中"
        case .degraded: return "降级"
        case .offline: return "离线"
        case .none, .unknown: return "连接中"
        }
    }

    private var machineSubtitle: String {
        guard let machine = model.store.machine else {
            return "等待回环连接"
        }
        let ceiling: String
        switch machine.localCeiling {
        case .contextOnly: ceiling = "context-only"
        case .readOnly: ceiling = "read-only"
        case .approveRequired: ceiling = "approve-required"
        case .autoDispatch: ceiling = "auto-dispatch"
        case .unknown(let raw): ceiling = raw
        }
        return "\(machine.platform) · \(machine.arch) · 上限 \(ceiling)"
    }

    // MARK: - 2. Branch & Managed Worktree Switching

    private var branchAndWorktreeCard: some View {
        popoverCard {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                HStack {
                    sectionHeader("分支与受管 Worktree", icon: "arrow.triangle.branch")
                    Spacer(minLength: 0)
                    if model.isSwitchingBranch {
                        ProgressView()
                            .controlSize(.mini)
                    } else if let session = model.selectedSession, let branch = session.branch {
                        Text(branch)
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.accentColor)
                            .lineLimit(1)
                    }
                }

                if let branchesResult = model.selectedProjectBranches, branchesResult.isGitRepository {
                    let localBranches = branchesResult.branches.filter { !$0.isRemote }
                    HStack(spacing: KotoDesignTokens.Spacing.xs) {
                        Menu {
                            ForEach(localBranches, id: \.name) { branch in
                                Button {
                                    model.checkoutBranch(branch.name, createBranch: false)
                                } label: {
                                    HStack {
                                        Text(branch.name)
                                        if branch.name == model.selectedSession?.branch {
                                            Image(systemName: "checkmark")
                                        }
                                    }
                                }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: "arrow.triangle.branch")
                                    .font(.system(size: 10, weight: .semibold))
                                Text("切换分支")
                                    .font(KotoDesignTokens.Typography.caption)
                            }
                            .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceElevated)
                            )
                        }
                        .menuStyle(.borderlessButton)
                        .disabled(model.store.isReadOnly || model.isSwitchingBranch || localBranches.isEmpty)
                        .kotoPointerCursor(!(model.store.isReadOnly || model.isSwitchingBranch || localBranches.isEmpty))

                        Button {
                            isCreatingBranch.toggle()
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: isCreatingBranch ? "xmark" : "plus")
                                    .font(.system(size: 10, weight: .semibold))
                                Text(isCreatingBranch ? "取消" : "新建分支")
                                    .font(KotoDesignTokens.Typography.caption)
                            }
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceElevated)
                            )
                        }
                        .buttonStyle(.plain)
                        .disabled(model.store.isReadOnly || model.isSwitchingBranch)
                        .kotoPointerCursor(!(model.store.isReadOnly || model.isSwitchingBranch))

                        Spacer(minLength: 0)
                    }

                    if isCreatingBranch {
                        HStack(spacing: KotoDesignTokens.Spacing.xs) {
                            TextField("新分支名称，例如 feat/ui-polish", text: $newBranchName)
                                .textFieldStyle(.plain)
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                        .fill(KotoDesignTokens.Colors.canvasBackground.opacity(0.85))
                                )

                            Button("创建") {
                                let name = newBranchName.trimmingCharacters(in: .whitespacesAndNewlines)
                                guard !name.isEmpty else { return }
                                model.checkoutBranch(name, createBranch: true)
                                newBranchName = ""
                                isCreatingBranch = false
                            }
                            .buttonStyle(.plain)
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(KotoDesignTokens.accentColor)
                            )
                            .disabled(newBranchName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            .kotoPointerCursor(!newBranchName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }
                }

                if let branchErr = model.branchSwitchErrorMessage {
                    inlineStatusBanner(branchErr, isError: true)
                }

                worktreeListSection
            }
        }
    }

    private var worktreesOnlyCard: some View {
        popoverCard {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                sectionHeader("受管 Worktree", icon: "square.stack.3d.up")
                worktreeListSection
            }
        }
    }

    @ViewBuilder
    private var worktreeListSection: some View {
        let worktrees = model.selectedProjectWorktrees
        if worktrees.isEmpty {
            Text("当前 Project 暂无受管 Worktree")
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
        } else {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(worktrees, id: \.worktreeId) { wt in
                    let isCurrent = model.selectedSession?.worktreeId == wt.worktreeId
                    HStack(spacing: KotoDesignTokens.Spacing.xs) {
                        Image(systemName: isCurrent ? "square.stack.3d.up.fill" : "square.stack.3d.up")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(isCurrent ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textSecondary)

                        VStack(alignment: .leading, spacing: 1) {
                            Text(wt.branch)
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .lineLimit(1)
                            Text(wt.slug)
                                .font(.system(size: 10))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                .lineLimit(1)
                        }

                        Spacer(minLength: 0)

                        if isCurrent {
                            Text("当前")
                                .font(.system(size: 10, weight: .medium))
                                .foregroundStyle(KotoDesignTokens.accentColor)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(Capsule().fill(KotoDesignTokens.accentColor.opacity(0.12)))
                        } else {
                            Button("切换") {
                                model.openOrCreateSession(in: wt)
                            }
                            .buttonStyle(.plain)
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.accentColor)
                            .kotoPointerCursor()
                        }

                        Button {
                            model.requestRemoveWorktree(wt.worktreeId, force: false)
                        } label: {
                            Image(systemName: "trash")
                                .font(.system(size: 10))
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        }
                        .buttonStyle(.plain)
                        .disabled(model.store.isReadOnly || model.isRemovingWorktree)
                        .kotoPointerCursor(!(model.store.isReadOnly || model.isRemovingWorktree))
                        .help("回收受管 Worktree")
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 6)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated.opacity(isCurrent ? 0.95 : 0.6))
                    )
                }
            }
        }
    }

    // MARK: - 3. Change Stats & One-Click Commit & Push

    private var commitAndPushCard: some View {
        let summary = model.activeDiffSummary
        let fileCount = summary?.files.count ?? model.activeSessionDetail?.latestDiff?.files.count ?? 0
        let additions = summary?.totalAdditions ?? model.activeSessionDetail?.latestDiff?.totalAdditions ?? 0
        let deletions = summary?.totalDeletions ?? model.activeSessionDetail?.latestDiff?.totalDeletions ?? 0

        return popoverCard {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                HStack {
                    sectionHeader("改动统计与一键提交", icon: "arrow.up.circle")
                    Spacer(minLength: 0)
                    HStack(spacing: 6) {
                        Text("\(fileCount) 文件")
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        Text("+\(additions)")
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                        Text("-\(deletions)")
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    }
                }

                TextField("提交说明，例如 feat: refine popover actions", text: $model.commitMessageDraft)
                    .textFieldStyle(.plain)
                    .font(KotoDesignTokens.Typography.caption)
                    .padding(.horizontal, 9)
                    .padding(.vertical, 7)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.Colors.canvasBackground.opacity(0.85))
                    )
                    .disabled(model.store.isReadOnly || model.isCommittingAndPushing)

                HStack(spacing: KotoDesignTokens.Spacing.md) {
                    Toggle("暂存全部", isOn: $model.commitStageAll)
                        .toggleStyle(.checkbox)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    Toggle("自动 Push", isOn: $model.commitShouldPush)
                        .toggleStyle(.checkbox)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

                    Spacer(minLength: 0)

                    Button {
                        model.submitCommitAndPush()
                    } label: {
                        HStack(spacing: 5) {
                            if model.isCommittingAndPushing {
                                ProgressView()
                                    .controlSize(.mini)
                            } else {
                                Image(systemName: model.commitShouldPush ? "arrow.up.circle.fill" : "checkmark.circle.fill")
                                    .font(.system(size: 11, weight: .semibold))
                            }
                            Text(model.commitShouldPush ? "Commit & Push" : "Commit")
                                .font(KotoDesignTokens.Typography.caption)
                        }
                        .foregroundStyle(Color.white)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 6)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                .fill(canCommitAndPush ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textTertiary.opacity(0.4))
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(!canCommitAndPush)
                    .kotoPointerCursor(canCommitAndPush)
                }

                if let statusMsg = model.commitStatusMessage {
                    inlineStatusBanner(statusMsg, isError: false)
                }
                if let errMsg = model.commitErrorMessage {
                    inlineStatusBanner(errMsg, isError: true)
                }
            }
        }
    }

    private var canCommitAndPush: Bool {
        !model.store.isReadOnly
            && !model.isCommittingAndPushing
            && !model.commitMessageDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    // MARK: - 4. Project Custom Quick Scripts

    private func quickScriptsCard(for project: KotoProject) -> some View {
        let scripts = project.quickScripts ?? []
        return popoverCard {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                HStack {
                    sectionHeader("项目快捷脚本", icon: "bolt.horizontal")
                    Spacer(minLength: 0)
                    Button {
                        isAddingScript.toggle()
                    } label: {
                        HStack(spacing: 3) {
                            Image(systemName: isAddingScript ? "xmark" : "plus")
                                .font(.system(size: 10, weight: .semibold))
                            Text(isAddingScript ? "收起" : "添加")
                                .font(KotoDesignTokens.Typography.caption)
                        }
                        .foregroundStyle(KotoDesignTokens.accentColor)
                    }
                    .buttonStyle(.plain)
                    .disabled(model.store.isReadOnly)
                    .kotoPointerCursor(!model.store.isReadOnly)
                }

                if isAddingScript {
                    VStack(alignment: .leading, spacing: 6) {
                        TextField("名称，例如 运行测试", text: $newScriptName)
                            .textFieldStyle(.plain)
                            .font(KotoDesignTokens.Typography.caption)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.canvasBackground.opacity(0.85))
                            )

                        TextField("命令，例如 pnpm test", text: $newScriptCommand)
                            .textFieldStyle(.plain)
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.canvasBackground.opacity(0.85))
                            )

                        TextField("可选相对子目录，例如 packages/protocol", text: $newScriptWorkingDirectory)
                            .textFieldStyle(.plain)
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.canvasBackground.opacity(0.85))
                            )

                        HStack {
                            Spacer(minLength: 0)
                            Button("保存脚本") {
                                model.addQuickScript(
                                    name: newScriptName,
                                    command: newScriptCommand,
                                    workingDirectory: newScriptWorkingDirectory
                                )
                                newScriptName = ""
                                newScriptCommand = ""
                                newScriptWorkingDirectory = ""
                                isAddingScript = false
                            }
                            .buttonStyle(.plain)
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(Color.white)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                    .fill(KotoDesignTokens.accentColor)
                            )
                            .disabled(
                                newScriptName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                    || newScriptCommand.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                    || model.isUpdatingQuickScripts
                            )
                            .kotoPointerCursor(
                                !(newScriptName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                    || newScriptCommand.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                    || model.isUpdatingQuickScripts)
                            )
                        }
                    }
                    .padding(8)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated.opacity(0.75))
                    )
                }

                if scripts.isEmpty {
                    Text("尚未配置快捷脚本，可添加常用构建/测试命令一键执行")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                } else {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(scripts, id: \.scriptId) { script in
                            quickScriptRow(script)
                        }
                    }
                }

                if let err = model.scriptErrorMessage {
                    inlineStatusBanner(err, isError: true)
                }
            }
        }
    }

    private func quickScriptRow(_ script: KotoProjectQuickScript) -> some View {
        let isRunning = model.runningScriptIds.contains(script.scriptId)
        let lastResult = model.lastScriptRunResultByScriptId[script.scriptId]
        let isExpanded = expandedScriptResultId == script.scriptId

        return VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: KotoDesignTokens.Spacing.xs) {
                VStack(alignment: .leading, spacing: 1) {
                    Text(script.name)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                    Text(script.command)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                }

                Spacer(minLength: 0)

                if let lastResult {
                    Button {
                        expandedScriptResultId = isExpanded ? nil : script.scriptId
                    } label: {
                        let ok = lastResult.exitCode == 0 && !lastResult.timedOut
                        Text(lastResult.timedOut ? "超时" : (ok ? "0 · \(lastResult.durationMs)ms" : "退出 \(lastResult.exitCode ?? -1)"))
                            .font(.system(size: 10, design: .monospaced))
                            .foregroundStyle(ok ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusDanger)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(
                                Capsule().fill((ok ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusDanger).opacity(0.12))
                            )
                    }
                    .buttonStyle(.plain)
                    .kotoPointerCursor()
                }

                Button {
                    expandedScriptResultId = script.scriptId
                    model.runQuickScript(script)
                } label: {
                    if isRunning {
                        ProgressView()
                            .controlSize(.mini)
                            .frame(width: 18, height: 18)
                    } else {
                        Image(systemName: "play.fill")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(KotoDesignTokens.accentColor)
                            .frame(width: 22, height: 22)
                            .background(Circle().fill(KotoDesignTokens.accentColor.opacity(0.14)))
                    }
                }
                .buttonStyle(.plain)
                .disabled(model.store.isReadOnly || isRunning)
                .kotoPointerCursor(!(model.store.isReadOnly || isRunning))
                .help("执行脚本 \(script.name)")

                Button {
                    model.removeQuickScript(scriptId: script.scriptId)
                } label: {
                    Image(systemName: "trash")
                        .font(.system(size: 10))
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .buttonStyle(.plain)
                .disabled(model.store.isReadOnly || model.isUpdatingQuickScripts)
                .kotoPointerCursor(!(model.store.isReadOnly || model.isUpdatingQuickScripts))
            }

            if isExpanded, let lastResult {
                let output = [lastResult.stdout, lastResult.stderr]
                    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                    .filter { !$0.isEmpty }
                    .joined(separator: "\n")
                if !output.isEmpty {
                    Text(output)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(8)
                        .textSelection(.enabled)
                        .padding(7)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                                .fill(KotoDesignTokens.Colors.codeBlockBackground)
                        )
                }
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated.opacity(0.65))
        )
    }

    // MARK: - 5. Capability-Gated Session Todo & Context/Quota

    private func sessionTodoCard(_ telemetry: KotoSessionTelemetryPresentation) -> some View {
        popoverCard {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                HStack {
                    sectionHeader("会话 Todo", icon: "checklist")
                    Spacer(minLength: 0)
                    Text("\(telemetry.completedTodoCount) / \(telemetry.todoSteps.count)")
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }

                if let explanation = telemetry.todoExplanation, !explanation.isEmpty {
                    Text(explanation)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }

                VStack(alignment: .leading, spacing: 5) {
                    ForEach(Array(telemetry.todoSteps.enumerated()), id: \.offset) { _, step in
                        HStack(alignment: .top, spacing: 7) {
                            Image(systemName: planStepIcon(step.status))
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(planStepColor(step.status))
                                .padding(.top, 1)

                            Text(step.step)
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(
                                    step.status == .completed
                                        ? KotoDesignTokens.Colors.textTertiary
                                        : KotoDesignTokens.Colors.textPrimary
                                )
                                .strikethrough(step.status == .completed)
                        }
                    }
                }
            }
        }
    }

    private func planStepIcon(_ status: KotoPlanStepStatus) -> String {
        switch status {
        case .completed: return "checkmark.circle.fill"
        case .inProgress: return "circle.inset.filled"
        case .pending, .unknown: return "circle"
        }
    }

    private func planStepColor(_ status: KotoPlanStepStatus) -> Color {
        switch status {
        case .completed: return KotoDesignTokens.Colors.statusOnline
        case .inProgress: return KotoDesignTokens.accentColor
        case .pending, .unknown: return KotoDesignTokens.Colors.textTertiary
        }
    }

    private func sessionContextQuotaCard(_ telemetry: KotoSessionTelemetryPresentation) -> some View {
        popoverCard {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                sectionHeader("上下文与配额", icon: "gauge.with.dots.needle.33percent")

                if let usage = telemetry.contextUsage {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text("上下文窗口")
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            Spacer(minLength: 0)
                            Text(usage.summaryText)
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        }
                        if let fraction = usage.usedFraction {
                            ProgressView(value: fraction)
                                .tint(fraction > 0.85 ? KotoDesignTokens.Colors.statusAttention : KotoDesignTokens.accentColor)
                        }
                    }
                }

                if let quota = telemetry.quota {
                    if let primary = quota.primary {
                        quotaProgressRow(
                            title: quota.limitName ?? "主窗口配额",
                            percent: primary.usedPercent
                        )
                    }
                    if let secondary = quota.secondary {
                        quotaProgressRow(
                            title: "次窗口配额",
                            percent: secondary.usedPercent
                        )
                    }
                }
            }
        }
    }

    private func quotaProgressRow(title: String, percent: Double) -> some View {
        let clamped = min(100, max(0, percent))
        return percentProgressRow(
            title: title,
            detail: String(format: "%.0f%%", clamped),
            percent: clamped
        )
    }

    // MARK: - 6. Toggleable Machine CPU / Memory / Disk Live Monitor

    private var machineMetricsCard: some View {
        let isEnabled = Binding(
            get: { model.store.wantsMachineMetricsSubscribed },
            set: { model.setMachineMetricsEnabled($0) }
        )

        return popoverCard {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                HStack {
                    sectionHeader("本机性能监控", icon: "cpu")
                    Spacer(minLength: 0)
                    Toggle("", isOn: isEnabled)
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .controlSize(.mini)
                        .disabled(model.store.isReadOnly || model.isTogglingMachineMetrics)
                }

                if model.store.wantsMachineMetricsSubscribed {
                    if let metrics = model.store.machineMetrics {
                        VStack(alignment: .leading, spacing: 8) {
                            metricBarRow(
                                label: "CPU (\(metrics.cpuCoreCount) 核)",
                                detail: String(format: "%.1f%%", metrics.cpuUsagePercent),
                                percent: metrics.cpuUsagePercent
                            )
                            metricBarRow(
                                label: "内存",
                                detail: "\(KotoMetricsByteFormatter.format(bytes: metrics.memoryUsedBytes)) / \(KotoMetricsByteFormatter.format(bytes: metrics.memoryTotalBytes))",
                                percent: metrics.memoryUsagePercent
                            )
                            metricBarRow(
                                label: "磁盘 (\(metrics.diskMountPath))",
                                detail: "\(KotoMetricsByteFormatter.format(bytes: metrics.diskUsedBytes)) / \(KotoMetricsByteFormatter.format(bytes: metrics.diskTotalBytes))",
                                percent: metrics.diskUsagePercent
                            )
                        }
                    } else {
                        HStack(spacing: 6) {
                            ProgressView()
                                .controlSize(.mini)
                            Text("正在订阅 2.5s 实时性能流…")
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        }
                    }
                } else {
                    Text("已关闭，无订阅时本机 Machine 零采样开销")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }

                if let err = model.metricsErrorMessage {
                    inlineStatusBanner(err, isError: true)
                }
            }
        }
    }

    private func metricBarRow(label: String, detail: String, percent: Double) -> some View {
        percentProgressRow(title: label, detail: detail, percent: percent)
    }

    private func percentProgressRow(title: String, detail: String, percent: Double) -> some View {
        let clamped = min(100, max(0, percent))
        return VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(title)
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                Spacer(minLength: 0)
                Text(detail)
                    .font(KotoDesignTokens.Typography.monoCaption)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            }
            ProgressView(value: clamped / 100.0)
                .tint(clamped > 85 ? KotoDesignTokens.Colors.statusAttention : KotoDesignTokens.accentColor)
        }
    }

    // MARK: - Shared Card & Banner Chrome

    private func popoverCard<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        content()
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .fill(KotoDesignTokens.Colors.surfaceSubtle.opacity(0.62))
            )
    }

    private func sectionHeader(_ title: String, icon: String) -> some View {
        HStack(spacing: 5) {
            Image(systemName: icon)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            Text(title)
                .font(KotoDesignTokens.Typography.sectionLabel)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
        }
    }

    private func inlineStatusBanner(_ text: String, isError: Bool) -> some View {
        let color = isError ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.statusOnline
        return Text(text)
            .font(KotoDesignTokens.Typography.caption)
            .foregroundStyle(color)
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                    .fill(color.opacity(0.12))
            )
    }
}
