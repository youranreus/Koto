import CoreGraphics
import Foundation
import Testing
@testable import KotoDesign

@Test func projectInfoLayoutPolicySelectsInlineOrPopoverAndClampsHeight() {
    #expect(KotoProjectInfoLayoutPolicy.panelWidth >= 280)
    #expect(KotoProjectInfoLayoutPolicy.panelWidth <= 288)
    #expect(KotoProjectInfoLayoutPolicy.rowHeight == 32)

    // Wide canvas with Diff closed -> inline docked card
    #expect(
        KotoProjectInfoLayoutPolicy.presentationMode(canvasWidth: 952, isDiffSidebarOpen: false)
            == .inline
    )
    // Minimum window width (960 - 268 sidebar = 692 canvas) -> popover
    #expect(
        KotoProjectInfoLayoutPolicy.presentationMode(canvasWidth: 692, isDiffSidebarOpen: false)
            == .popover
    )
    // Wide canvas with Diff sidebar open -> always popover
    #expect(
        KotoProjectInfoLayoutPolicy.presentationMode(canvasWidth: 1200, isDiffSidebarOpen: true)
            == .popover
    )

    // Minimum window height (640pt) with 136pt composer reservation:
    // top(56) + panelHeight + bottomGap(16) + composer(136) <= 640 -> max 432pt
    let smallWindowMax = KotoProjectInfoLayoutPolicy.maxPanelHeight(
        canvasHeight: 640,
        composerReservedHeight: 136
    )
    #expect(smallWindowMax == 432)
    #expect(KotoProjectInfoLayoutPolicy.topHeaderClearance + smallWindowMax + 136 <= 640)

    // Very short height still respects safe positive floor
    let tinyMax = KotoProjectInfoLayoutPolicy.maxPanelHeight(
        canvasHeight: 260,
        composerReservedHeight: 140
    )
    #expect(tinyMax >= 120)

    // Metrics subscription requires panel open + monitoring enabled + online
    #expect(
        KotoProjectInfoLayoutPolicy.shouldSubscribeMachineMetrics(
            isPanelOpen: true,
            isMonitoringEnabled: true,
            isReadOnly: false
        ) == true
    )
    #expect(
        KotoProjectInfoLayoutPolicy.shouldSubscribeMachineMetrics(
            isPanelOpen: false,
            isMonitoringEnabled: true,
            isReadOnly: false
        ) == false
    )
    #expect(
        KotoProjectInfoLayoutPolicy.shouldSubscribeMachineMetrics(
            isPanelOpen: true,
            isMonitoringEnabled: false,
            isReadOnly: false
        ) == false
    )
    #expect(
        KotoProjectInfoLayoutPolicy.shouldSubscribeMachineMetrics(
            isPanelOpen: true,
            isMonitoringEnabled: true,
            isReadOnly: true
        ) == false
    )

    // Commit row is disabled when 0 changes or read-only
    #expect(
        KotoProjectInfoLayoutPolicy.canExpandCommitForm(
            changedFileCount: 0,
            additions: 0,
            deletions: 0,
            isReadOnly: false
        ) == false
    )
    #expect(
        KotoProjectInfoLayoutPolicy.canExpandCommitForm(
            changedFileCount: 2,
            additions: 14,
            deletions: 3,
            isReadOnly: false
        ) == true
    )
    #expect(
        KotoProjectInfoLayoutPolicy.canExpandCommitForm(
            changedFileCount: 2,
            additions: 14,
            deletions: 3,
            isReadOnly: true
        ) == false
    )
}

@MainActor
@Test func externalEditorCatalogCachesProbeAndResolvesDefaultPreference() {
    @MainActor final class ProbeBox {
        var probeCalls = 0
        var installedSet: Set<KotoExternalEditorId> = [.vscode, .zed]
    }
    let box = ProbeBox()

    let catalog = KotoCachedExternalEditorCatalog { editor in
        box.probeCalls += 1
        guard box.installedSet.contains(editor) else { return nil }
        return URL(fileURLWithPath: "/Applications/\(editor.displayName).app")
    }

    // First read probes once per non-Finder editor (cursor, vscode, zed, xcode = 4 probes)
    let first = catalog.installedEditors
    #expect(first == [.vscode, .zed, .finder])
    let initialProbeCount = box.probeCalls
    #expect(initialProbeCount == 4)

    // Subsequent reads & URL lookups MUST hit cache with zero additional probes
    _ = catalog.installedEditors
    _ = catalog.menuEditors
    _ = catalog.applicationURL(for: .vscode)
    _ = catalog.resolveDefaultEditor(preferredId: .zed)
    #expect(box.probeCalls == initialProbeCount)

    // Preference resolution: installed preferred wins
    #expect(catalog.resolveDefaultEditor(preferredId: .zed) == .zed)
    // Preference resolution: uninstalled preferred falls back to first installed code editor
    #expect(catalog.resolveDefaultEditor(preferredId: .cursor) == .vscode)
    // Menu editors exclude Finder when code editors exist
    #expect(catalog.menuEditors == [.vscode, .zed])

    // Explicit refresh re-probes and reflects newly installed / uninstalled editors
    box.installedSet = []
    catalog.refresh()
    #expect(box.probeCalls == initialProbeCount * 2)
    #expect(catalog.installedEditors == [.finder])
    #expect(catalog.menuEditors == [.finder])
    #expect(catalog.resolveDefaultEditor(preferredId: .vscode) == .finder)
}

@Test func bundledExternalEditorBrandIconsExistAndLoad() throws {
    let cases: [(KotoExternalEditorId, String, Bool)] = [
        (.cursor, "editor-cursor", true),
        (.vscode, "editor-vscode", false),
        (.zed, "editor-zed", true),
    ]

    for (editor, expectedAsset, expectedTemplate) in cases {
        #expect(editor.brandAssetName == expectedAsset)
        #expect(editor.usesTemplateRendering == expectedTemplate)

        let url = try #require(KotoExternalEditorId.brandImageURL(for: editor))
        let data = try Data(contentsOf: url)
        #expect(data.count > 100)
        // Verify PNG magic header (\x89PNG)
        #expect(Array(data.prefix(4)) == [0x89, 0x50, 0x4E, 0x47])
    }

    #expect(KotoExternalEditorId.brandImageURL(for: .finder) == nil)
    #expect(KotoExternalEditorId.brandImageURL(for: .xcode) == nil)
}
