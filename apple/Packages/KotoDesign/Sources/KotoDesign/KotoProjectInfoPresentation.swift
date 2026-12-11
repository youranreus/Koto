import CoreGraphics
import Foundation
import SwiftUI
#if canImport(AppKit)
import AppKit
#elseif canImport(UIKit)
import UIKit
#endif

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

    public var brandAssetName: String? {
        switch self {
        case .cursor: return "editor-cursor"
        case .vscode: return "editor-vscode"
        case .zed: return "editor-zed"
        case .xcode, .finder: return nil
        }
    }

    public var usesTemplateRendering: Bool {
        switch self {
        case .cursor, .zed: return true
        case .vscode, .xcode, .finder: return false
        }
    }

    public static func brandImageURL(for editor: KotoExternalEditorId) -> URL? {
        guard let assetName = editor.brandAssetName else { return nil }
        return Bundle.module.url(forResource: assetName, withExtension: "png")
    }
}

/// Renders the bundled brand icon for an external editor (Cursor, VS Code, Zed) with
/// automatic light/dark template adaptation, falling back cleanly to SF Symbols.
public struct KotoExternalEditorIcon: View {
    public let editor: KotoExternalEditorId
    public var size: CGFloat

    public init(editor: KotoExternalEditorId, size: CGFloat = 14) {
        self.editor = editor
        self.size = size
    }

    public var body: some View {
        if let image = Self.loadBrandImage(for: editor, size: size) {
            image
                .resizable()
                .renderingMode(editor.usesTemplateRendering ? .template : .original)
                .interpolation(.high)
                .aspectRatio(contentMode: .fit)
                .frame(width: size, height: size)
        } else {
            Image(systemName: editor.systemImage)
                .font(.system(size: max(10, size - 2), weight: .medium))
                .frame(width: size, height: size, alignment: .center)
        }
    }

    private static func loadBrandImage(for editor: KotoExternalEditorId, size: CGFloat) -> Image? {
        guard let url = KotoExternalEditorId.brandImageURL(for: editor) else { return nil }
        #if canImport(AppKit)
        guard let nsImage = NSImage(contentsOf: url) else { return nil }
        nsImage.size = NSSize(width: size, height: size)
        nsImage.isTemplate = editor.usesTemplateRendering
        return Image(nsImage: nsImage)
        #elseif canImport(UIKit)
        guard let uiImage = UIImage(contentsOfFile: url.path) else { return nil }
        return Image(uiImage: uiImage)
        #else
        return nil
        #endif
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
