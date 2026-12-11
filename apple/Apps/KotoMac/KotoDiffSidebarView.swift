import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

/// Right-side solid-surface Diff review island for KotoMac.
/// Hosts the changed-file list with file-level Stage/Unstage/Discard actions,
/// Split/Unified switcher, line-selection quote injection bar, and the offline `@pierre/diffs` WebView.
struct KotoDiffSidebarView: View {
    @Bindable var model: KotoMacWorkbenchModel

    var body: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
            headerControls

            if let errorMessage = model.diffErrorMessage {
                errorBanner(errorMessage)
            }

            if let summary = model.activeDiffSummary {
                if !summary.isGitRepository {
                    emptyState(
                        icon: "folder.badge.questionmark",
                        title: "非 Git 工作区",
                        subtitle: "当前 Coding Session 绑定的目录尚未初始化为 Git 仓库。"
                    )
                } else if summary.files.isEmpty {
                    emptyState(
                        icon: "checkmark.circle",
                        title: "工作区干净",
                        subtitle: summary.branch.map { "分支 \($0) 当前没有未提交改动。" } ?? "当前没有未提交改动。"
                    )
                } else {
                    fileListStrip(summary: summary)

                    if let selection = model.activeLineSelection {
                        lineSelectionBanner(selection)
                    }

                    diffWebContent
                }
            } else if let indexed = model.activeRemoteIndexedDiffSummary {
                offlineCompactDiffSummaryView(indexed)
            } else if model.isLoadingDiffSummary {
                VStack {
                    Spacer()
                    ProgressView("正在读取工作区变更…")
                        .controlSize(.small)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                emptyState(
                    icon: "doc.text.magnifyingglass",
                    title: "Diff 审阅岛",
                    subtitle: model.isActiveTargetReadOnly ? "所属 Machine 离线，暂不可读取实时 Git 变更。" : "点击刷新以加载当前工作区变更。"
                )
            }
        }
        .padding(KotoDesignTokens.Spacing.md)
        .background(KotoDesignTokens.Colors.sidebarBackground)
        .onChange(of: model.activeSessionDetail?.latestDiff?.diffHash) { _, _ in
            guard model.isDiffSidebarOpen else { return }
            Task {
                await model.refreshDiffSummary()
            }
        }
        .alert(
            "确认丢弃文件更改？",
            isPresented: Binding(
                get: { model.pendingDiscardFilePath != nil },
                set: { if !$0 { model.pendingDiscardFilePath = nil } }
            ),
            presenting: model.pendingDiscardFilePath
        ) { filePath in
            Button("取消", role: .cancel) {
                model.pendingDiscardFilePath = nil
            }
            Button("丢弃更改", role: .destructive) {
                model.pendingDiscardFilePath = nil
                model.performGitAction(.discard, path: filePath, confirmedDiscard: true)
            }
        } message: { filePath in
            Text("将丢弃 `\(filePath)` 在当前工作区与暂存区的全部未提交修改（若为未跟踪文件将被删除），此操作不可撤销。")
        }
    }

    // MARK: - Top Controls

    private var headerControls: some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                Text("变更审阅")
                    .font(KotoDesignTokens.Typography.headerCapsuleTitle)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

                if let summary = model.activeDiffSummary, summary.isGitRepository {
                    HStack(spacing: 4) {
                        Text("+\(summary.totalAdditions)")
                            .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                        Text("-\(summary.totalDeletions)")
                            .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                    }
                    .font(KotoDesignTokens.Typography.monoCaption)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
                }

                Spacer(minLength: 0)

                Button {
                    Task {
                        await model.refreshDiffSummary()
                    }
                } label: {
                    Image(systemName: "arrow.clockwise")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .frame(width: 26, height: 26)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceSubtle)
                        )
                }
                .buttonStyle(.plain)
                .disabled(model.isActiveTargetReadOnly || model.isLoadingDiffSummary)
                .kotoPointerCursor(!(model.isActiveTargetReadOnly || model.isLoadingDiffSummary))
                .help("刷新工作区变更")

                Button {
                    model.toggleDiffSidebar()
                } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .frame(width: 26, height: 26)
                        .background(
                            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                                .fill(KotoDesignTokens.Colors.surfaceSubtle)
                        )
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
                .help("关闭右侧 Diff 侧栏")
            }

            HStack(spacing: KotoDesignTokens.Spacing.sm) {
                scopeToggleGroup
                Spacer(minLength: 0)
                viewModeToggleGroup
            }
        }
    }

    private var scopeToggleGroup: some View {
        HStack(spacing: 3) {
            scopeChip(title: "全部", scope: .all)
            scopeChip(title: "未暂存", scope: .unstaged)
            scopeChip(title: "已暂存", scope: .staged)
        }
        .padding(3)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceSubtle)
        )
    }

    private func scopeChip(title: String, scope: KotoGitFileScope) -> some View {
        let isSelected = model.diffScope == scope
        return Button {
            model.setDiffScope(scope)
        } label: {
            Text(title)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(
                    isSelected
                        ? KotoDesignTokens.Colors.textPrimary
                        : KotoDesignTokens.Colors.textSecondary
                )
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                        .fill(isSelected ? KotoDesignTokens.Colors.canvasBackground : Color.clear)
                )
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
    }

    private var viewModeToggleGroup: some View {
        HStack(spacing: 3) {
            viewModeChip(title: "Split", icon: "rectangle.split.2x1", mode: .split)
            viewModeChip(title: "Unified", icon: "rectangle.grid.1x2", mode: .unified)
        }
        .padding(3)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceSubtle)
        )
    }

    private func viewModeChip(title: String, icon: String, mode: KotoDiffViewMode) -> some View {
        let isSelected = model.diffViewMode == mode
        return Button {
            model.setDiffViewMode(mode)
        } label: {
            HStack(spacing: 4) {
                Image(systemName: icon)
                    .font(.system(size: 10.5, weight: .semibold))
                Text(title)
                    .font(KotoDesignTokens.Typography.caption)
            }
            .foregroundStyle(
                isSelected
                    ? KotoDesignTokens.Colors.textPrimary
                    : KotoDesignTokens.Colors.textSecondary
            )
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                    .fill(isSelected ? KotoDesignTokens.Colors.canvasBackground : Color.clear)
            )
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
    }

    // MARK: - Changed Files List with File-Level Stage / Unstage / Discard

    private func fileListStrip(summary: KotoSessionDiffSummaryResult) -> some View {
        ScrollView(.vertical, showsIndicators: true) {
            LazyVStack(alignment: .leading, spacing: 4) {
                if summary.files.count > 1 {
                    allFilesRow(count: summary.files.count)
                }
                ForEach(summary.files, id: \.path) { file in
                    fileRow(file)
                }
            }
        }
        .frame(maxHeight: 168)
        .padding(6)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous)
                .fill(KotoDesignTokens.Colors.canvasBackground)
        )
    }

    private func allFilesRow(count: Int) -> some View {
        let isSelected = model.selectedDiffFilePath == nil
        return Button {
            model.selectDiffFile(nil)
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "square.stack")
                    .font(.system(size: 10.5, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                Text("全部变更文件（\(count)）")
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 6)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(isSelected ? KotoDesignTokens.Colors.surfaceSubtle : Color.clear)
            )
        }
        .buttonStyle(.plain)
        .kotoPointerCursor()
    }

    private func fileRow(_ file: KotoGitDiffFileSummary) -> some View {
        let isSelected = model.selectedDiffFilePath == file.path
        let isBusy = model.inFlightGitFilePaths.contains(file.path)

        return HStack(spacing: 6) {
            Button {
                model.selectDiffFile(file.path)
            } label: {
                HStack(spacing: 6) {
                    statusBadge(for: file)

                    Text(file.path)
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.middle)

                    Spacer(minLength: 4)

                    if file.staged {
                        Text("已暂存")
                            .font(.system(size: 10, weight: .medium))
                            .foregroundStyle(KotoDesignTokens.accentColor)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 2)
                            .background(
                                RoundedRectangle(cornerRadius: 4, style: .continuous)
                                    .fill(KotoDesignTokens.accentColor.opacity(0.12))
                            )
                    }

                    Text("+\(file.additions) -\(file.deletions)")
                        .font(KotoDesignTokens.Typography.monoCaption)
                        .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()

            HStack(spacing: 4) {
                if isBusy {
                    ProgressView()
                        .controlSize(.mini)
                        .frame(width: 22, height: 22)
                } else {
                    if file.unstaged {
                        fileActionButton(
                            icon: "plus.circle",
                            help: "暂存此文件（Stage）",
                            tint: KotoDesignTokens.Colors.statusOnline
                        ) {
                            model.performGitAction(.stage, path: file.path)
                        }
                    }

                    if file.staged {
                        fileActionButton(
                            icon: "minus.circle",
                            help: "取消暂存（Unstage）",
                            tint: KotoDesignTokens.Colors.statusAttention
                        ) {
                            model.performGitAction(.unstage, path: file.path)
                        }
                    }

                    fileActionButton(
                        icon: "arrow.uturn.backward.circle",
                        help: "丢弃此文件更改（Discard）",
                        tint: KotoDesignTokens.Colors.statusDanger
                    ) {
                        model.performGitAction(.discard, path: file.path)
                    }
                }
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(isSelected ? KotoDesignTokens.Colors.surfaceSubtle : Color.clear)
        )
    }

    private func fileActionButton(
        icon: String,
        help: String,
        tint: Color,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: 12, weight: .semibold))
                .foregroundStyle(model.isActiveTargetReadOnly ? KotoDesignTokens.Colors.textTertiary : tint)
                .frame(width: 22, height: 22)
        }
        .buttonStyle(.plain)
        .disabled(model.isActiveTargetReadOnly)
        .kotoPointerCursor(!model.isActiveTargetReadOnly)
        .help(help)
    }

    private func statusBadge(for file: KotoGitDiffFileSummary) -> some View {
        let (letter, color): (String, Color) = switch file.status {
        case .added: ("A", KotoDesignTokens.Colors.statusOnline)
        case .deleted: ("D", KotoDesignTokens.Colors.statusDanger)
        case .renamed: ("R", KotoDesignTokens.accentColor)
        case .modified, .unknown: ("M", KotoDesignTokens.Colors.statusAttention)
        }
        return Text(letter)
            .font(.system(size: 10, weight: .bold, design: .monospaced))
            .foregroundStyle(color)
            .frame(width: 14)
    }

    // MARK: - Line Selection Quote Injection Bar

    private func lineSelectionBanner(_ selection: DiffLineSelectionQuote) -> some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Image(systemName: "text.quote")
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(KotoDesignTokens.accentColor)

            Text(selection.displayBadge)
                .font(KotoDesignTokens.Typography.monoCaption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.middle)

            Spacer(minLength: 0)

            Button {
                model.injectLineSelectionIntoComposer(selection)
            } label: {
                Text("注入追问")
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(.white)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                            .fill(KotoDesignTokens.accentColor)
                    )
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("将选中代码行引用注入底部输入框")

            Button {
                model.activeLineSelection = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(KotoDesignTokens.accentColor.opacity(0.1))
        )
    }

    // MARK: - Offline @pierre/diffs WebView

    private var diffWebContent: some View {
        ZStack {
            KotoDiffWebIslandView(
                patch: model.activeDiffPatch?.patch ?? "",
                path: model.activeDiffPatch?.path ?? model.selectedDiffFilePath,
                diffHash: model.activeDiffPatch?.diffHash,
                viewMode: model.diffViewMode,
                readOnly: model.isActiveTargetReadOnly,
                hasActiveSelection: model.activeLineSelection != nil,
                onLineSelectionChanged: { selection in
                    model.activeLineSelection = selection
                },
                onQuoteSelection: { selection in
                    model.injectLineSelectionIntoComposer(selection)
                },
                onRenderError: { message in
                    model.diffErrorMessage = message
                }
            )
            .clipShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous))

            if model.isLoadingDiffPatch {
                VStack {
                    ProgressView()
                        .controlSize(.small)
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                        .fill(KotoDesignTokens.Colors.canvasBackground.opacity(0.92))
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - Helpers

    private func offlineCompactDiffSummaryView(_ record: KotoHubSessionDiffSummaryRecord) -> some View {
        VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.sm) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "wifi.slash")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                    .padding(.top, 1)
                VStack(alignment: .leading, spacing: 2) {
                    Text("远端 Machine 离线 · 只读 Diff 摘要")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text("仅展示 Hub 最近同步的紧凑变更清单（+\(record.totalAdditions) / -\(record.totalDeletions)），原机上线后可查看完整补丁与执行 Git 操作。")
                        .font(.system(size: 10.5))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .fill(KotoDesignTokens.Colors.statusAttention.opacity(0.08))
            )
            .overlay(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                    .strokeBorder(KotoDesignTokens.Colors.statusAttention.opacity(0.28), lineWidth: 0.5)
            )

            if record.files.isEmpty {
                emptyState(
                    icon: "checkmark.circle",
                    title: "无索引变更文件",
                    subtitle: "最近一次同步时工作区没有改动记录。"
                )
            } else {
                ScrollView(.vertical) {
                    VStack(alignment: .leading, spacing: 4) {
                        ForEach(record.files, id: \.path) { file in
                            HStack(spacing: 8) {
                                compactFileStatusBadge(for: file.status)
                                Text(file.path)
                                    .font(KotoDesignTokens.Typography.monoCaption)
                                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                                    .lineLimit(1)
                                    .truncationMode(.middle)
                                Spacer(minLength: 4)
                                HStack(spacing: 4) {
                                    Text("+\(file.additions)")
                                        .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                                    Text("-\(file.deletions)")
                                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                                }
                                .font(KotoDesignTokens.Typography.monoCaption)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .fill(KotoDesignTokens.Colors.canvasBackground)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                                    .strokeBorder(KotoDesignTokens.Colors.borderSubtle.opacity(0.6), lineWidth: 0.5)
                            )
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func compactFileStatusBadge(for status: KotoDiffFileStatus) -> some View {
        let (letter, color): (String, Color) = switch status {
        case .added: ("A", KotoDesignTokens.Colors.statusOnline)
        case .deleted: ("D", KotoDesignTokens.Colors.statusDanger)
        case .renamed: ("R", KotoDesignTokens.accentColor)
        case .modified, .unknown: ("M", KotoDesignTokens.Colors.statusAttention)
        }
        return Text(letter)
            .font(.system(size: 10, weight: .bold, design: .monospaced))
            .foregroundStyle(color)
            .frame(width: 14)
    }

    private func errorBanner(_ message: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.system(size: 11))
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            Text(message)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                .lineLimit(2)
            Spacer(minLength: 0)
            Button {
                model.diffErrorMessage = nil
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 7)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(KotoDesignTokens.Colors.statusDanger.opacity(0.08))
        )
    }

    private func emptyState(icon: String, title: String, subtitle: String) -> some View {
        VStack(spacing: KotoDesignTokens.Spacing.sm) {
            Spacer()
            Image(systemName: icon)
                .font(.system(size: 26, weight: .light))
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            Text(title)
                .font(KotoDesignTokens.Typography.headerCapsuleTitle)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            Text(subtitle)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 260)
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
