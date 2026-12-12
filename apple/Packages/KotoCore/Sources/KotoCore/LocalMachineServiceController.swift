import Foundation
import KotoProtocol
#if os(macOS)
import AppKit
import Darwin
import ServiceManagement
#endif

public enum LocalMachineBackendStatus: Sendable, Equatable {
    case notRegistered
    case enabled
    case requiresApproval
    case notFound
}

public enum LocalMachineServiceState: Sendable, Equatable {
    case disabled
    case externalCLI(version: String?, executablePath: String?)
    case appManagedRunning(version: String?)
    case appManagedStarting
    case requiresApproval
    case needsMoveToApplications(currentBundlePath: String)
    case unavailableInDevelopmentBuild
    case draining(activeTurnCount: Int)
    case error(String)

    public var isLocalMachineAvailable: Bool {
        switch self {
        case .externalCLI, .appManagedRunning:
            return true
        case .disabled, .appManagedStarting, .requiresApproval, .needsMoveToApplications,
             .unavailableInDevelopmentBuild, .draining, .error:
            return false
        }
    }

    public var isExternalCLI: Bool {
        if case .externalCLI = self {
            return true
        }
        return false
    }

    public var isAppManaged: Bool {
        switch self {
        case .appManagedRunning, .appManagedStarting, .requiresApproval:
            return true
        case .disabled, .externalCLI, .needsMoveToApplications,
             .unavailableInDevelopmentBuild, .draining, .error:
            return false
        }
    }
}

public struct LocalMachineServiceSnapshot: Sendable, Equatable {
    public let state: LocalMachineServiceState
    public let preferenceEnabled: Bool
    public let hasEmbeddedPayload: Bool
    public let cliSymlinkInstalled: Bool
    public let cliSymlinkPath: String
    public let userdataDirectoryPath: String

    public init(
        state: LocalMachineServiceState,
        preferenceEnabled: Bool,
        hasEmbeddedPayload: Bool,
        cliSymlinkInstalled: Bool,
        cliSymlinkPath: String,
        userdataDirectoryPath: String
    ) {
        self.state = state
        self.preferenceEnabled = preferenceEnabled
        self.hasEmbeddedPayload = hasEmbeddedPayload
        self.cliSymlinkInstalled = cliSymlinkInstalled
        self.cliSymlinkPath = cliSymlinkPath
        self.userdataDirectoryPath = userdataDirectoryPath
    }
}

public protocol LocalMachineServiceBackend: Sendable {
    func status() -> LocalMachineBackendStatus
    func register() throws
    func unregister() async throws
    func openSystemSettingsLoginItems()
}

public protocol LocalMachineEnvironmentProbe: Sendable {
    var hasEmbeddedPayload: Bool { get }
    var embeddedCLIBinaryPath: String? { get }
    var isInstalledInApplications: Bool { get }
    var appBundlePath: String { get }
    var userdataDirectoryURL: URL { get }
    func isProcessAlive(pid: Int) -> Bool
    func readDiscovery() -> KotoDaemonDiscoveryInfo?
    func stopExternalCLIService() async throws
    func removeUserdataDirectory() throws
}

public protocol LocalMachineCLISymlinkManager: Sendable {
    var symlinkPath: String { get }
    func isInstalled(pointingTo target: String) -> Bool
    func install(target: String) throws
    func uninstall() throws
}

public protocol LocalMachinePreferenceStore: Sendable {
    var isLocalMachineEnabled: Bool { get set }
    var showMenuBarStatusItem: Bool { get set }
    var hasShownBackgroundQuitNotice: Bool { get set }
}

public final class UserDefaultsLocalMachinePreferenceStore: LocalMachinePreferenceStore, @unchecked Sendable {
    private let defaults: UserDefaults
    private let lock = NSLock()

    public static let localMachineEnabledKey = "dev.koto.mac.localMachineEnabled"
    public static let showMenuBarStatusItemKey = "dev.koto.mac.showMenuBarStatusItem"
    public static let hasShownBackgroundQuitNoticeKey = "dev.koto.mac.hasShownBackgroundQuitNotice"

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    public var isLocalMachineEnabled: Bool {
        get {
            lock.withLock {
                if defaults.object(forKey: Self.localMachineEnabledKey) == nil {
                    return true
                }
                return defaults.bool(forKey: Self.localMachineEnabledKey)
            }
        }
        set {
            lock.withLock {
                defaults.set(newValue, forKey: Self.localMachineEnabledKey)
            }
        }
    }

    public var showMenuBarStatusItem: Bool {
        get {
            lock.withLock {
                defaults.bool(forKey: Self.showMenuBarStatusItemKey)
            }
        }
        set {
            lock.withLock {
                defaults.set(newValue, forKey: Self.showMenuBarStatusItemKey)
            }
        }
    }

    public var hasShownBackgroundQuitNotice: Bool {
        get {
            lock.withLock {
                defaults.bool(forKey: Self.hasShownBackgroundQuitNoticeKey)
            }
        }
        set {
            lock.withLock {
                defaults.set(newValue, forKey: Self.hasShownBackgroundQuitNoticeKey)
            }
        }
    }
}

public struct FileLocalMachineCLISymlinkManager: LocalMachineCLISymlinkManager, Sendable {
    public let symlinkURL: URL

    public init(homeDirectory: URL = URL.homeDirectory) {
        self.symlinkURL = homeDirectory
            .appendingPathComponent(".local", isDirectory: true)
            .appendingPathComponent("bin", isDirectory: true)
            .appendingPathComponent("koto-machine", isDirectory: false)
    }

    public init(symlinkURL: URL) {
        self.symlinkURL = symlinkURL
    }

    public var symlinkPath: String {
        symlinkURL.path
    }

    public func isInstalled(pointingTo target: String) -> Bool {
        guard let dest = try? FileManager.default.destinationOfSymbolicLink(atPath: symlinkURL.path) else {
            return false
        }
        return URL(fileURLWithPath: dest).standardizedFileURL.path == URL(fileURLWithPath: target).standardizedFileURL.path
    }

    public func install(target: String) throws {
        let fm = FileManager.default
        let binDir = symlinkURL.deletingLastPathComponent()
        try fm.createDirectory(at: binDir, withIntermediateDirectories: true)
        if fm.fileExists(atPath: symlinkURL.path) || (try? fm.attributesOfItem(atPath: symlinkURL.path)) != nil {
            try fm.removeItem(at: symlinkURL)
        }
        try fm.createSymbolicLink(atPath: symlinkURL.path, withDestinationPath: target)
    }

    public func uninstall() throws {
        let fm = FileManager.default
        if fm.fileExists(atPath: symlinkURL.path) || (try? fm.attributesOfItem(atPath: symlinkURL.path)) != nil {
            try fm.removeItem(at: symlinkURL)
        }
    }
}

#if os(macOS)
public struct SMAppServiceMachineBackend: LocalMachineServiceBackend, Sendable {
    public static let defaultPlistName = "dev.koto.machine.plist"
    public let plistName: String

    public init(plistName: String = Self.defaultPlistName) {
        self.plistName = plistName
    }

    public func status() -> LocalMachineBackendStatus {
        let service = SMAppService.agent(plistName: plistName)
        switch service.status {
        case .notRegistered:
            return .notRegistered
        case .enabled:
            return .enabled
        case .requiresApproval:
            return .requiresApproval
        case .notFound:
            return .notFound
        @unknown default:
            return .notFound
        }
    }

    public func register() throws {
        let service = SMAppService.agent(plistName: plistName)
        try service.register()
    }

    public func unregister() async throws {
        let service = SMAppService.agent(plistName: plistName)
        try await service.unregister()
    }

    public func openSystemSettingsLoginItems() {
        SMAppService.openSystemSettingsLoginItems()
    }
}

public struct LiveLocalMachineEnvironmentProbe: LocalMachineEnvironmentProbe, Sendable {
    public let bundleURL: URL
    public let homeDirectory: URL
    public let discoveryReader: FileDaemonDiscoveryReader

    public init(
        bundleURL: URL = Bundle.main.bundleURL,
        homeDirectory: URL = URL.homeDirectory,
        kotoHomePath: String? = ProcessInfo.processInfo.environment["KOTO_HOME"]
    ) {
        self.bundleURL = bundleURL
        self.homeDirectory = homeDirectory
        let baseURL: URL
        if let kotoHomePath, !kotoHomePath.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            baseURL = URL(fileURLWithPath: kotoHomePath, isDirectory: true)
        } else {
            baseURL = homeDirectory.appendingPathComponent(".koto", isDirectory: true)
        }
        let daemonURL = baseURL
            .appendingPathComponent("userdata", isDirectory: true)
            .appendingPathComponent("daemon.json", isDirectory: false)
        self.discoveryReader = FileDaemonDiscoveryReader(daemonJSONURL: daemonURL)
    }

    public var hasEmbeddedPayload: Bool {
        let launcherURL = bundleURL
            .appendingPathComponent("Contents/Resources/koto-machine/koto-machine-launcher")
        let plistURL = bundleURL
            .appendingPathComponent("Contents/Library/LaunchAgents/\(SMAppServiceMachineBackend.defaultPlistName)")
        let fm = FileManager.default
        return fm.isExecutableFile(atPath: launcherURL.path) && fm.fileExists(atPath: plistURL.path)
    }

    public var embeddedCLIBinaryPath: String? {
        let cliURL = bundleURL.appendingPathComponent("Contents/Resources/koto-machine/bin/koto-machine")
        return FileManager.default.isExecutableFile(atPath: cliURL.path) ? cliURL.path : nil
    }

    public var isInstalledInApplications: Bool {
        let path = bundleURL.standardizedFileURL.path
        let userApps = homeDirectory.appendingPathComponent("Applications", isDirectory: true).standardizedFileURL.path
        return path.hasPrefix("/Applications/") || path.hasPrefix(userApps + "/")
    }

    public var appBundlePath: String {
        bundleURL.standardizedFileURL.path
    }

    public var userdataDirectoryURL: URL {
        discoveryReader.daemonJSONURL.deletingLastPathComponent()
    }

    public func isProcessAlive(pid: Int) -> Bool {
        guard pid > 0 else { return false }
        let result = kill(pid_t(pid), 0)
        if result == 0 { return true }
        return errno == EPERM
    }

    public func readDiscovery() -> KotoDaemonDiscoveryInfo? {
        try? discoveryReader.readEndpoint().discovery
    }

    public func stopExternalCLIService() async throws {
        let plistURL = homeDirectory
            .appendingPathComponent("Library/LaunchAgents/dev.koto.machine.service.plist")
        guard FileManager.default.fileExists(atPath: plistURL.path) else {
            return
        }
        let uid = getuid()
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        process.arguments = ["bootout", "gui/\(uid)", plistURL.path]
        process.standardOutput = Pipe()
        process.standardError = Pipe()
        try process.run()
        process.waitUntilExit()
    }

    public func removeUserdataDirectory() throws {
        let fm = FileManager.default
        if fm.fileExists(atPath: userdataDirectoryURL.path) {
            try fm.removeItem(at: userdataDirectoryURL)
        }
    }
}
#endif

@MainActor
public final class LocalMachineServiceController {
    public typealias GracefulShutdownHandler = @Sendable () async throws -> KotoMachineShutdownResult?

    private let backend: any LocalMachineServiceBackend
    private let probe: any LocalMachineEnvironmentProbe
    private let symlinkManager: any LocalMachineCLISymlinkManager
    private var preferences: any LocalMachinePreferenceStore
    private let pollIntervalNanoseconds: UInt64
    private let takeoverWaitAttempts: Int

    public private(set) var snapshot: LocalMachineServiceSnapshot

    public init(
        backend: any LocalMachineServiceBackend,
        probe: any LocalMachineEnvironmentProbe,
        symlinkManager: any LocalMachineCLISymlinkManager,
        preferences: any LocalMachinePreferenceStore,
        pollIntervalNanoseconds: UInt64 = 150_000_000,
        takeoverWaitAttempts: Int = 20
    ) {
        self.backend = backend
        self.probe = probe
        self.symlinkManager = symlinkManager
        self.preferences = preferences
        self.pollIntervalNanoseconds = pollIntervalNanoseconds
        self.takeoverWaitAttempts = takeoverWaitAttempts
        self.snapshot = LocalMachineServiceSnapshot(
            state: .disabled,
            preferenceEnabled: preferences.isLocalMachineEnabled,
            hasEmbeddedPayload: probe.hasEmbeddedPayload,
            cliSymlinkInstalled: false,
            cliSymlinkPath: symlinkManager.symlinkPath,
            userdataDirectoryPath: probe.userdataDirectoryURL.path
        )
        self.snapshot = computeSnapshot()
    }

    #if os(macOS)
    public convenience init() {
        self.init(
            backend: SMAppServiceMachineBackend(),
            probe: LiveLocalMachineEnvironmentProbe(),
            symlinkManager: FileLocalMachineCLISymlinkManager(),
            preferences: UserDefaultsLocalMachinePreferenceStore()
        )
    }
    #endif

    public var showMenuBarStatusItem: Bool {
        get { preferences.showMenuBarStatusItem }
        set { preferences.showMenuBarStatusItem = newValue }
    }

    public var hasShownBackgroundQuitNotice: Bool {
        get { preferences.hasShownBackgroundQuitNotice }
        set { preferences.hasShownBackgroundQuitNotice = newValue }
    }

    @discardableResult
    public func refresh() -> LocalMachineServiceSnapshot {
        snapshot = computeSnapshot()
        return snapshot
    }

    @discardableResult
    public func enableLocalMachine() async -> LocalMachineServiceSnapshot {
        preferences.isLocalMachineEnabled = true

        // Gentle coexistence: if a healthy external CLI instance is already running, reuse it.
        if let discovery = liveDiscovery(), discovery.managedBy != .app {
            snapshot = makeSnapshot(
                state: .externalCLI(version: discovery.version, executablePath: discovery.executablePath)
            )
            return snapshot
        }

        guard probe.hasEmbeddedPayload else {
            snapshot = makeSnapshot(state: .unavailableInDevelopmentBuild)
            return snapshot
        }

        guard probe.isInstalledInApplications else {
            snapshot = makeSnapshot(state: .needsMoveToApplications(currentBundlePath: probe.appBundlePath))
            return snapshot
        }

        do {
            let status = backend.status()
            if status != .enabled {
                try backend.register()
            }
            snapshot = computeSnapshot()
            if case .appManagedStarting = snapshot.state {
                await waitForDiscoveryReady()
                snapshot = computeSnapshot()
            }
            return snapshot
        } catch {
            snapshot = makeSnapshot(state: .error(error.localizedDescription))
            return snapshot
        }
    }

    @discardableResult
    public func disableLocalMachine(
        gracefulShutdown: GracefulShutdownHandler? = nil
    ) async -> LocalMachineServiceSnapshot {
        preferences.isLocalMachineEnabled = false

        // Only unregister/stop the App-managed SMAppService; preserve ~/.koto/userdata/ and leave external CLI untouched.
        if let discovery = liveDiscovery(), discovery.managedBy == .app {
            if let gracefulShutdown {
                if let res = try? await gracefulShutdown() {
                    snapshot = makeSnapshot(state: .draining(activeTurnCount: res.activeTurnCount))
                }
            }
        }

        if backend.status() == .enabled || backend.status() == .requiresApproval {
            do {
                try await backend.unregister()
            } catch {
                snapshot = makeSnapshot(state: .error(error.localizedDescription))
                return snapshot
            }
        }

        snapshot = computeSnapshot()
        return snapshot
    }

    @discardableResult
    public func takeOverExternalCLI(
        gracefulShutdown: GracefulShutdownHandler? = nil
    ) async -> LocalMachineServiceSnapshot {
        preferences.isLocalMachineEnabled = true

        guard probe.hasEmbeddedPayload else {
            snapshot = makeSnapshot(state: .unavailableInDevelopmentBuild)
            return snapshot
        }

        guard probe.isInstalledInApplications else {
            snapshot = makeSnapshot(state: .needsMoveToApplications(currentBundlePath: probe.appBundlePath))
            return snapshot
        }

        if let gracefulShutdown {
            do {
                if let res = try await gracefulShutdown() {
                    snapshot = makeSnapshot(state: .draining(activeTurnCount: res.activeTurnCount))
                }
            } catch {
                // Continue with launchd bootout even if loopback RPC already closed.
            }
        }

        do {
            try await probe.stopExternalCLIService()
        } catch {
            snapshot = makeSnapshot(state: .error("Failed to stop external CLI service: \(error.localizedDescription)"))
            return snapshot
        }

        await waitForExternalDaemonExit()

        do {
            try backend.register()
            await waitForDiscoveryReady()
            snapshot = computeSnapshot()
            return snapshot
        } catch {
            snapshot = makeSnapshot(state: .error(error.localizedDescription))
            return snapshot
        }
    }

    @discardableResult
    public func prepareForAppUpdate(
        gracefulShutdown: GracefulShutdownHandler
    ) async -> LocalMachineServiceSnapshot {
        do {
            if let res = try await gracefulShutdown() {
                snapshot = makeSnapshot(state: .draining(activeTurnCount: res.activeTurnCount))
            }
            await waitForExternalDaemonExit()
            snapshot = computeSnapshot()
            return snapshot
        } catch {
            snapshot = makeSnapshot(state: .error(error.localizedDescription))
            return snapshot
        }
    }

    public func openSystemSettingsLoginItems() {
        backend.openSystemSettingsLoginItems()
    }

    @discardableResult
    public func installCLISymlink() throws -> LocalMachineServiceSnapshot {
        guard let target = probe.embeddedCLIBinaryPath else {
            throw KotoCoreError.invalidLoopbackDiscovery("Embedded koto-machine CLI binary is unavailable in this build.")
        }
        try symlinkManager.install(target: target)
        snapshot = computeSnapshot()
        return snapshot
    }

    @discardableResult
    public func uninstallCLISymlink() throws -> LocalMachineServiceSnapshot {
        try symlinkManager.uninstall()
        snapshot = computeSnapshot()
        return snapshot
    }

    @discardableResult
    public func resetLocalMachineData(
        gracefulShutdown: GracefulShutdownHandler? = nil
    ) async throws -> LocalMachineServiceSnapshot {
        _ = await disableLocalMachine(gracefulShutdown: gracefulShutdown)
        try await probe.stopExternalCLIService()
        await waitForExternalDaemonExit()
        try probe.removeUserdataDirectory()
        snapshot = computeSnapshot()
        return snapshot
    }

    private func computeSnapshot() -> LocalMachineServiceSnapshot {
        let live = liveDiscovery()

        if !preferences.isLocalMachineEnabled {
            if let live, live.managedBy != .app {
                return makeSnapshot(
                    state: .externalCLI(version: live.version, executablePath: live.executablePath)
                )
            }
            return makeSnapshot(state: .disabled)
        }

        if let live {
            if live.managedBy == .app {
                return makeSnapshot(state: .appManagedRunning(version: live.version))
            }
            return makeSnapshot(
                state: .externalCLI(version: live.version, executablePath: live.executablePath)
            )
        }

        guard probe.hasEmbeddedPayload else {
            return makeSnapshot(state: .unavailableInDevelopmentBuild)
        }

        guard probe.isInstalledInApplications else {
            return makeSnapshot(state: .needsMoveToApplications(currentBundlePath: probe.appBundlePath))
        }

        switch backend.status() {
        case .enabled:
            return makeSnapshot(state: .appManagedStarting)
        case .requiresApproval:
            return makeSnapshot(state: .requiresApproval)
        case .notRegistered, .notFound:
            return makeSnapshot(state: .disabled)
        }
    }

    private func liveDiscovery() -> KotoDaemonDiscoveryInfo? {
        guard let discovery = probe.readDiscovery() else {
            return nil
        }
        guard probe.isProcessAlive(pid: discovery.pid) else {
            return nil
        }
        return discovery
    }

    private func waitForExternalDaemonExit() async {
        for _ in 0..<takeoverWaitAttempts {
            if liveDiscovery() == nil {
                return
            }
            try? await Task.sleep(nanoseconds: pollIntervalNanoseconds)
        }
    }

    private func waitForDiscoveryReady() async {
        for _ in 0..<takeoverWaitAttempts {
            if liveDiscovery() != nil {
                return
            }
            try? await Task.sleep(nanoseconds: pollIntervalNanoseconds)
        }
    }

    private func makeSnapshot(state: LocalMachineServiceState) -> LocalMachineServiceSnapshot {
        let symlinkInstalled: Bool
        if let target = probe.embeddedCLIBinaryPath {
            symlinkInstalled = symlinkManager.isInstalled(pointingTo: target)
        } else {
            symlinkInstalled = false
        }
        return LocalMachineServiceSnapshot(
            state: state,
            preferenceEnabled: preferences.isLocalMachineEnabled,
            hasEmbeddedPayload: probe.hasEmbeddedPayload,
            cliSymlinkInstalled: symlinkInstalled,
            cliSymlinkPath: symlinkManager.symlinkPath,
            userdataDirectoryPath: probe.userdataDirectoryURL.path
        )
    }
}
