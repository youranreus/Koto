import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Sheet for initiating a same-machine cross-Harness OR cross-Machine structured Handoff.
/// Supports target Machine selection, `repoIdentity`-prioritized target Project recommendation,
/// target Harness & Worktree mode, and prominent pre-confirmation warnings for uncommitted changes,
/// unpushed commits, or an offline source Machine (unverifiable workspace).
struct KotoHandoffSheetView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            headerSection
                .padding(.horizontal, KotoDesignTokens.Spacing.xl)
                .padding(.top, KotoDesignTokens.Spacing.xl)
                .padding(.bottom, KotoDesignTokens.Spacing.md)

            ScrollView(.vertical, showsIndicators: true) {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.lg) {
                    if let sourceSession = model.handoffSourceSession {
                        sourceSummaryCard(sourceSession)
                        workspaceWarningSection
                        if model.isMultiMachineActive || model.store.projects.count > 1 {
                            targetMachineAndProjectSection(for: sourceSession)
                        }
                        targetHarnessSection
                        worktreeSection
                        noteSection
                    }

                    if let errorMessage = model.handoffErrorMessage {
                        HStack(spacing: KotoDesignTokens.Spacing.xs) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(.system(size: 12))
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                            Text(errorMessage)
                                .font(KotoDesignTokens.Typography.caption)
                                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(.horizontal, KotoDesignTokens.Spacing.xl)
                .padding(.bottom, KotoDesignTokens.Spacing.lg)
            }
            .frame(maxHeight: 540)

            Rectangle()
                .fill(KotoDesignTokens.Colors.borderSubtle.opacity(0.7))
                .frame(height: 0.5)

            footerActions
                .padding(.horizontal, KotoDesignTokens.Spacing.xl)
                .padding(.vertical, KotoDesignTokens.Spacing.md)
        }
        .frame(width: 580)
        .background(KotoDesignTokens.Colors.canvasBackground)
    }

    // MARK: - Header

    private var headerSection: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Image(systemName: "arrow.triangle.swap")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                Text(model.isMultiMachineActive ? "跨 Machine / 跨 Harness 结构化 Handoff" : "跨 Harness 结构化 Handoff")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            }
            Text("基于前序规范化转录与工作区变更摘要生成结构化交接简报，在目标环境开启新 Coding Session 并挂接可双向跳转的血缘指针。")
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        }
    }

    // MARK: - Source Session Summary

    private func sourceSummaryCard(_ session: KotoCodingSession) -> some View {
        let sourceMachine = model.store.machinesById[session.machineId]
        let sourceMachineName = sourceMachine?.name ?? (model.store.isLocalMachine(session.machineId) ? "本机 Machine" : session.machineId)
        let isSourceOnline = model.handoffPreview?.sourceMachineOnline ?? model.store.isMachineWritable(session.machineId)

        return HStack(spacing: KotoDesignTokens.Spacing.sm) {
            KotoHarnessBadge(harnessId: session.harnessId, showsLabel: true)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(session.title.isEmpty ? "未命名会话" : session.title)
                        .font(KotoDesignTokens.Typography.rowTitle)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)

                    HStack(spacing: 4) {
                        Circle()
                            .fill(isSourceOnline ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusOffline)
                            .frame(width: 5.5, height: 5.5)
                        Text(isSourceOnline ? sourceMachineName : "\(sourceMachineName)（离线）")
                            .font(.system(size: 10.5, weight: .medium))
                            .foregroundStyle(isSourceOnline ? KotoDesignTokens.Colors.textSecondary : KotoDesignTokens.Colors.statusAttention)
                    }
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1.5)
                    .background(
                        Capsule().fill(KotoDesignTokens.Colors.canvasBackground)
                    )
                }

                HStack(spacing: 6) {
                    if let branch = session.branch {
                        Text(branch)
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    }
                    Text(session.cwd)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(KotoDesignTokens.Spacing.md)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.8), lineWidth: 0.5)
        )
    }

    // MARK: - Prominent Pre-Confirmation Workspace Warnings

    @ViewBuilder
    private var workspaceWarningSection: some View {
        let warnings = model.handoffActiveWarnings
        let dirtySummary = model.handoffWorkspaceDirtySummary

        if model.isLoadingHandoffPreview && warnings.isEmpty {
            HStack(spacing: 8) {
                ProgressView()
                    .controlSize(.mini)
                Text("正在实时检查源 Machine 工作区未提交改动与未推送状态…")
                    .font(.system(size: 11.5))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(KotoDesignTokens.Colors.surfaceSubtle)
            )
        } else if !warnings.isEmpty {
            let isUnverifiedOffline = model.handoffPreview?.workspaceVerified == false
            let tint = isUnverifiedOffline ? KotoDesignTokens.Colors.statusDanger : KotoDesignTokens.Colors.statusAttention

            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    Image(systemName: isUnverifiedOffline ? "wifi.exclamationmark" : "exclamationmark.triangle.fill")
                        .font(.system(size: 12.5, weight: .semibold))
                        .foregroundStyle(tint)
                    Text(isUnverifiedOffline ? "源 Machine 离线 · 无法验证原机工作区状态" : "源工作区存在未提交或未推送改动")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(tint)
                }

                VStack(alignment: .leading, spacing: 4) {
                    ForEach(warnings, id: \.self) { warning in
                        HStack(alignment: .top, spacing: 6) {
                            Text("•")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(tint)
                            Text(warning)
                                .font(.system(size: 11.5))
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }

                if let dirtySummary, !dirtySummary.isEmpty {
                    Text(dirtySummary)
                        .font(.system(size: 10.5, design: .monospaced))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .textSelection(.enabled)
                        .padding(8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                .fill(KotoDesignTokens.Colors.canvasBackground)
                        )
                }
            }
            .padding(KotoDesignTokens.Spacing.md)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .fill(tint.opacity(0.09))
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                    .strokeBorder(tint.opacity(0.35), lineWidth: 0.75)
            )
        }
    }

    // MARK: - Target Machine & Target Project (repoIdentity Recommended First)

    private func targetMachineAndProjectSection(for sourceSession: KotoCodingSession) -> some View {
        let machines = model.store.machines
        let machineRecs = model.handoffTargetProjectRecommendations

        return VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
            if machines.count > 1 {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    Text("目标 Machine")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: KotoDesignTokens.Spacing.sm) {
                            ForEach(machines, id: \.machineId) { machine in
                                let isSelected = model.effectiveHandoffTargetMachineId == machine.machineId
                                let isWritable = model.store.isMachineWritable(machine.machineId)
                                let isLocal = model.store.isLocalMachine(machine.machineId)
                                let hasSameRepo = model.handoffAllTargetRecommendations.contains {
                                    $0.project.machineId == machine.machineId && $0.isSameRepoIdentity && $0.isCrossMachine
                                }

                                Button {
                                    model.selectHandoffTargetMachine(machine.machineId)
                                } label: {
                                    HStack(spacing: 6) {
                                        Circle()
                                            .fill(isWritable ? KotoDesignTokens.Colors.statusOnline : KotoDesignTokens.Colors.statusOffline)
                                            .frame(width: 6, height: 6)
                                        Image(systemName: isLocal ? "laptopcomputer" : "server.rack")
                                            .font(.system(size: 10.5, weight: .medium))
                                        Text(isLocal ? "\(machine.name)（本机）" : machine.name)
                                            .font(.system(size: 12, weight: isSelected ? .semibold : .medium))
                                        if hasSameRepo && isWritable {
                                            Text("同仓")
                                                .font(.system(size: 9.5, weight: .semibold))
                                                .foregroundStyle(KotoDesignTokens.accentColor)
                                                .padding(.horizontal, 5)
                                                .padding(.vertical, 1)
                                                .background(
                                                    Capsule().fill(KotoDesignTokens.accentColor.opacity(0.14))
                                                )
                                        }
                                        if !isWritable {
                                            Text("离线")
                                                .font(.system(size: 9.5))
                                                .foregroundStyle(KotoDesignTokens.Colors.statusOffline)
                                        }
                                    }
                                    .foregroundStyle(
                                        isWritable
                                            ? KotoDesignTokens.Colors.textPrimary
                                            : KotoDesignTokens.Colors.textTertiary
                                    )
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 6)
                                    .background(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                            .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : KotoDesignTokens.Colors.surfaceElevated)
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                            .strokeBorder(
                                                isSelected ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.borderSubtle.opacity(0.75),
                                                lineWidth: isSelected ? 1.25 : 0.5
                                            )
                                    )
                                }
                                .buttonStyle(.plain)
                                .disabled(!isWritable)
                                .opacity(isWritable ? 1.0 : 0.55)
                                .kotoPointerCursor(isWritable)
                            }
                        }
                    }
                }
            }

            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                HStack(spacing: 6) {
                    Text("目标 Project")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    if let sourceRepo = model.store.projectsById[sourceSession.projectId]?.repoIdentity, !sourceRepo.isEmpty {
                        Text("同仓匹配优先：\(sourceRepo)")
                            .font(.system(size: 10.5, design: .monospaced))
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                }

                if machineRecs.isEmpty {
                    Text("所选目标 Machine 上暂无已登记的 Project。")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                } else {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(machineRecs) { rec in
                            let isSelected = model.effectiveHandoffTargetProjectId == rec.project.projectId
                            Button {
                                model.selectHandoffTargetProject(rec.project.projectId)
                            } label: {
                                HStack(spacing: 8) {
                                    KotoProjectMonogram(
                                        projectKey: rec.project.projectId,
                                        projectName: rec.project.name,
                                        size: 20
                                    )

                                    VStack(alignment: .leading, spacing: 1.5) {
                                        HStack(spacing: 6) {
                                            Text(rec.project.name)
                                                .font(.system(size: 12.5, weight: isSelected ? .semibold : .medium))
                                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                                .lineLimit(1)

                                            if rec.isSameRepoIdentity {
                                                Text(rec.isCrossMachine ? "同仓推荐" : "当前同仓")
                                                    .font(.system(size: 9.5, weight: .semibold))
                                                    .foregroundStyle(KotoDesignTokens.accentColor)
                                                    .padding(.horizontal, 5.5)
                                                    .padding(.vertical, 1.5)
                                                    .background(
                                                        Capsule().fill(KotoDesignTokens.accentColor.opacity(0.14))
                                                    )
                                            }
                                        }

                                        Text(rec.project.rootPath)
                                            .font(.system(size: 10.5, design: .monospaced))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    }

                                    Spacer(minLength: 4)

                                    if isSelected {
                                        Image(systemName: "checkmark.circle.fill")
                                            .font(.system(size: 13))
                                            .foregroundStyle(KotoDesignTokens.accentColor)
                                    }
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : KotoDesignTokens.Colors.surfaceElevated)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .strokeBorder(
                                            isSelected
                                                ? KotoDesignTokens.accentColor
                                                : (rec.isSameRepoIdentity ? KotoDesignTokens.accentColor.opacity(0.35) : Color.clear),
                                            lineWidth: isSelected ? 1.25 : 0.75
                                        )
                                )
                            }
                            .buttonStyle(.plain)
                            .disabled(!rec.isTargetOnline)
                            .opacity(rec.isTargetOnline ? 1.0 : 0.55)
                            .kotoPointerCursor(rec.isTargetOnline)
                        }
                    }
                }
            }
        }
    }

    // MARK: - Target Harness

    private var targetHarnessSection: some View {
        let entries = model.handoffTargetHarnessEntries
        return VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            Text("目标 Harness")
                .font(KotoDesignTokens.Typography.sectionLabel)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

            if entries.isEmpty {
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.small)
                    Text("正在加载目标 Machine 的 Harness 目录…")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
                .padding(.vertical, 6)
            } else {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    ForEach(entries, id: \.kotoStableKey) { entry in
                        harnessOption(entry)
                    }
                }
            }
        }
    }

    private func harnessOption(_ entry: KotoHarnessCatalogEntry) -> some View {
        let isSelected = model.handoffTargetHarnessId == entry.harnessId
        let isReady = entry.enabled && entry.status == .ready
        return Button {
            model.handoffTargetHarnessId = entry.harnessId
        } label: {
            HStack(spacing: 4) {
                KotoHarnessBadge(harnessId: entry.harnessId, showsLabel: true)
                if !isReady {
                    Circle()
                        .fill(KotoDesignTokens.Colors.statusOffline)
                        .frame(width: 5, height: 5)
                        .padding(.trailing, 3)
                }
            }
            .padding(.horizontal, 6)
            .padding(.vertical, 4)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : KotoDesignTokens.Colors.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .strokeBorder(isSelected ? KotoDesignTokens.accentColor : Color.clear, lineWidth: 1.25)
            )
            .opacity(isReady || isSelected ? 1.0 : 0.65)
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
    }

    // MARK: - Target Worktree

    private var worktreeSection: some View {
        let branchInfo = model.handoffProjectBranches
        let isGitRepo = branchInfo?.isGitRepository ?? true
        let projectWorktrees = model.handoffProjectWorktrees
        let localBranches = (branchInfo?.branches ?? []).filter { !$0.isRemote }

        return VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Text("目标工作目录 / Worktree")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                if model.isLoadingBranches {
                    ProgressView()
                        .controlSize(.mini)
                }
                Spacer(minLength: 0)
            }

            if !isGitRepo {
                Text("目标目录不是 Git 仓库，将直接在主工作区开启新会话。")
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            } else {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    worktreeModePill(.mainWorkspace, title: "主工作区", icon: "folder")
                    worktreeModePill(.createNew, title: "新建 Worktree", icon: "plus.square.on.square")
                    worktreeModePill(
                        .reuseExisting,
                        title: projectWorktrees.isEmpty ? "复用 Worktree" : "复用 Worktree (\(projectWorktrees.count))",
                        icon: "square.stack.3d.up"
                    )
                }

                switch model.handoffWorktreeMode {
                case .mainWorkspace:
                    if let projectId = model.effectiveHandoffTargetProjectId,
                       let project = model.store.projectsById[projectId] {
                        Text(project.rootPath)
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }

                case .createNew:
                    VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                        HStack(spacing: KotoDesignTokens.Spacing.sm) {
                            branchActionChip(title: "新建分支", isSelected: model.handoffWorktreeCreateNewBranch) {
                                model.setHandoffWorktreeCreateNewBranch(true)
                            }
                            branchActionChip(title: "检出已有分支", isSelected: !model.handoffWorktreeCreateNewBranch) {
                                model.setHandoffWorktreeCreateNewBranch(false)
                            }
                        }

                        if model.handoffWorktreeCreateNewBranch {
                            HStack(spacing: KotoDesignTokens.Spacing.md) {
                                TextField("新分支名（留空自动生成 koto/…）", text: $model.handoffWorktreeBranch)
                                    .textFieldStyle(.roundedBorder)
                                    .font(KotoDesignTokens.Typography.monoCaption)

                                if !localBranches.isEmpty {
                                    Picker("基线分支", selection: $model.handoffWorktreeBaseBranch) {
                                        Text("当前 HEAD").tag("")
                                        ForEach(localBranches, id: \.name) { branch in
                                            Text(branch.name).tag(branch.name)
                                        }
                                    }
                                    .labelsHidden()
                                    .frame(width: 140)
                                }
                            }
                        } else if !localBranches.isEmpty {
                            Picker("目标分支", selection: $model.handoffWorktreeBranch) {
                                Text("请选择分支").tag("")
                                ForEach(localBranches, id: \.name) { branch in
                                    let suffix = branch.worktreePath != nil ? "（已占用）" : ""
                                    Text("\(branch.name)\(suffix)").tag(branch.name)
                                }
                            }
                            .frame(maxWidth: 320)
                        }
                    }
                    .padding(KotoDesignTokens.Spacing.md)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                    )

                case .reuseExisting:
                    if projectWorktrees.isEmpty {
                        Text("目标 Project 暂无活跃受管 Worktree。")
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    } else {
                        Picker("选择 Worktree", selection: Binding(
                            get: { model.handoffSelectedWorktreeId ?? "" },
                            set: { model.handoffSelectedWorktreeId = $0.isEmpty ? nil : $0 }
                        )) {
                            ForEach(projectWorktrees, id: \.worktreeId) { wt in
                                Text("\(wt.branch) — \(wt.slug)").tag(wt.worktreeId)
                            }
                        }
                        .labelsHidden()
                    }
                }
            }
        }
    }

    // MARK: - Optional Note & Footer

    private var noteSection: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            Text("补充交接指令（可选）")
                .font(KotoDesignTokens.Typography.sectionLabel)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

            TextField(
                "例如：请先拉取远程分支，基于当前交接简报补齐单元测试…",
                text: $model.handoffNote,
                axis: .vertical
            )
            .textFieldStyle(.plain)
            .font(KotoDesignTokens.Typography.bodyCompact)
            .lineLimit(3...5)
            .padding(KotoDesignTokens.Spacing.sm)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(KotoDesignTokens.Colors.surfaceElevated)
            )
        }
    }

    private var canSubmitHandoff: Bool {
        guard !model.isSubmittingHandoff,
              let targetMachineId = model.effectiveHandoffTargetMachineId,
              model.effectiveHandoffTargetProjectId != nil else {
            return false
        }
        return model.store.isMachineWritable(targetMachineId)
    }

    private var footerActions: some View {
        let submitLabel = model.isCrossMachineHandoffSelection
            ? "确认并跨机交接"
            : "生成简报并开启新会话"

        return HStack(spacing: KotoDesignTokens.Spacing.sm) {
            if !model.handoffActiveWarnings.isEmpty {
                HStack(spacing: 4) {
                    Image(systemName: "info.circle")
                        .font(.system(size: 11))
                    Text("源机状态已显式写入交接简报")
                        .font(.system(size: 11))
                }
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }

            Spacer(minLength: 0)

            Button("取消") {
                model.isHandoffSheetPresented = false
            }
            .keyboardShortcut(.cancelAction)
            .disabled(model.isSubmittingHandoff)
            .kotoPointerCursor(!model.isSubmittingHandoff)

            Button {
                model.submitHandoff()
            } label: {
                HStack(spacing: 6) {
                    if model.isSubmittingHandoff {
                        ProgressView()
                            .controlSize(.small)
                    }
                    Text(model.isSubmittingHandoff ? "正在交接…" : submitLabel)
                }
            }
            .buttonStyle(.borderedProminent)
            .keyboardShortcut(.defaultAction)
            .disabled(!canSubmitHandoff)
            .kotoPointerCursor(canSubmitHandoff)
        }
    }

    private func worktreeModePill(_ mode: DraftWorktreeMode, title: String, icon: String) -> some View {
        let isSelected = model.handoffWorktreeMode == mode
        return Button {
            model.selectHandoffWorktreeMode(mode)
        } label: {
            HStack(spacing: 5) {
                Image(systemName: icon)
                    .font(.system(size: 10.5, weight: .medium))
                Text(title)
                    .font(KotoDesignTokens.Typography.caption)
            }
            .foregroundStyle(isSelected ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.textSecondary)
            .padding(.horizontal, 9)
            .padding(.vertical, 5)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : KotoDesignTokens.Colors.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .strokeBorder(isSelected ? KotoDesignTokens.accentColor : Color.clear, lineWidth: 1.25)
            )
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
    }

    private func branchActionChip(title: String, isSelected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(isSelected ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.textSecondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(
                    Capsule(style: .continuous)
                        .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : KotoDesignTokens.Colors.canvasBackground)
                )
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
    }
}

/// Solid-surface structured Handoff lineage card rendered at the top of a derived Coding Session's transcript.
/// Pure informational expandable brief card; jumping back to the source session lives solely in the floating header badge.
struct KotoHandoffLineageCardView: View {
    let brief: KotoHandoffBrief

    @State private var isBriefExpanded = false

    private var isCrossMachine: Bool {
        guard let src = brief.sourceMachineId, let dst = brief.targetMachineId else {
            return false
        }
        return src != dst
    }

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Image(systemName: "arrow.triangle.swap")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)

                KotoHarnessBadge(harnessId: brief.sourceHarnessId, showsLabel: true)

                if isCrossMachine, let sourceMachineLabel = brief.sourceMachineName ?? brief.sourceMachineId {
                    Text(sourceMachineLabel)
                        .font(.system(size: 10.5, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(
                            Capsule().fill(KotoDesignTokens.Colors.canvasBackground)
                        )
                }

                Text("交接自「\(brief.sourceTitle)」")
                    .font(KotoDesignTokens.Typography.rowTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)

                Spacer(minLength: 0)
            }

            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                if let branch = brief.workspace.branch ?? brief.sourceBranch {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 10))
                        Text(branch)
                            .font(KotoDesignTokens.Typography.monoCaption)
                    }
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }

                if brief.workspace.workspaceVerified == false || brief.workspace.sourceMachineOnline == false {
                    Text("原机离线·工作区未验证")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                } else if brief.workspace.isGitRepository {
                    Text(
                        brief.workspace.isDirty
                            ? "未提交改动：\(brief.workspace.changedFilesCount) 个文件"
                            : "工作区干净"
                    )
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(
                        brief.workspace.isDirty
                            ? KotoDesignTokens.Colors.statusAttention
                            : KotoDesignTokens.Colors.textTertiary
                    )
                }

                if let unpushed = brief.workspace.unpushedCommitCount, unpushed > 0 {
                    Text("未推送：\(unpushed) 次提交")
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                }

                Text("转录片段：\(brief.recentTranscript.count) 条")
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }

            if let note = brief.note, !note.isEmpty {
                Text(note)
                    .font(KotoDesignTokens.Typography.bodyCompact)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .padding(KotoDesignTokens.Spacing.sm)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.Colors.canvasBackground)
                    )
            }

            DisclosureGroup(isExpanded: $isBriefExpanded) {
                Text(brief.renderedPrompt)
                    .font(KotoDesignTokens.Typography.monoCaption)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, KotoDesignTokens.Spacing.xs)
            } label: {
                Text("查看注入的交接简报上下文")
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }
        }
        .padding(KotoDesignTokens.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
    }
}
