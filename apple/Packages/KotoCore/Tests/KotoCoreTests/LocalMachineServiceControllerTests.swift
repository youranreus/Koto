import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

private final class FakeServiceBackend: LocalMachineServiceBackend, @unchecked Sendable {
    var currentStatus: LocalMachineBackendStatus = .notRegistered
    var registerCount = 0
    var unregisterCount = 0
    var openedSettingsCount = 0
    var onRegister: (() -> Void)?
    var onUnregister: (() -> Void)?

    func status() -> LocalMachineBackendStatus {
        currentStatus
    }

    func register() throws {
        registerCount += 1
        currentStatus = .enabled
        onRegister?()
    }

    func unregister() async throws {
        unregisterCount += 1
        currentStatus = .notRegistered
        onUnregister?()
    }

    func openSystemSettingsLoginItems() {
        openedSettingsCount += 1
    }
}

private final class FakeEnvironmentProbe: LocalMachineEnvironmentProbe, @unchecked Sendable {
    var hasEmbeddedPayload: Bool = true
    var embeddedCLIBinaryPath: String? = "/Applications/KotoMac.app/Contents/Helpers/koto-machine/bin/koto-machine"
    var isInstalledInApplications: Bool = true
    var appBundlePath: String = "/Applications/KotoMac.app"
    var userdataDirectoryURL: URL = URL(fileURLWithPath: "/tmp/koto-test-userdata", isDirectory: true)
    var alivePids: Set<Int> = []
    var discovery: KotoDaemonDiscoveryInfo?
    var stoppedExternalCLICount = 0
    var removedUserdataCount = 0
    var onStopExternalCLI: (() -> Void)?

    func isProcessAlive(pid: Int) -> Bool {
        alivePids.contains(pid)
    }

    func readDiscovery() -> KotoDaemonDiscoveryInfo? {
        discovery
    }

    func stopExternalCLIService() async throws {
        stoppedExternalCLICount += 1
        onStopExternalCLI?()
    }

    func removeUserdataDirectory() throws {
        removedUserdataCount += 1
        discovery = nil
    }
}

private final class FakeCLISymlinkManager: LocalMachineCLISymlinkManager, @unchecked Sendable {
    let symlinkPath = "/Users/tester/.local/bin/koto-machine"
    var installedTarget: String?

    func isInstalled(pointingTo target: String) -> Bool {
        installedTarget == target
    }

    func install(target: String) throws {
        installedTarget = target
    }

    func uninstall() throws {
        installedTarget = nil
    }
}

private final class InMemoryPreferenceStore: LocalMachinePreferenceStore, @unchecked Sendable {
    var isLocalMachineEnabled: Bool = true
    var showMenuBarStatusItem: Bool = false
    var hasShownBackgroundQuitNotice: Bool = false
}

private func makeDiscovery(
    pid: Int = 4242,
    managedBy: KotoDaemonManagedBy? = .app,
    version: String? = "1.0.0",
    executablePath: String? = "/Applications/KotoMac.app/Contents/Helpers/koto-machine/koto-machine-launcher"
) -> KotoDaemonDiscoveryInfo {
    KotoDaemonDiscoveryInfo(
        ownerId: "owner-1",
        machineId: "machine-1",
        pid: pid,
        host: "127.0.0.1",
        port: 49152,
        wsUrl: "ws://127.0.0.1:49152/ws",
        loopbackToken: "tok-123",
        epochId: "epoch-1",
        protocolVersion: 1,
        startedAt: "2026-12-12T12:00:00.000Z",
        managedBy: managedBy,
        executablePath: executablePath,
        version: version
    )
}

@Suite("LocalMachineServiceController")
struct LocalMachineServiceControllerTests {
    @Test("Gently reuses healthy external CLI daemon without registering SMAppService")
    @MainActor
    func reusesExternalCLIDaemon() async {
        let backend = FakeServiceBackend()
        let probe = FakeEnvironmentProbe()
        probe.alivePids = [8888]
        probe.discovery = makeDiscovery(
            pid: 8888,
            managedBy: .cli,
            version: "1.0.0",
            executablePath: "/Users/tester/.koto/bin/koto-machine"
        )
        let symlinks = FakeCLISymlinkManager()
        let prefs = InMemoryPreferenceStore()

        let controller = LocalMachineServiceController(
            backend: backend,
            probe: probe,
            symlinkManager: symlinks,
            preferences: prefs,
            pollIntervalNanoseconds: 1_000_000,
            takeoverWaitAttempts: 2
        )

        let snap = await controller.enableLocalMachine()
        #expect(snap.state == .externalCLI(version: "1.0.0", executablePath: "/Users/tester/.koto/bin/koto-machine"))
        #expect(backend.registerCount == 0)
    }

    @Test("Takes over external CLI daemon gracefully and registers SMAppService")
    @MainActor
    func takesOverExternalCLIDaemon() async {
        let backend = FakeServiceBackend()
        let probe = FakeEnvironmentProbe()
        probe.alivePids = [8888]
        probe.discovery = makeDiscovery(pid: 8888, managedBy: .cli)
        probe.onStopExternalCLI = {
            probe.alivePids.remove(8888)
            probe.discovery = nil
        }
        backend.onRegister = {
            probe.alivePids.insert(9999)
            probe.discovery = makeDiscovery(pid: 9999, managedBy: .app, version: "1.0.0")
        }
        let symlinks = FakeCLISymlinkManager()
        let prefs = InMemoryPreferenceStore()

        let controller = LocalMachineServiceController(
            backend: backend,
            probe: probe,
            symlinkManager: symlinks,
            preferences: prefs,
            pollIntervalNanoseconds: 1_000_000,
            takeoverWaitAttempts: 3
        )

        final class FlagBox: @unchecked Sendable { var value = false }
        let shutdownCalled = FlagBox()
        let snap = await controller.takeOverExternalCLI {
            shutdownCalled.value = true
            return KotoMachineShutdownResult(accepted: true, activeTurnCount: 0)
        }
        #expect(shutdownCalled.value)
        #expect(probe.stoppedExternalCLICount == 1)
        #expect(backend.registerCount == 1)
        #expect(snap.state == .appManagedRunning(version: "1.0.0"))
    }

    @Test("Disabling local machine unregisters SMAppService while preserving userdata")
    @MainActor
    func disablePreservesUserdata() async {
        let backend = FakeServiceBackend()
        backend.currentStatus = .enabled
        let probe = FakeEnvironmentProbe()
        probe.alivePids = [4242]
        probe.discovery = makeDiscovery(pid: 4242, managedBy: .app)
        backend.onUnregister = {
            probe.alivePids.remove(4242)
            probe.discovery = nil
        }
        let controller = LocalMachineServiceController(
            backend: backend,
            probe: probe,
            symlinkManager: FakeCLISymlinkManager(),
            preferences: InMemoryPreferenceStore(),
            pollIntervalNanoseconds: 1_000_000,
            takeoverWaitAttempts: 2
        )

        let snap = await controller.disableLocalMachine {
            KotoMachineShutdownResult(accepted: true, activeTurnCount: 0)
        }
        #expect(snap.state == .disabled)
        #expect(snap.preferenceEnabled == false)
        #expect(backend.unregisterCount == 1)
        #expect(probe.removedUserdataCount == 0)
    }

    @Test("Requires moving KotoMac.app to /Applications when running from Downloads")
    @MainActor
    func requiresApplicationsDirectory() async {
        let backend = FakeServiceBackend()
        let probe = FakeEnvironmentProbe()
        probe.isInstalledInApplications = false
        probe.appBundlePath = "/Users/tester/Downloads/KotoMac.app"

        let controller = LocalMachineServiceController(
            backend: backend,
            probe: probe,
            symlinkManager: FakeCLISymlinkManager(),
            preferences: InMemoryPreferenceStore(),
            pollIntervalNanoseconds: 1_000_000,
            takeoverWaitAttempts: 2
        )

        let snap = await controller.enableLocalMachine()
        #expect(snap.state == .needsMoveToApplications(currentBundlePath: "/Users/tester/Downloads/KotoMac.app"))
        #expect(backend.registerCount == 0)
    }

    @Test("Falls back cleanly in zero-Node Xcode debug builds without embedded payload")
    @MainActor
    func debugBuildFallback() async {
        let backend = FakeServiceBackend()
        let probe = FakeEnvironmentProbe()
        probe.hasEmbeddedPayload = false
        probe.embeddedCLIBinaryPath = nil

        let controller = LocalMachineServiceController(
            backend: backend,
            probe: probe,
            symlinkManager: FakeCLISymlinkManager(),
            preferences: InMemoryPreferenceStore(),
            pollIntervalNanoseconds: 1_000_000,
            takeoverWaitAttempts: 2
        )

        let snap = await controller.enableLocalMachine()
        #expect(snap.state == .unavailableInDevelopmentBuild)
        #expect(snap.hasEmbeddedPayload == false)
    }

    @Test("Installs and uninstalls optional CLI symlink and supports explicit userdata reset")
    @MainActor
    func cliSymlinkAndExplicitReset() async throws {
        let backend = FakeServiceBackend()
        backend.currentStatus = .enabled
        let probe = FakeEnvironmentProbe()
        probe.alivePids = [4242]
        probe.discovery = makeDiscovery(pid: 4242, managedBy: .app)
        backend.onUnregister = {
            probe.alivePids.remove(4242)
            probe.discovery = nil
        }
        let symlinks = FakeCLISymlinkManager()
        let controller = LocalMachineServiceController(
            backend: backend,
            probe: probe,
            symlinkManager: symlinks,
            preferences: InMemoryPreferenceStore(),
            pollIntervalNanoseconds: 1_000_000,
            takeoverWaitAttempts: 2
        )

        let installed = try controller.installCLISymlink()
        #expect(installed.cliSymlinkInstalled == true)

        let uninstalled = try controller.uninstallCLISymlink()
        #expect(uninstalled.cliSymlinkInstalled == false)

        let reset = try await controller.resetLocalMachineData()
        #expect(probe.removedUserdataCount == 1)
        #expect(reset.state == .disabled)
    }
}
