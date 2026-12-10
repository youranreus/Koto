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

/// Solid-surface bottom interactive PTY terminal drawer for KotoMac (local loopback only).
/// Per spec §5.3, terminal content stays strictly solid-surface without Liquid Glass.
struct KotoTerminalDrawerView: View {
    @Bindable var model: KotoMacWorkbenchModel
    let session: KotoCodingSession

    @State private var dragStartHeight: CGFloat?

    var body: some View {
        let controller = model.ensureTerminalController(for: session.sessionId)

        VStack(spacing: 0) {
            resizeHandle
            drawerHeader(controller: controller)

            if let errorMessage = controller.errorMessage, controller.status != .running {
                HStack(spacing: KotoDesignTokens.Spacing.sm) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 11, weight: .semibold))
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
                .id(session.sessionId)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .background(KotoDesignTokens.Colors.surfaceElevated)
        }
        .frame(height: model.terminalDrawerHeight)
        .background(KotoDesignTokens.Colors.surfaceElevated)
        .task(id: session.sessionId) {
            await controller.ensureStarted(store: model.store)
        }
    }

    private var resizeHandle: some View {
        Rectangle()
            .fill(KotoDesignTokens.Colors.borderSubtle)
            .frame(height: 1)
            .overlay(
                SwiftUI.Color.clear
                    .frame(height: 8)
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
            )
    }

    private func drawerHeader(controller: KotoTerminalSessionController) -> some View {
        HStack(spacing: KotoDesignTokens.Spacing.sm) {
            Circle()
                .fill(statusColor(for: controller.status))
                .frame(width: 7, height: 7)

            Text(headerTitle(for: controller))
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
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)

            if controller.status.canRestart && !model.store.isReadOnly {
                Button {
                    Task {
                        await controller.restart(store: model.store)
                    }
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 10, weight: .semibold))
                        Text("重启")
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
            }

            Button {
                controller.clearScreen()
                controller.focus()
            } label: {
                Image(systemName: "eraser")
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .help("清屏")

            if controller.ptyId != nil {
                Button {
                    model.closeTerminal(for: session.sessionId)
                } label: {
                    Image(systemName: "stop.circle")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                        .frame(width: 24, height: 24)
                }
                .buttonStyle(.plain)
                .help("关闭当前会话终端进程")
            }

            Button {
                model.toggleTerminalDrawer()
            } label: {
                Image(systemName: "chevron.down")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                    .frame(width: 24, height: 24)
            }
            .buttonStyle(.plain)
            .help("收起终端抽屉")
        }
        .padding(.horizontal, KotoDesignTokens.Spacing.md)
        .padding(.vertical, 7)
        .background(KotoDesignTokens.Colors.surfaceSubtle)
    }

    private func headerTitle(for controller: KotoTerminalSessionController) -> String {
        if let title = controller.terminalTitle, !title.isEmpty {
            return title
        }
        if let shell = controller.shell {
            return URL(fileURLWithPath: shell).lastPathComponent
        }
        return "本机终端"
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
