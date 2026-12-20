import CryptoKit
import Foundation
import KotoProtocol

public enum KotoAttachmentLimits: Sendable {
    static let singleRequestThreshold = 10 * 1024 * 1024
    public static let maxRequestBodyBytes = 12 * 1024 * 1024 // 12 MiB
    public static let pasteTextThresholdBytes = 32 * 1024 // 32 KiB
    public static let machineTTLSeconds = 7 * 24 * 60 * 60 // 7 days on Machine
    public static let hubTTLSeconds = 30 * 24 * 60 * 60 // 30 days on Hub
    public static let hubMaxTotalBytes = 2 * 1024 * 1024 * 1024 // 2 GiB LRU on Hub
}

public protocol KotoAttachmentHTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public struct URLSessionAttachmentHTTPTransport: KotoAttachmentHTTPTransport, Sendable {
    private let session: URLSession

    public init(session: URLSession = .shared) {
        self.session = session
    }

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        guard let httpResponse = response as? HTTPURLResponse else {
            throw KotoCoreError.transportClosed("Expected HTTPURLResponse for attachment request")
        }
        return (data, httpResponse)
    }
}

/// Connection configuration for same-origin Hub HTTP(S) Blob attachment requests.
public struct KotoHubAttachmentEndpoint: Sendable, Equatable {
    public let baseURL: URL
    public let bearerToken: String

    public init(baseURL: URL, bearerToken: String) {
        self.baseURL = baseURL
        self.bearerToken = bearerToken
    }
}

public protocol KotoHubAttachmentEndpointProvider: Sendable {
    func readHubEndpoint() throws -> KotoHubAttachmentEndpoint?
}

public struct StaticHubAttachmentEndpointProvider: KotoHubAttachmentEndpointProvider, Sendable {
    private let endpoint: KotoHubAttachmentEndpoint?

    public init(endpoint: KotoHubAttachmentEndpoint?) {
        self.endpoint = endpoint
    }

    public func readHubEndpoint() throws -> KotoHubAttachmentEndpoint? {
        endpoint
    }
}

public enum KotoAttachmentRoute: Sendable, Equatable, Hashable {
    case localLoopback
    case hub
}

/// Declares ownership of an attachment operation so `KotoAttachmentClient` transparently routes
/// between the local Machine loopback endpoint and Hub without violating ADR-0001 isolation.
public enum KotoAttachmentTarget: Sendable, Equatable {
    /// Explicitly target the local Machine over loopback HTTP (`127.0.0.1`).
    case localMachine
    /// Explicitly target Hub over same-origin HTTP(S).
    case hub
    /// Target a Mind Session (always owned by Hub).
    case mindSession
    /// Target a Coding Session owned by `machineId` (local loopback if local Machine, Hub otherwise).
    case codingSession(machineId: String)
}

/// Structured placeholder representation for expired / evicted attachments so UI can render
/// historical transcript entries clearly without losing metadata.
public struct ExpiredAttachmentPlaceholder: Sendable, Equatable {
    public let attachmentId: String
    public let filename: String
    public let mimeType: String
    public let kind: KotoAttachmentKind
    public let sizeBytes: Int
    public let sha256: String
    public let textPreview: String?
    public let createdAt: String
    public let expiresAt: String
    public let expiredAt: String?
    public let lastAccessedAt: String?

    public init(metadata: KotoAttachmentMetadata) {
        self.attachmentId = metadata.attachmentId
        self.filename = metadata.filename
        self.mimeType = metadata.mimeType
        self.kind = metadata.kind
        self.sizeBytes = metadata.sizeBytes
        self.sha256 = metadata.sha256
        self.textPreview = metadata.textPreview
        self.createdAt = metadata.createdAt
        self.expiresAt = metadata.expiresAt
        self.expiredAt = metadata.expiredAt
        self.lastAccessedAt = metadata.lastAccessedAt
    }

    public var displayReason: String {
        if let expiredAt, !expiredAt.isEmpty {
            return "附件已过期并回收（\(expiredAt)）"
        }
        return "附件已过期并回收"
    }
}

public extension KotoAttachmentMetadata {
    var isExpired: Bool {
        status == .expired
    }

    var expiredPlaceholder: ExpiredAttachmentPlaceholder? {
        guard status == .expired else { return nil }
        return ExpiredAttachmentPlaceholder(metadata: self)
    }
}

public enum AttachmentDownloadResult: Sendable, Equatable {
    case available(data: Data, contentType: String?)
    case expired(metadata: KotoAttachmentMetadata?)
    case notFound

    public var isExpired: Bool {
        if case .expired = self {
            return true
        }
        return false
    }

    public var expiredPlaceholder: ExpiredAttachmentPlaceholder? {
        guard case .expired(let metadata) = self, let metadata else {
            return nil
        }
        return ExpiredAttachmentPlaceholder(metadata: metadata)
    }
}

/// Dual-route HTTP(S) Blob client for uploading and fetching attachments across both:
/// - Local Machine loopback (`http://127.0.0.1:<port>/api/v1/attachments`, loopback Bearer token)
/// - Self-hosted Hub (`https://<hub>/api/v1/attachments`, per-device Hub Bearer token)
///
/// Architectural invariants enforced:
/// - Uses resumable uploads for large files on either route.
/// - Local targets strictly use loopback discovery and NEVER silently fall back to Hub (ADR-0001).
/// - Surfaces HTTP `410 Gone` as `.expired(metadata:)` with `ExpiredAttachmentPlaceholder` so
///   historical transcripts remain readable.
public actor KotoAttachmentClient {
    private let discoveryReader: any DaemonDiscoveryReader
    private let hubEndpointProvider: (any KotoHubAttachmentEndpointProvider)?
    private let transport: any KotoAttachmentHTTPTransport
    private let cacheDirectory: URL?
    private var configuredHubEndpoint: KotoHubAttachmentEndpoint?
    private var hasExplicitHubEndpointOverride = false
    private var configuredLocalMachineId: String?
    private var lastKnownLocalMachineId: String?
    private var memoryCache: [String: Data] = [:]
    private let maxMemoryEntries: Int

    public init(
        discoveryReader: any DaemonDiscoveryReader = FileDaemonDiscoveryReader(),
        hubEndpointProvider: (any KotoHubAttachmentEndpointProvider)? = nil,
        localMachineId: String? = nil,
        transport: any KotoAttachmentHTTPTransport = URLSessionAttachmentHTTPTransport(),
        cacheDirectory: URL? = KotoAttachmentClient.defaultCacheDirectory(),
        maxMemoryEntries: Int = 64
    ) {
        self.discoveryReader = discoveryReader
        self.hubEndpointProvider = hubEndpointProvider
        let normalizedLocalId = Self.normalizedMachineId(localMachineId)
        self.configuredLocalMachineId = normalizedLocalId
        self.lastKnownLocalMachineId = normalizedLocalId
        self.transport = transport
        self.cacheDirectory = cacheDirectory
        self.maxMemoryEntries = max(1, maxMemoryEntries)
    }

    public static func defaultCacheDirectory() -> URL? {
        guard let cachesDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first else {
            return nil
        }
        return cachesDir
            .appendingPathComponent("Koto", isDirectory: true)
            .appendingPathComponent("Attachments", isDirectory: true)
    }

    public func setHubEndpoint(_ endpoint: KotoHubAttachmentEndpoint?) {
        self.configuredHubEndpoint = endpoint
        self.hasExplicitHubEndpointOverride = true
    }

    public func setLocalMachineId(_ machineId: String?) {
        let normalized = Self.normalizedMachineId(machineId)
        self.configuredLocalMachineId = normalized
        if let normalized {
            self.lastKnownLocalMachineId = normalized
        }
    }

    public func resolveRoute(
        for target: KotoAttachmentTarget,
        localMachineId overrideLocalMachineId: String? = nil
    ) throws -> KotoAttachmentRoute {
        switch target {
        case .localMachine:
            return .localLoopback
        case .hub, .mindSession:
            return .hub
        case .codingSession(let machineId):
            let effectiveLocalId = try resolveKnownLocalMachineId(
                overrideLocalMachineId: overrideLocalMachineId
            )
            if let effectiveLocalId, effectiveLocalId == machineId {
                return .localLoopback
            }
            return .hub
        }
    }

    public func cachedData(for attachmentId: String) -> Data? {
        if let inMemory = memoryCache[attachmentId] {
            return inMemory
        }
        guard let fileURL = cacheFileURL(for: attachmentId),
              FileManager.default.fileExists(atPath: fileURL.path),
              let data = try? Data(contentsOf: fileURL) else {
            return nil
        }
        storeInMemory(data, for: attachmentId)
        return data
    }

    private var activeUploads = 0
    private var concurrency = 3
    private var waitingUploads: [CheckedContinuation<Void, Never>] = []

    private struct Progress: Decodable {
        let uploadId: String
        let partBytes: Int
        let received: Set<Int>
    }

    private func uploadParts(_ data: Data, filename: String, mimeType: String, source: KotoAttachmentSource?,
                             endpoint: URL, token: String) async throws -> KotoAttachmentMetadata {
        func digest(_ value: Data) -> String {
            SHA256.hash(data: value).map { String(format: "%02x", $0) }.joined()
        }
        func send(_ url: URL, _ method: String, _ body: Data? = nil) async throws -> Data {
            try Task.checkCancellation()
            var request = URLRequest(url: url)
            request.httpMethod = method
            request.httpBody = body
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue(method == "PUT" ? "application/octet-stream" : "application/json", forHTTPHeaderField: "Content-Type")
            if let body, method == "PUT" { request.setValue(digest(body), forHTTPHeaderField: "X-Part-SHA256") }
            let start = ContinuousClock.now
            let (result, response) = try await transport.send(request)
            guard (200...299).contains(response.statusCode) else {
                throw decodeError(from: result, statusCode: response.statusCode, fallbackMessage: "附件上传失败，请重试")
            }
            if method == "PUT" {
                let elapsed = start.duration(to: .now)
                if elapsed > .seconds(2) { concurrency = max(1, concurrency - 1) }
                else if elapsed < .milliseconds(250) { concurrency = min(3, concurrency + 1) }
            }
            return result
        }
        let sha = digest(data)
        let manifest = try JSONSerialization.data(withJSONObject: [
            "filename": filename, "mimeType": mimeType, "source": Self.sourceRawValue(source ?? .upload),
            "sizeBytes": data.count, "sha256": sha,
        ])
        let response = try await send(endpoint, "POST", manifest)
        let progress = try JSONDecoder().decode(Progress.self, from: response)
        try Self.validateAttachmentId(progress.uploadId)
        guard (1...1048576).contains(progress.partBytes) else { throw KotoCoreError.decodingFailed("附件分片大小无效") }
        let location = endpoint.appendingPathComponent(progress.uploadId)
        for (index, start) in stride(from: data.startIndex, to: data.endIndex, by: progress.partBytes).enumerated() {
            if progress.received.contains(index) { continue }
            let part = data.subdata(in: start..<min(data.endIndex, start + progress.partBytes))
            _ = try await send(location.appendingPathComponent("parts/\(index)"), "PUT", part)
        }
        let receipt = try await send(location.appendingPathComponent("complete"), "POST")
        let attachment = try JSONDecoder().decode(KotoAttachmentUploadResponse.self, from: receipt).attachment
        guard attachment.sha256 == sha, attachment.sizeBytes == data.count, attachment.status == .available else {
            throw KotoCoreError.decodingFailed("附件校验失败，请重试")
        }
        return attachment
    }

    public func upload(
        data: Data,
        filename: String,
        mimeType: String,
        source: KotoAttachmentSource? = nil,
        target: KotoAttachmentTarget = .localMachine,
        attachmentId: String? = nil
    ) async throws -> KotoAttachmentMetadata {
        guard !data.isEmpty else {
            throw KotoCoreError.wire(
                KotoError(
                    code: .invalidRequest,
                    message: "附件内容不能为空",
                    retryable: false
                )
            )
        }
        if activeUploads >= concurrency {
            await withCheckedContinuation { waitingUploads.append($0) }
        }
        activeUploads += 1
        defer {
            activeUploads -= 1
            if !waitingUploads.isEmpty && activeUploads < concurrency { waitingUploads.removeFirst().resume() }
        }
        try Task.checkCancellation()

        if let attachmentId {
            try Self.validateAttachmentId(attachmentId)
        }

        let route = try resolveRoute(for: target)
        let (url, bearerToken) = try resolveEndpointAndToken(route: route, path: "/api/v1/attachments")

        if data.count > KotoAttachmentLimits.singleRequestThreshold {
            let attachment = try await uploadParts(data, filename: filename, mimeType: mimeType, source: source,
                                                   endpoint: url.appendingPathComponent("uploads"), token: bearerToken)
            cacheBlob(data, for: attachment.attachmentId)
            return attachment
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpBody = data
        request.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "Authorization")
        request.setValue(mimeType, forHTTPHeaderField: "Content-Type")
        if let encodedFilename = filename.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) {
            request.setValue(encodedFilename, forHTTPHeaderField: "X-Koto-Filename")
        }
        if let source {
            request.setValue(Self.sourceRawValue(source), forHTTPHeaderField: "X-Koto-Attachment-Source")
        }
        if let attachmentId {
            request.setValue(attachmentId, forHTTPHeaderField: "X-Koto-Attachment-Id")
        }

        let (responseData, httpResponse) = try await transport.send(request)
        if (200...299).contains(httpResponse.statusCode) {
            let decoded = try JSONDecoder().decode(KotoAttachmentUploadResponse.self, from: responseData)
            cacheBlob(data, for: decoded.attachment.attachmentId)
            return decoded.attachment
        }

        throw decodeError(
            from: responseData,
            statusCode: httpResponse.statusCode,
            fallbackMessage: "附件上传失败（HTTP \(httpResponse.statusCode)）"
        )
    }

    public func download(
        attachmentId: String,
        target: KotoAttachmentTarget = .localMachine,
        thumbnail: Bool = false,
        version: String? = nil
    ) async throws -> AttachmentDownloadResult {
        try Self.validateAttachmentId(attachmentId)

        if !thumbnail, version == nil, let cached = cachedData(for: attachmentId) {
            return .available(data: cached, contentType: nil)
        }

        guard let encodedId = attachmentId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else {
            throw KotoCoreError.wire(
                KotoError(code: .invalidRequest, message: "无效的附件 ID", retryable: false)
            )
        }

        let route = try resolveRoute(for: target)
        let (url, bearerToken) = try resolveEndpointAndToken(
            route: route,
            path: "/api/v1/attachments/\(encodedId)" + (thumbnail ? "/thumbnail" : "")
        )
        let key: String
        if thumbnail || version != nil {
            let identity = [url.absoluteString, bearerToken, version ?? ""].joined(separator: "\u{0}")
            key = "v2." + SHA256.hash(data: Data(identity.utf8)).map { String(format: "%02x", $0) }.joined()
            if let cached = cachedData(for: key) {
                return .available(data: cached, contentType: thumbnail ? "image/jpeg" : nil)
            }
        } else {
            key = attachmentId
        }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(bearerToken)", forHTTPHeaderField: "Authorization")

        let (responseData, httpResponse) = try await transport.send(request)
        switch httpResponse.statusCode {
        case 200:
            if thumbnail && responseData.count > 1024 * 1024 {
                throw KotoCoreError.decodingFailed("图片预览不可用")
            }
            cacheBlob(responseData, for: key)
            return .available(
                data: responseData,
                contentType: httpResponse.value(forHTTPHeaderField: "Content-Type")
            )
        case 410:
            evictCache(for: key)
            let errResp = try? JSONDecoder().decode(KotoAttachmentErrorResponse.self, from: responseData)
            return .expired(metadata: errResp?.attachment)
        case 404, 503:
            return .notFound
        default:
            throw decodeError(
                from: responseData,
                statusCode: httpResponse.statusCode,
                fallbackMessage: "附件拉取失败（HTTP \(httpResponse.statusCode)）"
            )
        }
    }

    public func evictCache(for attachmentId: String) {
        memoryCache.removeValue(forKey: attachmentId)
        if let fileURL = cacheFileURL(for: attachmentId) {
            try? FileManager.default.removeItem(at: fileURL)
        }
    }

    // MARK: - Private

    private func resolveKnownLocalMachineId(
        overrideLocalMachineId: String?
    ) throws -> String? {
        if let overrideId = Self.normalizedMachineId(overrideLocalMachineId) {
            lastKnownLocalMachineId = overrideId
            return overrideId
        }
        if let configuredId = Self.normalizedMachineId(configuredLocalMachineId) {
            lastKnownLocalMachineId = configuredId
            return configuredId
        }
        if let cachedId = lastKnownLocalMachineId {
            return cachedId
        }
        do {
            let endpoint = try discoveryReader.readEndpoint()
            let discoveredId = Self.normalizedMachineId(endpoint.discovery.machineId)
            if let discoveredId {
                lastKnownLocalMachineId = discoveredId
            }
            return discoveredId
        } catch KotoCoreError.discoveryNotFound {
            // No local daemon.json exists on this host (e.g., iOS or remote-only client) -> safe to route via Hub.
            return nil
        } catch {
            // Non-missing-file discovery failure (e.g., corrupt daemon.json, permission error, or
            // unexpected local error) MUST NOT silently fall back to Hub (ADR-0001 / ADR-0008).
            throw error
        }
    }

    private func resolveEndpointAndToken(
        route: KotoAttachmentRoute,
        path: String
    ) throws -> (url: URL, bearerToken: String) {
        switch route {
        case .localLoopback:
            let endpoint = try discoveryReader.readEndpoint()
            if let discoveredId = Self.normalizedMachineId(endpoint.discovery.machineId) {
                lastKnownLocalMachineId = discoveredId
            }
            let url = try loopbackHTTPURL(endpoint: endpoint, path: path)
            return (url, endpoint.discovery.loopbackToken)
        case .hub:
            let hubEndpoint = try currentHubEndpoint()
            let url = try hubHTTPURL(endpoint: hubEndpoint, path: path)
            return (url, hubEndpoint.bearerToken)
        }
    }

    private func currentHubEndpoint() throws -> KotoHubAttachmentEndpoint {
        let resolved: KotoHubAttachmentEndpoint?
        if hasExplicitHubEndpointOverride {
            resolved = configuredHubEndpoint
        } else {
            resolved = try hubEndpointProvider?.readHubEndpoint()
        }
        guard let endpoint = resolved else {
            throw KotoCoreError.hubNotConfigured("No Hub attachment endpoint or credential is available")
        }
        guard !endpoint.bearerToken.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw KotoCoreError.invalidHubEndpoint("Hub attachment Bearer token must not be empty")
        }
        return endpoint
    }

    private func hubHTTPURL(endpoint: KotoHubAttachmentEndpoint, path: String) throws -> URL {
        guard var components = URLComponents(url: endpoint.baseURL, resolvingAgainstBaseURL: false) else {
            throw KotoCoreError.invalidHubEndpoint("Malformed Hub base URL: \(endpoint.baseURL.absoluteString)")
        }
        let scheme = components.scheme?.lowercased()
        guard scheme == "http" || scheme == "https" else {
            throw KotoCoreError.invalidHubEndpoint("Hub URL scheme must be http or https")
        }
        guard let host = components.host, !host.isEmpty else {
            throw KotoCoreError.invalidHubEndpoint("Hub URL must include a host")
        }
        let trimmedBasePath = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        if trimmedBasePath.isEmpty {
            components.path = path
        } else {
            components.path = "/\(trimmedBasePath)\(path)"
        }
        components.query = nil
        components.fragment = nil
        guard let url = components.url else {
            throw KotoCoreError.invalidHubEndpoint("Failed to construct Hub URL for \(path)")
        }
        return url
    }

    private func decodeError(
        from data: Data,
        statusCode: Int,
        fallbackMessage: String
    ) -> KotoCoreError {
        if let errorResp = try? JSONDecoder().decode(KotoAttachmentErrorResponse.self, from: data) {
            return .wire(errorResp.error)
        }
        return .wire(
            KotoError(
                code: statusCode == 401 ? .unauthorized : .internalError,
                message: fallbackMessage,
                retryable: statusCode >= 500
            )
        )
    }

    private func loopbackHTTPURL(endpoint: ValidatedLoopbackEndpoint, path: String) throws -> URL {
        var components = URLComponents()
        components.scheme = "http"
        components.host = LoopbackDiscoveryValidator.strictLoopbackHost
        components.port = endpoint.discovery.port
        components.path = path
        guard let url = components.url else {
            throw KotoCoreError.invalidLoopbackDiscovery("Failed to build loopback HTTP URL for \(path)")
        }
        return url
    }

    private func cacheBlob(_ data: Data, for attachmentId: String) {
        storeInMemory(data, for: attachmentId)
        guard let cacheDirectory, let fileURL = cacheFileURL(for: attachmentId) else {
            return
        }
        do {
            try FileManager.default.createDirectory(at: cacheDirectory, withIntermediateDirectories: true)
            try data.write(to: fileURL, options: [.atomic])
        } catch {
            // Disk cache is best-effort
        }
    }

    private func storeInMemory(_ data: Data, for attachmentId: String) {
        guard data.count <= 4 * 1024 * 1024 else { return }
        if memoryCache.count >= maxMemoryEntries, memoryCache[attachmentId] == nil, let firstKey = memoryCache.keys.first {
            memoryCache.removeValue(forKey: firstKey)
        }
        memoryCache[attachmentId] = data
    }

    private func cacheFileURL(for attachmentId: String) -> URL? {
        guard let cacheDirectory else { return nil }
        let safeName = attachmentId.replacingOccurrences(of: "/", with: "_")
        return cacheDirectory.appendingPathComponent("\(safeName).blob", isDirectory: false)
    }

    private static func validateAttachmentId(_ attachmentId: String) throws {
        guard !attachmentId.isEmpty,
              attachmentId.count <= 128,
              attachmentId.range(of: #"^[A-Za-z0-9_-]+$"#, options: .regularExpression) != nil else {
            throw KotoCoreError.wire(
                KotoError(
                    code: .invalidRequest,
                    message: "无效的附件 ID",
                    retryable: false,
                    details: ["reason": .string("invalid_attachment_id")]
                )
            )
        }
    }

    private static func normalizedMachineId(_ value: String?) -> String? {
        guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        return trimmed
    }

    private static func sourceRawValue(_ source: KotoAttachmentSource) -> String {
        switch source {
        case .upload: return "upload"
        case .pasteImage: return "paste_image"
        case .pasteText: return "paste_text"
        case .unknown(let raw): return raw
        }
    }
}
