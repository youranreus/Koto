import Foundation
import KotoCore
import KotoDesign
import SwiftUI

@main
struct KotoMacApp: App {
    @State private var workbenchModel: KotoMacWorkbenchModel

    init() {
        let cache = Self.openPersistentCache()
        let router = ConnectionRouter()
        let store = KotoStore(router: router, cache: cache)
        _workbenchModel = State(initialValue: KotoMacWorkbenchModel(store: store))
    }

    var body: some Scene {
        WindowGroup("Koto") {
            KotoMacWorkbenchView(model: workbenchModel)
                .frame(minWidth: 960, minHeight: 640)
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1220, height: 780)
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
