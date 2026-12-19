import Foundation

#if os(macOS)
import AppKit
import Darwin
#endif

public enum MacPermissionAuthorizationStatus: String, Sendable, Equatable {
    case granted
    case notDetermined
    case denied
}

public struct MacSystemPermissionsSnapshot: Sendable, Equatable {
    public let fullDiskAccess: MacPermissionAuthorizationStatus

    public init(
        fullDiskAccess: MacPermissionAuthorizationStatus = .notDetermined
    ) {
        self.fullDiskAccess = fullDiskAccess
    }
}

public enum MacSystemPermissionDeepLink: Sendable {
    public static let fullDiskAccess = "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
}

public enum MacSystemPermissionsProbe: Sendable {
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

    public static func snapshot() -> MacSystemPermissionsSnapshot {
        MacSystemPermissionsSnapshot(
            fullDiskAccess: checkFullDiskAccess()
        )
    }

    @MainActor
    public static func openFullDiskAccessSettings() {
        if let url = URL(string: MacSystemPermissionDeepLink.fullDiskAccess) {
            NSWorkspace.shared.open(url)
        }
    }

    @MainActor
    public static func openApplicationsFolder() {
        NSWorkspace.shared.open(URL(fileURLWithPath: "/Applications", isDirectory: true))
    }

    #endif
}
