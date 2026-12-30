import CryptoKit
import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

private struct StubDiscoveryReader: DaemonDiscoveryReader {
    let endpoint: ValidatedLoopbackEndpoint

    func readEndpoint() throws -> ValidatedLoopbackEndpoint {
        endpoint
    }
}

actor MockAttachmentHTTPTransport: KotoAttachmentHTTPTransport {
    struct RecordedRequest: Sendable {
        let method: String
        let url: URL?
        let authHeader: String?
        let contentType: String?
        let filenameHeader: String?
        let sourceHeader: String?
        let attachmentIdHeader: String?
        let bodyCount: Int
    }

    var recorded: [RecordedRequest] = []
    private let handler: @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    init(handler: @escaping @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)) {
        self.handler = handler
    }

    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        recorded.append(
            RecordedRequest(
                method: request.httpMethod ?? "",
                url: request.url,
                authHeader: request.value(forHTTPHeaderField: "Authorization"),
                contentType: request.value(forHTTPHeaderField: "Content-Type"),
                filenameHeader: request.value(forHTTPHeaderField: "X-Koto-Filename"),
                sourceHeader: request.value(forHTTPHeaderField: "X-Koto-Attachment-Source"),
                attachmentIdHeader: request.value(forHTTPHeaderField: "X-Koto-Attachment-Id"),
                bodyCount: request.httpBody?.count ?? 0
            )
        )
        return try await handler(request)
    }

    func requestCount() -> Int {
        recorded.count
    }

    func lastRequest() -> RecordedRequest? {
        recorded.last
    }
}

private func makeTestEndpoint(port: Int = 45678, token: String = "secret-loopback-token") throws -> ValidatedLoopbackEndpoint {
    let info = KotoDaemonDiscoveryInfo(
        ownerId: "owner-1",
        machineId: "mach-1",
        pid: 1234,
        host: "127.0.0.1",
        port: port,
        wsUrl: "ws://127.0.0.1:\(port)/ws",
        loopbackToken: token,
        epochId: "epoch-1",
        protocolVersion: KotoProtocolMetadata.protocolVersion,
        startedAt: "2026-12-10T10:00:00.000Z"
    )
    return try LoopbackDiscoveryValidator.validate(info)
}

@Test func attachmentClientUploadsWithBearerAuthAndCachesLocally() async throws {
    let endpoint = try makeTestEndpoint()
    let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("koto-att-cache-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }

    let metadata = KotoAttachmentMetadata(
        attachmentId: "att-1",
        filename: "pasted.txt",
        mimeType: "text/plain",
        kind: .text,
        source: .pasteText,
        sizeBytes: 11,
        sha256: String(repeating: "a", count: 64),
        status: .available,
        textPreview: "hello world",
        createdAt: "2026-12-10T10:00:00.000Z",
        expiresAt: "2026-12-17T10:00:00.000Z"
    )

    let transport = MockAttachmentHTTPTransport { req in
        let respData = try JSONEncoder().encode(KotoAttachmentUploadResponse(attachment: metadata))
        let httpResp = HTTPURLResponse(url: req.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!
        return (respData, httpResp)
    }

    let client = KotoAttachmentClient(
        discoveryReader: StubDiscoveryReader(endpoint: endpoint),
        transport: transport,
        cacheDirectory: tempDir
    )

    let uploaded = try await client.upload(
        data: Data("hello world".utf8),
        filename: "pasted.txt",
        mimeType: "text/plain",
        source: .pasteText
    )
    #expect(uploaded == metadata)

    let lastReq = await transport.lastRequest()
    #expect(lastReq?.method == "POST")
    #expect(lastReq?.url?.absoluteString == "http://127.0.0.1:45678/api/v1/attachments")
    #expect(lastReq?.authHeader == "Bearer secret-loopback-token")
    #expect(lastReq?.contentType == "text/plain")
    #expect(lastReq?.sourceHeader == "paste_text")

    // Subsequent download hits local cache without another HTTP request
    let downloaded = try await client.download(attachmentId: "att-1")
    #expect(downloaded == .available(data: Data("hello world".utf8), contentType: nil))
    #expect(await transport.requestCount() == 1)
    #expect(try await client.cacheBytes() == 11)
    try await client.clearCachedAttachments()
    #expect(try await client.cacheBytes() == 0)
    #expect(await client.cachedData(for: "att-1") == nil)
}

@Test func largeAttachmentResumesOnlyMissingParts() async throws {
    let endpoint = try makeTestEndpoint()
    let data = Data(repeating: 0x41, count: 10 * 1024 * 1024 + 1)
    let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    let transport = MockAttachmentHTTPTransport { req in
        let url = try #require(req.url)
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        #expect(req.value(forHTTPHeaderField: "Authorization") == "Bearer secret-loopback-token")
        switch url.lastPathComponent {
        case "uploads":
            let reply: [String: Any] = ["uploadId": "job", "partBytes": 524288, "received": Array(0..<20)]
            return (try JSONSerialization.data(withJSONObject: reply), response)
        case "20":
            #expect(req.httpMethod == "PUT")
            #expect(req.httpBody == Data([0x41]))
            return (Data(), response)
        case "complete":
            let metadata = KotoAttachmentMetadata(attachmentId: "att-big", filename: "huge.bin",
                mimeType: "application/octet-stream", kind: .file, sizeBytes: data.count, sha256: digest,
                status: .available, createdAt: "2026-12-10T10:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z")
            return (try JSONEncoder().encode(KotoAttachmentUploadResponse(attachment: metadata)), response)
        default: throw KotoCoreError.decodingFailed("意外的上传请求")
        }
    }
    let client = KotoAttachmentClient(discoveryReader: StubDiscoveryReader(endpoint: endpoint),
                                      transport: transport, cacheDirectory: nil)
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: file) }
    try data.write(to: file)
    let uploaded = try await client.upload(file: file, filename: "huge.bin", mimeType: "application/octet-stream")
    #expect(uploaded.sha256 == digest)
    #expect(await transport.requestCount() == 3)
}

@Test func attachmentClientHandles410ExpiredResponse() async throws {
    let endpoint = try makeTestEndpoint()
    let expiredMetadata = KotoAttachmentMetadata(
        attachmentId: "att-exp",
        filename: "old.png",
        mimeType: "image/png",
        kind: .image,
        sizeBytes: 1234,
        sha256: String(repeating: "b", count: 64),
        status: .expired,
        createdAt: "2026-12-01T10:00:00.000Z",
        expiresAt: "2026-12-08T10:00:00.000Z",
        expiredAt: "2026-12-08T10:01:00.000Z"
    )

    let transport = MockAttachmentHTTPTransport { req in
        let body = try JSONEncoder().encode(
            KotoAttachmentErrorResponse(
                error: KotoError(code: .notFound, message: "Expired", retryable: false),
                attachment: expiredMetadata
            )
        )
        let httpResp = HTTPURLResponse(url: req.url!, statusCode: 410, httpVersion: nil, headerFields: nil)!
        return (body, httpResp)
    }

    let client = KotoAttachmentClient(
        discoveryReader: StubDiscoveryReader(endpoint: endpoint),
        transport: transport,
        cacheDirectory: nil
    )

    let result = try await client.download(attachmentId: "att-exp")
    #expect(result == .expired(metadata: expiredMetadata))
}

@MainActor
@Test func storeForbidsUploadWhenOfflineWhilePreservingExpiredHistoricalMetadata() async throws {
    let endpoint = try makeTestEndpoint()
    let transport = MockAttachmentHTTPTransport { req in
        let httpResp = HTTPURLResponse(url: req.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        return (Data(), httpResp)
    }
    let client = KotoAttachmentClient(
        discoveryReader: StubDiscoveryReader(endpoint: endpoint),
        transport: transport,
        cacheDirectory: nil
    )

    let store = KotoStore(router: nil, cache: nil, attachmentClient: client)
    #expect(store.isReadOnly)

    // Offline upload MUST be rejected
    do {
        _ = try await store.uploadAttachment(
            data: Data("abc".utf8),
            filename: "a.txt",
            mimeType: "text/plain"
        )
        Issue.record("Expected offline upload to fail")
    } catch let error as KotoCoreError {
        guard case .readOnlyDisconnected = error else {
            Issue.record("Expected readOnlyDisconnected error, got \(error)")
            return
        }
    }
    #expect(await transport.requestCount() == 0)

    // Historical expired attachment metadata still resolves cleanly as .expired offline
    let expired = KotoAttachmentMetadata(
        attachmentId: "att-hist",
        filename: "trace.txt",
        mimeType: "text/plain",
        kind: .text,
        source: .pasteText,
        sizeBytes: 50_000,
        sha256: String(repeating: "c", count: 64),
        status: .expired,
        textPreview: "Stack trace...",
        createdAt: "2026-12-01T10:00:00.000Z",
        expiresAt: "2026-12-08T10:00:00.000Z",
        expiredAt: "2026-12-08T10:05:00.000Z"
    )
    let result = try await store.fetchAttachmentData(for: expired)
    #expect(result == .expired(metadata: expired))
    #expect(result.isExpired)
    #expect(result.expiredPlaceholder?.filename == "trace.txt")
    #expect(result.expiredPlaceholder?.textPreview == "Stack trace...")
}

struct FailingDiscoveryReader: DaemonDiscoveryReader {
    func readEndpoint() throws -> ValidatedLoopbackEndpoint {
        throw KotoCoreError.discoveryNotFound("/tmp/missing/daemon.json")
    }
}

@Test func attachmentClientDualRoutesByTargetOwnershipWithPerRouteBearerAuth() async throws {
    let localEndpoint = try makeTestEndpoint(port: 45678, token: "local-loopback-token")
    let hubEndpoint = KotoHubAttachmentEndpoint(
        baseURL: URL(string: "https://hub.koto.test")!,
        bearerToken: "koto_c_0123456789abcdef_HubClientTokenSecretValue"
    )

    let localMeta = KotoAttachmentMetadata(
        attachmentId: "att-local-1",
        filename: "local.txt",
        mimeType: "text/plain",
        kind: .text,
        sizeBytes: 5,
        sha256: String(repeating: "1", count: 64),
        status: .available,
        createdAt: "2026-12-10T10:00:00.000Z",
        expiresAt: "2026-12-17T10:00:00.000Z"
    )
    let hubMeta = KotoAttachmentMetadata(
        attachmentId: "att-hub-1",
        filename: "remote.png",
        mimeType: "image/png",
        kind: .image,
        source: .pasteImage,
        sizeBytes: 8,
        sha256: String(repeating: "2", count: 64),
        status: .available,
        createdAt: "2026-12-10T10:00:00.000Z",
        expiresAt: "2027-01-09T10:00:00.000Z",
        lastAccessedAt: "2026-12-10T10:00:00.000Z"
    )

    let transport = MockAttachmentHTTPTransport { req in
        if req.httpMethod == "POST" {
            let meta = req.url?.host == "hub.koto.test" ? hubMeta : localMeta
            let respData = try JSONEncoder().encode(KotoAttachmentUploadResponse(attachment: meta))
            let httpResp = HTTPURLResponse(url: req.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!
            return (respData, httpResp)
        }
        let body = req.url?.host == "hub.koto.test" ? Data("hub-bytes".utf8) : Data("local-bytes".utf8)
        let httpResp = HTTPURLResponse(
            url: req.url!,
            statusCode: 200,
            httpVersion: nil,
            headerFields: ["Content-Type": "application/octet-stream"]
        )!
        return (body, httpResp)
    }

    let client = KotoAttachmentClient(
        discoveryReader: StubDiscoveryReader(endpoint: localEndpoint),
        hubEndpointProvider: StaticHubAttachmentEndpointProvider(endpoint: hubEndpoint),
        transport: transport,
        cacheDirectory: nil
    )

    // Verify route resolution for all target ownership variants
    #expect(try await client.resolveRoute(for: .localMachine) == .localLoopback)
    #expect(try await client.resolveRoute(for: .hub) == .hub)
    #expect(try await client.resolveRoute(for: .mindSession) == .hub)
    #expect(try await client.resolveRoute(for: .codingSession(machineId: "mach-1")) == .localLoopback)
    #expect(try await client.resolveRoute(for: .codingSession(machineId: "mach-remote-2")) == .hub)

    // 1. Local coding session uploads via local loopback with loopback Bearer token
    let uploadedLocal = try await client.upload(
        data: Data("local".utf8),
        filename: "local.txt",
        mimeType: "text/plain",
        target: .codingSession(machineId: "mach-1")
    )
    #expect(uploadedLocal == localMeta)
    let req1 = await transport.lastRequest()
    #expect(req1?.url?.absoluteString == "http://127.0.0.1:45678/api/v1/attachments")
    #expect(req1?.authHeader == "Bearer local-loopback-token")

    // 2. Remote coding session uploads via Hub with Hub Bearer token & optional attachmentId
    let uploadedHub = try await client.upload(
        data: Data([1, 2, 3, 4, 5, 6, 7, 8]),
        filename: "remote.png",
        mimeType: "image/png",
        source: .pasteImage,
        target: .codingSession(machineId: "mach-remote-2"),
        attachmentId: "att-hub-1"
    )
    #expect(uploadedHub == hubMeta)
    let req2 = await transport.lastRequest()
    #expect(req2?.url?.absoluteString == "https://hub.koto.test/api/v1/attachments")
    #expect(req2?.authHeader == "Bearer koto_c_0123456789abcdef_HubClientTokenSecretValue")
    #expect(req2?.attachmentIdHeader == "att-hub-1")

    // 3. Mind Session download hits Hub with Hub Bearer token
    let downloadedMind = try await client.download(attachmentId: "att-mind-9", target: .mindSession)
    #expect(downloadedMind == .available(data: Data("hub-bytes".utf8), contentType: "application/octet-stream"))
    let req3 = await transport.lastRequest()
    #expect(req3?.url?.absoluteString == "https://hub.koto.test/api/v1/attachments/att-mind-9")
    #expect(req3?.authHeader == "Bearer koto_c_0123456789abcdef_HubClientTokenSecretValue")
}

@Test func attachmentClientNeverFallsBackLocalToHub() async throws {
    let hubEndpoint = KotoHubAttachmentEndpoint(
        baseURL: URL(string: "https://hub.koto.test")!,
        bearerToken: "hub-token"
    )
    let transport = MockAttachmentHTTPTransport { req in
        let httpResp = HTTPURLResponse(url: req.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!
        return (Data(), httpResp)
    }

    // Local loopback discovery fails, while Hub endpoint IS configured
    let client = KotoAttachmentClient(
        discoveryReader: FailingDiscoveryReader(),
        hubEndpointProvider: StaticHubAttachmentEndpointProvider(endpoint: hubEndpoint),
        transport: transport,
        cacheDirectory: nil
    )

    // Local route MUST fail with discoveryNotFound — NEVER silently fall back to Hub (ADR-0001)
    do {
        _ = try await client.upload(
            data: Data("abc".utf8),
            filename: "a.txt",
            mimeType: "text/plain",
            target: .localMachine
        )
        Issue.record("Expected local upload to fail when local discovery is missing")
    } catch let error as KotoCoreError {
        guard case .discoveryNotFound = error else {
            Issue.record("Expected discoveryNotFound, got \(error)")
            return
        }
    }
    #expect(await transport.requestCount() == 0)


}

@Test func attachmentClientHub410ExpiredReturnsPlaceholderAndMissingHubThrows() async throws {
    let expiredMetadata = KotoAttachmentMetadata(
        attachmentId: "att-hub-exp",
        filename: "evicted.log",
        mimeType: "text/plain",
        kind: .text,
        sizeBytes: 4096,
        sha256: String(repeating: "e", count: 64),
        status: .expired,
        textPreview: "Evicted by Hub LRU",
        createdAt: "2026-11-01T10:00:00.000Z",
        expiresAt: "2026-12-01T10:00:00.000Z",
        expiredAt: "2026-12-02T10:00:00.000Z",
        lastAccessedAt: "2026-11-02T10:00:00.000Z"
    )

    let transport = MockAttachmentHTTPTransport { req in
        let body = try JSONEncoder().encode(
            KotoAttachmentErrorResponse(
                error: KotoError(
                    code: .notFound,
                    message: "Expired on Hub",
                    retryable: false,
                    details: ["reason": .string("attachment_expired")]
                ),
                attachment: expiredMetadata
            )
        )
        let httpResp = HTTPURLResponse(url: req.url!, statusCode: 410, httpVersion: nil, headerFields: nil)!
        return (body, httpResp)
    }

    // Without Hub endpoint configured, Hub route throws hubNotConfigured
    let unconfiguredClient = KotoAttachmentClient(
        discoveryReader: FailingDiscoveryReader(),
        hubEndpointProvider: nil,
        transport: transport,
        cacheDirectory: nil
    )
    do {
        _ = try await unconfiguredClient.download(attachmentId: "att-hub-exp", target: .hub)
        Issue.record("Expected hubNotConfigured error")
    } catch let error as KotoCoreError {
        guard case .hubNotConfigured = error else {
            Issue.record("Expected hubNotConfigured, got \(error)")
            return
        }
    }

    // Configure Hub endpoint dynamically -> 410 Gone returns .expired with placeholder metadata
    await unconfiguredClient.setHubEndpoint(
        KotoHubAttachmentEndpoint(
            baseURL: URL(string: "https://hub.koto.test")!,
            bearerToken: "hub-bearer-token"
        )
    )
    let result = try await unconfiguredClient.download(attachmentId: "att-hub-exp", target: .hub)
    #expect(result == .expired(metadata: expiredMetadata))
    #expect(result.isExpired)
    #expect(result.expiredPlaceholder == ExpiredAttachmentPlaceholder(metadata: expiredMetadata))
    #expect(result.expiredPlaceholder?.filename == "evicted.log")
    #expect(result.expiredPlaceholder?.textPreview == "Evicted by Hub LRU")
    #expect(result.expiredPlaceholder?.expiredAt == "2026-12-02T10:00:00.000Z")
}

@MainActor
@Test func storeAllowsHubAttachmentUploadAndDownloadWhenLocalLoopbackIsOffline() async throws {
    let hubMeta = KotoAttachmentMetadata(
        attachmentId: "att-mind-1",
        filename: "mind-note.txt",
        mimeType: "text/plain",
        kind: .text,
        sizeBytes: 9,
        sha256: String(repeating: "f", count: 64),
        status: .available,
        createdAt: "2026-12-10T10:00:00.000Z",
        expiresAt: "2027-01-09T10:00:00.000Z"
    )
    let transport = MockAttachmentHTTPTransport { req in
        if req.httpMethod == "POST" {
            let body = try JSONEncoder().encode(KotoAttachmentUploadResponse(attachment: hubMeta))
            let resp = HTTPURLResponse(url: req.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!
            return (body, resp)
        }
        let resp = HTTPURLResponse(
            url: req.url!,
            statusCode: 200,
            httpVersion: nil,
            headerFields: ["Content-Type": "text/plain"]
        )!
        return (Data("from-hub!".utf8), resp)
    }

    let client = KotoAttachmentClient(
        discoveryReader: FailingDiscoveryReader(),
        transport: transport,
        cacheDirectory: nil
    )
    let store = KotoStore(router: nil, cache: nil, attachmentClient: client)
    #expect(store.isReadOnly)

    await store.configureHubAttachmentEndpoint(
        KotoHubAttachmentEndpoint(
            baseURL: URL(string: "https://hub.koto.test")!,
            bearerToken: "hub-token-1"
        )
    )

    // Mind Session upload routes to Hub even while local Machine loopback is disconnected
    let uploaded = try await store.uploadAttachment(
        data: Data("from-hub!".utf8),
        filename: "mind-note.txt",
        mimeType: "text/plain",
        target: .mindSession
    )
    #expect(uploaded == hubMeta)

    // Remote attachment download also routes to Hub while local Machine is disconnected
    let remoteMeta = KotoAttachmentMetadata(
        attachmentId: "att-remote-only",
        filename: "remote.txt",
        mimeType: "text/plain",
        kind: .text,
        sizeBytes: 9,
        sha256: String(repeating: "9", count: 64),
        status: .available,
        createdAt: "2026-12-10T10:00:00.000Z",
        expiresAt: "2027-01-09T10:00:00.000Z"
    )
    let fetched = try await store.fetchAttachmentData(
        for: remoteMeta,
        target: .codingSession(machineId: "mach-remote-99")
    )
    #expect(fetched == .available(data: Data("from-hub!".utf8), contentType: "text/plain"))
}

private final class ToggleableDiscoveryReader: DaemonDiscoveryReader, @unchecked Sendable {
    private let lock = NSLock()
    private var result: Result<ValidatedLoopbackEndpoint, Error>

    init(initial: Result<ValidatedLoopbackEndpoint, Error>) {
        self.result = initial
    }

    func setResult(_ next: Result<ValidatedLoopbackEndpoint, Error>) {
        lock.lock()
        defer { lock.unlock() }
        self.result = next
    }

    func readEndpoint() throws -> ValidatedLoopbackEndpoint {
        lock.lock()
        let current = result
        lock.unlock()
        return try current.get()
    }
}

@Test func attachmentClientCachesDiscoveredLocalMachineIdAndNeverFallsBackToHubOnDisconnect() async throws {
    let localEndpoint = try makeTestEndpoint(port: 45679, token: "local-token")
    let discovery = ToggleableDiscoveryReader(initial: .success(localEndpoint))
    let hubEndpoint = KotoHubAttachmentEndpoint(
        baseURL: URL(string: "https://hub.koto.test")!,
        bearerToken: "hub-secret-token"
    )
    let localMeta = KotoAttachmentMetadata(
        attachmentId: "att-local-cached",
        filename: "local.txt",
        mimeType: "text/plain",
        kind: .text,
        sizeBytes: 5,
        sha256: String(repeating: "a", count: 64),
        status: .available,
        createdAt: "2026-12-10T10:00:00.000Z",
        expiresAt: "2026-12-17T10:00:00.000Z"
    )
    let transport = MockAttachmentHTTPTransport { req in
        let respData = try JSONEncoder().encode(KotoAttachmentUploadResponse(attachment: localMeta))
        let httpResp = HTTPURLResponse(url: req.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!
        return (respData, httpResp)
    }

    let client = KotoAttachmentClient(
        discoveryReader: discovery,
        hubEndpointProvider: StaticHubAttachmentEndpointProvider(endpoint: hubEndpoint),
        transport: transport,
        cacheDirectory: nil
    )

    // Initial local operation observes local machineId = "mach-1"
    #expect(try await client.resolveRoute(for: .codingSession(machineId: "mach-1")) == .localLoopback)

    // Local loopback disconnects and daemon.json disappears
    discovery.setResult(.failure(KotoCoreError.discoveryNotFound("/tmp/missing/daemon.json")))

    // Local coding session MUST stay pinned to .localLoopback and NEVER fall back to .hub (ADR-0008)
    #expect(try await client.resolveRoute(for: .codingSession(machineId: "mach-1")) == .localLoopback)

    do {
        _ = try await client.upload(
            data: Data("local".utf8),
            filename: "local.txt",
            mimeType: "text/plain",
            target: .codingSession(machineId: "mach-1")
        )
        Issue.record("Expected local codingSession upload to fail with discoveryNotFound instead of falling back to Hub")
    } catch let error as KotoCoreError {
        guard case .discoveryNotFound = error else {
            Issue.record("Expected discoveryNotFound, got \(error)")
            return
        }
    }
    #expect(await transport.requestCount() == 0)

    // Remote coding session still routes to Hub cleanly
    #expect(try await client.resolveRoute(for: .codingSession(machineId: "mach-remote-2")) == .hub)
}

@Test func attachmentClientPropagatesNonMissingDiscoveryErrorInsteadOfFallingBackToHub() async throws {
    let corruptDiscovery = ToggleableDiscoveryReader(
        initial: .failure(KotoCoreError.invalidLoopbackDiscovery("corrupt daemon.json"))
    )
    let hubEndpoint = KotoHubAttachmentEndpoint(
        baseURL: URL(string: "https://hub.koto.test")!,
        bearerToken: "hub-secret-token"
    )
    let transport = MockAttachmentHTTPTransport { req in
        let httpResp = HTTPURLResponse(url: req.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!
        return (Data(), httpResp)
    }

    let client = KotoAttachmentClient(
        discoveryReader: corruptDiscovery,
        hubEndpointProvider: StaticHubAttachmentEndpointProvider(endpoint: hubEndpoint),
        transport: transport,
        cacheDirectory: nil
    )

    do {
        _ = try await client.upload(
            data: Data("abc".utf8),
            filename: "a.txt",
            mimeType: "text/plain",
            target: .codingSession(machineId: "mach-unknown")
        )
        Issue.record("Expected corrupt daemon.json error to propagate rather than silently falling back to Hub")
    } catch let error as KotoCoreError {
        guard case .invalidLoopbackDiscovery = error else {
            Issue.record("Expected invalidLoopbackDiscovery, got \(error)")
            return
        }
    }
    #expect(await transport.requestCount() == 0)
}

@MainActor
@Test func storeKeepsLocalCodingSessionIsolatedToLoopbackWhenDisconnectedEvenWithHubConfigured() async throws {
    let hubMeta = KotoAttachmentMetadata(
        attachmentId: "att-remote-ok",
        filename: "remote.txt",
        mimeType: "text/plain",
        kind: .text,
        sizeBytes: 6,
        sha256: String(repeating: "d", count: 64),
        status: .available,
        createdAt: "2026-12-10T10:00:00.000Z",
        expiresAt: "2027-01-09T10:00:00.000Z"
    )
    let transport = MockAttachmentHTTPTransport { req in
        let body = try JSONEncoder().encode(KotoAttachmentUploadResponse(attachment: hubMeta))
        let resp = HTTPURLResponse(url: req.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!
        return (body, resp)
    }

    let client = KotoAttachmentClient(
        discoveryReader: FailingDiscoveryReader(),
        transport: transport,
        cacheDirectory: nil
    )
    let store = KotoStore(router: nil, cache: nil, attachmentClient: client)

    await store.configureHubAttachmentEndpoint(
        KotoHubAttachmentEndpoint(
            baseURL: URL(string: "https://hub.koto.test")!,
            bearerToken: "hub-token-isolated"
        )
    )

    // Store observes local machine state via snapshot (e.g., before disconnect)
    let localMachine = TestFixtures.makeMachineState(machineId: "mach-local-isolated")
    let localProject = TestFixtures.makeProject(projectId: "proj-local", machineId: "mach-local-isolated")
    let localSession = TestFixtures.makeSession(
        sessionId: "sess-local-isolated",
        projectId: "proj-local",
        machineId: "mach-local-isolated"
    )
    store.applyDirectorySnapshot(
        KotoMachineDirectorySnapshot(
            epochId: "epoch-local",
            machineSeq: 1,
            machine: localMachine,
            projects: [localProject],
            sessions: [localSession],
            generatedAt: "2026-12-10T10:00:00Z"
        ),
        markSessionDetailsStale: false
    )
    #expect(store.isReadOnly)

    // Local coding session MUST fail with readOnlyDisconnected (both upload and fetch) and NEVER fall back to Hub
    let localTarget = store.attachmentTarget(forSessionId: "sess-local-isolated")
    #expect(localTarget == .codingSession(machineId: "mach-local-isolated"))

    do {
        _ = try await store.uploadAttachment(
            data: Data("local-secret".utf8),
            filename: "secret.txt",
            mimeType: "text/plain",
            target: localTarget
        )
        Issue.record("Expected local codingSession upload to fail with readOnlyDisconnected")
    } catch let error as KotoCoreError {
        guard case .readOnlyDisconnected = error else {
            Issue.record("Expected readOnlyDisconnected, got \(error)")
            return
        }
    }
    #expect(await transport.requestCount() == 0)

    let localAttachmentMeta = KotoAttachmentMetadata(
        attachmentId: "att-local-offline-fetch",
        filename: "local-only.txt",
        mimeType: "text/plain",
        kind: .text,
        sizeBytes: 12,
        sha256: String(repeating: "c", count: 64),
        status: .available,
        createdAt: "2026-12-10T10:00:00.000Z",
        expiresAt: "2026-12-17T10:00:00.000Z"
    )
    do {
        _ = try await store.fetchAttachmentData(for: localAttachmentMeta, target: localTarget)
        Issue.record("Expected local codingSession fetch to fail with readOnlyDisconnected")
    } catch let error as KotoCoreError {
        guard case .readOnlyDisconnected = error else {
            Issue.record("Expected readOnlyDisconnected, got \(error)")
            return
        }
    }
    #expect(await transport.requestCount() == 0)

    // Direct download on attachmentClient also stays pinned to local loopback (seeded by KotoStore)
    do {
        _ = try await client.download(
            attachmentId: "att-local-offline",
            target: .codingSession(machineId: "mach-local-isolated")
        )
        Issue.record("Expected local codingSession download to fail with discoveryNotFound")
    } catch let error as KotoCoreError {
        guard case .discoveryNotFound = error else {
            Issue.record("Expected discoveryNotFound, got \(error)")
            return
        }
    }
    #expect(await transport.requestCount() == 0)

    // Remote coding session still routes via Hub cleanly
    let remoteUploaded = try await store.uploadAttachment(
        data: Data("remote".utf8),
        filename: "remote.txt",
        mimeType: "text/plain",
        target: .codingSession(machineId: "mach-remote-other")
    )
    #expect(remoteUploaded == hubMeta)
    #expect(await transport.requestCount() == 1)
}

@MainActor
@Test func newCodingDraftReuploadsOriginalBytesWhenMachineChanges() async throws {
    let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: directory) }
    let transport = MockAttachmentHTTPTransport { request in
        #expect(request.httpBody == Data([42]))
        let metadata = KotoAttachmentMetadata(
            attachmentId: UUID().uuidString, filename: "a.png", mimeType: "image/png", kind: .image,
            sizeBytes: 1, sha256: String(repeating: "f", count: 64), status: .available,
            createdAt: "2026-12-10T10:00:00.000Z", expiresAt: "2027-01-09T10:00:00.000Z"
        )
        return (try JSONEncoder().encode(KotoAttachmentUploadResponse(attachment: metadata)),
                HTTPURLResponse(url: request.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!)
    }
    let client = KotoAttachmentClient(discoveryReader: FailingDiscoveryReader(), transport: transport, cacheDirectory: nil)
    let store = KotoStore(router: nil, cache: nil, attachmentClient: client)
    await store.configureHubAttachmentEndpoint(.init(baseURL: URL(string: "https://hub.koto.test")!, bearerToken: "token"))
    let draft = NewCodingDraft(directory: directory)
    draft.target = .init(machine: "a", project: "p", harness: .codex)
    try draft.add(Data([42]), filename: "a.png", mime: "image/png", source: .upload)
    try await draft.upload(using: store)
    let first = try #require(draft.files.first?.metadata)
    draft.target = .init(machine: "b", project: "q", harness: .codex)
    #expect(draft.files.first?.metadata == nil)
    try await draft.upload(using: store)
    let second = try #require(draft.files.first?.metadata)
    #expect(first.attachmentId != second.attachmentId)
    #expect(await transport.requestCount() == 2)
    #expect(await transport.lastRequest()?.url?.host == "hub.koto.test")
}

@Test func attachmentClientKeepsThumbnailsSeparateFromOriginalsAndContentVersions() async throws {
    let transport = MockAttachmentHTTPTransport { request in
        let url = try #require(request.url)
        let preview = url.lastPathComponent == "thumbnail"
        return (Data((preview ? "preview" : "original").utf8),
                HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type":"image/jpeg"])!)
    }
    let client = KotoAttachmentClient(discoveryReader: StubDiscoveryReader(endpoint: try makeTestEndpoint()),
                                      transport: transport, cacheDirectory: nil)
    for version in ["a","a","b"] {
        let result = try await client.download(attachmentId: "att", thumbnail: true, version: version)
        #expect(result == .available(data: Data("preview".utf8), contentType: "image/jpeg"))
    }
    #expect(await transport.requestCount() == 2)
    let original = try await client.download(attachmentId: "att")
    #expect(original == .available(data: Data("original".utf8), contentType: "image/jpeg"))
    #expect(await transport.requestCount() == 3)
}

@Test @MainActor func attachmentPreviewHTTPFailuresRespectRetryPolicy() async throws {
    for status in [401, 403, 404, 408, 410, 422, 429, 500, 502, 503, 504] {
        let transport = MockAttachmentHTTPTransport { request in
            let url = try #require(request.url)
            return (Data(), HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!)
        }
        let client = KotoAttachmentClient(discoveryReader: StubDiscoveryReader(endpoint: try makeTestEndpoint()),
                                          transport: transport, cacheDirectory: nil)
        var retried = false
        _ = await AttachmentPreview.fetch(sleep: { _ in retried = true; throw CancellationError() }) {
            try await client.download(attachmentId: "image", thumbnail: true, version: "v1")
        }
        #expect(retried == [404, 408, 429, 500, 502, 503, 504].contains(status))
    }
}

@Test func attachmentClientValidatesOriginalRangesAndCachesOnlyVerifiedImage() async throws {
    let bytes = Data(repeating: 41, count: 1024 * 1024) + Data([42])
    let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    let transport = MockAttachmentHTTPTransport { request in
        let url = try #require(request.url)
        let range = try #require(request.value(forHTTPHeaderField: "Range"))
        #expect(["bytes=0-1048575", "bytes=1048576-1048576"].contains(range))
        let header = "bytes " + range.dropFirst(6) + "/1048577"
        let response = HTTPURLResponse(url: url, statusCode: 206, httpVersion: nil, headerFields: [
            "Content-Range": header, "Content-Type": "image/jpeg",
        ])!
        return (range == "bytes=0-1048575" ? Data(bytes.prefix(1048576)) : Data(bytes.suffix(1)), response)
    }
    let client = KotoAttachmentClient(discoveryReader: StubDiscoveryReader(endpoint: try makeTestEndpoint()),
                                      transport: transport, cacheDirectory: nil)
    for _ in 0..<2 {
        let value = try await client.download(attachmentId: "att-range", version: digest, originalSize: bytes.count)
        guard case .available(let found, _) = value else { Issue.record("missing image"); return }
        #expect(found == bytes)
    }
    #expect(await transport.requestCount() == 2)
    await #expect(throws: (any Error).self) {
        try await client.download(attachmentId: "att-range", version: String(repeating: "a", count: 64), originalSize: bytes.count)
    }
}
