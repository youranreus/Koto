import Foundation
import KotoProtocol
@testable import KotoCore

enum TestFixtures {
    static func makeDiscovery(
        ownerId: String = "owner-1",
        machineId: String = "machine-local",
        pid: Int = 4242,
        host: String = "127.0.0.1",
        port: Int = 49152,
        wsUrl: String? = nil,
        loopbackToken: String = "tok-secret-1",
        epochId: String = "epoch-1",
        protocolVersion: Int = KotoProtocolMetadata.protocolVersion,
        startedAt: String = "2026-12-10T10:00:00Z"
    ) -> KotoDaemonDiscoveryInfo {
        KotoDaemonDiscoveryInfo(
            ownerId: ownerId,
            machineId: machineId,
            pid: pid,
            host: host,
            port: port,
            wsUrl: wsUrl ?? "ws://\(host):\(port)/ws",
            loopbackToken: loopbackToken,
            epochId: epochId,
            protocolVersion: protocolVersion,
            startedAt: startedAt
        )
    }

    static func makeMachineState(
        machineId: String = "machine-local",
        name: String = "MacBook Pro",
        status: KotoMachineStatus = .online,
        epochId: String = "epoch-1",
        machineSeq: Int = 1
    ) -> KotoMachineState {
        KotoMachineState(
            machineId: machineId,
            name: name,
            platform: "darwin",
            arch: "arm64",
            status: status,
            epochId: epochId,
            machineSeq: machineSeq,
            localCeiling: .readOnly,
            maxRuntimeMode: .autoAcceptEdits,
            mindMaxRuntimeMode: .approvalRequired,
            allowRemoteTerminal: false,
            startedAt: "2026-12-10T10:00:00Z",
            version: "0.1.0"
        )
    }

    static func makeProject(
        projectId: String = "proj-1",
        machineId: String = "machine-local",
        rootPath: String = "/Users/dev/Koto",
        name: String = "Koto",
        updatedAt: String = "2026-12-10T10:01:00Z"
    ) -> KotoProject {
        KotoProject(
            projectId: projectId,
            machineId: machineId,
            rootPath: rootPath,
            name: name,
            repoIdentity: "github.com/youranreus/koto",
            defaultBranch: "master",
            maxRuntimeMode: .autoAcceptEdits,
            createdAt: "2026-12-10T10:00:00Z",
            updatedAt: updatedAt
        )
    }

    static func makeCapabilities(steer: Bool = false) -> KotoHarnessCapabilities {
        KotoHarnessCapabilities(
            resumeSession: true,
            loadSession: true,
            listSessions: true,
            cancelTurn: true,
            steerTurn: steer,
            requestPermission: true,
            thinkingStream: true,
            planStream: false,
            diffStream: false,
            imageInput: true,
            embeddedContext: true,
            rewindCheckpoint: false
        )
    }

    static func makeSession(
        sessionId: String = "sess-1",
        projectId: String = "proj-1",
        machineId: String = "machine-local",
        title: String = "Implement KotoCore",
        status: KotoCodingSessionStatus = .idle,
        sessionSeq: Int = 0,
        turn: String? = nil,
        harnessLoaded: Bool = true,
        lastActivityAt: String = "2026-12-10T10:02:00Z",
        cwd: String = "/Users/dev/Koto"
    ) -> KotoCodingSession {
        KotoCodingSession(
            sessionId: sessionId,
            projectId: projectId,
            machineId: machineId,
            harnessId: .antigravity,
            harnessSessionId: "agy-1",
            title: title,
            cwd: cwd,
            status: status,
            runtimeMode: .approvalRequired,
            interactionMode: .default,
            origin: .user,
            handoffFromSessionId: nil,
            capabilities: makeCapabilities(steer: turn != nil),
            sessionSeq: sessionSeq,
            activeTurnId: turn,
            queuedTurnCount: 0,
            pendingRuntimeRequestCount: 0,
            harnessLoaded: harnessLoaded,
            createdAt: "2026-12-10T10:00:00Z",
            updatedAt: lastActivityAt,
            lastActivityAt: lastActivityAt
        )
    }

    static func makeRuntimeRequest(
        requestId: String = "rr-1",
        sessionId: String = "sess-1",
        turnId: String = "turn-1",
        status: KotoRuntimeRequestStatus = .pending,
        decision: KotoRuntimeRequestDecision? = nil
    ) -> KotoRuntimeRequest {
        KotoRuntimeRequest(
            requestId: requestId,
            sessionId: sessionId,
            turnId: turnId,
            kind: .permission,
            status: status,
            title: "Run git status",
            message: "Allow harness to run git status?",
            toolCall: KotoToolCallSummary(
                toolCallId: "tc-1",
                title: "bash",
                kind: "execute",
                status: .pending
            ),
            options: [
                KotoRuntimeRequestOption(optionId: "opt-accept", name: "Allow once", kind: "allow_once", decision: .accept),
                KotoRuntimeRequestOption(optionId: "opt-decline", name: "Decline", kind: "reject_once", decision: .decline),
            ],
            decision: decision,
            createdAt: "2026-12-10T10:03:00Z",
            resolvedAt: status == .resolved ? "2026-12-10T10:03:05Z" : nil
        )
    }
}

/// Thread-safe in-memory mock connection for deterministic ConnectionRouter / KotoStore tests.
final class MockLoopbackConnection: LoopbackWebSocketConnection, @unchecked Sendable {
    let incomingMessages: AsyncThrowingStream<LoopbackTransportMessage, Error>
    private let continuation: AsyncThrowingStream<LoopbackTransportMessage, Error>.Continuation
    private let lock = NSLock()
    private var _sentFrames: [KotoWireFrame] = []
    private var _sentBinaryFrames: [Data] = []
    private var _pingCount = 0
    private var _closed = false
    private var _onClientFrame: (@Sendable (KotoWireFrame, MockLoopbackConnection) async -> Void)?
    private var _onBeforeClose: (@Sendable () async -> Void)?

    var sentFrames: [KotoWireFrame] {
        lock.withLock { _sentFrames }
    }

    var sentBinaryFrames: [Data] {
        lock.withLock { _sentBinaryFrames }
    }

    var pingCount: Int {
        lock.withLock { _pingCount }
    }

    var isClosed: Bool {
        lock.withLock { _closed }
    }

    init(
        onClientFrame: (@Sendable (KotoWireFrame, MockLoopbackConnection) async -> Void)? = nil,
        onBeforeClose: (@Sendable () async -> Void)? = nil
    ) {
        self._onClientFrame = onClientFrame
        self._onBeforeClose = onBeforeClose
        var captured: AsyncThrowingStream<LoopbackTransportMessage, Error>.Continuation?
        self.incomingMessages = AsyncThrowingStream { cont in
            captured = cont
        }
        self.continuation = captured!
    }

    func send(_ message: LoopbackTransportMessage) async throws {
        if isClosed {
            throw KotoCoreError.transportClosed("Mock connection closed")
        }
        if case .text(let text) = message, let data = text.data(using: .utf8) {
            let frame = try JSONDecoder().decode(KotoWireFrame.self, from: data)
            let handler = lock.withLock { () -> (@Sendable (KotoWireFrame, MockLoopbackConnection) async -> Void)? in
                _sentFrames.append(frame)
                return _onClientFrame
            }
            if let handler {
                await handler(frame, self)
            }
        } else if case .binary(let data) = message {
            lock.withLock {
                _sentBinaryFrames.append(data)
            }
        }
    }

    var pingDelay: Duration = .zero

    func sendPing() async throws {
        lock.withLock { _pingCount += 1 }
        if pingDelay > .zero { try await Task.sleep(for: pingDelay) }
        if isClosed {
            throw KotoCoreError.transportClosed("Mock connection closed")
        }
    }

    func close(code: Int, reason: String?) async {
        let beforeClose = lock.withLock { _onBeforeClose }
        if let beforeClose {
            await beforeClose()
        }
        let shouldFinish = lock.withLock { () -> Bool in
            if _closed { return false }
            _closed = true
            return true
        }
        if shouldFinish {
            continuation.finish()
        }
    }

    func pushServerFrame(_ frame: KotoWireFrame) {
        guard let data = try? JSONEncoder().encode(frame),
              let text = String(data: data, encoding: .utf8) else {
            return
        }
        continuation.yield(.text(text))
    }

    func pushServerBinary(_ data: Data) {
        continuation.yield(.binary(data))
    }

    func simulateDisconnect(error: Error? = nil) {
        let shouldFinish = lock.withLock { () -> Bool in
            if _closed { return false }
            _closed = true
            return true
        }
        if shouldFinish {
            if let error {
                continuation.finish(throwing: error)
            } else {
                continuation.finish()
            }
        }
    }
}

final class MockLoopbackDialer: LoopbackWebSocketDialer, @unchecked Sendable {
    struct DialAttempt: Sendable {
        let url: URL
        let headers: [String: String]
    }

    private let lock = NSLock()
    private var _attempts: [DialAttempt] = []
    private let handler: @Sendable (URL, [String: String], Int) async throws -> MockLoopbackConnection

    var attempts: [DialAttempt] {
        lock.withLock { _attempts }
    }

    init(handler: @escaping @Sendable (URL, [String: String], Int) async throws -> MockLoopbackConnection) {
        self.handler = handler
    }

    func dial(url: URL, headers: [String: String]) async throws -> any LoopbackWebSocketConnection {
        let index = lock.withLock { () -> Int in
            _attempts.append(DialAttempt(url: url, headers: headers))
            return _attempts.count
        }
        return try await handler(url, headers, index)
    }
}

final class MutableDiscoveryReader: DaemonDiscoveryReader, @unchecked Sendable {
    private let lock = NSLock()
    private var _result: Result<ValidatedLoopbackEndpoint, Error>

    init(discovery: KotoDaemonDiscoveryInfo) throws {
        let endpoint = try LoopbackDiscoveryValidator.validate(discovery)
        self._result = .success(endpoint)
    }

    func setDiscovery(_ discovery: KotoDaemonDiscoveryInfo) throws {
        let endpoint = try LoopbackDiscoveryValidator.validate(discovery)
        lock.withLock { _result = .success(endpoint) }
    }

    func setError(_ error: Error) {
        lock.withLock { _result = .failure(error) }
    }

    func readEndpoint() throws -> ValidatedLoopbackEndpoint {
        try lock.withLock { _result }.get()
    }
}

func waitUntil(
    timeout: Duration = .seconds(3),
    pollInterval: Duration = .milliseconds(10),
    condition: @Sendable () async -> Bool
) async -> Bool {
    let clock = ContinuousClock()
    let deadline = clock.now + timeout
    while clock.now < deadline {
        if await condition() {
            return true
        }
        try? await Task.sleep(for: pollInterval)
    }
    return await condition()
}

@MainActor
func waitUntilMain(
    timeout: Duration = .seconds(3),
    pollInterval: Duration = .milliseconds(10),
    condition: @MainActor () -> Bool
) async -> Bool {
    let clock = ContinuousClock()
    let deadline = clock.now + timeout
    while clock.now < deadline {
        if condition() {
            return true
        }
        try? await Task.sleep(for: pollInterval)
    }
    return condition()
}
