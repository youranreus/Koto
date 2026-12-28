import Foundation
import KotoCore
import KotoDesign
import SwiftUI
import UIKit

enum IOSAppearance: String, CaseIterable {
    case system, dark, light

    var label: String {
        switch self {
        case .system: "跟随系统"
        case .dark: "深色"
        case .light: "浅色"
        }
    }

    var scheme: ColorScheme? {
        switch self {
        case .system: nil
        case .dark: .dark
        case .light: .light
        }
    }
}

@main
struct KotoIOSApp: App {
    @UIApplicationDelegateAdaptor(KotoIOSAppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage("iosAppearance") private var appearance = IOSAppearance.system
    @State private var model: KotoIOSModel

    init() {
        let cache = Self.openPersistentCache()
        let credentialStore = KotoKeychainStore()
        let hubRouter = HubConnectionRouter(credentialStore: credentialStore)
        let enrollmentClient = HubEnrollmentClient(credentialStore: credentialStore)
        let store = KotoStore(
            hubRouter: hubRouter,
            credentialStore: credentialStore,
            enrollmentClient: enrollmentClient,
            cache: cache
        )
        let lifecycleController = MobileConnectionLifecycleController(store: store)
        let approvalsHTTPClient = HubApprovalsHTTPClient(credentialStore: credentialStore)
        #if canImport(ActivityKit)
        let liveActivityController: any LiveActivityControlling = ActivityKitLiveActivityController()
        #else
        let liveActivityController: any LiveActivityControlling = NoOpLiveActivityController()
        #endif
        let apnsCoordinator = ApnsNotificationCoordinator(
            store: store,
            httpClient: approvalsHTTPClient,
            notificationCenter: UserNotificationCenterAdapter(),
            liveActivityController: liveActivityController
        )
        let iosModel = KotoIOSModel(
            store: store,
            lifecycleController: lifecycleController,
            apnsCoordinator: apnsCoordinator
        )
        KotoIOSApnsBridgeRegistry.shared.attach(apnsCoordinator)
        _model = State(initialValue: iosModel)
    }

    var body: some Scene {
        WindowGroup {
            KotoIOSRootView(model: model)
                .preferredColorScheme(appearance.scheme)
                .onOpenURL { url in
                    model.handleIncomingURL(url)
                }
                .onReceive(NotificationCenter.default.publisher(for: UIApplication.didReceiveMemoryWarningNotification)) { _ in
                    model.store.releaseRecentSessions()
                }
                .onChange(of: model.retiredQuestions) { _, retired in
                    for key in retired {
                        model.questionCards.removeValue(forKey: key)
                        model.runtimeRequestErrorById.removeValue(forKey: key.requestId)
                    }
                }
                .onChange(of: scenePhase) { _, newPhase in
                    if newPhase == .background { model.store.releaseRecentSessions() }
                    model.handleScenePhaseChange(Self.mapScenePhase(newPhase))
                }
                .task {
                    model.startIfNeeded()
                }
        }
    }

    private static func mapScenePhase(_ phase: ScenePhase) -> MobileScenePhase {
        switch phase {
        case .active:
            return .active
        case .inactive:
            return .inactive
        case .background:
            return .background
        @unknown default:
            return .inactive
        }
    }

    private static func openPersistentCache() -> KotoCacheDatabase? {
        if let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            let dbURL = appSupport
                .appendingPathComponent("KotoIOS", isDirectory: true)
                .appendingPathComponent("cache.sqlite", isDirectory: false)
            if let db = try? KotoCacheDatabase(path: dbURL.path) {
                return db
            }
        }
        return try? KotoCacheDatabase(inMemory: true)
    }
}
