import AppKit
import KotoCore
import KotoDesign
import KotoProtocol
import SwiftTerm
import SwiftUI

/// Hosts a per-session `SwiftTerm.TerminalView` inside an AppKit container so switching Coding Sessions
/// swaps the underlying `TerminalView` cleanly while preserving each session's PTY & scrollback buffer.
private struct KotoTerminalHostView: NSViewRepresentable {
    let terminalView: TerminalView

    func makeNSView(context: Context) -> NSView {
        let container = NSView(frame: .zero)
        attach(terminalView, to: container)
        return container
    }

    func updateNSView(_ container: NSView, context: Context) {
        if container.subviews.first !== terminalView {
            for subview in container.subviews {
                subview.removeFromSuperview()
            }
            attach(terminalView, to: container)
        }
    }

    private func attach(_ terminal: TerminalView, to container: NSView) {
        terminal.removeFromSuperview()
        terminal.translatesAutoresizingMaskIntoConstraints = false
        container.addSubview(terminal)
        NSLayoutConstraint.activate([
            terminal.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            terminal.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            terminal.topAnchor.constraint(equalTo: container.topAnchor),
            terminal.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])
    }
}

/// The same SwiftTerm instance can be mounted in the workbench or the bottom drawer.
/// Per spec §5.3, terminal content stays strictly solid-surface without Liquid Glass.
struct KotoTerminalDrawerView: View {
    @Bindable var model: KotoMacWorkbenchModel
    let session: KotoCodingSession

    let controller: KotoTerminalSessionController
    var inSidebar = false
    @State private var renaming = false
    @State private var newName = ""
    @State private var dragStartHeight: CGFloat?

    var body: some View {
        VStack(spacing: 0) {
            if !inSidebar {
                resizeHandle
                terminalTabs
            }
            drawerHeader(controller: controller)

            if let errorMessage = controller.errorMessage, controller.status != .running {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    KotoIcon(.triangleAlert, size: KotoDesignTokens.Icon.Size.xs, variant: .fill)
                        .foregroundStyle(KotoDesignTokens.Colors.statusAttention)
                    Text(errorMessage)
                        .font(KotoDesignTokens.Typography.caption)
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .lineLimit(2)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, KotoDesignTokens.Spacing.md)
                .padding(.vertical, 6)
                .background(KotoDesignTokens.Colors.surfaceSubtle)
            }

            KotoTerminalHostView(terminalView: controller.terminalView)
                .id(controller.id)
                .simultaneousGesture(SpatialTapGesture().onEnded { event in
                    openDiagnostic(at: event.location)
                })
                .help("点击报错路径定位代码，选中输出后可请求修复")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .background(KotoDesignTokens.Colors.surfaceElevated)
            if controller.commands.draft != nil {
                KotoTerminalCommandField(model: model, controller: controller)
            }
        }
        .frame(height: inSidebar ? nil : model.terminalDrawerHeight)
        .task(id: controller.id) {
            guard !Task.isCancelled else { return }
            controller.focus()
        }
        .alert("重命名终端", isPresented: $renaming) {
            TextField("终端名称", text: $newName)
            Button("取消", role: .cancel) {}
            Button("保存") {
                let value = newName.trimmingCharacters(in: .whitespacesAndNewlines)
                if !value.isEmpty { controller.name = value }
            }
            .disabled(newName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
        .onChange(of: controller.id) { _, _ in renaming = false }
        .background(KotoDesignTokens.Colors.surfaceElevated)
    }

    private var resizeHandle: some View {
        ZStack {
            SwiftUI.Color.clear
                .frame(maxWidth: .infinity)
                .frame(height: 10)
            Capsule()
                .fill(KotoDesignTokens.Colors.textTertiary.opacity(0.45))
                .frame(width: 36, height: 3)
        }
        .contentShape(Rectangle())
        .onHover { hovering in
            if hovering {
                NSCursor.resizeUpDown.push()
            } else {
                NSCursor.pop()
            }
        }
        .gesture(
            DragGesture(coordinateSpace: .global)
                .onChanged { value in
                    if dragStartHeight == nil {
                        dragStartHeight = model.terminalDrawerHeight
                    }
                    let base = dragStartHeight ?? model.terminalDrawerHeight
                    let proposed = base - value.translation.height
                    model.terminalDrawerHeight = min(max(proposed, 180), 520)
                }
                .onEnded { _ in
                    dragStartHeight = nil
                }
        )
    }

    private var terminalTabs: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                HStack(spacing: KotoDesignTokens.Spacing.xs) {
                    ForEach(model.bottomTerminals(in: session.sessionId), id: \.id) { item in
                        HStack(spacing: KotoDesignTokens.Spacing.xxs) {
                            Button {
                                model.selectBottomTerminal(item)
                            } label: {
                                Text(verbatim: item.name)
                                    .font(KotoDesignTokens.Typography.caption)
                                    .monospacedDigit()
                                    .foregroundStyle(item.id == controller.id ? KotoDesignTokens.Colors.textPrimary : KotoDesignTokens.Colors.textSecondary)
                                    .lineLimit(1)
                                    .frame(maxWidth: 160)
                            }
                            .buttonStyle(.plain)
                            .kotoPointerCursor()
                            KotoIconButton(.x, size: .xs, accessibilityLabel: "关闭终端") {
                                model.closeTerminal(item)
                            }
                        }
                        .padding(.leading, KotoDesignTokens.Spacing.sm)
                        .background(item.id == controller.id ? KotoDesignTokens.Colors.fillHover : .clear,
                                    in: RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous))
                        .id(item.id)
                    }
                }
            }
            .scrollIndicators(.hidden)
            .onChange(of: controller.id, initial: true) { _, id in proxy.scrollTo(id) }
        }
        .padding(.horizontal, KotoDesignTokens.Spacing.sm)
        .background(KotoDesignTokens.Colors.sidebarBackground)
    }

    private func drawerHeader(controller: KotoTerminalSessionController) -> some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Circle()
                .fill(statusColor(for: controller.status))
                .frame(width: 7, height: 7)

            Text(controller.name)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)

            Text(controller.cwd ?? session.worktreePath ?? session.cwd)
                .font(KotoDesignTokens.Typography.monoCaption)
                .foregroundStyle(KotoDesignTokens.Colors.textTertiary)
                .lineLimit(1)
                .truncationMode(.middle)

            Spacer(minLength: 0)

            Text(controller.status.label)
                .monospacedDigit()
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

            if controller.status.canRestart && model.store.isSessionWritable(session.sessionId) {
                Button {
                    Task {
                        await controller.restart(store: model.store)
                    }
                } label: {
                    HStack(spacing: 4) {
                        KotoIcon(.rotateCw, size: 11)
                        Text(controller.restartLabel)
                            .font(KotoDesignTokens.Typography.caption)
                    }
                    .foregroundStyle(KotoDesignTokens.accentColor)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(
                        RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                            .fill(KotoDesignTokens.Colors.surfaceSubtle)
                    )
                }
                .buttonStyle(.plain)
                .kotoPointerCursor()
            }

            Button {
                controller.clearScreen()
                controller.focus()
            } label: {
                KotoIcon(.eraser, size: KotoDesignTokens.Icon.Size.xs)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("清屏")

            KotoIconButton(.messageCircleQuestion, size: .xs, accessibilityLabel: "请求修复选中输出") {
                let selection = controller.terminalView.getSelection() ?? ""
                if model.store.appendTerminalOutput(selection, sessionID: controller.sessionId) {
                    model.showGlobalFeedback("已将选中输出和修复请求加入草稿")
                } else {
                    model.showGlobalFeedback("请先选中终端输出")
                }
            }
            .help("将选中输出和修复请求加入草稿")
            KotoIconButton(.pencil, size: .xs, accessibilityLabel: "重命名终端") {
                newName = controller.name
                renaming = true
            }
            KotoIconButton(.plus, size: .xs, accessibilityLabel: "新建终端") {
                model.createTerminal(atBottom: !inSidebar)
            }

            KotoIconButton(inSidebar ? .rows : .panelRight, size: .xs,
                           accessibilityLabel: inSidebar ? "移到底部" : "移到右侧") {
                model.moveTerminal(controller)
            }
            .help(inSidebar ? "移到底部" : "移到右侧")

            Button {
                model.collapseTerminal(controller)
            } label: {
                KotoIcon(.chevronDown, size: KotoDesignTokens.Icon.Size.xs)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .kotoPointerCursor()
            .help("收起终端抽屉")
        }
        .padding(.horizontal, KotoDesignTokens.Spacing.md)
        .padding(.vertical, 7)
        .background(KotoDesignTokens.Colors.surfaceSubtle)
    }

    private func statusColor(for status: KotoTerminalStatus) -> SwiftUI.Color {
        switch status {
        case .running:
            return KotoDesignTokens.Colors.statusOnline
        case .starting:
            return KotoDesignTokens.Colors.statusAttention
        case .idle, .exited:
            return KotoDesignTokens.Colors.textTertiary
        case .disconnected, .failed:
            return KotoDesignTokens.Colors.statusDanger
        }
    }
}

private extension KotoTerminalDrawerView {
    func openDiagnostic(at point: CGPoint) {
        let view = controller.terminalView
        let terminal = view.getTerminal()
        guard terminal.mouseMode == .off, let size = view.cellSizeInPixels(source: terminal),
              size.width > 0, size.height > 0 else { return }
        let scale = view.window?.backingScaleFactor ?? 1
        let rowIndex = Int(point.y * scale / CGFloat(size.height))
        let column = Int(point.x * scale / CGFloat(size.width))
        guard let location = terminal.diagnosticLocation(
            row: rowIndex, column: column, directory: controller.cwd ?? session.cwd, workspace: session.cwd
        ) else { return }
        Task { await model.store.openSessionFile(location, sessionID: session.sessionId) }
    }
}

extension SwiftTerm.Terminal {
    /// SwiftTerm's selection API joins soft wraps but preserves hard line breaks.
    /// Bound each click to a small window of scrollback and reject a clipped prefix.
    func diagnosticLocation(row: Int, column: Int, directory: String, workspace: String) -> KotoSessionFileLocation? {
        guard column >= 0, column < cols, let line = getLine(row: row), column < line.getTrimmedLength() else { return nil }
        let absoluteRow = getTopVisibleRow() + row
        let start = max(0, absoluteRow - 16)
        let hit = Position(col: column, row: absoluteRow)
        let before = getText(start: Position(col: 0, row: start), end: hit)
        guard start == 0 || before.contains("\n") else { return nil }
        let after = getText(start: hit, end: Position(col: cols, row: absoluteRow + 16))
        let prefix = before.suffix(from: before.lastIndex(of: "\n").map { before.index(after: $0) } ?? before.startIndex)
        let suffix = after.prefix { $0 != "\n" }
        return KotoSessionFileLocation(terminalLine: String(prefix) + suffix, offset: prefix.count,
                                       directory: directory, workspace: workspace)
    }
}

private struct KotoTerminalCommandField: View {
    let model: KotoMacWorkbenchModel
    let controller: KotoTerminalSessionController

    var body: some View {
        let commands = controller.commands
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            TextField("待执行命令", text: Binding(get: { commands.draft ?? "" }, set: { commands.draft = $0 }), axis: .vertical)
                .lineLimit(1...4)
                .kotoInputFieldStyle(monospaced: true)
            KotoIconButton(.x, size: .xs, accessibilityLabel: "取消填入") { commands.draft = nil }
            Button("执行") {
                guard let pty = controller.ptyId else { return }
                Task {
                    guard model.selectedSession?.sessionId == controller.sessionId, controller.ptyId == pty,
                          model.terminal(controller.id, in: controller.sessionId) === controller else { return }
                    do {
                        try await commands.confirm { data in
                            try await model.store.sendPtyInput(ptyId: pty, data: data, machineId: controller.machineId)
                        }
                        controller.focus()
                    } catch { model.showGlobalFeedback("命令发送失败，请检查终端连接", isError: true) }
                }
            }
            .buttonStyle(KotoCapsuleButtonStyle(variant: .outline, size: .compact))
            .kotoPointerCursor()
            .disabled(controller.status != .running || commands.draft?.isEmpty != false)
        }
        .padding(KotoDesignTokens.Spacing.sm)
    }
}
