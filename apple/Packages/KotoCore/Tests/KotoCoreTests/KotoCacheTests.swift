import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("GRDB Cache Cold-Start & Cursor Catch-Up")
@MainActor
struct KotoCacheTests {
    @Test func restoresProjectsSessionsAndDraftsOnColdStartThenCatchesUpByCursorOnConnect() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("koto-grdb-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let dbPath = tempDir.appendingPathComponent("koto-cache.sqlite").path

        // Phase 1: Populate Store #1 and persist to GRDB
        do {
            let cache1 = try KotoCacheDatabase(path: dbPath)
            let store1 = KotoStore(cache: cache1)

            let project1 = TestFixtures.makeProject(projectId: "proj-1", name: "Koto")
            let session1 = TestFixtures.makeSession(sessionId: "sess-1", projectId: "proj-1", title: "Cached Session", sessionSeq: 3)

            store1.applyDirectorySnapshot(
                KotoMachineDirectorySnapshot(
                    epochId: "epoch-1",
                    machineSeq: 5,
                    machine: TestFixtures.makeMachineState(epochId: "epoch-1", machineSeq: 5),
                    projects: [project1],
                    sessions: [session1],
                    generatedAt: "2026-12-10T10:00:00Z"
                ),
                markSessionDetailsStale: false
            )

            let userEv = KotoEventFrame(
                channel: "session:sess-1",
                event: "session.user_message",
                seq: 3,
                epochId: "epoch-1",
                timestamp: "2026-12-10T10:01:00Z",
                payload: try KotoJSONCodec.encodeToObject(
                    KotoSessionUserMessagePayload(sessionId: "sess-1", turnId: "turn-1", text: "Hello from history")
                )
            )
            store1.applySessionSnapshot(
                KotoSessionSnapshot(
                    epochId: "epoch-1",
                    sessionSeq: 3,
                    session: session1,
                    activeTurn: nil,
                    queuedTurns: [],
                    pendingRuntimeRequests: [],
                    recentEvents: [userEv],
                    draftSnapshot: nil,
                    generatedAt: "2026-12-10T10:01:00Z"
                )
            )

            store1.setComposerDraft("Unsent offline draft", for: "sess-1")
        }

        // Phase 2: Reopen GRDB in brand-new Store #2 — verify instant cold-start read-only hydration!
        let discovery = TestFixtures.makeDiscovery(port: 50300, loopbackToken: "tok-catchup", epochId: "epoch-1")
        let reader = try MutableDiscoveryReader(discovery: discovery)

        final class CapturedCursors: @unchecked Sendable {
            private let lock = NSLock()
            var eventsSub: KotoSubFrame?
            var sessionSub: KotoSubFrame?

            func setEventsSub(_ sub: KotoSubFrame) { lock.withLock { eventsSub = sub } }
            func setSessionSub(_ sub: KotoSubFrame) { lock.withLock { sessionSub = sub } }
        }
        let cursors = CapturedCursors()

        let project2 = TestFixtures.makeProject(projectId: "proj-2", name: "New Project After Reconnect")

        let dialer = MockLoopbackDialer { _, _, _ in
            MockLoopbackConnection { frame, conn in
                switch frame {
                case .hello:
                    conn.pushServerFrame(.helloAck(
                        KotoHelloAckFrame(
                            protocolVersion: KotoProtocolMetadata.protocolVersion,
                            role: .machine,
                            capabilities: ["stream-mux", "projects", "sessions"],
                            epochId: "epoch-1"
                        )
                    ))

                case .sub(let sub) where sub.channel == "events":
                    cursors.setEventsSub(sub)
                    let ack = KotoMachineSubscribeAckResult(
                        mode: .incremental,
                        epochId: "epoch-1",
                        machineSeq: 6,
                        replayCount: 1
                    )
                    conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                    // Replay missed machineSeq 6
                    let ev6 = KotoEventFrame(
                        channel: "events",
                        event: "project.registered",
                        seq: 6,
                        epochId: "epoch-1",
                        timestamp: "2026-12-10T10:05:00Z",
                        payload: try! KotoJSONCodec.encodeToObject(KotoProjectRegisteredPayload(project: project2))
                    )
                    conn.pushServerFrame(.event(ev6))

                case .sub(let sub) where sub.channel == "session:sess-1":
                    cursors.setSessionSub(sub)
                    let ack = KotoSessionSubscribeAckResult(
                        mode: .incremental,
                        epochId: "epoch-1",
                        sessionId: "sess-1",
                        sessionSeq: 4,
                        replayCount: 1,
                        hasActiveTurn: false
                    )
                    conn.pushServerFrame(.res(KotoResFrame(id: sub.id, ok: true, result: try! KotoJSONCodec.encodeToValue(ack))))
                    // Replay missed sessionSeq 4
                    let ev4 = KotoEventFrame(
                        channel: "session:sess-1",
                        event: "session.assistant_message",
                        seq: 4,
                        epochId: "epoch-1",
                        timestamp: "2026-12-10T10:05:01Z",
                        payload: try! KotoJSONCodec.encodeToObject(
                            KotoSessionAssistantMessagePayload(sessionId: "sess-1", turnId: "turn-1", text: "Caught up reply!")
                        )
                    )
                    conn.pushServerFrame(.event(ev4))

                default:
                    break
                }
            }
        }

        let cache2 = try KotoCacheDatabase(path: dbPath)
        let router2 = ConnectionRouter(discoveryReader: reader, dialer: dialer)
        let store2 = KotoStore(router: router2, cache: cache2)

        // Immediately visible BEFORE connecting (cold-start read-only!)
        #expect(store2.isReadOnly == true)
        #expect(store2.epochId == "epoch-1")
        #expect(store2.lastMachineSeq == 5)
        #expect(store2.projectsById["proj-1"]?.name == "Koto")
        #expect(store2.sessionsById["sess-1"]?.title == "Cached Session")
        #expect(store2.sessionDetailsById["sess-1"]?.lastSessionSeq == 3)
        #expect(store2.sessionDetailsById["sess-1"]?.transcript.count == 1)
        #expect(store2.composerDraft(for: "sess-1") == "Unsent offline draft")

        // Open session while still offline (registers desired subscription)
        try await store2.openSession("sess-1")

        // Phase 3: Connect via loopback and verify seamless cursor catch-up!
        store2.start()
        defer { Task { await store2.stop() } }

        let caughtUp = await waitUntilMain {
            !store2.isReadOnly
                && store2.projectsById["proj-2"]?.name == "New Project After Reconnect"
                && store2.sessionDetailsById["sess-1"]?.lastSessionSeq == 4
                && store2.sessionDetailsById["sess-1"]?.transcript.count == 2
        }
        #expect(caughtUp)

        // Verify exact cursors sent to machine!
        #expect(cursors.eventsSub?.afterSeq == 5)
        #expect(cursors.eventsSub?.epochId == "epoch-1")
        #expect(cursors.sessionSub?.afterSeq == 3)
        #expect(cursors.sessionSub?.epochId == "epoch-1")

        await store2.stop()
    }
}
