import Foundation
import KotoProtocol

public enum KotoAttachmentLimits: Sendable {
    public static let maxFileBytes = 10 * 1024 * 1024 // 10 MiB
    public static let maxPerMessage = 5
    public static let maxRequestBodyBytes = 12 * 1024 * 1024 // 12 MiB
    public static let pasteTextThresholdBytes = 32 * 1024 // 32 KiB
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

public enum AttachmentDownloadResult: Sendable, Equatable {
    case available(data: Data, contentType: String?)
    case expired(metadata: KotoAttachmentMetadata?)
    case notFound
}

/// Same-origin loopback HTTP Blob client for uploading and fetching attachments from `koto-machine`,
/// backed by an in-memory + optional on-disk cache.
public actor KotoAttachmentClient {
    private let discoveryReader: any DaemonDiscoveryReader
    private let transport: any KotoAttachmentHTTPTransport
    private let cacheDirectory: URL?
    private var memoryCache: [String: Data] = [:]
    private let maxMemoryEntries: Int

    public init(
        discoveryReader: any DaemonDiscoveryReader = FileDaemonDiscoveryReader(),
        transport: any KotoAttachmentHTTPTransport = URLSessionAttachmentHTTPTransport(),
        cacheDirectory: URL? = KotoAttachmentClient.defaultCacheDirectory(),
        maxMemoryEntries: Int = 64
    ) {
        self.discoveryReader = discoveryReader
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

    public func upload(
        data: Data,
        filename: String,
        mimeType: String,
        source: KotoAttachmentSource? = nil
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
        guard data.count <= KotoAttachmentLimits.maxFileBytes else {
            throw KotoCoreError.wire(
                KotoError(
                    code: .invalidRequest,
                    message: "单个附件大小不能超过 10 MiB",
                    retryable: false,
                    details: [
                        "reason": .string("file_too_large"),
                        "maxBytes": .int(KotoAttachmentLimits.maxFileBytes),
                        "actualBytes": .int(data.count),
                    ]
                )
            )
        }

        let endpoint = try discoveryReader.readEndpoint()
        let url = try loopbackHTTPURL(endpoint: endpoint, path: "/api/v1/attachments")

        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.httpBody = data
        request.setValue("Bearer \(endpoint.discovery.loopbackToken)", forHTTPHeaderField: "Authorization")
        request.setValue(mimeType, forHTTPHeaderField: "Content-Type")
        if let encodedFilename = filename.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) {
            request.setValue(encodedFilename, forHTTPHeaderField: "X-Koto-Filename")
        }
        if let source {
            request.setValue(Self.sourceRawValue(source), forHTTPHeaderField: "X-Koto-Attachment-Source")
        }

        let (responseData, httpResponse) = try await transport.send(request)
        if (200...299).contains(httpResponse.statusCode) {
            let decoded = try JSONDecoder().decode(KotoAttachmentUploadResponse.self, from: responseData)
            cacheBlob(data, for: decoded.attachment.attachmentId)
            return decoded.attachment
        }

        if let errorResp = try? JSONDecoder().decode(KotoAttachmentErrorResponse.self, from: responseData) {
            throw KotoCoreError.wire(errorResp.error)
        }
        throw KotoCoreError.wire(
            KotoError(
                code: httpResponse.statusCode == 401 ? .unauthorized : .internalError,
                message: "附件上传失败（HTTP \(httpResponse.statusCode)）",
                retryable: httpResponse.statusCode >= 500
            )
        )
    }

    public func download(attachmentId: String) async throws -> AttachmentDownloadResult {
        if let cached = cachedData(for: attachmentId) {
            return .available(data: cached, contentType: nil)
        }

        let endpoint = try discoveryReader.readEndpoint()
        guard let encodedId = attachmentId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else {
            throw KotoCoreError.wire(
                KotoError(code: .invalidRequest, message: "无效的附件 ID", retryable: false)
            )
        }
        let url = try loopbackHTTPURL(endpoint: endpoint, path: "/api/v1/attachments/\(encodedId)")

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.setValue("Bearer \(endpoint.discovery.loopbackToken)", forHTTPHeaderField: "Authorization")

        let (responseData, httpResponse) = try await transport.send(request)
        switch httpResponse.statusCode {
        case 200:
            cacheBlob(responseData, for: attachmentId)
            return .available(
                data: responseData,
                contentType: httpResponse.value(forHTTPHeaderField: "Content-Type")
            )
        case 410:
            evictCache(for: attachmentId)
            let errResp = try? JSONDecoder().decode(KotoAttachmentErrorResponse.self, from: responseData)
            return .expired(metadata: errResp?.attachment)
        case 404:
            return .notFound
        default:
            if let errorResp = try? JSONDecoder().decode(KotoAttachmentErrorResponse.self, from: responseData) {
                throw KotoCoreError.wire(errorResp.error)
            }
            throw KotoCoreError.wire(
                KotoError(
                    code: httpResponse.statusCode == 401 ? .unauthorized : .internalError,
                    message: "附件拉取失败（HTTP \(httpResponse.statusCode)）",
                    retryable: httpResponse.statusCode >= 500
                )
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

    private static func sourceRawValue(_ source: KotoAttachmentSource) -> String {
        switch source {
        case .upload: return "upload"
        case .pasteImage: return "paste_image"
        case .pasteText: return "paste_text"
        case .unknown(let raw): return raw
        }
    }
}
