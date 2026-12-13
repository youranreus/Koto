import AppKit
import Foundation
import KotoCore
import KotoDesign
import SwiftUI

@MainActor
final class KotoMacAppDelegate: NSObject, NSApplicationDelegate {
    weak var workbenchModel: KotoMacWorkbenchModel?

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let model = workbenchModel, model.shouldShowBackgroundQuitNotice else {
            return .terminateNow
        }

        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = "本机 Machine 将继续在后台运行"
        if model.hasActiveLocalCodingSessions {
            alert.informativeText = "退出 KotoMac 窗口不会中断正在进行的 Coding Session，iOS 端与 Mind 仍可正常访问本机。如需停止本机服务，可在「设置 → 通用」中关闭本机 Machine。"
        } else {
            alert.informativeText = "退出 KotoMac 后，本机 koto-machine 守护进程仍会在后台保持在线，以便 iOS 端与 Mind 随时连接。"
        }
        alert.addButton(withTitle: "退出 KotoMac")
        alert.addButton(withTitle: "取消")

        let response = alert.runModal()
        if response == .alertFirstButtonReturn {
            model.markBackgroundQuitNoticeShown()
            return .terminateNow
        }
        return .terminateCancel
    }
}

@main
struct KotoMacApp: App {
    @NSApplicationDelegateAdaptor(KotoMacAppDelegate.self) private var appDelegate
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
                .onAppear {
                    appDelegate.workbenchModel = workbenchModel
                }
                .onOpenURL { url in
                    workbenchModel.handleIncomingURL(url)
                }
                .handlesExternalEvents(preferring: Set(["*"]), allowing: Set(["*"]))
        }
        .handlesExternalEvents(matching: Set(["*"]))
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1220, height: 780)
        .commands {
            CommandGroup(replacing: .appSettings) {
                Button("设置…") {
                    workbenchModel.toggleSettings()
                }
                .keyboardShortcut(",", modifiers: .command)
                .disabled(workbenchModel.isOnboardingPresented)
            }

            CommandGroup(replacing: .newItem) {
                Button("新建 Coding Session") {
                    workbenchModel.beginNewSession()
                }
                .keyboardShortcut("n", modifiers: .command)
                .disabled(workbenchModel.isWorkbenchModalBlockingShortcuts)
            }

            CommandMenu("工作台") {
                Button("切换到 Mind") {
                    workbenchModel.selectMindView()
                }
                .keyboardShortcut("1", modifiers: .command)
                .disabled(workbenchModel.isWorkbenchModalBlockingShortcuts)

                Button("切换全屏 Task 看板") {
                    if workbenchModel.isKanbanFullscreen {
                        workbenchModel.isKanbanFullscreen = false
                    } else {
                        workbenchModel.selectMindView()
                        workbenchModel.isKanbanFullscreen = true
                    }
                }
                .keyboardShortcut("k", modifiers: [.command, .shift])
                .disabled(workbenchModel.isWorkbenchModalBlockingShortcuts || !workbenchModel.store.isHubConfigured)

                Divider()

                Button("项目与会话信息浮层") {
                    workbenchModel.toggleProjectInfoPopover()
                }
                .keyboardShortcut("i", modifiers: .command)
                .disabled(!workbenchModel.hasActiveCodingSessionForShortcuts)

                Button("底栏交互式终端") {
                    workbenchModel.toggleTerminalDrawer()
                }
                .keyboardShortcut("j", modifiers: .command)
                .disabled(!workbenchModel.hasActiveCodingSessionForShortcuts || !workbenchModel.canShowTerminalForSelectedSession)

                Button("右侧 Diff 审阅岛") {
                    workbenchModel.toggleDiffSidebar()
                }
                .keyboardShortcut("d", modifiers: [.command, .shift])
                .disabled(!workbenchModel.hasActiveCodingSessionForShortcuts)

                Divider()

                Button("刷新工作台") {
                    workbenchModel.refreshWorkbench()
                }
                .keyboardShortcut("r", modifiers: .command)
                .disabled(workbenchModel.isWorkbenchModalBlockingShortcuts)
            }
        }

        MenuBarExtra(
            isInserted: Binding(
                get: { workbenchModel.showMenuBarStatusItem },
                set: { workbenchModel.setShowMenuBarStatusItem($0) }
            )
        ) {
            Text(
                workbenchModel.localMachineSnapshot.state.isLocalMachineAvailable
                    ? "本机 Machine 运行中"
                    : "本机 Machine 未运行"
            )
            Divider()
            Button("打开 KotoMac") {
                NSApp.activate(ignoringOtherApps: true)
            }
            Button("隐藏菜单栏图标") {
                workbenchModel.setShowMenuBarStatusItem(false)
            }
            Divider()
            Button("退出 KotoMac") {
                NSApp.terminate(nil)
            }
        } label: {
            KotoIconImage.swiftUIImage(
                workbenchModel.localMachineSnapshot.state.isLocalMachineAvailable ? .sparkles : .sparklesOff,
                size: KotoDesignTokens.Icon.Size.base
            )
            .accessibilityLabel("Koto")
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
