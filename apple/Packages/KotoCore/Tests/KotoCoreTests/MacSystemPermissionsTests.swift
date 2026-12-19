import Foundation
import Testing
@testable import KotoCore

@Suite("macOS System Permissions Probe")
struct MacSystemPermissionsTests {
    @Test func deepLinksPointToExpectedSystemSettingsPanes() {
        #expect(MacSystemPermissionDeepLink.fullDiskAccess.contains("Privacy_AllFiles"))
    }
}
