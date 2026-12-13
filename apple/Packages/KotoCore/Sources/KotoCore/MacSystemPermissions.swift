import Foundation

#if os(macOS)
import AppKit
import ApplicationServices
import Darwin
#endif

public enum MacPermissionAuthorizationStatus: String, Sendable, Equatable {
    case granted
    case notDetermined
    case denied
}

public struct MacSystemPermissionsSnapshot: Sendable, Equatable {
    public let fullDiskAccess: MacPermissionAuthorizationStatus
    public let terminalAutomation: MacPermissionAuthorizationStatus

    public init(
        fullDiskAccess: MacPermissionAuthorizationStatus = .notDetermined,
        terminalAutomation: MacPermissionAuthorizationStatus = .notDetermined
    ) {
        self.fullDiskAccess = fullDiskAccess
        self.terminalAutomation = terminalAutomation
    }
}

public enum MacSystemPermissionDeepLink: Sendable {
    public static let fullDiskAccess = "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
    public static let automation = "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation"
}

public enum MacSystemPermissionsProbe: Sendable {
    public static let terminalBundleIdentifier = "com.apple.Terminal"

    /// Maps `AEDeterminePermissionToAutomateTarget` OSStatus codes to our semantic authorization enum.
    public static func mapAutomationStatus(_ status: OSStatus) -> MacPermissionAuthorizationStatus {
        switch status {
        case 0: // noErr
            return .granted
        case -1743: // errAEEventNotPermitted
            return .denied
        default:
            // -1744 (errAEEventWouldRequireUserConsent), -600 (procNotFound), etc.
            return .notDetermined
        }
    }

    #if os(macOS)
    /// Non-prompting Full Disk Access probe using low-level `open(..., O_RDONLY)` on TCC-protected user files.
    public static func checkFullDiskAccess(homeDirectory: URL = URL.homeDirectory) -> MacPermissionAuthorizationStatus {
        let candidatePaths = [
            homeDirectory
                .appendingPathComponent("Library", isDirectory: true)
                .appendingPathComponent("Application Support", isDirectory: true)
                .appendingPathComponent("com.apple.TCC", isDirectory: true)
                .appendingPathComponent("TCC.db", isDirectory: false)
                .path,
            homeDirectory
                .appendingPathComponent("Library", isDirectory: true)
                .appendingPathComponent("Safari", isDirectory: true)
                .appendingPathComponent("Bookmarks.plist", isDirectory: false)
                .path,
            homeDirectory
                .appendingPathComponent("Library", isDirectory: true)
                .appendingPathComponent("Safari", isDirectory: true)
                .appendingPathComponent("CloudTabs.db", isDirectory: false)
                .path,
            "/Library/Application Support/com.apple.TCC/TCC.db",
        ]

        var sawPermissionDenied = false
        for path in candidatePaths {
            let fd = open(path, O_RDONLY)
            if fd >= 0 {
                close(fd)
                return .granted
            }
            if errno == EPERM || errno == EACCES {
                sawPermissionDenied = true
            }
        }
        return sawPermissionDenied ? .denied : .notDetermined
    }

    /// Checks Automation permission for `com.apple.Terminal` without prompting by default.
    public static func checkTerminalAutomation(promptIfNeeded: Bool = false) -> MacPermissionAuthorizationStatus {
        guard let bundleData = terminalBundleIdentifier.data(using: .utf8) else {
            return .notDetermined
        }
        var targetDesc = AEDesc()
        let createStatus: OSErr = bundleData.withUnsafeBytes { rawBuffer in
            guard let baseAddress = rawBuffer.baseAddress else { return OSErr(paramErr) }
            return AECreateDesc(
                DescType(typeApplicationBundleID),
                baseAddress,
                rawBuffer.count,
                &targetDesc
            )
        }
        guard createStatus == OSErr(noErr) else {
            return .notDetermined
        }
        defer { AEDisposeDesc(&targetDesc) }

        let status = AEDeterminePermissionToAutomateTarget(
            &targetDesc,
            AEEventClass(typeWildCard),
            AEEventID(typeWildCard),
            promptIfNeeded
        )
        return mapAutomationStatus(status)
    }

    public static func snapshot() -> MacSystemPermissionsSnapshot {
        MacSystemPermissionsSnapshot(
            fullDiskAccess: checkFullDiskAccess(),
            terminalAutomation: checkTerminalAutomation(promptIfNeeded: false)
        )
    }

    @MainActor
    public static func openFullDiskAccessSettings() {
        if let url = URL(string: MacSystemPermissionDeepLink.fullDiskAccess) {
            NSWorkspace.shared.open(url)
        }
    }

    @MainActor
    public static func openAutomationSettings() {
        if let url = URL(string: MacSystemPermissionDeepLink.automation) {
            NSWorkspace.shared.open(url)
        }
    }

    @MainActor
    public static func openApplicationsFolder() {
        NSWorkspace.shared.open(URL(fileURLWithPath: "/Applications", isDirectory: true))
    }

    /// Requests Terminal automation consent interactively; falls back to System Settings if already denied or Terminal isn't running.
    @MainActor
    public static func requestTerminalAutomation() async -> MacPermissionAuthorizationStatus {
        // Ensure Terminal.app is launched if needed so macOS can present the Automation consent sheet cleanly
        let isTerminalRunning = !NSRunningApplication.runningApplications(
            withBundleIdentifier: terminalBundleIdentifier
        ).isEmpty

        if !isTerminalRunning,
           let terminalURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: terminalBundleIdentifier) {
            let config = NSWorkspace.OpenConfiguration()
            config.activates = false
            config.hides = true
            _ = try? await NSWorkspace.shared.openApplication(at: terminalURL, configuration: config)
            try? await Task.sleep(for: .milliseconds(250))
        }

        let status = await Task.detached(priority: .userInitiated) {
            checkTerminalAutomation(promptIfNeeded: true)
        }.value

        if status == .denied {
            openAutomationSettings()
        }
        return status
    }
    #endif
}
