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
}
