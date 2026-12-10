import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Sheet for initiating a same-machine cross-Harness structured Handoff from the active Coding Session.
struct KotoHandoffSheetView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.lg) {
            headerSection

            if let sourceSession = model.selectedSession {
                sourceSummaryCard(sourceSession)
                targetHarnessSection
                worktreeSection(for: sourceSession)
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
                }
            }

            footerActions
        }
        .padding(KotoDesignTokens.Spacing.xl)
        .frame(width: 540)
        .background(KotoDesignTokens.Colors.canvasBackground)
    }

    private var headerSection: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Image(systemName: "arrow.triangle.swap")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)
                Text("跨 Harness 结构化 Handoff")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            }
            Text("基于当前会话的规范化转录与工作区变更摘要生成结构化交接简报，在目标 Harness 开启新会话并挂接可追溯血缘。")
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        }
    }

    private func sourceSummaryCard(_ session: KotoCodingSession) -> some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            KotoHarnessBadge(harnessId: session.harnessId, showsLabel: true)
            VStack(alignment: .leading, spacing: 2) {
                Text(session.title.isEmpty ? "未命名会话" : session.title)
                    .font(KotoDesignTokens.Typography.rowTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)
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
    }

    private var targetHarnessSection: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            Text("目标 Harness")
                .font(KotoDesignTokens.Typography.sectionLabel)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                harnessOption(.antigravity)
                harnessOption(.codex)
                harnessOption(.claude)
                harnessOption(.acp)
            }
        }
    }

    private func harnessOption(_ harnessId: KotoHarnessId) -> some View {
        let isSelected = model.handoffTargetHarnessId == harnessId
        return Button {
            model.handoffTargetHarnessId = harnessId
        } label: {
            KotoHarnessBadge(harnessId: harnessId, showsLabel: true)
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
        }
        .buttonStyle(.plain)
    }

    private func worktreeSection(for session: KotoCodingSession) -> some View {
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
                Text("当前目录不是 Git 仓库，将直接在主工作区开启新会话。")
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
                    if let project = model.store.projectsById[session.projectId] {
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
                                TextField("新分支名，例如 feat/handoff-next", text: $model.handoffWorktreeBranch)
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
                        Text("当前 Project 暂无活跃受管 Worktree。")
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

    private var noteSection: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
            Text("补充说明（可选）")
                .font(KotoDesignTokens.Typography.sectionLabel)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

            TextField(
                "例如：请基于当前未提交改动补齐单元测试并修复边界条件…",
                text: $model.handoffNote,
                axis: .vertical
            )
            .textFieldStyle(.plain)
            .font(KotoDesignTokens.Typography.bodyCompact)
            .lineLimit(3...6)
            .padding(KotoDesignTokens.Spacing.sm)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(KotoDesignTokens.Colors.surfaceElevated)
            )
        }
    }

    private var footerActions: some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Spacer(minLength: 0)

            Button("取消") {
                model.isHandoffSheetPresented = false
            }
            .keyboardShortcut(.cancelAction)
            .disabled(model.isSubmittingHandoff)

            Button {
                model.submitHandoff()
            } label: {
                HStack(spacing: 6) {
                    if model.isSubmittingHandoff {
                        ProgressView()
                            .controlSize(.small)
                    }
                    Text(model.isSubmittingHandoff ? "正在交接…" : "生成简报并开启新会话")
                }
            }
            .buttonStyle(.borderedProminent)
            .keyboardShortcut(.defaultAction)
            .disabled(model.isSubmittingHandoff || model.store.isReadOnly)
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
    }
}

/// Solid-surface structured Handoff lineage card rendered at the top of a derived Coding Session's transcript.
struct KotoHandoffLineageCardView: View {
    let brief: KotoHandoffBrief
    let canJumpToSource: Bool
    let onJumpToSource: () -> Void

    @State private var isBriefExpanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Image(systemName: "arrow.triangle.swap")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.accentColor)

                KotoHarnessBadge(harnessId: brief.sourceHarnessId, showsLabel: true)

                Text("交接自「\(brief.sourceTitle)」")
                    .font(KotoDesignTokens.Typography.rowTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .lineLimit(1)

                Spacer(minLength: 0)

                if canJumpToSource {
                    Button(action: onJumpToSource) {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.uturn.backward")
                                .font(.system(size: 10, weight: .semibold))
                            Text("跳回源会话")
                                .font(KotoDesignTokens.Typography.caption)
                        }
                        .foregroundStyle(KotoDesignTokens.accentColor)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(
                            Capsule(style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceSelected)
                        )
                    }
                    .buttonStyle(.plain)
                }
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

                if brief.workspace.isGitRepository {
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
