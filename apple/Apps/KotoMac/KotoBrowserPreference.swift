import AppKit
import KotoCore
import KotoDesign
import SwiftUI

@MainActor
enum KotoBrowser {
    static let key = "workbench.browserBundleID"

    static func installed() -> [String: URL] {
        let workspace = NSWorkspace.shared
        guard let sample = URL(string: "https://example.org") else { return [:] }
        var browsers: [String: URL] = [:]
        for app in workspace.urlsForApplications(toOpen: sample) {
            guard let id = Bundle(url: app)?.bundleIdentifier else { continue }
            browsers[id] = app
        }
        return browsers
    }

    @discardableResult
    static func open(_ url: URL, isLocal: Bool) -> Bool {
        guard KotoTerminalLink.canOpen(url, isLocal: isLocal) else { return false }
        if let id = UserDefaults.standard.string(forKey: key), !id.isEmpty, let app = installed()[id] {
            NSWorkspace.shared.open([url], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration())
            return true
        }
        return NSWorkspace.shared.open(url)
    }
}

struct KotoBrowserPreference: View {
    @AppStorage(KotoBrowser.key) private var selection = ""
    @State private var browsers: [String: URL] = [:]

    var body: some View {
        KotoSelect(selection: $selection, options: [""] + browsers.keys.sorted()) { id in
            browsers[id]?.deletingPathExtension().lastPathComponent ?? "系统默认"
        }
        .onAppear { browsers = KotoBrowser.installed() }
    }
}
