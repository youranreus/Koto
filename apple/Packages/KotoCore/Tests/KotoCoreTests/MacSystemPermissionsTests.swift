import Foundation
import Testing
@testable import KotoCore

@Suite("macOS System Permissions Probe")
struct MacSystemPermissionsTests {
    @Test func mapsAppleEventAutomationOSStatusCodesAccurately() {
        #expect(MacSystemPermissionsProbe.mapAutomationStatus(0) == .granted)
        #expect(MacSystemPermissionsProbe.mapAutomationStatus(-1743) == .denied)
        #expect(MacSystemPermissionsProbe.mapAutomationStatus(-1744) == .notDetermined)
        #expect(MacSystemPermissionsProbe.mapAutomationStatus(-600) == .notDetermined)
    }

    @Test func deepLinksPointToExpectedSystemSettingsPanes() {
        #expect(MacSystemPermissionDeepLink.fullDiskAccess.contains("Privacy_AllFiles"))
        #expect(MacSystemPermissionDeepLink.automation.contains("Privacy_Automation"))
    }
}
