import CoreGraphics
import Foundation

/// Presentation mode for the adaptive Project & Session Info panel (docs/spec/koto-v1.md §5.1, §5.3).
public enum KotoProjectInfoPresentationMode: String, Sendable, Equatable {
    /// Wide canvas without Diff sidebar: docked inline card to the right of the conversation stream.
    case inline
    /// Narrow canvas or Diff sidebar open: floating `.regularMaterial` popover anchored top-right.
    case popover
}

/// Pure, deterministic layout, visibility, and subscription policy for the compact
/// Project & Session Info panel (`~280–288pt` narrow rail, `32pt` flat rows).
public enum KotoProjectInfoLayoutPolicy: Sendable {
    public static let panelWidth: CGFloat = 284
    public static let rowHeight: CGFloat = 32
    public static let inlineMinimumCanvasWidth: CGFloat = 880
    public static let topHeaderClearance: CGFloat = 52
    public static let bottomClearancePadding: CGFloat = 16
    public static let minimumPanelHeight: CGFloat = 160

    public static func presentationMode(
        canvasWidth: CGFloat,
        isDiffSidebarOpen: Bool
    ) -> KotoProjectInfoPresentationMode {
        if isDiffSidebarOpen || canvasWidth < inlineMinimumCanvasWidth {
            return .popover
        }
        return .inline
    }

    public static func maxPanelHeight(
        canvasHeight: CGFloat,
        composerReservedHeight: CGFloat,
        topOffset: CGFloat = topHeaderClearance,
        bottomPadding: CGFloat = bottomClearancePadding
    ) -> CGFloat {
        let available = canvasHeight - topOffset - composerReservedHeight - bottomPadding
        return max(minimumPanelHeight, available)
    }

    public static func shouldSubscribeMachineMetrics(
        isPanelOpen: Bool,
        isMonitoringEnabled: Bool,
        isReadOnly: Bool
    ) -> Bool {
        isPanelOpen && isMonitoringEnabled && !isReadOnly
    }

    public static func canExpandCommitForm(
        changedFileCount: Int,
        additions: Int,
        deletions: Int,
        isReadOnly: Bool
    ) -> Bool {
        guard !isReadOnly else { return false }
        return changedFileCount > 0 || additions > 0 || deletions > 0
    }
}

/// Supported external editors & file viewer for opening a Project or Coding Session working directory.
public enum KotoExternalEditorId: String, CaseIterable, Identifiable, Sendable, Hashable {
    case cursor
    case vscode
    case zed
    case xcode
    case finder

    public var id: String { rawValue }

    public var displayName: String {
        switch self {
        case .cursor: return "Cursor"
        case .vscode: return "VS Code"
        case .zed: return "Zed"
        case .xcode: return "Xcode"
        case .finder: return "Finder"
        }
    }

    public var systemImage: String {
        switch self {
        case .cursor, .vscode, .zed: return "chevron.left.forwardslash.chevron.right"
        case .xcode: return "hammer"
        case .finder: return "folder"
        }
    }

    public var bundleIdentifier: String? {
        switch self {
        case .cursor: return "com.todesktop.230313mzl4w4u92"
        case .vscode: return "com.microsoft.VSCode"
        case .zed: return "dev.zed.Zed"
        case .xcode: return "com.apple.dt.Xcode"
        case .finder: return nil
        }
    }
}

/// Caches installed external editor detection results so SwiftUI view redraws never trigger
/// synchronous `NSWorkspace` scans on the main thread.
@MainActor
public final class KotoCachedExternalEditorCatalog {
    public typealias Probe = @MainActor (KotoExternalEditorId) -> URL?

    private let probe: Probe
    private var cachedInstalled: [KotoExternalEditorId]?
    private var cachedApplicationURLs: [KotoExternalEditorId: URL] = [:]

    public init(probe: @escaping Probe) {
        self.probe = probe
    }

    public var installedEditors: [KotoExternalEditorId] {
        ensureLoaded()
        return cachedInstalled ?? [.finder]
    }

    /// Editors shown in the Split Row dropdown menu. Excludes Finder when at least one code editor
    /// is installed (Finder has its own dedicated quick button in the Environment row).
    public var menuEditors: [KotoExternalEditorId] {
        let codeEditors = installedEditors.filter { $0 != .finder }
        return codeEditors.isEmpty ? [.finder] : codeEditors
    }

    public func applicationURL(for editor: KotoExternalEditorId) -> URL? {
        ensureLoaded()
        return cachedApplicationURLs[editor]
    }

    public func resolveDefaultEditor(preferredId: KotoExternalEditorId?) -> KotoExternalEditorId {
        let installed = installedEditors
        if let preferredId, preferredId != .finder, installed.contains(preferredId) {
            return preferredId
        }
        if let firstCodeEditor = installed.first(where: { $0 != .finder }) {
            return firstCodeEditor
        }
        return .finder
    }

    public func refresh() {
        var detected: [KotoExternalEditorId] = []
        var urls: [KotoExternalEditorId: URL] = [:]
        for editor in KotoExternalEditorId.allCases {
            if editor == .finder {
                detected.append(.finder)
                continue
            }
            if let url = probe(editor) {
                detected.append(editor)
                urls[editor] = url
            }
        }
        cachedInstalled = detected
        cachedApplicationURLs = urls
    }

    private func ensureLoaded() {
        if cachedInstalled == nil {
            refresh()
        }
    }
}
