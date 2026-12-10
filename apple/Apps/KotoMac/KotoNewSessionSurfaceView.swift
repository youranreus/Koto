import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Solid-surface onboarding & project/harness picker for starting a new Coding Session.
struct KotoNewSessionSurfaceView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        ScrollView(.vertical) {
            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xl) {
                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    Text("开启新的 Coding Session")
                        .font(.system(size: 24, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                    Text("选择已登记的本机 Project 与执行 Harness，在下方输入首条指令即可启动实时对话。")
                        .font(KotoDesignTokens.Typography.body)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }

                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    Text("本机 Project")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    if model.store.projects.isEmpty {
                        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
                            Text("尚未登记本机 Project")
                                .font(KotoDesignTokens.Typography.rowTitle)
                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                            Text("请通过左侧栏「登记 Project」按钮选择代码目录，登记后即可新建会话。")
                                .font(KotoDesignTokens.Typography.bodyCompact)
                                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        }
                        .padding(KotoDesignTokens.Spacing.lg)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.xl, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceElevated)
                        )
                    } else {
                        LazyVGrid(
                            columns: [GridItem(.adaptive(minimum: 210), spacing: KotoDesignTokens.Spacing.sm)],
                            spacing: KotoDesignTokens.Spacing.sm
                        ) {
                            ForEach(model.store.projects, id: \.projectId) { project in
                                let isPicked = model.effectiveDraftProjectId == project.projectId
                                Button {
                                    model.draftProjectId = project.projectId
                                } label: {
                                    VStack(alignment: .leading, spacing: 4) {
                                        HStack(spacing: 6) {
                                            Image(systemName: "folder.fill")
                                                .font(.system(size: 12))
                                                .foregroundStyle(
                                                    isPicked
                                                        ? KotoDesignTokens.accentColor
                                                        : KotoDesignTokens.Colors.textTertiary
                                                )
                                            Text(project.name)
                                                .font(KotoDesignTokens.Typography.rowTitle)
                                                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                                .lineLimit(1)
                                            Spacer(minLength: 0)
                                        }
                                        Text(project.rootPath)
                                            .font(KotoDesignTokens.Typography.monoCaption)
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                            .lineLimit(1)
                                            .truncationMode(.middle)
                                    }
                                    .padding(KotoDesignTokens.Spacing.md)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                            .fill(
                                                isPicked
                                                    ? KotoDesignTokens.Colors.surfaceSelected
                                                    : KotoDesignTokens.Colors.surfaceElevated
                                            )
                                    )
                                    .overlay(
                                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                            .strokeBorder(
                                                isPicked ? KotoDesignTokens.accentColor : Color.clear,
                                                lineWidth: 1.25
                                            )
                                    )
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                }

                VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
                    Text("执行 Harness")
                        .font(KotoDesignTokens.Typography.sectionLabel)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                    HStack(spacing: KotoDesignTokens.Spacing.sm) {
                        harnessOption(.antigravity)
                        harnessOption(.codex)
                        harnessOption(.claude)
                        harnessOption(.acp)
                    }
                }

                if model.effectiveDraftProjectId != nil {
                    worktreeIsolationSection
                }
            }
            .frame(maxWidth: 720, alignment: .leading)
            .padding(.horizontal, KotoDesignTokens.Spacing.xl)
            .padding(.top, 96)
            .padding(.bottom, KotoDesignTokens.Spacing.xxl)
            .frame(maxWidth: .infinity)
        }
        .task(id: model.effectiveDraftProjectId) {
            await model.loadGitContextForDraftProject()
        }
    }

    // MARK: - Managed Git Worktree Isolation Picker

    private var worktreeIsolationSection: some View {
        let branchInfo = model.draftProjectBranches
        let isGitRepo = branchInfo?.isGitRepository ?? true
        let projectWorktrees = model.draftProjectWorktrees
        let localBranches = (branchInfo?.branches ?? []).filter { !$0.isRemote }

        return VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Text("工作目录与 Git Worktree")
                    .font(KotoDesignTokens.Typography.sectionLabel)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)

                if model.isLoadingBranches {
                    ProgressView()
                        .controlSize(.mini)
                }

                Spacer(minLength: 0)

                if let currentBranch = branchInfo?.currentBranch {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.triangle.branch")
                            .font(.system(size: 10, weight: .semibold))
                        Text(currentBranch)
                            .font(KotoDesignTokens.Typography.monoCaption)
                    }
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                }
            }

            if !isGitRepo {
                Text("当前目录不是 Git 仓库，将直接在主工作区运行。")
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .padding(KotoDesignTokens.Spacing.md)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                    )
            } else {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    worktreeModePill(.mainWorkspace, title: "主工作区", icon: "folder")
                    worktreeModePill(.createNew, title: "新建受管 Worktree", icon: "plus.square.on.square")
                    worktreeModePill(
                        .reuseExisting,
                        title: projectWorktrees.isEmpty ? "复用 Worktree" : "复用 Worktree (\(projectWorktrees.count))",
                        icon: "square.stack.3d.up"
                    )
                }

                switch model.draftWorktreeMode {
                case .mainWorkspace:
                    if let project = model.selectedProject {
                        Text("直接使用主目录：\(project.rootPath)")
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }

                case .createNew:
                    VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
                        HStack(spacing: KotoDesignTokens.Spacing.sm) {
                            branchActionChip(title: "新建分支", isSelected: model.draftWorktreeCreateNewBranch) {
                                model.draftWorktreeCreateNewBranch = true
                            }
                            branchActionChip(title: "检出已有分支", isSelected: !model.draftWorktreeCreateNewBranch) {
                                model.draftWorktreeCreateNewBranch = false
                                if model.draftWorktreeBranch.isEmpty, let firstAvailable = localBranches.first(where: { $0.worktreePath == nil })?.name {
                                    model.draftWorktreeBranch = firstAvailable
                                }
                            }
                        }

                        if model.draftWorktreeCreateNewBranch {
                            HStack(spacing: KotoDesignTokens.Spacing.md) {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("新分支名")
                                        .font(KotoDesignTokens.Typography.caption)
                                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                    TextField("例如 feat/worktree-task", text: $model.draftWorktreeBranch)
                                        .textFieldStyle(.roundedBorder)
                                        .font(KotoDesignTokens.Typography.monoCaption)
                                }

                                if !localBranches.isEmpty {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text("基线分支")
                                            .font(KotoDesignTokens.Typography.caption)
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                        Picker("基线分支", selection: $model.draftWorktreeBaseBranch) {
                                            Text("当前 HEAD").tag("")
                                            ForEach(localBranches, id: \.name) { branch in
                                                Text(branch.name).tag(branch.name)
                                            }
                                        }
                                        .labelsHidden()
                                        .frame(minWidth: 140)
                                    }
                                }
                            }
                        } else {
                            if localBranches.isEmpty {
                                Text("未检测到可检出的本地分支")
                                    .font(KotoDesignTokens.Typography.caption)
                                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            } else {
                                Picker("目标分支", selection: $model.draftWorktreeBranch) {
                                    Text("请选择分支").tag("")
                                    ForEach(localBranches, id: \.name) { branch in
                                        let suffix = branch.worktreePath != nil ? "（已占用）" : ""
                                        Text("\(branch.name)\(suffix)").tag(branch.name)
                                    }
                                }
                                .frame(maxWidth: 320)
                            }
                        }

                        if let setupCmd = model.selectedProject?.worktreeSetupCommand {
                            Text("初始化脚本：\(setupCmd)")
                                .font(KotoDesignTokens.Typography.monoCaption)
                                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                .lineLimit(1)
                                .truncationMode(.tail)
                        }
                    }
                    .padding(KotoDesignTokens.Spacing.md)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceElevated)
                    )

                case .reuseExisting:
                    if projectWorktrees.isEmpty {
                        Text("当前 Project 暂无活跃受管 Worktree，可切换到「新建受管 Worktree」创建。")
                            .font(KotoDesignTokens.Typography.caption)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                            .padding(KotoDesignTokens.Spacing.md)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.surfaceElevated)
                            )
                    } else {
                        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.xs) {
                            ForEach(projectWorktrees, id: \.worktreeId) { wt in
                                let isPicked = model.draftSelectedWorktreeId == wt.worktreeId
                                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                                    Button {
                                        model.draftSelectedWorktreeId = wt.worktreeId
                                    } label: {
                                        HStack(spacing: KotoDesignTokens.Spacing.sm) {
                                            Image(systemName: "arrow.triangle.branch")
                                                .font(.system(size: 11, weight: .semibold))
                                                .foregroundStyle(isPicked ? KotoDesignTokens.accentColor : KotoDesignTokens.Colors.textSecondary)
                                            VStack(alignment: .leading, spacing: 2) {
                                                HStack(spacing: 6) {
                                                    Text(wt.branch)
                                                        .font(KotoDesignTokens.Typography.rowTitle)
                                                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                                    if wt.isDirty == true {
                                                        Text("有未提交改动")
                                                            .font(KotoDesignTokens.Typography.caption)
                                                            .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                                                    }
                                                }
                                                Text(wt.path)
                                                    .font(KotoDesignTokens.Typography.monoCaption)
                                                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                                    .lineLimit(1)
                                                    .truncationMode(.middle)
                                            }
                                            Spacer(minLength: 0)
                                        }
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)

                                    Button {
                                        model.requestRemoveWorktree(wt.worktreeId)
                                    } label: {
                                        Image(systemName: "trash")
                                            .font(.system(size: 11))
                                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                                            .padding(6)
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(model.store.isReadOnly || model.isRemovingWorktree)
                                    .help("安全回收该受管 Worktree")
                                }
                                .padding(.horizontal, KotoDesignTokens.Spacing.md)
                                .padding(.vertical, KotoDesignTokens.Spacing.sm)
                                .background(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .fill(isPicked ? KotoDesignTokens.Colors.surfaceSelected : KotoDesignTokens.Colors.surfaceElevated)
                                )
                                .overlay(
                                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                        .strokeBorder(isPicked ? KotoDesignTokens.accentColor : Color.clear, lineWidth: 1.25)
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    private func worktreeModePill(_ mode: DraftWorktreeMode, title: String, icon: String) -> some View {
        let isSelected = model.draftWorktreeMode == mode
        return Button {
            model.draftWorktreeMode = mode
            if mode == .reuseExisting, model.draftSelectedWorktreeId == nil {
                model.draftSelectedWorktreeId = model.draftProjectWorktrees.first?.worktreeId
            }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: icon)
                    .font(.system(size: 11, weight: .medium))
                Text(title)
                    .font(KotoDesignTokens.Typography.caption)
            }
            .foregroundStyle(isSelected ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.textSecondary)
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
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
                .padding(.vertical, 5)
                .background(
                    Capsule(style: .continuous)
                        .fill(isSelected ? KotoDesignTokens.Colors.surfaceSelected : KotoDesignTokens.Colors.canvasBackground)
                )
        }
        .buttonStyle(.plain)
    }

    private func harnessOption(_ harnessId: KotoHarnessId) -> some View {
        let isSelected = model.draftHarnessId == harnessId
        return Button {
            model.draftHarnessId = harnessId
        } label: {
            KotoHarnessBadge(harnessId: harnessId, showsLabel: true)
                .padding(.horizontal, 4)
                .padding(.vertical, 3)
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
}
