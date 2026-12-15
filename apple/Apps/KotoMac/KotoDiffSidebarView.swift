import KotoCore
import KotoDesign
import KotoProtocol
import SwiftUI

struct KotoDiffSidebarView: View {
    @Bindable var model: KotoMacWorkbenchModel
    @AppStorage("workbench.diff.layout") private var layout = "auto"
    @Environment(\.workbenchOverlay) private var overlay
    @State private var fold = DiffFoldCommand(collapsed: false)
    @State private var rangeOpen = false
    @State private var branchOpen = false
    @State private var moreOpen = false
    @State private var hovered: String?

    var body: some View {
        GeometryReader { geometry in
            VStack(spacing: 0) {
                toolbar(geometry.size.width)
                if let error = model.diffErrorMessage { errorBanner(error) }
                if let summary = model.activeDiffSummary, let progress = model.reviewProgress {
                    if !summary.isGitRepository {
                        emptyState(icon: .folderSearch, title: "非 Git 工作区", subtitle: "当前会话的目录尚未初始化为 Git 仓库")
                    } else if progress.files.isEmpty {
                        emptyState(icon: .circleCheck, title: model.comparingBranches ? "分支没有差异" :
                            (summary.files.isEmpty ? "工作区干净" : "当前范围没有变更"), subtitle: "可切换范围查看其他变更")
                    } else if model.onlyUnreviewed && progress.remaining.isEmpty {
                        emptyState(icon: .circleCheck, title: "已全部审阅", subtitle: "在更多菜单中选择「显示全部」可重新检查文件")
                    } else {
                        WorkbenchTreeSplit(kind: .changes) {
                            GeometryReader { content in
                                let automatic = geometry.size.width >= 720 && content.size.width >= 560
                                KotoDiffWebIslandView(model: model, split: layout == "auto" ? automatic : layout == "split", fold: fold)
                            }
                        } tree: {
                            changeTree(progress)
                        }
                    }
                } else if !model.comparingBranches, let indexed = model.activeRemoteIndexedDiffSummary {
                    offlineCompactDiffSummaryView(indexed)
                } else if model.isLoadingDiffSummary {
                    ProgressView("正在读取变更…").controlSize(.small).frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    emptyState(icon: .fileSearch, title: "变更审阅",
                               subtitle: model.isActiveTargetReadOnly ? "所属设备离线，暂不可读取实时 Git 变更" : "选择「刷新变更」加载文件，窗口较窄时可在「更多」菜单中找到")
                }
            }
        }
        .background(KotoDesignTokens.Colors.workbenchBackground)
        .task { await model.refreshDiffSummary() }
        .onChange(of: model.activeSessionDetail?.latestDiff?.diffHash) { _, _ in
            guard model.isDiffSidebarOpen else { return }
            Task { await model.refreshDiffSummary() }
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

    private var rangeTitle: String {
        if model.comparingBranches { return "分支比较" }
        switch model.diffScope {
        case .staged: return "已暂存"
        case .unstaged: return "未暂存"
        default: return "全部未提交"
        }
    }

    private func branchName(_ ref: String) -> String {
        for prefix in ["refs/heads/", "refs/remotes/"] where ref.hasPrefix(prefix) {
            return String(ref.dropFirst(prefix.count))
        }
        return ref
    }

    private var rangeItems: [KotoCascadeMenuItem] {
        let workspace = model.workspaceDiffSummary
        func scope(_ title: String, _ value: KotoGitFileScope, _ count: Int?) -> KotoCascadeMenuItem {
            .init(title, icon: .diff, detail: count.map(String.init),
                  mark: .radio(!model.comparingBranches && model.diffScope == value)) {
                if model.comparingBranches { model.compareBranches(false) }
                model.setDiffScope(value)
            }
        }
        return [
            scope("全部未提交", .all, workspace?.files.count),
            scope("未暂存", .unstaged, workspace?.unstagedCount),
            scope("已暂存", .staged, workspace?.stagedCount),
            .init("分支比较", icon: .gitBranch, detail: "只读", mark: .radio(model.comparingBranches),
                  children: model.activeDiffSummary?.branchRefs == nil ? nil : branchItems) { model.compareBranches(true) },
        ]
    }

    private var branchItems: [KotoCascadeMenuItem] {
        let summary = model.activeDiffSummary
        return (summary?.branchRefs ?? []).map { ref in
            KotoCascadeMenuItem(branchName(ref), icon: .gitBranch, mark: .radio(ref == summary?.baseRef)) {
                model.compareBranches(true, baseRef: ref)
            }
        }
    }

    private var tools: [KotoCascadeMenuItem] {
        let complete = model.reviewProgress?.remaining.isEmpty != false
        func mode(_ title: String, _ value: String) -> KotoCascadeMenuItem {
            .init(title, mark: .radio(layout == value)) { layout = value }
        }
        var items: [KotoCascadeMenuItem] = [
            mode("自动布局", "auto"), mode("单栏", "unified"), mode("双栏", "split"),
            .init("全部折叠", icon: .chevronRight) { fold = .init(collapsed: true) },
            .init("全部展开", icon: .chevronDown) { fold = .init(collapsed: false) },
            .init(model.onlyUnreviewed ? "显示全部" : "仅未审阅", icon: .listChecks,
                  mark: .checkbox(model.onlyUnreviewed)) { model.toggleReviewFilter() },
            .init("上一个未审阅文件", icon: .chevronUp, disabled: complete) { model.jumpToUnreviewed(backwards: true) },
            .init("下一个未审阅文件", icon: .chevronDown, disabled: complete) { model.jumpToUnreviewed(backwards: false) },
            .init("刷新变更", icon: .rotateCw, disabled: model.isActiveTargetReadOnly || model.isLoadingDiffSummary) {
                Task { await model.refreshDiffSummary() }
            },
        ]
        if let summary = model.activeDiffSummary, model.diffScope == .all {
            items.insert(.information("变更行数", detail: "+\(summary.totalAdditions) −\(summary.totalDeletions)"), at: 0)
        }
        return items
    }

    private func toolbar(_ width: CGFloat) -> some View {
        HStack(spacing: 4) {
            Button { rangeOpen.toggle() } label: {
                HStack(spacing: 4) {
                    KotoIcon(.diff, size: 16)
                    Text(rangeTitle).fixedSize()
                    if width < 480, let base = model.activeDiffSummary?.baseRef {
                        Text(verbatim: branchName(base)).truncationMode(.middle)
                    } else if width >= 480, let summary = model.activeDiffSummary, model.diffScope == .all {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 4) {
                                Text("+\(summary.totalAdditions)").foregroundStyle(KotoDesignTokens.Colors.addition)
                                Text("−\(summary.totalDeletions)").foregroundStyle(KotoDesignTokens.Colors.deletion)
                            }.fixedSize()
                            Color.clear.frame(width: 0, height: 0)
                        }
                    }
                    KotoIcon(.chevronDown, size: 12)
                }
                .padding(.horizontal, 6).frame(height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain).kotoPointerCursor()
            .help("选择审阅范围")
            .layoutPriority(width >= 480 ? 1 : 0)
            .kotoCascadeMenu(isPresented: $rangeOpen) { rangeItems }
            if width >= 480, let summary = model.activeDiffSummary, summary.branchRefs?.isEmpty == false {
                Button { branchOpen.toggle() } label: {
                    HStack(spacing: 4) {
                        KotoIcon(.gitBranch, size: 14)
                        Text(verbatim: branchName(summary.baseRef ?? summary.branch ?? "HEAD"))
                            .truncationMode(.middle)
                        KotoIcon(.chevronDown, size: 12)
                    }.frame(minWidth: 38, maxWidth: 148, alignment: .leading).contentShape(Rectangle())
                }
                .buttonStyle(.plain).kotoPointerCursor().help("选择比较基线")
                .kotoCascadeMenu(isPresented: $branchOpen) { branchItems }
            }
            Spacer(minLength: 0)
            if let progress = model.reviewProgress {
                Text("\(progress.reviewed.count)/\(progress.files.count)").fixedSize()
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary).help("已审阅文件")
                if width >= 480 {
                    KotoIconButton(.chevronUp, size: .sm, accessibilityLabel: "上一个未审阅文件") {
                        model.jumpToUnreviewed(backwards: true)
                    }.disabled(progress.remaining.isEmpty)
                    KotoIconButton(.chevronDown, size: .sm, accessibilityLabel: "下一个未审阅文件") {
                        model.jumpToUnreviewed(backwards: false)
                    }.disabled(progress.remaining.isEmpty)
                }
            }
            if width >= 620 {
                KotoIconButton(.listChecks, size: .sm, isActive: model.onlyUnreviewed, accessibilityLabel: "仅未审阅") {
                    model.toggleReviewFilter()
                }.help(model.onlyUnreviewed ? "显示全部" : "仅未审阅")
                KotoIconButton(.rotateCw, size: .sm, accessibilityLabel: "刷新变更") {
                    Task { await model.refreshDiffSummary() }
                }.disabled(model.isActiveTargetReadOnly || model.isLoadingDiffSummary)
            }
            KotoIconButton(.moreHorizontal, size: .sm, accessibilityLabel: "更多审阅操作") { moreOpen.toggle() }
                .kotoCascadeMenu(isPresented: $moreOpen, alignment: .trailing) { tools }
            WorkbenchTreeToggle(kind: .changes)
        }
        .font(.system(size: 13)).lineLimit(1).monospacedDigit()
        .padding(.horizontal, 8).frame(height: KotoDesignTokens.Workbench.toolbarHeight)
        .overlay(alignment: .bottom) { KotoDesignTokens.Colors.workbenchDivider.frame(height: KotoDesignTokens.hairlineWidth) }
    }

    private func changeTree(_ progress: KotoReviewProgress) -> some View {
        let files = model.onlyUnreviewed ? progress.remaining : progress.files
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(files, id: \.path) { file in
                        let selected = model.selectedDiffFilePath == file.path
                        Button {
                            overlay.wrappedValue = nil
                            model.selectDiffFile(file.path)
                        } label: {
                            HStack(spacing: 5) {
                                KotoFileIcon(path: file.path).frame(width: 16, height: 16)
                                Text(verbatim: file.path).lineLimit(1).truncationMode(.head)
                                    .font(.system(size: KotoDesignTokens.Workbench.treeFontSize))
                                Spacer(minLength: 0)
                                if progress.reviewed.contains(file.path) { KotoIcon(.circleCheck, size: 14) }
                                compactFileStatusBadge(for: file.status)
                            }
                            .padding(.horizontal, 6)
                            .frame(height: KotoDesignTokens.Workbench.treeRowHeight)
                            .background(selected ? KotoDesignTokens.Colors.workbenchSelected :
                                (hovered == file.path ? KotoDesignTokens.Colors.workbenchHover : Color.clear),
                                in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous))
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).kotoPointerCursor().help(file.path)
                        .onHover { inside in hovered = inside ? file.path : nil }
                        .id(file.path)
                    }
                }.padding(5)
            }
            .onChange(of: model.selectedDiffFilePath, initial: true) { _, path in
                if let path { proxy.scrollTo(path) }
            }
        }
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
                                        .foregroundStyle(KotoDesignTokens.Colors.addition)
                                    Text("-\(file.deletions)")
                                        .foregroundStyle(KotoDesignTokens.Colors.deletion)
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
        case .added: ("A", KotoDesignTokens.Colors.addition)
        case .deleted: ("D", KotoDesignTokens.Colors.deletion)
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
                .foregroundStyle(KotoDesignTokens.Colors.statusDangerText)
            Text(message)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.statusDangerText)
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
            .help("关闭提示")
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
