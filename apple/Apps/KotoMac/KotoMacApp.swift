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
        alert.messageText = "本机后台服务将继续运行"
        let assistantName = model.assistantDisplayName
        if model.hasActiveLocalCodingSessions {
            alert.informativeText = "退出 Koto 窗口不会中断正在进行的会话，iOS 端与\(assistantName)仍可正常访问本机。如需停止本机服务，可在「设置 → 通用」中关闭本机后台服务。"
        } else {
            alert.informativeText = "退出 Koto 后，本机后台服务仍会保持在线，以便 iOS 端与\(assistantName)随时连接。"
        }
        alert.addButton(withTitle: "退出 Koto")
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
                .frame(minWidth: KotoSettingsModalView.minimumWidth + 48, minHeight: 684)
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
        .windowResizability(.contentMinSize)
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
                Button("新建会话") {
                    workbenchModel.beginNewSession()
                }
                .keyboardShortcut("n", modifiers: .command)
                .disabled(workbenchModel.isWorkbenchModalBlockingShortcuts)
            }

            CommandMenu("工作台") {
                Button("搜索会话…") {
                    if workbenchModel.isSessionSearchPresented {
                        workbenchModel.dismissSessionSearch()
                    } else {
                        workbenchModel.openSessionSearch()
                    }
                }
                .keyboardShortcut("k", modifiers: .command)
                .disabled(workbenchModel.isOnboardingPresented || workbenchModel.isSettingsPresented)

                Button("切换到\(workbenchModel.assistantDisplayName)") {
                    workbenchModel.selectMindView()
                }
                .keyboardShortcut("1", modifiers: .command)
                .disabled(workbenchModel.isWorkbenchModalBlockingShortcuts)

                Button("切换全屏任务看板") {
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

                Button("文件") {
                    workbenchModel.showWorkbenchTab(.file(nil))
                }
                .keyboardShortcut("e", modifiers: [.command, .shift])
                .disabled(!workbenchModel.hasActiveCodingSessionForShortcuts)

                Button("终端") {
                    workbenchModel.toggleTerminalDrawer()
                }
                .keyboardShortcut("j", modifiers: .command)
                .disabled(!workbenchModel.hasActiveCodingSessionForShortcuts || !workbenchModel.canShowTerminalForSelectedSession)

                Button("变更审阅") {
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
                    ? "本机后台服务运行中"
                    : "本机后台服务未运行"
            )
            Divider()
            Button("打开 Koto") {
                NSApp.activate(ignoringOtherApps: true)
            }
            Button("隐藏菜单栏图标") {
                workbenchModel.setShowMenuBarStatusItem(false)
            }
            Divider()
            Button("退出 Koto") {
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
