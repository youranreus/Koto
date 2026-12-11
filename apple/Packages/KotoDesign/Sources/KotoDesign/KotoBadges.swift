import KotoCore
import KotoProtocol
import SwiftUI

/// Metadata describing a Harness icon & display label.
public struct KotoHarnessDescriptor: Sendable, Equatable {
    public let symbolName: String
    public let displayName: String
    public let tintHex: UInt32

    public static func descriptor(for harnessId: KotoHarnessId) -> KotoHarnessDescriptor {
        switch harnessId {
        case .antigravity:
            return KotoHarnessDescriptor(symbolName: "sparkles", displayName: "Antigravity", tintHex: 0x1680F3)
        case .codex:
            return KotoHarnessDescriptor(symbolName: "terminal", displayName: "Codex", tintHex: 0x10A37F)
        case .claude:
            return KotoHarnessDescriptor(symbolName: "asterisk", displayName: "Claude", tintHex: 0xD97757)
        case .acp:
            return KotoHarnessDescriptor(symbolName: "cpu", displayName: "ACP", tintHex: 0x6366F1)
        case .unknown(let raw):
            return KotoHarnessDescriptor(symbolName: "bolt.horizontal", displayName: raw, tintHex: 0x6B7280)
        }
    }
}

/// Single-icon Harness badge (with optional compact label).
public struct KotoHarnessBadge: View {
    private let harnessId: KotoHarnessId
    private let showsLabel: Bool

    public init(harnessId: KotoHarnessId, showsLabel: Bool = false) {
        self.harnessId = harnessId
        self.showsLabel = showsLabel
    }

    public var body: some View {
        let info = KotoHarnessDescriptor.descriptor(for: harnessId)
        let tint = KotoDesignTokens.Colors.hex(info.tintHex)

        HStack(spacing: 4) {
            Image(systemName: info.symbolName)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(tint)
            if showsLabel {
                Text(info.displayName)
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
            }
        }
        .padding(.horizontal, showsLabel ? 7 : 5)
        .padding(.vertical, 3)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.md, style: .continuous)
                .fill(tint.opacity(0.12))
        )
        .help(info.displayName)
    }
}

/// Compact Coding Session status indicator.
public struct KotoSessionStatusBadge: View {
    private let status: KotoCodingSessionStatus
    private let pendingRuntimeRequestCount: Int
    private let compact: Bool

    public init(
        status: KotoCodingSessionStatus,
        pendingRuntimeRequestCount: Int = 0,
        compact: Bool = true
    ) {
        self.status = status
        self.pendingRuntimeRequestCount = pendingRuntimeRequestCount
        self.compact = compact
    }

    public var body: some View {
        let presentation = Self.presentation(
            for: status,
            pendingRuntimeRequestCount: pendingRuntimeRequestCount
        )

        HStack(spacing: 4) {
            Circle()
                .fill(presentation.color)
                .frame(width: 7, height: 7)
            if !compact {
                Text(presentation.label)
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(presentation.color)
            }
        }
        .help(presentation.label)
    }

    public static func presentation(
        for status: KotoCodingSessionStatus,
        pendingRuntimeRequestCount: Int
    ) -> (label: String, color: Color) {
        if status == .awaitingApproval || pendingRuntimeRequestCount > 0 {
            return ("等待审批", KotoDesignTokens.Colors.statusAttention)
        }
        switch status {
        case .running:
            return ("运行中", KotoDesignTokens.Colors.statusRunning)
        case .idle:
            return ("就绪", KotoDesignTokens.Colors.statusOnline)
        case .interrupted:
            return ("已中断", KotoDesignTokens.Colors.statusAttention)
        case .failed:
            return ("失败", KotoDesignTokens.Colors.statusDanger)
        case .archived:
            return ("已完成", KotoDesignTokens.Colors.statusOffline)
        case .awaitingApproval:
            return ("等待审批", KotoDesignTokens.Colors.statusAttention)
        case .unknown(let raw):
            return (raw, KotoDesignTokens.Colors.statusOffline)
        }
    }
}

/// Local Machine connection state badge.
public struct KotoMachineConnectionBadge: View {
    private let connectionState: ConnectionRouterState
    private let machineName: String?

    public init(connectionState: ConnectionRouterState, machineName: String? = nil) {
        self.connectionState = connectionState
        self.machineName = machineName
    }

    public var body: some View {
        let info = Self.summary(for: connectionState, machineName: machineName)

        HStack(spacing: 6) {
            Circle()
                .fill(info.color)
                .frame(width: 7, height: 7)
            Text(info.title)
                .font(KotoDesignTokens.Typography.caption)
                .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                .lineLimit(1)
            Text(info.stateLabel)
                .font(KotoDesignTokens.Typography.rowMeta)
                .foregroundStyle(info.color)
                .lineLimit(1)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(
            RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.base, style: .continuous)
                .fill(KotoDesignTokens.Colors.surfaceElevated)
        )
    }

    public static func summary(
        for connectionState: ConnectionRouterState,
        machineName: String?
    ) -> (title: String, stateLabel: String, color: Color) {
        let name = machineName ?? "本机 Machine"
        switch connectionState {
        case .connected:
            return (name, "在线", KotoDesignTokens.Colors.statusOnline)
        case .connecting:
            return (name, "连接中", KotoDesignTokens.Colors.statusRunning)
        case .reconnecting:
            return (name, "离线 · 重连中", KotoDesignTokens.Colors.statusAttention)
        case .disconnected:
            return (name, "离线", KotoDesignTokens.Colors.statusOffline)
        case .incompatible:
            return (name, "协议不兼容", KotoDesignTokens.Colors.statusDanger)
        }
    }
}

/// Compact origin badge for Mind-dispatched or Handoff sessions.
public struct KotoSessionOriginBadge: View {
    private let origin: KotoSessionOrigin

    public init(origin: KotoSessionOrigin) {
        self.origin = origin
    }

    public var body: some View {
        switch origin {
        case .mind:
            label("Mind", color: KotoDesignTokens.accentColor)
        case .handoff:
            label("Handoff", color: KotoDesignTokens.Colors.statusAttention)
        case .user, .unknown:
            EmptyView()
        }
    }

    private func label(_ text: String, color: Color) -> some View {
        Text(text)
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 5)
            .padding(.vertical, 2)
            .background(
                RoundedRectangle(cornerRadius: KotoDesignTokens.Radius.sm, style: .continuous)
                    .fill(color.opacity(0.14))
            )
    }
}

/// Deterministic 2-letter colored rounded-square project monogram matching the macOS prototype.
public struct KotoProjectMonogram: View {
    private let projectKey: String
    private let projectName: String
    private let size: CGFloat

    private static let palette: [UInt32] = [
        0x1680F3, // Blue
        0x16A34A, // Green
        0x7C3AED, // Purple
        0xD97706, // Amber
        0x0891B2, // Cyan
        0xE11D48, // Rose
        0x4F46E5, // Indigo
        0x0D9488  // Teal
    ]

    public init(projectKey: String, projectName: String, size: CGFloat = 18) {
        self.projectKey = projectKey
        self.projectName = projectName
        self.size = size
    }

    public var body: some View {
        let tint = Self.color(for: projectKey.isEmpty ? projectName : projectKey)
        let abbr = Self.abbreviation(for: projectName)

        Text(abbr)
            .font(.system(size: max(8.5, size * 0.5), weight: .bold, design: .rounded))
            .foregroundStyle(.white)
            .frame(width: size, height: size)
            .background(
                RoundedRectangle(cornerRadius: max(4, size * 0.24), style: .continuous)
                    .fill(tint)
            )
    }

    public static func color(for key: String) -> Color {
        var hash: UInt64 = 5381
        for byte in key.utf8 {
            hash = ((hash &<< 5) &+ hash) &+ UInt64(byte)
        }
        let hex = palette[Int(hash % UInt64(palette.count))]
        return KotoDesignTokens.Colors.hex(hex)
    }

    public static func abbreviation(for name: String) -> String {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "PR" }

        let separators = CharacterSet.alphanumerics.inverted
        let parts = trimmed.components(separatedBy: separators).filter { !$0.isEmpty }
        if parts.count >= 2, let first = parts[0].first, let second = parts[1].first {
            return String([first, second]).uppercased()
        }
        return String(trimmed.prefix(2)).uppercased()
    }
}
