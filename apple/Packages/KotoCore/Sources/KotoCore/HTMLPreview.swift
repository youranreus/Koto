import Foundation
import KotoProtocol

extension KotoHtmlSnapshotReference {
    public var isValid: Bool {
        snapshotId.wholeMatch(of: /^[0-9a-f]{64}$/) != nil
            && !title.isEmpty && title.count <= 256 && (1...100_000).contains(height ?? 320)
    }
}

public struct KotoHTMLPage: Sendable {
    public let html, entry: String
    public let resources: [String: Data]
    public static let bodyLimit = 2 * 1024 * 1024
    public static let totalLimit = 50 * 1024 * 1024

    public static func mimeType(_ path: String) -> String? {
        let types = ["css":"text/css", "js":"text/javascript", "mjs":"text/javascript",
                     "svg":"image/svg+xml", "gif":"image/gif", "jpeg":"image/jpeg", "jpg":"image/jpeg",
                     "png":"image/png", "webp":"image/webp", "avif":"image/avif", "ico":"image/x-icon",
                     "woff":"font/woff", "woff2":"font/woff2", "ttf":"font/ttf", "otf":"font/otf",
                     "mp4":"video/mp4", "webm":"video/webm", "mp3":"audio/mpeg", "ogg":"audio/ogg",
                     "wav":"audio/wav", "json":"application/json"]
        return types[(path as NSString).pathExtension.lowercased()]
    }

    static func valid(_ path: String) -> Bool {
        !path.hasPrefix("~") && !path.contains("\\") && !path.contains(":")
            && path.rangeOfCharacter(from: .controlCharacters) == nil
            && !path.split(separator: "/", omittingEmptySubsequences: false).contains { $0.isEmpty || $0 == "." || $0 == ".." }
    }

    public init(html: String, entry: String = "index.html", resources: [String: Data] = [:]) throws {
        guard Self.valid(entry), !html.isEmpty else { throw KotoSessionFileFailure.damaged }
        guard html.utf8.count <= Self.bodyLimit else { throw KotoSessionFileFailure.tooLarge }
        var remaining = Self.totalLimit - html.utf8.count
        for (path, data) in resources {
            guard Self.valid(path), path != entry, Self.mimeType(path) != nil else { throw KotoSessionFileFailure.forbidden }
            remaining -= data.count
            guard remaining >= 0 else { throw KotoSessionFileFailure.tooLarge }
        }
        self.html = html
        self.entry = entry
        self.resources = resources
    }
}

struct HTMLSnapshotChunk: Decodable, Sendable {
    let sessionId, snapshotId: String
    let offset, size: Int
    let data: String
}

struct HTMLSnapshotAddress: Sendable {
    let sessionId, snapshotId: String

    func load(chunk: @Sendable (Int) async throws -> HTMLSnapshotChunk) async throws -> KotoHTMLPage {
        struct Payload: Decodable {
            struct Resource: Decodable {
                let path, mimeType: String
                let base64: Data
            }
            let html: String
            let entry: String?
            let resources: [Resource]?
        }
        var bytes = Data()
        var size: Int?
        repeat {
            try Task.checkCancellation()
            let part = try await chunk(bytes.count)
            guard part.sessionId == sessionId, part.snapshotId == snapshotId, part.offset == bytes.count,
                  part.size > bytes.count, part.size <= 96 * 1024 * 1024, size == nil || size == part.size,
                  let data = Data(base64Encoded: part.data), data.count == min(262144, part.size - bytes.count)
            else { throw KotoSessionFileFailure.damaged }
            size = part.size
            bytes.append(data)
        } while bytes.count != size
        try Task.checkCancellation()
        let payload = try JSONDecoder().decode(Payload.self, from: bytes)
        var resources: [String: Data] = [:]
        for resource in payload.resources ?? [] {
            guard resource.mimeType == KotoHTMLPage.mimeType(resource.path), resources[resource.path] == nil
            else { throw KotoSessionFileFailure.damaged }
            resources[resource.path] = resource.base64
        }
        return try KotoHTMLPage(html: payload.html, entry: payload.entry ?? "index.html", resources: resources)
    }
}

extension KotoStore {
    public func htmlSnapshot(_ reference: KotoHtmlSnapshotReference, sessionID: String, assistant: Bool) async throws -> KotoHTMLPage {
        struct Request: Encodable, Sendable {
            let sessionId, snapshotId: String
            let offset: Int
        }
        guard reference.isValid else { throw KotoSessionFileFailure.damaged }
        let machine = assistant ? nil : sessionsById[sessionID]?.machineId
        guard assistant || machine != nil else { throw KotoSessionFileFailure.forbidden }
        let address = HTMLSnapshotAddress(sessionId: sessionID, snapshotId: reference.snapshotId)
        // Hub owns a persistent copy. Machine RPC routing would reject offline machines.
        if isHubConnected && (assistant || machine != effectiveLocalMachineId) {
            let hub = try requireConnectedHubRouter()
            return try await address.load { offset in
                try await hub.sendRequest(method: "html.snapshot.chunk",
                    params: Request(sessionId: sessionID, snapshotId: reference.snapshotId, offset: offset))
            }
        }
        guard let machine else { throw KotoSessionFileFailure.offline }
        return try await address.load { offset in
            try await self.sendRoutedMachineRequest(targetMachineId: machine, method: "html.snapshot.chunk",
                params: Request(sessionId: sessionID, snapshotId: reference.snapshotId, offset: offset))
        }
    }
}
