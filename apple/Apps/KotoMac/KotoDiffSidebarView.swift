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
        VStack(alignment: .leading, spacing: 0) {
            headerTitleBar

            VStack(alignment: .leading, spacing: KotoDesignTokens.Spacing.md) {
                rangeControls
                headerControls

                if let errorMessage = model.diffErrorMessage {
                    errorBanner(errorMessage)
                }

                if let summary = model.activeDiffSummary {
                    if !summary.isGitRepository {
                        emptyState(
                            icon: .folderSearch,
                            title: "非 Git 工作区",
                            subtitle: "当前会话绑定的目录尚未初始化为 Git 仓库。"
                        )
                    } else if summary.files.isEmpty && model.comparingBranches {
                        emptyState(icon: .circleCheck, title: "分支没有差异", subtitle: "可切换比较基线查看其他变更")
                    } else if summary.files.isEmpty {
                        emptyState(
                            icon: .circleCheck,
                            title: "工作区干净",
                            subtitle: summary.branch.map { "分支 \($0) 当前没有未提交改动。" } ?? "当前没有未提交改动。"
                        )
                    } else {
                        let progress = model.reviewProgress
                        if let progress {
                            reviewControls(progress)
                            if !model.onlyUnreviewed || !progress.remaining.isEmpty {
                                fileListStrip(summary: summary, progress: progress)
                            }
                        }

                        if let selection = model.activeLineSelection {
                            lineSelectionBanner(selection)
                        }

                        if model.onlyUnreviewed && progress?.remaining.isEmpty == true {
                            emptyState(icon: .circleCheck, title: "已全部审阅", subtitle: "点击「显示全部」可重新检查文件")
                        } else if let target = model.currentPane?.workbench.diff, !target.hasChanges(in: summary) {
                            emptyState(
                                icon: .circleCheck,
                                title: target.path == nil ? "当前范围没有变更" : "此文件在当前范围没有变更",
                                subtitle: target.path ?? "可切换范围查看其他变更"
                            )
                        } else {
                            if model.activeDiffPatch?.truncated == true {
                                Text("变更内容过长，仅显示已完整加载的行")
                                    .font(KotoDesignTokens.Typography.caption)
                                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                            }
                            diffWebContent
                        }
                    }
                } else if !model.comparingBranches, let indexed = model.activeRemoteIndexedDiffSummary {
                    offlineCompactDiffSummaryView(indexed)
                } else if model.isLoadingDiffSummary {
                    VStack {
                        Spacer()
                        ProgressView("正在读取变更…")
                            .controlSize(.small)
                            .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        Spacer()
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    emptyState(
                        icon: .fileSearch,
                        title: "变更审阅",
                        subtitle: model.isActiveTargetReadOnly ? "所属设备离线，暂不可读取实时 Git 变更。" : "点击刷新以加载变更。"
                    )
                }
            }
            .padding(KotoDesignTokens.Spacing.md)
        }
        .background(KotoDesignTokens.Colors.sidebarBackground)
        .overlay(alignment: .leading) {
            Rectangle()
                .fill(KotoDesignTokens.Colors.borderQuaternary)
                .frame(width: KotoDesignTokens.hairlineWidth)
        }
        .task { await model.refreshDiffSummary() }
        .onChange(of: model.activeSessionDetail?.latestDiff?.diffHash) { _, _ in
            guard model.isDiffSidebarOpen else { return }
            Task {
                await model.refreshDiffSummary()
            }
        }
        .alert(
            "确认丢弃文件更改？",
            isPresented: Binding(
                get: { model.pendingDiscard != nil },
                set: { if !$0 { model.pendingDiscard = nil } }
            ),
            presenting: model.pendingDiscard
        ) { pending in
            Button("取消", role: .cancel) {
                model.pendingDiscard = nil
            }
            Button("丢弃更改", role: .destructive) {
                model.confirmDiscard(pending)
            }
        } message: { pending in
            Text("将丢弃 `\(pending.path)` 在当前工作区与暂存区的全部未提交修改（若为未跟踪文件将被删除），此操作不可撤销。")
        }
    }

    // MARK: - Top Controls

    private var headerTitleBar: some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Text("变更审阅")
                .font(KotoDesignTokens.Typography.headerCapsuleTitle)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)

            if let summary = model.activeDiffSummary, summary.isGitRepository, model.diffScope == .all {
                HStack(spacing: 4) {
                    Text("+\(summary.totalAdditions)")
                        .foregroundStyle(KotoDesignTokens.Colors.statusOnline)
                    Text("-\(summary.totalDeletions)")
                        .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                }
                .font(KotoDesignTokens.Typography.monoCaption)
                .monospacedDigit()
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(
                    Capsule()
                        .fill(KotoDesignTokens.Colors.surfaceSubtle)
                )
            }

            Spacer(minLength: 0)

            KotoIconButton(
                .rotateCw,
                size: .md,
                variant: .ghost,
                shape: .circle,
                isLoading: model.isLoadingDiffSummary,
                accessibilityLabel: "刷新变更"
            ) {
                Task {
                    await model.refreshDiffSummary()
                }
            }
            .disabled(model.isActiveTargetReadOnly || model.isLoadingDiffSummary)
            .help("刷新变更")

            KotoIconButton(
                .x,
                size: .md,
                variant: .ghost,
                shape: .circle,
                accessibilityLabel: "关闭变更审阅"
            ) {
                model.closeWorkbenchTab(.diff)
            }
            .help("关闭变更审阅")
        }
        .padding(.horizontal, KotoDesignTokens.Spacing.md)
        .frame(height: 54)
    }

    private enum DiffScopeSegment: Hashable {
        case all
        case unstaged
        case staged

        init(_ scope: KotoGitFileScope) {
            switch scope {
            case .all: self = .all
            case .unstaged: self = .unstaged
            case .staged: self = .staged
            case .unknown: self = .all
            }
        }

        var scope: KotoGitFileScope {
            switch self {
            case .all: return .all
            case .unstaged: return .unstaged
            case .staged: return .staged
            }
        }
    }

    private enum DiffViewModeSegment: Hashable {
        case split
        case unified

        init(_ mode: KotoDiffViewMode) {
            switch mode {
            case .split: self = .split
            case .unified: self = .unified
            case .unknown: self = .split
            }
        }

        var mode: KotoDiffViewMode {
            switch self {
            case .split: return .split
            case .unified: return .unified
            }
        }
    }

    private var rangeControls: some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            KotoSegmentedControl(
                selection: Binding(
                    get: { model.comparingBranches },
                    set: { model.compareBranches($0) }
                ),
                options: [
                    KotoSegmentedOption(value: false, label: "工作区"),
                    KotoSegmentedOption(value: true, label: "分支比较"),
                ],
                size: .sm
            )
            if model.comparingBranches {
                Spacer(minLength: 0)
                Text("只读")
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
            }
        }
    }

    @ViewBuilder private var branchControls: some View {
        if let summary = model.activeDiffSummary, let base = summary.baseRef {
            KotoSelect(
                selection: Binding(get: { base }, set: { model.compareBranches(true, baseRef: $0) }),
                options: summary.branchRefs ?? [base],
                label: { ref in
                    if ref.hasPrefix("refs/heads/") { return String(ref.dropFirst("refs/heads/".count)) }
                    return String(ref.dropFirst("refs/remotes/".count))
                },
                maxWidth: 150,
                alignment: .leading
            )
            .help("选择比较基线")
            .accessibilityLabel("比较基线")
            Text("与 \(summary.branch ?? "HEAD")")
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .lineLimit(1)
                .truncationMode(.middle)
        } else {
            Text("比较当前分支与主分支")
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
        }
    }

    private func reviewControls(_ progress: KotoReviewProgress) -> some View {
        let complete = progress.files.count == progress.reviewed.count
        return HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Text("已审阅 \(progress.reviewed.count)/\(progress.files.count)")
                .font(KotoDesignTokens.Typography.caption)
                .monospacedDigit()
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            Spacer(minLength: 0)
            Button(model.onlyUnreviewed ? "显示全部" : "仅未审阅") { model.toggleReviewFilter() }
                .buttonStyle(KotoCapsuleButtonStyle(variant: .secondary, size: .sm))
                .kotoPointerCursor()
            KotoIconButton(.chevronUp, size: .sm, accessibilityLabel: "上一个未审阅文件") {
                model.jumpToUnreviewed(backwards: true)
            }
            .disabled(complete)
            .help("上一个未审阅文件")
            KotoIconButton(.chevronDown, size: .sm, accessibilityLabel: "下一个未审阅文件") {
                model.jumpToUnreviewed(backwards: false)
            }
            .disabled(complete)
            .help("下一个未审阅文件")
        }
    }

    private var headerControls: some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            if model.comparingBranches {
                branchControls
            } else {
                KotoSegmentedControl(
                    selection: Binding(
                        get: { DiffScopeSegment(model.diffScope) },
                        set: { model.setDiffScope($0.scope) }
                    ),
                    options: [
                        KotoSegmentedOption(value: DiffScopeSegment.all, label: "全部"),
                        KotoSegmentedOption(value: DiffScopeSegment.unstaged, label: "未暂存"),
                        KotoSegmentedOption(value: DiffScopeSegment.staged, label: "已暂存"),
                    ],
                    size: .sm
                )
            }

            Spacer(minLength: 0)

            KotoSegmentedControl(
                selection: Binding(
                    get: { DiffViewModeSegment(model.diffViewMode) },
                    set: { model.setDiffViewMode($0.mode) }
                ),
                options: [
                    KotoSegmentedOption(value: DiffViewModeSegment.split, label: "双栏", icon: .columns2),
                    KotoSegmentedOption(value: DiffViewModeSegment.unified, label: "单栏", icon: .rows),
                ],
                size: .sm
            )
        }
    }

    // MARK: - Changed Files List with File-Level Stage / Unstage / Discard

    private func fileListStrip(summary: KotoSessionDiffSummaryResult, progress: KotoReviewProgress) -> some View {
        let sessionID = model.selectedSession?.sessionId
        let files = model.onlyUnreviewed ? progress.remaining : progress.files
        let targetID = model.currentPane?.workbench.diff.id
        return ScrollView(.vertical, showsIndicators: true) {
            LazyVStack(alignment: .leading, spacing: 4) {
                if !model.onlyUnreviewed && (files.count > 1 || model.selectedDiffFilePath != nil) {
                    allFilesRow(count: files.count)
                }
                ForEach(Array(files.enumerated()), id: \.element.path) { index, file in
                    let reviewed = progress.reviewed.contains(file.path)
                    HStack(spacing: KotoDesignTokens.Spacing.xs) {
                        KotoIconButton(
                            reviewed ? .circleCheck : .circle, size: .sm, isActive: reviewed,
                            accessibilityLabel: reviewed ? "取消已审阅，\(file.path)" : "标为已审阅，\(file.path)"
                        ) {
                            if let targetID { model.toggleReview(file, summary: summary, targetID: targetID) }
                        }
                        .disabled(!model.canReview(file))
                        .help(reviewed ? "取消已审阅" : "标为已审阅")
                        fileRow(file)
                    }
                    .id(index)
                }
            }
            .scrollTargetLayout()
        }
        .scrollPosition(id: Binding<Int?>(
            get: { sessionID.flatMap { model.store.sessionFilePanes[$0]?.workbench.scrollPositions[.diff] } },
            set: { row in
                if let row, let sessionID { model.store.saveWorkbenchScroll(row, tab: .diff, sessionID: sessionID) }
            }
        ), anchor: .top)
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
                KotoIcon(.layers, size: 11)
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

                    if model.diffScope == .all {
                        Text("+\(file.additions) -\(file.deletions)")
                            .font(KotoDesignTokens.Typography.monoCaption)
                            .monospacedDigit()
                            .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()

            if !model.comparingBranches {
                if isBusy {
                    ProgressView()
                        .controlSize(.mini)
                        .frame(width: 22, height: 22)
                } else {
                    if file.unstaged {
                        fileActionButton(
                            icon: .circlePlus,
                            help: "暂存",
                            tint: KotoDesignTokens.Colors.statusOnline
                        ) {
                            model.performGitAction(.stage, path: file.path)
                        }
                    }

                    if file.staged {
                        fileActionButton(
                            icon: .circleMinus,
                            help: "取消暂存",
                            tint: KotoDesignTokens.Colors.statusAttention
                        ) {
                            model.performGitAction(.unstage, path: file.path)
                        }
                    }

                    fileActionButton(
                        icon: .undo2,
                        help: "丢弃更改",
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
        icon: KotoIconName,
        help: String,
        tint: Color,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            KotoIcon(icon, size: KotoDesignTokens.Icon.Size.xs)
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
            KotoIcon(.textQuote, size: KotoDesignTokens.Icon.Size.xs)
                .foregroundStyle(KotoDesignTokens.accentColor)

            Text(selection.displayBadge)
                .font(KotoDesignTokens.Typography.monoCaption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.middle)

            Spacer(minLength: 0)

            Button("引用追问") {
                model.injectLineSelectionIntoComposer(selection)
            }
            .buttonStyle(KotoCapsuleButtonStyle(variant: .accent, size: .sm))
            .kotoPointerCursor()
            .help("将选中的代码和行号加入当前会话草稿")

            Button {
                model.activeLineSelection = nil
            } label: {
                KotoIcon(.x, size: 10)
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

    private struct DiffRenderID: Hashable {
        let target: UUID
        let hash: String

        @MainActor
        func isCurrent(in model: KotoMacWorkbenchModel) -> Bool {
            model.currentPane?.workbench.diff.id == target && model.activeDiffPatch?.diffHash == hash
        }
    }

    private var diffWebContent: some View {
        ZStack {
            if let target = model.currentPane?.workbench.diff, let sessionID = model.selectedSession?.sessionId,
               let patch = model.activeDiffPatch {
                let render = DiffRenderID(target: target.id, hash: patch.diffHash)
                KotoDiffWebIslandView(
                    patch: patch.reviewPatch,
                    scrollY: target.scrollY,
                    onScroll: { y in
                        guard render.isCurrent(in: model) else { return }
                        model.store.saveDiffScroll(y, targetID: target.id, sessionID: sessionID)
                    },
                    path: patch.path,
                    diffHash: patch.diffHash,
                    viewMode: model.diffViewMode,
                    readOnly: model.isActiveTargetReadOnly,
                    hasActiveSelection: model.activeLineSelection != nil,
                    onLineSelectionChanged: { selection in
                        guard render.isCurrent(in: model) else { return }
                        if let selection, selection.diffHash != patch.diffHash { return }
                        model.activeLineSelection = selection
                    },
                    onQuoteSelection: { selection in
                        guard render.isCurrent(in: model) else { return }
                        model.injectLineSelectionIntoComposer(selection)
                    },
                    onRenderError: { message in
                        guard render.isCurrent(in: model) else { return }
                        model.diffErrorMessage = message
                    }
                )
                .id(render)
                .clipShape(RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.lg, style: .continuous))
            }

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
                KotoIcon(.wifiOff, size: KotoDesignTokens.Icon.Size.xs)
                    .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                    .padding(.top, 1)
                VStack(alignment: .leading, spacing: 2) {
                    Text("远程设备离线 · 只读变更摘要")
                        .font(.system(size: 11.5, weight: .semibold))
                        .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    Text("仅展示 Hub 最近同步的变更清单（+\(record.totalAdditions) / -\(record.totalDeletions)），原设备上线后可查看完整补丁与执行 Git 操作。")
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
                    .strokeBorder(
                        KotoDesignTokens.Colors.statusAttention.opacity(0.28),
                        lineWidth: KotoDesignTokens.hairlineWidth
                    )
            )

            if record.files.isEmpty {
                emptyState(
                    icon: .circleCheck,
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
                                    .strokeBorder(
                                        KotoDesignTokens.Colors.borderSecondary,
                                        lineWidth: KotoDesignTokens.hairlineWidth
                                    )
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
            KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill)
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
            Text(message)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.statusDanger)
                .lineLimit(2)
            Spacer(minLength: 0)
            Button {
                model.diffErrorMessage = nil
            } label: {
                KotoIcon(.x, size: 10)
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

    private func emptyState(icon: KotoIconName, title: String, subtitle: String) -> some View {
        VStack(spacing: KotoDesignTokens.Spacing.sm) {
            Spacer()
            KotoIcon(icon, size: KotoDesignTokens.Icon.Size.xl)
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
