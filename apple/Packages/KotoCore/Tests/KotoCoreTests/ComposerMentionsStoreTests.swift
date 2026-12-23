import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("KotoStore Composer Mentions (Skill Catalog, File Search, Image Thumbnails)")
@MainActor
struct ComposerMentionsStoreTests {
    private final class RecordedRPCs: @unchecked Sendable {
        private let lock = NSLock()
        var localRequests: [KotoReqFrame] = []
        var hubProxyRequests: [KotoHubMachineProxyParams] = []
        var failLocalMethod: Set<String> = []
        var failRemoteMethod: Set<String> = []
        var localSkillsResponse: [KotoHarnessSkillEntry] = []
        var remoteSkillsResponse: [KotoHarnessSkillEntry] = []
        var localFilesResponse: [KotoProjectFileSearchEntry] = []
        var remoteFilesResponse: [KotoProjectFileSearchEntry] = []
        var remoteThumbnailBase64: String = ""

        private var fileText: [String: String] = [:]
        private var pendingFileResponse: (() -> Void)?

        private var sessions: [String: KotoCodingSession] = [:]

        func setSession(_ session: KotoCodingSession) {
            lock.withLock { sessions[session.sessionId] = session }
        }

        func session(_ id: String) -> KotoCodingSession? {
            lock.withLock { sessions[id] }
        }

        func setFileText(_ text: String, sessionID: String) {
            lock.withLock { fileText[sessionID] = text }
        }

        func getFileText(sessionID: String) -> String {
            lock.withLock { fileText[sessionID] ?? "unexpected session" }
        }

        func deferFileResponse(_ respond: @escaping () -> Void) {
            lock.withLock { pendingFileResponse = respond }
        }

        var hasPendingFileResponse: Bool { lock.withLock { pendingFileResponse != nil } }

        func releaseFileResponse() {
            let response = lock.withLock {
                let response = pendingFileResponse
                pendingFileResponse = nil
                return response
            }
            response?()
        }

        func recordLocal(_ req: KotoReqFrame) {
            lock.withLock { localRequests.append(req) }
        }

        func recordHubProxy(_ params: KotoHubMachineProxyParams) {
            lock.withLock { hubProxyRequests.append(params) }
        }

        func localCount(method: String) -> Int {
            lock.withLock { localRequests.filter { $0.method == method }.count }
        }

        func remoteCount(method: String) -> Int {
            lock.withLock { hubProxyRequests.filter { $0.method == method }.count }
        }

        func setLocalSkills(_ skills: [KotoHarnessSkillEntry]) {
            lock.withLock { localSkillsResponse = skills }
        }

        func getLocalSkills() -> [KotoHarnessSkillEntry] {
            lock.withLock { localSkillsResponse }
        }

        func setRemoteSkills(_ skills: [KotoHarnessSkillEntry]) {
            lock.withLock { remoteSkillsResponse = skills }
        }

        func getRemoteSkills() -> [KotoHarnessSkillEntry] {
            lock.withLock { remoteSkillsResponse }
        }

        func setLocalFiles(_ files: [KotoProjectFileSearchEntry]) {
            lock.withLock { localFilesResponse = files }
        }

        func getLocalFiles() -> [KotoProjectFileSearchEntry] {
            lock.withLock { localFilesResponse }
        }

        func setRemoteFiles(_ files: [KotoProjectFileSearchEntry]) {
            lock.withLock { remoteFilesResponse = files }
        }

        func getRemoteFiles() -> [KotoProjectFileSearchEntry] {
            lock.withLock { remoteFilesResponse }
        }

        func setRemoteThumbnailBase64(_ base64: String) {
            lock.withLock { remoteThumbnailBase64 = base64 }
        }

        func getRemoteThumbnailBase64() -> String {
            lock.withLock { remoteThumbnailBase64 }
        }

        func setFailLocal(_ method: String, _ fail: Bool) {
            lock.withLock {
                if fail {
                    failLocalMethod.insert(method)
                } else {
                    failLocalMethod.remove(method)
                }
            }
        }

        func shouldFailLocal(_ method: String) -> Bool {
            lock.withLock { failLocalMethod.contains(method) }
        }

        func setFailRemote(_ method: String, _ fail: Bool) {
            lock.withLock {
                if fail {
                    failRemoteMethod.insert(method)
                } else {
                    failRemoteMethod.remove(method)
                }
            }
        }

        func shouldFailRemote(_ method: String) -> Bool {
            lock.withLock { failRemoteMethod.contains(method) }
        }
    }

    nonisolated private static func replyToFileRead(_ req: KotoReqFrame, params: KotoProjectFileReadParams, machineID: String, on connection: MockLoopbackConnection, recorded: RecordedRPCs) {
        let sessionID = params.sessionId ?? ""
        let content: String
        if let session = recorded.session(sessionID),
           let text = try? String(contentsOf: URL(fileURLWithPath: session.cwd).appending(path: params.path), encoding: .utf8) {
            content = text.components(separatedBy: "\n").dropFirst((params.startLine ?? 1) - 1).first ?? ""
        } else {
            content = recorded.getFileText(sessionID: sessionID)
        }
        let line = params.startLine ?? 1
        let lastLine = line + content.filter { $0 == "\n" }.count
        let binary = params.preview == true && KotoDocumentFormat(path: params.path)?.requiresBinary == true
        let result = KotoProjectFileReadResult(
            previewBase64: binary ? content : nil,
            projectId: params.projectId, machineId: machineID, path: params.path,
            startLine: line, endLine: binary ? 0 : lastLine, totalLines: binary ? 0 : lastLine,
            revision: content == "replaced" ? "v2" : "v1", content: binary ? "" : content,
            truncated: false, byteLength: binary ? (Data(base64Encoded: content)?.count ?? 0) : content.utf8.count
        )
        let response = KotoResFrame(id: req.id, ok: true, result: try? KotoJSONCodec.encodeToValue(result))
        if params.path == "slow.swift" || params.findText == "delayed" {
            recorded.deferFileResponse { connection.pushServerFrame(.res(response)) }
        } else {
            connection.pushServerFrame(.res(response))
        }
    }

    private func makeDualStore(
        recorded: RecordedRPCs
    ) async throws -> (store: KotoStore, cleanup: () async -> Void) {
        let localDiscovery = TestFixtures.makeDiscovery(
            machineId: "machine-local",
            port: 51111,
            epochId: "local-epoch-1"
        )
        let discoveryReader = try MutableDiscoveryReader(discovery: localDiscovery)

        let localDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        role: .machine,
                        capabilities: ["stream-mux"],
                        epochId: "local-epoch-1",
                        heartbeatIntervalMs: 60_000
                    )))
                case .sub(let sub) where sub.channel.hasPrefix("session:"):
                    let ack = KotoSessionSubscribeAckResult(
                        mode: .upToDate, epochId: "local-epoch-1",
                        sessionId: String(sub.channel.dropFirst("session:".count)), sessionSeq: 0, hasActiveTurn: false
                    )
                    conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try? KotoJSONCodec.encodeToValue(ack))))
                case .sub(let sub):
                    let ack = KotoMachineSubscribeAckResult(
                        mode: .upToDate,
                        epochId: "local-epoch-1",
                        machineSeq: 1
                    )
                    conn.pushServerFrame(.res(KotoResFrame(
                        id: sub.id,
                        ok: true,
                        result: try? KotoJSONCodec.encodeToValue(ack)
                    )))
                case .req(let req):
                    recorded.recordLocal(req)
                    if req.method == "directory.snapshot" {
                        let snap = KotoMachineDirectorySnapshot(
                            epochId: "local-epoch-1",
                            machineSeq: 1,
                            machine: TestFixtures.makeMachineState(machineId: "machine-local", epochId: "local-epoch-1", machineSeq: 1),
                            projects: [],
                            sessions: [],
                            generatedAt: "2026-12-13T17:00:00Z"
                        )
                        conn.pushServerFrame(.res(KotoResFrame(
                            id: req.id,
                            ok: true,
                            result: try? KotoJSONCodec.encodeToValue(snap)
                        )))
                        return
                    }
                    if recorded.shouldFailLocal(req.method) {
                        conn.pushServerFrame(.res(KotoResFrame(
                            id: req.id,
                            ok: false,
                            error: KotoError(code: .internalError, message: "Simulated local failure", retryable: true)
                        )))
                        return
                    }
                    if req.method == "session.prompt",
                       case .string(let id) = req.params?["sessionId"],
                       case .string(let prompt) = req.params?["prompt"] {
                        let turn = KotoSessionTurn(
                            turnId: "t1", sessionId: id, status: .running, prompt: prompt, runtimeMode: .approvalRequired,
                            interactionMode: .default, clientActionId: req.clientActionId, createdAt: "2026-12-15T00:00:00Z"
                        )
                        let result = KotoSessionPromptResult(
                            sessionId: id, turn: turn, queued: false, epochId: "local-epoch-1", sessionSeq: 1
                        )
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try? KotoJSONCodec.encodeToValue(result))))
                    } else if req.method == "session.snapshot", case .string(let sessionID) = req.params?["sessionId"],
                       let session = recorded.session(sessionID) {
                        let snapshot = KotoSessionSnapshot(
                            epochId: "local-epoch-1", sessionSeq: 0, session: session,
                            activeTurn: nil, queuedTurns: [], pendingRuntimeRequests: [], recentEvents: [],
                            draftSnapshot: nil, generatedAt: "2026-12-13T17:00:00Z"
                        )
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try? KotoJSONCodec.encodeToValue(snapshot))))
                    } else if req.method == "project.search",
                              let params = try? KotoJSONCodec.decode(KotoProjectSearchParams.self, from: req.params ?? [:]) {
                        let result = KotoProjectSearchResult(
                            projectId: params.projectId, sessionId: params.sessionId, searchId: params.searchId,
                            machineId: "machine-local", matches: [.init(path: params.query)], truncated: false, cancelled: false
                        )
                        let response = KotoResFrame(id: req.id, ok: true, result: try? KotoJSONCodec.encodeToValue(result))
                        if params.query == "old" {
                            recorded.deferFileResponse { conn.pushServerFrame(.res(response)) }
                        } else {
                            conn.pushServerFrame(.res(response))
                        }
                    } else if req.method == "project.search.cancel" {
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: .object(["cancelled": .bool(true)]))))
                    } else if req.method == "project.directory.list",
                              let params = try? KotoJSONCodec.decode(KotoProjectDirectoryListParams.self, from: req.params ?? [:]) {
                        let result = KotoProjectDirectoryListResult(
                            projectId: params.projectId, machineId: "machine-local", sessionId: params.sessionId,
                            path: params.path, entries: [.init(name: "main.swift", directory: false)]
                        )
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try? KotoJSONCodec.encodeToValue(result))))
                    } else if req.method == "project.file.stat",
                              let params = try? KotoJSONCodec.decode(KotoProjectFileChunkParams.self, from: req.params ?? [:]) {
                        let content = recorded.getFileText(sessionID: params.sessionId)
                        let result = KotoProjectFileChunkResult(
                            machineId: "machine-local", projectId: params.projectId, sessionId: params.sessionId,
                            path: params.path, revision: content == "replaced" ? "v2" : "v1",
                            offset: 0, size: content.utf8.count, data: ""
                        )
                        conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: true, result: try? KotoJSONCodec.encodeToValue(result))))
                    } else if req.method == "project.file.read",
                       let params = try? KotoJSONCodec.decode(KotoProjectFileReadParams.self, from: req.params ?? [:]) {
                        if params.path == "src/demo" {
                            conn.pushServerFrame(.res(KotoResFrame(id: req.id, ok: false, error: KotoError(
                                code: .invalidRequest, message: "Directory", retryable: false, details: ["directory": .bool(true)]
                            ))))
                        } else {
                            Self.replyToFileRead(req, params: params, machineID: "machine-local", on: conn, recorded: recorded)
                        }
                    } else if req.method == "harness.skills.list",
                       let params = try? KotoJSONCodec.decode(KotoHarnessSkillsListParams.self, from: req.params ?? [:]) {
                        let result = KotoHarnessSkillsListResult(
                            harnessId: params.harnessId,
                            cwd: params.cwd,
                            skills: recorded.getLocalSkills(),
                            refreshedAt: "2026-12-13T17:00:00Z"
                        )
                        conn.pushServerFrame(.res(KotoResFrame(
                            id: req.id,
                            ok: true,
                            result: try? KotoJSONCodec.encodeToValue(result)
                        )))
                    } else if req.method == "project.files.search",
                              let params = try? KotoJSONCodec.decode(KotoProjectFilesSearchParams.self, from: req.params ?? [:]) {
                        let result = KotoProjectFilesSearchResult(
                            cwd: params.cwd,
                            query: params.query,
                            files: recorded.getLocalFiles(),
                            truncated: false
                        )
                        conn.pushServerFrame(.res(KotoResFrame(
                            id: req.id,
                            ok: true,
                            result: try? KotoJSONCodec.encodeToValue(result)
                        )))
                    }
                default:
                    break
                }
            }
        }

        let hubCredential = HubCredential(
            hubId: "hub-1",
            deviceId: "client-mac-1",
            role: .client,
            credential: "hub-tok",
            hubUrl: "https://hub.example.com",
            wsUrl: "wss://hub.example.com/ws",
            epochId: "hub-epoch-1",
            enrolledAt: "2026-12-13T17:00:00Z"
        )
        let credStore = InMemoryHubCredentialStore(initialCredential: hubCredential)
        let hubDialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(KotoHelloAckFrame(
                        protocolVersion: KotoProtocolMetadata.protocolVersion,
                        role: .hub,
                        capabilities: ["stream-mux", "hub-events", "exclude-machine-ids", "cross-machine-proxy"],
                        epochId: "hub-epoch-1"
                    )))
                case .sub(let sub):
                    let ack = KotoHubSubscribeAckResult(
                        status: "subscribed",
                        mode: .upToDate,
                        epochId: "hub-epoch-1",
                        hubSeq: 1,
                        excludedMachineIds: sub.excludeMachineIds
                    )
                    conn.pushServerFrame(.res(KotoResFrame(
                        id: sub.id,
                        ok: true,
                        result: try? KotoJSONCodec.encodeToValue(ack)
                    )))
                case .req(let req):
                    if req.method == "hub.snapshot" {
                        let snap = KotoHubDirectorySnapshot(
                            epochId: "hub-epoch-1",
                            hubSeq: 1,
                            hub: KotoHubState(
                                hubId: "hub-1",
                                status: .ok,
                                epochId: "hub-epoch-1",
                                hubSeq: 1,
                                protocolVersion: KotoProtocolMetadata.protocolVersion,
                                connectedMachineCount: 2,
                                connectedClientCount: 1,
                                panicActive: false,
                                startedAt: "2026-12-13T17:00:00Z",
                                version: "0.1.0"
                            ),
                            machines: [
                                TestFixtures.makeMachineState(machineId: "machine-remote", name: "Linux Box", status: .online, epochId: "remote-epoch-1", machineSeq: 1),
                            ],
                            projects: [],
                            sessions: [],
                            generatedAt: "2026-12-13T17:00:00Z"
                        )
                        conn.pushServerFrame(.res(KotoResFrame(
                            id: req.id,
                            ok: true,
                            result: try? KotoJSONCodec.encodeToValue(snap)
                        )))
                        return
                    }
                    if req.method == "hub.machine.proxy",
                       let proxyParams = try? KotoJSONCodec.decode(KotoHubMachineProxyParams.self, from: req.params ?? [:]) {
                        recorded.recordHubProxy(proxyParams)
                        if recorded.shouldFailRemote(proxyParams.method) {
                            conn.pushServerFrame(.res(KotoResFrame(
                                id: req.id,
                                ok: false,
                                error: KotoError(code: .internalError, message: "Simulated remote failure", retryable: true)
                            )))
                            return
                        }
                        if proxyParams.method == "project.file.read",
                           let params = try? KotoJSONCodec.decode(KotoProjectFileReadParams.self, from: proxyParams.params ?? [:]) {
                            Self.replyToFileRead(req, params: params, machineID: proxyParams.machineId, on: conn, recorded: recorded)
                        } else if proxyParams.method == "harness.skills.list",
                           let params = try? KotoJSONCodec.decode(KotoHarnessSkillsListParams.self, from: proxyParams.params ?? [:]) {
                            let result = KotoHarnessSkillsListResult(
                                harnessId: params.harnessId,
                                cwd: params.cwd,
                                skills: recorded.getRemoteSkills(),
                                refreshedAt: "2026-12-13T17:00:00Z"
                            )
                            conn.pushServerFrame(.res(KotoResFrame(
                                id: req.id,
                                ok: true,
                                result: try? KotoJSONCodec.encodeToValue(result)
                            )))
                        } else if proxyParams.method == "project.files.search",
                                  let params = try? KotoJSONCodec.decode(KotoProjectFilesSearchParams.self, from: proxyParams.params ?? [:]) {
                            let result = KotoProjectFilesSearchResult(
                                cwd: params.cwd,
                                query: params.query,
                                files: recorded.getRemoteFiles(),
                                truncated: false
                            )
                            conn.pushServerFrame(.res(KotoResFrame(
                                id: req.id,
                                ok: true,
                                result: try? KotoJSONCodec.encodeToValue(result)
                            )))
                        } else if proxyParams.method == "project.image.thumbnail",
                                  let params = try? KotoJSONCodec.decode(KotoProjectImageThumbnailParams.self, from: proxyParams.params ?? [:]) {
                            let b64 = recorded.getRemoteThumbnailBase64()
                            let result = KotoProjectImageThumbnailResult(
                                cwd: params.cwd,
                                relativePath: params.relativePath,
                                mimeType: "image/png",
                                base64Data: b64,
                                byteSize: Data(base64Encoded: b64)?.count ?? 0
                            )
                            conn.pushServerFrame(.res(KotoResFrame(
                                id: req.id,
                                ok: true,
                                result: try? KotoJSONCodec.encodeToValue(result)
                            )))
                        }
                    }
                default:
                    break
                }
            }
        }

        let localRouter = ConnectionRouter(
            discoveryReader: discoveryReader,
            dialer: localDialer,
            configuration: ConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .seconds(10), maxDelay: .seconds(10), jitterRatio: 0)
            )
        )
        let hubRouter = HubConnectionRouter(
            credentialStore: credStore,
            dialer: hubDialer,
            configuration: HubConnectionRouterConfiguration(
                backoffPolicy: ReconnectBackoffPolicy(initialDelay: .seconds(10), maxDelay: .seconds(10), jitterRatio: 0)
            )
        )
        let dualRouter = DualConnectionRouter(
            localRouter: localRouter,
            hubRouter: hubRouter,
            localDiscoveryReader: discoveryReader
        )
        let store = KotoStore(dualRouter: dualRouter, localDiscoveryReader: discoveryReader, credentialStore: credStore)
        store.start()

        let connected = await waitUntilMain {
            store.connectionState.isConnected && store.hubConnectionState.isConnected
        }
        #expect(connected)

        return (store, {
            await store.stop()
            await dualRouter.stop()
        })
    }

    @Test(arguments: ["machine-local", "machine-remote"])
    func discoverRunActionsOnlyReadsTheSessionManifest(machineID: String) async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession(machineId: machineID)
        let id = session.sessionId
        store.sessionsById[id] = session
        recorded.setFileText(#"{"packageManager":"pnpm@10","scripts":{"build:ui":"echo hello","test":"exit 1","a;date":"oops","--help":"oops"}}"#, sessionID: id)
        let actions = try await store.discoverRunActions(sessionID: id)
        #expect(actions.map(\.command) == ["pnpm run build:ui", "pnpm run test"])
        #expect(recorded.localCount(method: "project.file.read") == (machineID == "machine-local" ? 1 : 0))
        #expect(recorded.remoteCount(method: "project.file.read") == (machineID == "machine-remote" ? 1 : 0))
        #expect(recorded.localCount(method: "pty.spawn") + recorded.remoteCount(method: "pty.spawn") == 0)
    }

    @Test func selectedTerminalOutputOnlyAppendsToTheOwningDraft() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let id = TestFixtures.makeSession().sessionId
        store.sessionsById[id] = TestFixtures.makeSession()
        store.setComposerDraft("已有反馈", for: id)
        #expect(!store.appendTerminalOutput(" ", sessionID: id))
        #expect(!store.appendTerminalOutput("错误", sessionID: "unknown"))
        #expect(store.appendTerminalOutput("err\n```\nend", sessionID: id))
        let draft = store.composerDraft(for: id)
        #expect(draft.hasPrefix("已有反馈\n\n请"))
        #expect(draft.contains("修复"))
        #expect(draft.contains("````\nerr\n```\nend\n````"))
        #expect(recorded.localCount(method: "session.prompt") == 0)
    }

    @Test func workspaceSearchCancelsTheMachineRequestAndDropsLateResults() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession(machineId: "machine-local")
        let id = session.sessionId
        store.sessionsById[id] = session
        let old = Task { try? await store.searchWorkspace(query: "old", mode: .name, sessionID: id) }
        let pending = await waitUntilMain { recorded.hasPendingFileResponse }
        try #require(pending)
        old.cancel()
        let current = try await store.searchWorkspace(query: "new", mode: .name, sessionID: id)
        #expect(current.groups.first?.path == "new")
        let cancelled = await waitUntilMain { recorded.localCount(method: "project.search.cancel") == 1 }
        #expect(cancelled)
        recorded.releaseFileResponse()
        #expect(await old.value == nil)
    }

    @Test func fileSnapshotsAndDraftsStayWithTheirSessions() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        func git(_ args: String...) throws {
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/usr/bin/git")
            process.arguments = args
            process.currentDirectoryURL = root
            process.standardOutput = FileHandle.nullDevice
            process.standardError = FileHandle.nullDevice
            try process.run()
            process.waitUntilExit()
            try #require(process.terminationStatus == 0)
        }
        try git("init", "-b", "main")
        try git("-c", "user.name=Koto Test", "-c", "user.email=test@koto.local", "-c", "commit.gpgSign=false", "commit", "--allow-empty", "-m", "test root")
        try git("worktree", "add", "--detach", "a")
        try git("worktree", "add", "--detach", "b")
        let a = TestFixtures.makeSession(sessionId: "worktree-a", cwd: root.appending(path: "a").path)
        let b = TestFixtures.makeSession(sessionId: "worktree-b", cwd: root.appending(path: "b").path)
        func write(_ text: String, in session: KotoCodingSession) throws {
            let sources = URL(fileURLWithPath: session.cwd).appending(path: "Sources")
            try FileManager.default.createDirectory(at: sources, withIntermediateDirectories: true)
            try (String(repeating: "heading\n", count: 7) + text).write(to: sources.appending(path: "shared.swift"), atomically: true, encoding: .utf8)
        }
        for session in [a, b] {
            store.sessionsById[session.sessionId] = session
            recorded.setSession(session)
        }
        try write("original A ` ```", in: a)
        try write("contents of B", in: b)
        try await store.openSession(a.sessionId)
        let url = try #require(URL(string: "Sources/shared.swift#L8"))
        let aLocation = try #require(KotoSessionFileLocation(url: url, cwd: a.cwd))
        let bLocation = try #require(KotoSessionFileLocation(url: url, cwd: b.cwd))

        await store.openSessionFile(aLocation, sessionID: a.sessionId)
        store.selectSessionFileLine(8, extending: false, sessionID: a.sessionId)
        #expect(store.quoteSessionFileSelection(sessionID: a.sessionId))
        let draft = store.composerDraft(for: a.sessionId)
        #expect(draft.contains("Sources/shared.swift#L8"))
        #expect(draft.contains("\n````\noriginal A ` ```\n````\n"))
        try write("changed A", in: a)
        await store.closeSession(a.sessionId)
        try await store.openSession(b.sessionId)

        #expect(store.sessionFilePanes[b.sessionId] == nil)
        await store.openSessionFile(bLocation, sessionID: b.sessionId)
        #expect(store.sessionFilePanes[b.sessionId]?.selectedTab?.lines == ["contents of B"])
        #expect(store.composerDraft(for: b.sessionId).isEmpty)
        await store.closeSession(b.sessionId)
        try await store.openSession(a.sessionId)
        #expect(store.sessionFilePanes[a.sessionId]?.selectedTab?.targetLines == 8...8)
        #expect(store.sessionFilePanes[a.sessionId]?.selectedTab?.lines == ["original A ` ```"])
        #expect(store.composerDraft(for: a.sessionId) == draft)

        await store.openSessionFile(aLocation, sessionID: a.sessionId)
        #expect(store.sessionFilePanes[a.sessionId]?.tabs.count == 1)
        #expect(store.composerDraft(for: a.sessionId) == draft)
    }

    @Test(arguments: ["machine-local", "machine-remote"])
    func documentSnapshotsUseOnlyTheSelectedDevice(machineID: String) async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession(machineId: machineID)
        let id = session.sessionId
        store.sessionsById[id] = session
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appending(path: "../../../../../tests/fixtures/preview")
        for path in ["example.md", "example.svg", "example.png", "example.pdf"] {
            let expected = try Data(contentsOf: root.appending(path: path))
            let binary = path.hasSuffix(".png") || path.hasSuffix(".pdf")
            recorded.setFileText(binary ? expected.base64EncodedString() : String(decoding: expected, as: UTF8.self), sessionID: id)
            let location = try #require(KotoSessionFileLocation(path: path))
            await store.openSessionFile(location, sessionID: id)
            let tab = try #require(store.sessionFilePanes[id]?.selectedTab)
            let bytes = try await store.documentPreview(for: tab, sessionID: id)
            #expect(bytes == expected)
        }
        #expect(recorded.localCount(method: "project.file.read") == (machineID == "machine-local" ? 4 : 0))
        #expect(recorded.remoteCount(method: "project.file.read") == (machineID == "machine-remote" ? 4 : 0))
    }

    @Test func openFileInvalidationOnlyReadsChangedWindows() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession(machineId: "machine-local")
        let id = session.sessionId
        store.sessionsById[id] = session
        recorded.setFileText("first", sessionID: id)
        let location = try #require(KotoSessionFileLocation(path: "read.log", lines: 402...402))
        await store.openSessionFile(location, sessionID: id)
        await store.refreshOpenFile(sessionID: id)
        #expect(recorded.localCount(method: "project.file.read") == 1)
        recorded.setFileText("replaced", sessionID: id)
        await store.refreshOpenFile(sessionID: id)
        #expect(recorded.localCount(method: "project.file.stat") == 2)
        #expect(recorded.localCount(method: "project.file.read") == 2)
        #expect(store.sessionFilePanes[id]?.selectedTab?.snapshot.startLine == 402)
        #expect(store.sessionFilePanes[id]?.selectedTab?.lines == ["replaced"])
        store.hideSessionFiles(sessionID: id)
        await store.refreshOpenFile(sessionID: id)
        #expect(recorded.localCount(method: "project.file.stat") == 2)
    }

    @Test func fileReadsRouteToTheSessionMachineAndNeverFallBackWhenOffline() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let remote = TestFixtures.makeSession(sessionId: "remote", machineId: "machine-remote")
        store.sessionsById[remote.sessionId] = remote
        recorded.setFileText("remote contents", sessionID: remote.sessionId)
        let url = try #require(URL(string: "shared.swift"))
        let location = try #require(KotoSessionFileLocation(url: url, cwd: remote.cwd))
        await store.openSessionFile(location, sessionID: remote.sessionId)
        #expect(store.sessionFilePanes[remote.sessionId]?.selectedTab?.lines == ["remote contents"])
        #expect(recorded.remoteCount(method: "project.file.read") == 1)
        #expect(recorded.localCount(method: "project.file.read") == 0)

        store.machinesById[remote.machineId] = TestFixtures.makeMachineState(machineId: remote.machineId, status: .offline)
        await store.openSessionFile(location, sessionID: remote.sessionId)
        #expect(store.sessionFilePanes[remote.sessionId]?.failure == .offline)
        await store.refreshOpenFile(sessionID: remote.sessionId)
        #expect(store.sessionFilePanes[remote.sessionId]?.selectedTab?.lines == ["remote contents"])
        #expect(recorded.remoteCount(method: "project.file.stat") == 0)
        #expect(recorded.remoteCount(method: "project.file.read") == 1)
        #expect(recorded.localCount(method: "project.file.read") == 0)
    }

    @Test(arguments: ["machine-local", "machine-remote"])
    func sourceLookupKeepsItsVersionAndIgnoresDelayedResponses(machineID: String) async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession(machineId: machineID)
        let id = session.sessionId
        store.sessionsById[id] = session
        recorded.setFileText("first", sessionID: id)
        let location = try #require(KotoSessionFileLocation(path: "read.log", lines: 402...402))
        await store.openSessionFile(location, sessionID: id)
        let older = Task { await store.readSource(.find("delayed", backwards: false, repeatSearch: false), sessionID: id) }
        let pending = await waitUntilMain { recorded.hasPendingFileResponse }
        try #require(pending)
        recorded.setFileText("current", sessionID: id)
        let outcome = await store.readSource(.find("current", backwards: true, repeatSearch: false), sessionID: id)
        #expect(outcome == .loaded)
        recorded.releaseFileResponse()
        #expect(await older.value == .superseded)
        #expect(store.sessionFilePanes[id]?.selectedTab?.targetLines == 402...402)
        store.selectSessionFileLine(402, extending: false, sessionID: id)
        recorded.setFileText("replaced", sessionID: id)
        let changed = await store.readSource(.find("replaced", backwards: false, repeatSearch: false), sessionID: id)
        #expect(changed == .changed)
        #expect(store.quoteSessionFileSelection(sessionID: id))
        #expect(store.composerDraft(for: id).contains("read.log#L402"))
        #expect(store.composerDraft(for: id).contains("current"))
    }

    @Test func selectedLinesCopyTheDisplayedVersionAndLineAddress() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession(machineId: "machine-local")
        let id = session.sessionId
        store.sessionsById[id] = session
        recorded.setFileText("skip\n  original\nsecond\nskip", sessionID: id)
        let location = try #require(KotoSessionFileLocation(path: "Sources/a b.swift", lines: 20...20))
        await store.openSessionFile(location, sessionID: id)
        store.selectSessionFileLine(22, extending: false, sessionID: id)
        store.selectSessionFileLine(21, extending: true, sessionID: id)
        recorded.setFileText("replaced", sessionID: id)
        let selection = try #require(store.sessionFilePanes[id]?.selectedTab?.codeSelection)
        #expect(selection.snippet == "  original\nsecond")
        #expect(selection.pathWithLines == "Sources/a b.swift#L21-L22")
        #expect(store.quoteSessionFileSelection(sessionID: id))
        #expect(store.composerDraft(for: id).contains("a%20b.swift#L21-L22"))
        #expect(store.composerDraft(for: id).contains("\n  original\nsecond\n"))
    }

    @Test func markdownReferencesEscapePathSyntaxWithoutChangingTheTarget() throws {
        let store = KotoStore()
        let session = TestFixtures.makeSession()
        let id = session.sessionId
        store.sessionsById[id] = session
        let path = "a b/part#1)[x]%.png"
        #expect(store.appendWorkspaceReference(path: path, sessionID: id))
        #expect(store.composerDraft(for: id) == #"[part#1)\[x\]%.png](<./a%20b/part%231%29%5Bx%5D%25.png>)"# + "\n")
        #expect(!store.appendWorkspaceReference(path: "../escape", sessionID: id))
    }

    @Test func workspaceAndMixedSelectionsSendOnlyTheConfirmedDraft() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession(machineId: "machine-local")
        let id = session.sessionId
        store.sessionsById[id] = session
        store.setComposerDraft("另一会话", for: "other")
        store.appendWorkspaceReference(path: "src/docs", isDirectory: true, sessionID: id)
        store.appendWorkspaceReference(path: "docs/logo.png", sessionID: id)
        #expect(store.composerDraft(for: id) == "[docs](src/docs/)\n\n[logo.png](docs/logo.png)\n")
        for (path, snippet) in [("one.swift", "a()"), ("two.swift", "b()")] {
            recorded.setFileText(snippet, sessionID: id)
            let location = try #require(KotoSessionFileLocation(path: path))
            await store.openSessionFile(location, sessionID: id)
            store.selectSessionFileLine(1, extending: false, sessionID: id)
            #expect(store.quoteSessionFileSelection(sessionID: id))
            store.setComposerDraft(store.composerDraft(for: id) + "检查 " + path, for: id)
        }
        let diff = DiffLineSelectionQuote(path: "last.md", startLine: 3, endLine: 3, side: .deletions, snippet: "```")
        store.appendDiffSelection(diff, sessionID: id)
        recorded.setFileText("changed", sessionID: id)
        #expect(recorded.localCount(method: "session.prompt") == 0)
        let draft = store.composerDraft(for: id)
        let response = try await store.sendPrompt(sessionId: id, prompt: draft)
        #expect(recorded.localCount(method: "session.prompt") == 1)
        #expect(response.turn.prompt == """
        [docs](src/docs/)

        [logo.png](docs/logo.png)

        > [one.swift#L1](<./one.swift#L1>)

        ```
        a()
        ```
        检查 one.swift

        > [two.swift#L1](<./two.swift#L1>)

        ```
        b()
        ```
        检查 two.swift

        > `last.md:L3` (old)
        ````
        ```
        ````

        """)
        #expect(store.composerDraft(for: id).isEmpty)
        #expect(store.composerDraft(for: "other") == "另一会话")
    }

    @Test func fileBrowserReusesOnePreviewAndRetainsPinnedFiles() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession()
        let id = session.sessionId
        store.sessionsById[id] = session
        store.showWorkbenchTab(.file(nil), sessionID: id)
        func open(_ path: String) async throws {
            let url = try #require(URL(string: path))
            let location = try #require(KotoSessionFileLocation(url: url, cwd: session.cwd))
            await store.openSessionFile(location, sessionID: id)
        }
        try await open("a.swift")
        try await open("b.swift")
        #expect(store.sessionFilePanes[id]?.workbench.order == [.file("b.swift")])
        store.toggleWorkbenchPin(.file("b.swift"), sessionID: id)
        try await open("c.swift")
        try await open("b.swift")
        #expect(store.sessionFilePanes[id]?.workbench.order == [.file("b.swift"), .file("c.swift")])
        #expect(store.sessionFilePanes[id]?.selectedPath == "b.swift")
        #expect(recorded.localCount(method: "project.file.read") == 3)
    }

    @Test func disambiguatesNamesAndClosesOnlyNonTerminalsToTheRight() async throws {
        let (store, cleanup) = try await makeDualStore(recorded: RecordedRPCs())
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession()
        let id = session.sessionId
        store.sessionsById[id] = session
        let first = KotoWorkbenchTab.terminal(UUID())
        let second = KotoWorkbenchTab.terminal(UUID())
        store.showWorkbenchTab(first, sessionID: id)
        for path in ["a/src/main.swift", "b/src/main.swift", "c", "d", "e", "f", "g", "h"] {
            let file = try #require(KotoSessionFileLocation(path: path))
            await store.openSessionFile(file, sessionID: id, pinned: true)
        }
        store.showWorkbenchTab(second, sessionID: id)
        let tabs = try #require(store.sessionFilePanes[id]?.workbench)
        #expect(tabs.fileTitle("a/src/main.swift") == "main.swift · a/src")
        #expect(tabs.fileTitle("b/src/main.swift") == "main.swift · b/src")
        #expect(tabs.fileTitle("c") == "c")
        store.closeWorkbenchTabs(.right, relativeTo: .file("a/src/main.swift"), sessionID: id)
        #expect(store.sessionFilePanes[id]?.workbench.order == [first, .file("a/src/main.swift"), second])
    }

    @Test func sourceModeSurvivesTabSwitchAndLineLinksOpenInSource() async throws {
        let (store, cleanup) = try await makeDualStore(recorded: RecordedRPCs())
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession()
        let id = session.sessionId
        store.sessionsById[id] = session
        let file = try #require(KotoSessionFileLocation(path: "notes.md"))
        await store.openSessionFile(file, sessionID: id, pinned: true)
        #expect(store.sessionFilePanes[id]?.selectedTab?.showSource == false)
        store.setSessionFileSource(true, sessionID: id)
        store.showWorkbenchTab(.diff, sessionID: id)
        store.selectSessionFile(path: file.path, sessionID: id)
        #expect(store.sessionFilePanes[id]?.selectedTab?.showSource == true)
        store.setSessionFileSource(false, sessionID: id)
        let jump = try #require(KotoSessionFileLocation(path: file.path, lines: 3...3))
        await store.openSessionFile(jump, sessionID: id)
        #expect(store.sessionFilePanes[id]?.selectedTab?.showSource == true)
    }

    @Test func changedWorkspaceCannotReuseOldHistoryOrDirectoryResponses() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession(cwd: "/worktrees/a")
        let id = session.sessionId
        store.sessionsById[id] = session
        let file = try #require(KotoSessionFileLocation(path: "shared.swift"))
        recorded.setFileText("first workspace", sessionID: id)
        await store.openSessionFile(file, sessionID: id)
        await store.loadSessionDirectory(".", sessionID: id)
        let slow = try #require(KotoSessionFileLocation(path: "slow.swift"))
        let pending = Task { await store.openSessionFile(slow, sessionID: id) }
        try #require(await waitUntilMain { recorded.hasPendingFileResponse })
        store.sessionsById[id] = TestFixtures.makeSession(cwd: "/worktrees/b")
        recorded.releaseFileResponse()
        await pending.value
        #expect(store.sessionFilePanes[id]?.selectedTab == nil)
        #expect(store.sessionFilePanes[id]?.browser.directories["."] == nil)
        recorded.setFileText("second workspace", sessionID: id)
        await store.openSessionFile(file, sessionID: id)
        #expect(store.sessionFilePanes[id]?.selectedTab?.lines == ["second workspace"])
        #expect(store.sessionFilePanes[id]?.workbench.canGoBack == false)
    }

    @Test func sameRevisionMarkdownHistoryRestoresIndependentPreviewPositions() async throws {
        let (store, cleanup) = try await makeDualStore(recorded: RecordedRPCs())
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession()
        let id = session.sessionId
        store.sessionsById[id] = session
        let first = try #require(KotoSessionFileLocation(path: "README.md"))
        let second = try #require(KotoSessionFileLocation(path: first.path, lines: 2...2))
        await store.openSessionFile(first, sessionID: id)
        let original = try #require(store.sessionFilePanes[id])
        store.saveDocumentScroll(386, path: first.path, sessionID: id)
        await store.openSessionFile(second, sessionID: id)
        store.setSessionFileSource(false, sessionID: id)
        store.saveDocumentScroll(812, path: first.path, sessionID: id)
        let next = try #require(store.sessionFilePanes[id])
        #expect(original.selectedTab?.snapshot.revision == next.selectedTab?.snapshot.revision)
        #expect(original.workbench.documentHistoryID != next.workbench.documentHistoryID)
        await store.navigateSessionHistory(back: true, sessionID: id)
        store.saveDocumentScroll(900, path: first.path, sessionID: id, historyID: next.workbench.documentHistoryID)
        #expect(store.sessionFilePanes[id]?.selectedTab?.previewY == 386)
        #expect(store.sessionFilePanes[id]?.workbench.documentHistoryID == original.workbench.documentHistoryID)
        await store.navigateSessionHistory(back: false, sessionID: id)
        #expect(store.sessionFilePanes[id]?.selectedTab?.previewY == 812)
    }

    @Test func readmeHistoryRestoresSourceMode() async throws {
        let (store, cleanup) = try await makeDualStore(recorded: RecordedRPCs())
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession()
        let id = session.sessionId
        store.sessionsById[id] = session
        let readme = try #require(KotoSessionFileLocation(path: "README.md"))
        let other = try #require(KotoSessionFileLocation(path: "other.swift"))
        await store.openSessionFile(readme, sessionID: id)
        store.saveDocumentScroll(386, path: readme.path, sessionID: id)
        store.setSessionFileSource(true, sessionID: id)
        store.saveWorkbenchScroll(42, tab: .file(readme.path), sessionID: id)
        await store.openSessionFile(other, sessionID: id)
        await store.navigateSessionHistory(back: true, sessionID: id)
        #expect(store.sessionFilePanes[id]?.selectedTab?.showSource == true)
        #expect(store.sessionFilePanes[id]?.workbench.scrollPositions[.file(readme.path)] == 42)
        store.setSessionFileSource(false, sessionID: id)
        await store.navigateSessionHistory(back: false, sessionID: id)
        await store.navigateSessionHistory(back: true, sessionID: id)
        #expect(store.sessionFilePanes[id]?.selectedTab?.showSource == false)
        #expect(store.sessionFilePanes[id]?.selectedTab?.previewY == 386)
    }

    @Test func pinnedPreviewRetainsItsOwnHistoryAndReadingPosition() async throws {
        let (store, cleanup) = try await makeDualStore(recorded: RecordedRPCs())
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession()
        let id = session.sessionId
        store.sessionsById[id] = session
        let a = try #require(KotoSessionFileLocation(path: "a.swift", lines: 8...9))
        let b = try #require(KotoSessionFileLocation(path: "b.swift"))
        let c = try #require(KotoSessionFileLocation(path: "c.swift"))
        await store.openSessionFile(a, sessionID: id)
        store.saveWorkbenchScroll(12, tab: .file(a.path), sessionID: id)
        await store.openSessionFile(b, sessionID: id)
        await store.openSessionFile(c, sessionID: id)
        store.toggleWorkbenchPin(.file(c.path), sessionID: id)
        await store.navigateSessionHistory(back: true, sessionID: id)
        #expect(store.sessionFilePanes[id]?.workbench.order == [.file(b.path)])
        await store.navigateSessionHistory(back: true, sessionID: id)
        let pane = try #require(store.sessionFilePanes[id])
        #expect(pane.selectedTab?.targetLines == 8...9)
        #expect(pane.workbench.scrollPositions[.file(a.path)] == 12)
        #expect(pane.workbench.pinned == [.file(a.path)])
        await store.openSessionFile(b, sessionID: id)
        await store.navigateSessionHistory(back: true, sessionID: id)
        #expect(store.sessionFilePanes[id]?.selectedPath == b.path)
        store.selectSessionFile(path: a.path, sessionID: id)
        await store.navigateSessionHistory(back: false, sessionID: id)
        #expect(store.sessionFilePanes[id]?.selectedPath == b.path)
        #expect(store.sessionFilePanes[id]?.tabs.count == 2)
        store.selectSessionFile(path: a.path, sessionID: id)
        await store.navigateSessionHistory(back: false, sessionID: id)
        #expect(store.sessionFilePanes[id]?.selectedPath == c.path)
        #expect(store.sessionFilePanes[id]?.workbench.order == [.file(c.path), .file(b.path)])
    }

    @Test func traversingDirectoryHistoryDoesNotCreateASecondPreview() async throws {
        let (store, cleanup) = try await makeDualStore(recorded: RecordedRPCs())
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession()
        let id = session.sessionId
        store.sessionsById[id] = session
        for path in ["first.swift", "src/demo", "second.swift"] {
            let location = try #require(KotoSessionFileLocation(path: path))
            await store.openSessionFile(location, sessionID: id)
        }
        await store.navigateSessionHistory(back: true, sessionID: id)
        await store.navigateSessionHistory(back: true, sessionID: id)
        let pane = try #require(store.sessionFilePanes[id])
        #expect(pane.selectedPath == "first.swift")
        #expect(pane.tabs.map(\.path) == ["first.swift"])
        #expect(pane.workbench.canGoForward)
    }

    @Test func directoryLinkExpandsItsParentsAndHistoryRestoresTheFile() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession()
        let id = session.sessionId
        store.sessionsById[id] = session
        let file = try #require(KotoSessionFileLocation(path: "first.swift"))
        let directory = try #require(KotoSessionFileLocation(path: "src/demo"))
        await store.openSessionFile(file, sessionID: id)
        await store.openSessionFile(directory, sessionID: id)
        #expect(store.sessionFilePanes[id]?.browser.expanded == [".", "src", "src/demo"])
        #expect(store.sessionFilePanes[id]?.workbench.selected == .file(nil))
        await store.loadSessionDirectory("src/demo", sessionID: id)
        #expect(store.sessionFilePanes[id]?.browser.directories["src/demo"]?.first?.name == "main.swift")
        await store.navigateSessionHistory(back: true, sessionID: id)
        #expect(store.sessionFilePanes[id]?.selectedPath == "first.swift")
        await store.navigateSessionHistory(back: false, sessionID: id)
        #expect(store.sessionFilePanes[id]?.browser.focusedDirectory == "src/demo")
    }

    @Test func switchingAndClosingTabsRefocusesTheSelectedFileAfterDirectoryBrowsing() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession()
        let id = session.sessionId
        store.sessionsById[id] = session
        store.showWorkbenchTab(.file(nil), sessionID: id)
        let first = try #require(KotoSessionFileLocation(path: "Sources/first.swift"))
        let second = try #require(KotoSessionFileLocation(path: "second.swift"))
        await store.openSessionFile(first, sessionID: id, pinned: true)
        #expect(store.sessionFilePanes[id]?.workbench.order == [.file(first.path)])
        #expect(store.sessionFilePanes[id]?.workbench.pinned == [.file(first.path)])
        await store.openSessionFile(second, sessionID: id)
        store.toggleSessionDirectory("Sources", sessionID: id)
        store.showWorkbenchTab(.file(first.path), sessionID: id)
        #expect(store.sessionFilePanes[id]?.browser.focusedDirectory == nil)
        #expect(store.sessionFilePanes[id]?.browser.expanded.contains("Sources") == true)
        store.toggleSessionDirectory("docs", sessionID: id)
        store.closeWorkbenchTab(.file(first.path), sessionID: id)
        #expect(store.sessionFilePanes[id]?.selectedPath == second.path)
        #expect(store.sessionFilePanes[id]?.browser.focusedDirectory == nil)
    }

    @Test func olderFileReadDoesNotReplaceNewerSelection() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let session = TestFixtures.makeSession()
        store.sessionsById[session.sessionId] = session
        let slowURL = try #require(URL(string: "slow.swift"))
        let fastURL = try #require(URL(string: "fast.swift"))
        let slow = try #require(KotoSessionFileLocation(url: slowURL, cwd: session.cwd))
        let fast = try #require(KotoSessionFileLocation(url: fastURL, cwd: session.cwd))
        let older = Task { await store.openSessionFile(slow, sessionID: session.sessionId) }
        let pending = await waitUntilMain { recorded.hasPendingFileResponse }
        try #require(pending)
        await store.openSessionFile(fast, sessionID: session.sessionId)
        recorded.releaseFileResponse()
        await older.value
        #expect(store.sessionFilePanes[session.sessionId]?.selectedPath == "fast.swift")
        #expect(store.sessionFilePanes[session.sessionId]?.tabs.map(\.path) == ["fast.swift"])
    }

    @Test func fetchHarnessSkillsRoutesLocalCachesRefreshesAndDegradesGracefully() async throws {
        let recorded = RecordedRPCs()
        let initialSkills = [
            KotoHarnessSkillEntry(
                name: "tdd",
                description: "Test-driven development",
                scope: .project,
                path: "/Users/dev/Koto/.agents/skills/tdd/SKILL.md",
                userInvocationOnly: false
            ),
        ]
        recorded.setLocalSkills(initialSkills)

        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }

        // Empty before fetch
        #expect(store.cachedHarnessSkills(machineId: nil, harnessId: .codex, cwd: "/Users/dev/Koto").isEmpty)

        // First fetch hits local loopback RPC
        let fetched = await store.fetchHarnessSkills(machineId: nil, harnessId: .codex, cwd: "/Users/dev/Koto")
        #expect(fetched == initialSkills)
        #expect(recorded.localCount(method: "harness.skills.list") == 1)
        #expect(recorded.remoteCount(method: "harness.skills.list") == 0)

        // Synchronous cache lookup matches both nil and explicit localMachineId
        #expect(store.cachedHarnessSkills(machineId: nil, harnessId: .codex, cwd: "/Users/dev/Koto") == initialSkills)
        #expect(store.cachedHarnessSkills(machineId: "machine-local", harnessId: .codex, cwd: "/Users/dev/Koto") == initialSkills)

        // Second fetch within TTL hits cache without issuing RPC
        let cached = await store.fetchHarnessSkills(machineId: "machine-local", harnessId: .codex, cwd: "/Users/dev/Koto")
        #expect(cached == initialSkills)
        #expect(recorded.localCount(method: "harness.skills.list") == 1)

        // forceRefresh bypasses cache and forwards forceRefresh=true
        let refreshedSkills = [
            KotoHarnessSkillEntry(
                name: "code-review",
                description: "Review changes",
                scope: .user,
                path: "/Users/dev/.codex/skills/code-review/SKILL.md",
                userInvocationOnly: true
            ),
        ]
        recorded.setLocalSkills(refreshedSkills)
        let refreshed = await store.fetchHarnessSkills(
            machineId: nil,
            harnessId: .codex,
            cwd: "/Users/dev/Koto",
            forceRefresh: true
        )
        #expect(refreshed == refreshedSkills)
        #expect(recorded.localCount(method: "harness.skills.list") == 2)
        let lastParams = try KotoJSONCodec.decode(
            KotoHarnessSkillsListParams.self,
            from: recorded.localRequests.last(where: { $0.method == "harness.skills.list" })?.params ?? [:]
        )
        #expect(lastParams.forceRefresh == true)

        // RPC failure falls back to cached value when available, and [] when uncached
        recorded.setFailLocal("harness.skills.list", true)
        let degraded = await store.fetchHarnessSkills(
            machineId: nil,
            harnessId: .codex,
            cwd: "/Users/dev/Koto",
            forceRefresh: true
        )
        #expect(degraded == refreshedSkills)

        let uncachedDegraded = await store.fetchHarnessSkills(
            machineId: nil,
            harnessId: .claude,
            cwd: "/Users/dev/OtherRepo"
        )
        #expect(uncachedDegraded.isEmpty)
        #expect(store.harnessSkillCatalog(machineId: nil, harnessId: .claude, cwd: "/Users/dev/OtherRepo") == nil)
    }

    @Test func retryReplacesAnEmptyStartupCatalogForTranscriptReaders() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }
        let cwd = "/Users/dev/Koto"
        #expect(store.harnessSkillCatalog(machineId: nil, harnessId: .codex, cwd: cwd) == nil)
        #expect(await store.fetchHarnessSkills(machineId: nil, harnessId: .codex, cwd: cwd).isEmpty)
        #expect(store.harnessSkillCatalog(machineId: nil, harnessId: .codex, cwd: cwd)?.isEmpty == true)
        let skill = KotoHarnessSkillEntry(
            name: "grill-with-docs", description: "Review the design", scope: .project,
            path: "\(cwd)/.agents/skills/grill-with-docs/SKILL.md", userInvocationOnly: false
        )
        recorded.setLocalSkills([skill])
        _ = await store.fetchHarnessSkills(machineId: nil, harnessId: .codex, cwd: cwd, forceRefresh: true)
        #expect(store.cachedHarnessSkills(machineId: "machine-local", harnessId: .codex, cwd: cwd) == [skill])
    }

    @Test func fetchHarnessSkillsRoutesRemoteViaHubProxyAndCachesPerMachine() async throws {
        let recorded = RecordedRPCs()
        let remoteSkills = [
            KotoHarnessSkillEntry(
                name: "deploy-linux",
                description: "Deploy on remote Linux",
                scope: .project,
                path: "/srv/app/.claude/skills/deploy-linux/SKILL.md",
                userInvocationOnly: false
            ),
        ]
        recorded.setRemoteSkills(remoteSkills)

        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }

        let fetched = await store.fetchHarnessSkills(
            machineId: "machine-remote",
            harnessId: .claude,
            cwd: "/srv/app"
        )
        #expect(fetched == remoteSkills)
        #expect(recorded.localCount(method: "harness.skills.list") == 0)
        #expect(recorded.remoteCount(method: "harness.skills.list") == 1)
        #expect(recorded.hubProxyRequests.first?.machineId == "machine-remote")
        #expect(store.cachedHarnessSkills(machineId: "machine-remote", harnessId: .claude, cwd: "/srv/app") == remoteSkills)
        #expect(store.cachedHarnessSkills(machineId: nil, harnessId: .claude, cwd: "/srv/app").isEmpty)

        // Second call within TTL hits cache
        let cached = await store.fetchHarnessSkills(
            machineId: "machine-remote",
            harnessId: .claude,
            cwd: "/srv/app"
        )
        #expect(cached == remoteSkills)
        #expect(recorded.remoteCount(method: "harness.skills.list") == 1)

        // Failure on remote returns cached skills gracefully
        recorded.setFailRemote("harness.skills.list", true)
        let fallback = await store.fetchHarnessSkills(
            machineId: "machine-remote",
            harnessId: .claude,
            cwd: "/srv/app",
            forceRefresh: true
        )
        #expect(fallback == remoteSkills)

        await store.unpairHub()
        #expect(store.cachedHarnessSkills(machineId: "machine-remote", harnessId: .claude, cwd: "/srv/app").isEmpty)
    }

    @Test func searchProjectFilesRoutesLocalAndRemoteForwardsQueryLimitAndDegradesGracefully() async throws {
        let recorded = RecordedRPCs()
        let localFiles = [
            KotoProjectFileSearchEntry(
                relativePath: "Sources/App.swift",
                basename: "App.swift",
                directory: "Sources",
                isImage: false,
                fileExtension: "swift"
            ),
        ]
        let remoteFiles = [
            KotoProjectFileSearchEntry(
                relativePath: "assets/logo.png",
                basename: "logo.png",
                directory: "assets",
                isImage: true,
                fileExtension: "png"
            ),
        ]
        recorded.setLocalFiles(localFiles)
        recorded.setRemoteFiles(remoteFiles)

        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }

        // Local search with default limit (50)
        let localResult = await store.searchProjectFiles(
            machineId: nil,
            cwd: "/Users/dev/Koto",
            query: "App"
        )
        #expect(localResult == localFiles)
        #expect(recorded.localCount(method: "project.files.search") == 1)
        let localParams = try KotoJSONCodec.decode(
            KotoProjectFilesSearchParams.self,
            from: recorded.localRequests.last(where: { $0.method == "project.files.search" })?.params ?? [:]
        )
        #expect(localParams.cwd == "/Users/dev/Koto")
        #expect(localParams.query == "App")
        #expect(localParams.limit == 50)

        // Remote search with custom limit
        let remoteResult = await store.searchProjectFiles(
            machineId: "machine-remote",
            cwd: "/srv/app",
            query: "logo",
            limit: 12
        )
        #expect(remoteResult == remoteFiles)
        #expect(recorded.remoteCount(method: "project.files.search") == 1)
        let remoteProxy = recorded.hubProxyRequests.last(where: { $0.method == "project.files.search" })
        #expect(remoteProxy?.machineId == "machine-remote")
        let remoteParams = try KotoJSONCodec.decode(
            KotoProjectFilesSearchParams.self,
            from: remoteProxy?.params ?? [:]
        )
        #expect(remoteParams.cwd == "/srv/app")
        #expect(remoteParams.query == "logo")
        #expect(remoteParams.limit == 12)

        // Graceful failure degradation on both topologies
        recorded.setFailLocal("project.files.search", true)
        recorded.setFailRemote("project.files.search", true)
        #expect(await store.searchProjectFiles(machineId: nil, cwd: "/Users/dev/Koto", query: "App").isEmpty)
        #expect(await store.searchProjectFiles(machineId: "machine-remote", cwd: "/srv/app", query: "logo").isEmpty)
    }

    @Test func loadProjectImageThumbnailReadsLocalDirectlyAndRejectsPathEscape() async throws {
        let recorded = RecordedRPCs()
        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }

        let baseTemp = FileManager.default.temporaryDirectory
            .appendingPathComponent("koto-thumb-test-\(UUID().uuidString)", isDirectory: true)
        let workspaceDir = baseTemp.appendingPathComponent("repo", isDirectory: true)
        let assetsDir = workspaceDir.appendingPathComponent("assets", isDirectory: true)
        try FileManager.default.createDirectory(at: assetsDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: baseTemp) }

        let imageBytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x01, 0x02])
        let localImageURL = assetsDir.appendingPathComponent("hero.png")
        try imageBytes.write(to: localImageURL)

        let outsideSecretURL = baseTemp.appendingPathComponent("secret.png")
        try Data([0xDE, 0xAD, 0xBE, 0xEF]).write(to: outsideSecretURL)

        let escapingSymlinkURL = assetsDir.appendingPathComponent("escape.png")
        try FileManager.default.createSymbolicLink(at: escapingSymlinkURL, withDestinationURL: outsideSecretURL)

        let cwd = workspaceDir.path

        // Valid local file reads directly without RPC and populates cache
        let loaded = await store.loadProjectImageThumbnail(
            machineId: nil,
            cwd: cwd,
            relativePath: "assets/hero.png"
        )
        #expect(loaded == imageBytes)
        #expect(recorded.localCount(method: "project.image.thumbnail") == 0)
        #expect(recorded.remoteCount(method: "project.image.thumbnail") == 0)
        #expect(store.cachedProjectImageThumbnail(machineId: nil, cwd: cwd, relativePath: "assets/hero.png") == imageBytes)
        #expect(store.cachedProjectImageThumbnail(machineId: "machine-local", cwd: cwd, relativePath: "assets/hero.png") == imageBytes)

        // Path traversal, absolute paths, escaping symlinks, and missing files are all rejected
        #expect(await store.loadProjectImageThumbnail(machineId: nil, cwd: cwd, relativePath: "../secret.png") == nil)
        #expect(await store.loadProjectImageThumbnail(machineId: nil, cwd: cwd, relativePath: outsideSecretURL.path) == nil)
        #expect(await store.loadProjectImageThumbnail(machineId: "machine-local", cwd: cwd, relativePath: "assets/escape.png") == nil)
        #expect(await store.loadProjectImageThumbnail(machineId: nil, cwd: cwd, relativePath: "assets/missing.png") == nil)
        #expect(recorded.localCount(method: "project.image.thumbnail") == 0)
        #expect(recorded.remoteCount(method: "project.image.thumbnail") == 0)
    }

    @Test func loadProjectImageThumbnailRoutesRemoteViaHubProxyDecodesCachesAndDegradesGracefully() async throws {
        let recorded = RecordedRPCs()
        let expectedBytes = Data([0x89, 0x50, 0x4E, 0x47, 0x11, 0x22, 0x33, 0x44])
        recorded.setRemoteThumbnailBase64(expectedBytes.base64EncodedString())

        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }

        #expect(store.cachedProjectImageThumbnail(machineId: "machine-remote", cwd: "/srv/app", relativePath: "docs/diagram.png") == nil)

        // First call issues remote Hub proxy RPC and decodes base64
        let first = await store.loadProjectImageThumbnail(
            machineId: "machine-remote",
            cwd: "/srv/app",
            relativePath: "docs/diagram.png",
            maxDimension: 96
        )
        #expect(first == expectedBytes)
        #expect(recorded.localCount(method: "project.image.thumbnail") == 0)
        #expect(recorded.remoteCount(method: "project.image.thumbnail") == 1)

        let proxyReq = recorded.hubProxyRequests.last(where: { $0.method == "project.image.thumbnail" })
        #expect(proxyReq?.machineId == "machine-remote")
        let params = try KotoJSONCodec.decode(
            KotoProjectImageThumbnailParams.self,
            from: proxyReq?.params ?? [:]
        )
        #expect(params.cwd == "/srv/app")
        #expect(params.relativePath == "docs/diagram.png")
        #expect(params.maxDimension == 96)

        // Synchronous cache lookup succeeds
        #expect(store.cachedProjectImageThumbnail(machineId: "machine-remote", cwd: "/srv/app", relativePath: "docs/diagram.png") == expectedBytes)

        // Second call hits in-memory cache without issuing a second RPC
        let second = await store.loadProjectImageThumbnail(
            machineId: "machine-remote",
            cwd: "/srv/app",
            relativePath: "docs/diagram.png",
            maxDimension: 96
        )
        #expect(second == expectedBytes)
        #expect(recorded.remoteCount(method: "project.image.thumbnail") == 1)

        // Invalid base64 degrades gracefully to nil
        recorded.setRemoteThumbnailBase64("!!!not-valid-base64!!!")
        let invalid = await store.loadProjectImageThumbnail(
            machineId: "machine-remote",
            cwd: "/srv/app",
            relativePath: "docs/corrupt.png"
        )
        #expect(invalid == nil)
        #expect(store.cachedProjectImageThumbnail(machineId: "machine-remote", cwd: "/srv/app", relativePath: "docs/corrupt.png") == nil)

        // RPC failure degrades gracefully to nil
        recorded.setFailRemote("project.image.thumbnail", true)
        let failed = await store.loadProjectImageThumbnail(
            machineId: "machine-remote",
            cwd: "/srv/app",
            relativePath: "docs/offline.png"
        )
        #expect(failed == nil)
    }

    @Test func clampsSearchLimitAndThumbnailMaxDimensionToProtocolBounds() async throws {
        let recorded = RecordedRPCs()
        let expectedBytes = Data([0x89, 0x50, 0x4E, 0x47])
        recorded.setRemoteThumbnailBase64(expectedBytes.base64EncodedString())

        let (store, cleanup) = try await makeDualStore(recorded: recorded)
        defer { Task { await cleanup() } }

        // limit clamped to 1...200
        _ = await store.searchProjectFiles(machineId: nil, cwd: "/repo", query: "a", limit: 999)
        _ = await store.searchProjectFiles(machineId: nil, cwd: "/repo", query: "b", limit: 0)
        let searchParams = try recorded.localRequests
            .filter { $0.method == "project.files.search" }
            .map { try KotoJSONCodec.decode(KotoProjectFilesSearchParams.self, from: $0.params ?? [:]) }
        #expect(searchParams.map(\.limit) == [200, 1])

        // maxDimension clamped to 16...256
        _ = await store.loadProjectImageThumbnail(
            machineId: "machine-remote",
            cwd: "/srv/app",
            relativePath: "img/large.png",
            maxDimension: 1024
        )
        _ = await store.loadProjectImageThumbnail(
            machineId: "machine-remote",
            cwd: "/srv/app",
            relativePath: "img/tiny.png",
            maxDimension: 4
        )
        let thumbParams = try recorded.hubProxyRequests
            .filter { $0.method == "project.image.thumbnail" }
            .map { try KotoJSONCodec.decode(KotoProjectImageThumbnailParams.self, from: $0.params ?? [:]) }
        #expect(thumbParams.map(\.maxDimension) == [256, 16])
    }
}
