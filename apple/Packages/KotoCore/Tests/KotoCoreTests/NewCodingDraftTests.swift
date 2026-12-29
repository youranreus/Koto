import Foundation
import Testing
import KotoProtocol
@testable import KotoCore

@MainActor
struct NewCodingDraftTests {
    @Test func fastModeIsLocalToTheSelectedModelAndDraft() {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        draft.target = .init(machine: "mac", project: "p", harness: .codex)
        draft.model = "alpha"
        draft.thinking = "high"
        draft.fastMode = true
        let restored = NewCodingDraft(directory: directory)
        #expect(restored.fastMode)
        #expect(restored.thinking == "high")
        restored.model = "beta"
        #expect(!restored.fastMode)
        restored.model = "alpha"
        #expect(!restored.fastMode)
    }

    @Test func inlineDeletionKeepsOnlyTheOtherSameNamedAttachment() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        draft.target = .init(machine: "mac", project: "p", harness: .codex)
        let files = (0...1).map { n in
            KotoAttachmentImport(filename: "a].png", mime: "image/png") { file in
                try Data([UInt8(n)]).write(to: file)
            }
        }
        _ = await draft.importFiles(files)
        let tags = draft.files.map { DraftAttachmentToken(id: $0.id, filename: $0.filename) }
        draft.text = "甲" + tags[0].markdown + "乙" + tags[1].markdown
        draft.text = "甲乙" + tags[1].markdown
        #expect(draft.files.map(\.id) == [tags[1].id])
        #expect(DraftAttachmentToken.resolved(draft.text, receipts: [tags[1].id: "abc-2"]) ==
                #"甲乙[a\].png](koto-attachment://file/abc-2)"#)
    }

    @Test func batchImportKeepsSixSuccessfulItemsInOrderAcrossAReadFailure() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        draft.target = .init(machine: "mac", project: "p", harness: .codex)
        let items = (0...6).map { n in
            KotoAttachmentImport(filename: "\(n).png", mime: "image/png") { file in
                #expect(draft.importingPhoto)
                if n == 2 { throw CocoaError(.fileReadUnknown) }
                try Data([UInt8(n)]).write(to: file)
            }
        }
        let failed = await draft.importFiles(items)
        #expect(failed == ["2.png"])
        #expect(draft.files.map(\.filename) == ["0.png", "1.png", "3.png", "4.png", "5.png", "6.png"])
        #expect(!draft.importingPhoto)
    }

    @Test func discardDuringBatchReclaimsAllCopiesAndDoesNotReachReplacementDraft() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        let target = NewCodingDraft.Target(machine: "mac", project: "p", harness: .codex)
        draft.target = target
        var copies: [URL] = []
        let items = (0...2).map { n in
            KotoAttachmentImport(filename: "image.png", mime: "image/png") { file in
                copies.append(file)
                try Data([UInt8(n)]).write(to: file)
                if n == 1 {
                    draft.discard()
                    draft.target = target
                }
            }
        }
        _ = await draft.importFiles(items)
        #expect(copies.count == 2)
        #expect(copies.allSatisfy { !FileManager.default.fileExists(atPath: $0.path) })
        #expect(draft.files.isEmpty)
        #expect(!draft.importingPhoto)
    }

    @Test func importedFileRemainsPrivateAndRemovalReclaimsOnlyTheDraftCopy() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let original = directory.appendingPathComponent("photo.png")
        try Data([42]).write(to: original)
        let draft = NewCodingDraft(directory: directory.appendingPathComponent("draft"))
        draft.target = .init(machine: "mac", project: "p", harness: .codex)
        try await draft.importFile(original, mime: "image/png")
        let file = try #require(draft.files.first)
        let copy = try #require(draft.previewURL(file))
        #expect(original != copy)
        try Data([43]).write(to: original)
        #expect(try Data(contentsOf: copy) == Data([42]))
        draft.remove(file)
        #expect(!FileManager.default.fileExists(atPath: copy.path))
        #expect(try Data(contentsOf: original) == Data([43]))
    }

    @Test func discardedPhotoDoesNotJoinTheNextDraftEvenOnTheSameDevice() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        let target = NewCodingDraft.Target(machine: "a", project: "p", harness: .codex)
        draft.target = target
        let photo = try #require(draft.beginPhotoImport())
        #expect(draft.hasContent)
        draft.discard()
        draft.target = target
        #expect(!draft.endPhotoImport(photo))
        #expect(!draft.hasContent)
    }

    @Test func switchingMachinesScopesChoicesAndNeverSubstitutesAnInvalidDraft() {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        #expect(draft.suggestion(for: "a", projects: ["p"], agents: [.codex]).project == "p")
        #expect(draft.suggestion(for: "b", projects: ["q", "r"], agents: [.codex]).project == nil)
        draft.target = .init(machine: "a", project: "p", harness: .codex)
        draft.text = "keep"
        let invalid = draft.suggestion(for: "a", projects: ["q"], agents: [.antigravity])
        #expect(invalid.project == nil)
        #expect(invalid.harness == nil)
        let switched = draft.suggestion(for: "b", projects: ["r"], agents: [.antigravity])
        #expect(switched.project == "r")
        #expect(switched.harness == .antigravity)
        #expect(draft.target?.project == "p")
    }

    @Test func relaunchKeepsInputAndOriginalDestinationUntilExplicitChange() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        draft.target = .init(machine: "a", project: "p", harness: .codex)
        draft.text = "continue"
        draft.mode = .autoAcceptEdits
        try draft.add(Data([42]), filename: "a.png", mime: "image/png", source: .upload)
        let restored = NewCodingDraft(directory: directory)
        #expect(restored.target == draft.target)
        #expect(restored.text == "continue")
        #expect(restored.mode == .autoAcceptEdits)
        let file = try #require(restored.files.first)
        #expect(try restored.bytes(file) == Data([42]))
        #expect(restored.prompt == "continue")
        restored.text = ""
        #expect(restored.prompt == "请查看附件。")
        restored.discard()
        #expect(!NewCodingDraft(directory: directory).hasContent)
        #expect(throws: (any Error).self) { try restored.bytes(file) }
    }
}

private actor DraftUploadProbe {
    var active = 0
    var peak = 0
    var attempts = [String: Int]()
    func accept(_ name: String) async throws {
        active += 1
        peak = max(peak, active)
        attempts[name, default: 0] += 1
        defer { active -= 1 }
        try await Task.sleep(for: .milliseconds(name == "0.png" ? 60 : 10))
        if name == "1.png" && attempts[name] == 1 { throw URLError(.networkConnectionLost) }
    }
}

extension NewCodingDraftTests {
    @Test func preuploadsThreeFilesInOrderAndRetriesOnlyTheFailure() async throws {
        let probe = DraftUploadProbe()
        let transport = MockAttachmentHTTPTransport { request in
            let name = try #require(request.value(forHTTPHeaderField: "X-Koto-Filename"))
            try await probe.accept(name)
            let metadata = KotoAttachmentMetadata(attachmentId: "img-" + String(name.prefix(1)), filename: name, mimeType: "image/png",
                kind: .image, sizeBytes: 1, sha256: String(repeating: "a", count: 64), status: .available,
                createdAt: "2026-12-10T10:00:00.000Z", expiresAt: "2099-01-01T00:00:00.000Z")
            let response = HTTPURLResponse(url: try #require(request.url), statusCode: 201, httpVersion: nil, headerFields: nil)!
            return (try JSONEncoder().encode(KotoAttachmentUploadResponse(attachment: metadata)), response)
        }
        let client = KotoAttachmentClient(discoveryReader: FailingDiscoveryReader(), transport: transport, cacheDirectory: nil)
        let store = KotoStore(router: nil, cache: nil, attachmentClient: client)
        await store.configureHubAttachmentEndpoint(KotoHubAttachmentEndpoint(
            baseURL: URL(string: "https://hub.koto.test")!, bearerToken: "token"))
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let draft = NewCodingDraft(directory: directory)
        draft.target = .init(machine: "target", project: "p", harness: .codex)
        for n in 0..<5 { try draft.add(Data([42]), filename: "\(n).png", mime: "image/png", source: .upload) }
        // Deliberately edit into a different order from the picker and upload queue.
        let tags = draft.files.map { DraftAttachmentToken(id: $0.id, filename: $0.filename).markdown }
        draft.text = "先看 " + [1, 4, 0, 3, 2].map { tags[$0] }.joined(separator: " 再看 ")
        do { try await draft.upload(using: store); Issue.record("expected a partial failure") } catch {}
        #expect(await probe.peak == 3)
        #expect(draft.files.compactMap { $0.metadata?.filename } == ["0.png", "2.png", "3.png", "4.png"])
        #expect(!draft.canSend(using: store))
        try await draft.upload(using: store)
        #expect(await probe.attempts["0.png"] == 1)
        #expect(await probe.attempts["1.png"] == 2)
        #expect(draft.files.compactMap { $0.metadata?.filename } == draft.files.map(\.filename))
        let expected = [1, 4, 0, 3, 2].map { "[\($0).png](koto-attachment://file/img-\($0))" }
        #expect(draft.prompt == "先看 " + expected.joined(separator: " 再看 "))
        draft.target = .init(machine: "other", project: "p", harness: .codex)
        #expect(draft.files.allSatisfy { $0.metadata == nil })
        let previous = await transport.requestCount()
        let outstanding = Task { try await draft.upload(using: store) }
        let deadline = ContinuousClock.now + .seconds(2)
        while await transport.requestCount() == previous, ContinuousClock.now < deadline { await Task.yield() }
        #expect(await transport.requestCount() > previous)
        draft.target = .init(machine: "third", project: "p", harness: .codex)
        draft.target = .init(machine: "other", project: "p", harness: .codex)
        try await outstanding.value
        #expect(draft.files.allSatisfy { $0.metadata == nil })
    }

    @Test func cursorDraftRestrictsModesToAutoAndFullAccessAndBlocksLowCeiling() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = KotoStore(router: nil, cache: nil)
        store.hubConnectionState = .connected(HubConnectedInfo(
            hubId: "hub-1",
            deviceId: "ios-1",
            epochId: "e1",
            protocolVersion: 1,
            peerRole: .hub,
            negotiatedCapabilities: [],
            hubUrl: "https://hub.example.com",
            wsUrl: "wss://hub.example.com/ws"
        ))

        let cursorCapabilities = KotoHarnessCapabilities(
            resumeSession: true,
            loadSession: false,
            listSessions: false,
            cancelTurn: true,
            steerTurn: true,
            requestPermission: false,
            thinkingStream: true,
            planStream: true,
            diffStream: false,
            imageInput: true,
            embeddedContext: true,
            rewindCheckpoint: false,
            availableModes: ["auto", "full-access"],
            supportedRuntimeModes: [.auto, .fullAccess],
            canSwitchRuntimeMode: false,
            requiresCliPath: false
        )
        let cursorEntry = KotoHarnessCatalogEntry(
            harnessId: .cursor,
            displayName: "Grok Build",
            enabled: true,
            status: .ready,
            models: [],
            capabilities: cursorCapabilities
        )
        let catalog = KotoHarnessCatalogSnapshot(
            harnesses: [cursorEntry],
            updatedAt: "2026-12-24T10:00:00Z"
        )

        // Machine ceiling = .fullAccess -> allows only [.auto, .fullAccess]
        let highMachine = KotoMachineState(
            machineId: "mac-high",
            name: "Mac High",
            platform: "darwin",
            arch: "arm64",
            status: .online,
            epochId: "e1",
            machineSeq: 1,
            localCeiling: .approveRequired,
            maxRuntimeMode: .fullAccess,
            mindMaxRuntimeMode: .auto,
            allowRemoteTerminal: false,
            startedAt: "2026-12-24T10:00:00Z"
        )
        let highProject = KotoProject(
            projectId: "proj-high",
            machineId: "mac-high",
            rootPath: "/repo",
            name: "Koto",
            createdAt: "2026-12-24T10:00:00Z",
            updatedAt: "2026-12-24T10:00:00Z"
        )
        store.machinesById["mac-high"] = highMachine
        store.projectsById["proj-high"] = highProject
        store.harnessCatalogsByMachineId["mac-high"] = catalog

        let highTarget = NewCodingDraft.Target(machine: "mac-high", project: "proj-high", harness: .cursor)
        #expect(NewCodingDraft.allowedModes(for: highTarget, using: store) == [.auto, .fullAccess])

        // Machine ceiling = .autoAcceptEdits (below .auto) -> allowedModes is empty and notice explains ceiling block
        let lowMachine = KotoMachineState(
            machineId: "mac-low",
            name: "Mac Low",
            platform: "darwin",
            arch: "arm64",
            status: .online,
            epochId: "e1",
            machineSeq: 1,
            localCeiling: .approveRequired,
            maxRuntimeMode: .autoAcceptEdits,
            mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false,
            startedAt: "2026-12-24T10:00:00Z"
        )
        let lowProject = KotoProject(
            projectId: "proj-low",
            machineId: "mac-low",
            rootPath: "/repo",
            name: "Koto",
            createdAt: "2026-12-24T10:00:00Z",
            updatedAt: "2026-12-24T10:00:00Z"
        )
        store.machinesById["mac-low"] = lowMachine
        store.projectsById["proj-low"] = lowProject
        store.harnessCatalogsByMachineId["mac-low"] = catalog

        let lowTarget = NewCodingDraft.Target(machine: "mac-low", project: "proj-low", harness: .cursor)
        #expect(NewCodingDraft.allowedModes(for: lowTarget, using: store).isEmpty)

        let draft = NewCodingDraft(directory: directory)
        draft.target = lowTarget
        draft.text = "hello"
        let notice = try #require(draft.notice(using: store))
        #expect(notice == "当前设备或项目的权限上限低于自动执行，无法使用 Grok Build")
        #expect(KotoStrategyPolicy.displayName(for: .approvalRequired) == "需审批")
        #expect(KotoStrategyPolicy.displayName(for: .autoAcceptEdits) == "自动改文件")
        #expect(KotoStrategyPolicy.displayName(for: .auto) == "自动执行")
        #expect(KotoStrategyPolicy.displayName(for: .fullAccess) == "完全访问")
        #expect(draft.canSend(using: store) == false)
    }
}
