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

private actor MockAttachmentHTTPTransport: KotoAttachmentHTTPTransport {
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
}

@Test func attachmentClientRejectsFilesOver10MiBBeforeSending() async throws {
    let endpoint = try makeTestEndpoint()
    let transport = MockAttachmentHTTPTransport { req in
        let httpResp = HTTPURLResponse(url: req.url!, statusCode: 201, httpVersion: nil, headerFields: nil)!
        return (Data(), httpResp)
    }

    let client = KotoAttachmentClient(
        discoveryReader: StubDiscoveryReader(endpoint: endpoint),
        transport: transport,
        cacheDirectory: nil
    )

    let oversized = Data(repeating: 0x41, count: KotoAttachmentLimits.maxFileBytes + 1)
    do {
        _ = try await client.upload(data: oversized, filename: "huge.bin", mimeType: "application/octet-stream")
        Issue.record("Expected oversized upload to throw")
    } catch let error as KotoCoreError {
        guard case .wire(let kotoError) = error else {
            Issue.record("Expected wire error")
            return
        }
        #expect(kotoError.code == .invalidRequest)
        #expect(kotoError.details?["reason"] == .string("file_too_large"))
    }
    #expect(await transport.requestCount() == 0)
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

private struct FailingDiscoveryReader: DaemonDiscoveryReader {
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
    #expect(await client.resolveRoute(for: .localMachine) == .localLoopback)
    #expect(await client.resolveRoute(for: .hub) == .hub)
    #expect(await client.resolveRoute(for: .mindSession) == .hub)
    #expect(await client.resolveRoute(for: .codingSession(machineId: "mach-1")) == .localLoopback)
    #expect(await client.resolveRoute(for: .codingSession(machineId: "mach-remote-2")) == .hub)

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

@Test func attachmentClientEnforces10MiBGuardOnHubRouteAndNeverFallsBackLocalToHub() async throws {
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

    // Hub route enforces <= 10 MiB before network send
    let oversized = Data(repeating: 0x42, count: KotoAttachmentLimits.maxFileBytes + 1)
    do {
        _ = try await client.upload(
            data: oversized,
            filename: "huge-hub.bin",
            mimeType: "application/octet-stream",
            target: .mindSession
        )
        Issue.record("Expected oversized Hub upload to throw")
    } catch let error as KotoCoreError {
        guard case .wire(let kotoError) = error else {
            Issue.record("Expected wire error, got \(error)")
            return
        }
        #expect(kotoError.code == .invalidRequest)
        #expect(kotoError.details?["reason"] == .string("file_too_large"))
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
