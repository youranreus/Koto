import KotoCore
import KotoProtocol
import SwiftUI
#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

/// Metadata describing a Harness icon & display label.
public struct KotoHarnessDescriptor: Sendable, Equatable {
    public let icon: KotoIconName
    public let displayName: String
    public let tintHex: UInt32
    public let brandAssetName: String?
    public let usesTemplateRendering: Bool

    public init(
        icon: KotoIconName,
        displayName: String,
        tintHex: UInt32,
        brandAssetName: String? = nil,
        usesTemplateRendering: Bool = false
    ) {
        self.icon = icon
        self.displayName = displayName
        self.tintHex = tintHex
        self.brandAssetName = brandAssetName
        self.usesTemplateRendering = usesTemplateRendering
    }

    public static func descriptor(for harnessId: KotoHarnessId) -> KotoHarnessDescriptor {
        switch harnessId {
        case .antigravity:
            return KotoHarnessDescriptor(
                icon: .sparkles,
                displayName: "Antigravity",
                tintHex: 0x1680F3,
                brandAssetName: "harness-antigravity",
                usesTemplateRendering: false
            )
        case .codex:
            return KotoHarnessDescriptor(
                icon: .terminal,
                displayName: "Codex",
                tintHex: 0x10A37F,
                brandAssetName: "harness-codex",
                usesTemplateRendering: true
            )
        case .claude:
            return KotoHarnessDescriptor(
                icon: .asterisk,
                displayName: "Claude",
                tintHex: 0xD97757,
                brandAssetName: "harness-claude",
                usesTemplateRendering: false
            )
        case .cursor:
            return KotoHarnessDescriptor(
                icon: .cube,
                displayName: "Grok Build",
                tintHex: 0x111827,
                brandAssetName: "harness-cursor",
                usesTemplateRendering: true
            )
        case .acp:
            return KotoHarnessDescriptor(
                icon: .cpu,
                displayName: "ACP",
                tintHex: 0x6366F1
            )
        case .unknown(let raw):
            return KotoHarnessDescriptor(
                icon: .zap,
                displayName: raw,
                tintHex: 0x6B7280
            )
        }
    }

    public static func brandImageURL(for harnessId: KotoHarnessId) -> URL? {
        guard let assetName = descriptor(for: harnessId).brandAssetName else { return nil }
        return Bundle.module.url(forResource: assetName, withExtension: "png")
    }

    /// Formats the unified cold-start shimmer label matching Mac (`formatStartingHarnessLabel`):
    /// e.g. `"正在启动 Claude"`, `"正在启动 Codex"`, or `"正在启动智能体"`.
    public static func formatStartingLabel(
        for harnessId: KotoHarnessId?,
        catalogDisplayName: String? = nil
    ) -> String {
        let candidate = catalogDisplayName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolved: String
        if let candidate, !candidate.isEmpty {
            resolved = candidate
        } else if let harnessId {
            resolved = descriptor(for: harnessId).displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        } else {
            resolved = ""
        }
        guard let first = resolved.unicodeScalars.first else {
            return "正在启动智能体"
        }
        let isASCIIAlphanumeric = (first.value >= 0x30 && first.value <= 0x39)
            || (first.value >= 0x41 && first.value <= 0x5A)
            || (first.value >= 0x61 && first.value <= 0x7A)
        return isASCIIAlphanumeric ? "正在启动 \(resolved)" : "正在启动\(resolved)"
    }
}

/// Single-icon Harness badge (with optional compact label).
public struct KotoHarnessBadge: View {
    private let harnessId: KotoHarnessId
    private let showsLabel: Bool
    private let iconSize: CGFloat

    public init(harnessId: KotoHarnessId, showsLabel: Bool = false, iconSize: CGFloat = 15) {
        self.harnessId = harnessId
        self.showsLabel = showsLabel
        self.iconSize = iconSize
    }

    public var body: some View {
        let info = KotoHarnessDescriptor.descriptor(for: harnessId)

        HStack(spacing: 5) {
            harnessIcon(for: info)
            if showsLabel {
                Text(info.displayName)
                    .font(KotoDesignTokens.Typography.caption)
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
            }
        }
        .padding(.horizontal, showsLabel ? 6 : 2)
        .padding(.vertical, showsLabel ? 3 : 2)
        .help(info.displayName)
    }

    @ViewBuilder
    private func harnessIcon(for info: KotoHarnessDescriptor) -> some View {
        if let assetName = info.brandAssetName,
           let image = Self.loadBundledImage(named: assetName, size: iconSize, isTemplate: info.usesTemplateRendering) {
            if info.usesTemplateRendering {
                image
                    .renderingMode(.template)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFit()
                    .foregroundStyle(KotoDesignTokens.Colors.textPrimary)
                    .frame(width: iconSize, height: iconSize)
            } else {
                image
                    .renderingMode(.original)
                    .resizable()
                    .interpolation(.high)
                    .scaledToFit()
                    .frame(width: iconSize, height: iconSize)
            }
        } else {
            KotoIcon(info.icon, size: max(10, iconSize - 2))
                .foregroundStyle(KotoDesignTokens.Colors.textSecondary)
                .frame(width: iconSize, height: iconSize)
        }
    }

    private static func loadBundledImage(named name: String, size: CGFloat, isTemplate: Bool) -> Image? {
        guard let url = Bundle.module.url(forResource: name, withExtension: "png") else {
            return nil
        }
        #if canImport(AppKit)
        guard let nsImage = NSImage(contentsOf: url) else { return nil }
        nsImage.size = NSSize(width: size, height: size)
        nsImage.isTemplate = isTemplate
        return Image(nsImage: nsImage)
        #elseif canImport(UIKit)
        guard let uiImage = UIImage(contentsOfFile: url.path) else { return nil }
        return Image(uiImage: uiImage)
        #else
        return nil
        #endif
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
        case .settled, .archived:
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
        let name = machineName ?? "本机"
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
    private let assistantDisplayName: String

    public init(
        origin: KotoSessionOrigin,
        assistantDisplayName: String = KotoStore.defaultAssistantDisplayName
    ) {
        self.origin = origin
        self.assistantDisplayName = assistantDisplayName
    }

    public var body: some View {
        switch origin {
        case .mind:
            label("\(assistantDisplayName)派发", icon: .sparkles, color: KotoDesignTokens.accentColor)
        case .handoff:
            label("交接", icon: nil, color: KotoDesignTokens.Colors.statusAttention)
        case .user, .unknown:
            EmptyView()
        }
    }

    private func label(_ text: String, icon: KotoIconName?, color: Color) -> some View {
        HStack(spacing: 3) {
            if let icon {
                KotoIcon(icon, size: 10)
            }
            Text(text)
                .font(.system(size: 10, weight: .semibold))
        }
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
