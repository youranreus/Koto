import Foundation
import KotoCore
import KotoDesign
import SwiftUI

@main
struct KotoMacApp: App {
    @State private var workbenchModel: KotoMacWorkbenchModel

    init() {
        let cache = Self.openPersistentCache()
        let discoveryReader = Self.makeDiscoveryReader()
        let localRouter = ConnectionRouter(discoveryReader: discoveryReader)
        let credentialStore = KotoKeychainStore()
        let hubRouter = HubConnectionRouter(credentialStore: credentialStore)
        let enrollmentClient = HubEnrollmentClient(credentialStore: credentialStore)
        let dualRouter = DualConnectionRouter(
            localRouter: localRouter,
            hubRouter: hubRouter,
            localDiscoveryReader: discoveryReader
        )
        let store = KotoStore(
            dualRouter: dualRouter,
            localDiscoveryReader: discoveryReader,
            credentialStore: credentialStore,
            enrollmentClient: enrollmentClient,
            cache: cache
        )
        _workbenchModel = State(initialValue: KotoMacWorkbenchModel(store: store))
    }

    var body: some Scene {
        WindowGroup("Koto") {
            KotoMacWorkbenchView(model: workbenchModel)
                .frame(minWidth: 960, minHeight: 640)
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1220, height: 780)
        .commands {
            CommandGroup(replacing: .appSettings) {
                Button("设置…") {
                    workbenchModel.toggleSettings()
                }
                .keyboardShortcut(",", modifiers: .command)
            }
        }
    }

    private static func makeDiscoveryReader() -> FileDaemonDiscoveryReader {
        if let kotoHome = ProcessInfo.processInfo.environment["KOTO_HOME"],
           !kotoHome.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let url = URL(fileURLWithPath: kotoHome, isDirectory: true)
                .appendingPathComponent("userdata", isDirectory: true)
                .appendingPathComponent("daemon.json", isDirectory: false)
            return FileDaemonDiscoveryReader(daemonJSONURL: url)
        }
        return FileDaemonDiscoveryReader()
    }

    private static func openPersistentCache() -> KotoCacheDatabase? {
        if let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            let dbURL = appSupport
                .appendingPathComponent("Koto", isDirectory: true)
                .appendingPathComponent("cache.sqlite", isDirectory: false)
            if let db = try? KotoCacheDatabase(path: dbURL.path) {
                return db
            }
        }
        return try? KotoCacheDatabase(inMemory: true)
    }
}
