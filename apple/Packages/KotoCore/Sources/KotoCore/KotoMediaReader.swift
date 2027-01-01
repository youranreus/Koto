import Foundation
import KotoProtocol

struct KotoMediaBlock: Sendable {
    let data: Data
    let size: Int
    let revision: String
}

/// A seekable, revision-pinned view. Each open controls its own 4 MiB cache.
public actor KotoMediaReader {
    typealias Load = @Sendable (Int, String?) async throws -> KotoMediaBlock
    static let stride = 256 * 1024
    public let size: Int
    private let revision: String
    private let load: Load
    private var cache: [Int: Data]
    private var order = [0]

    private init(_ head: KotoMediaBlock, load: @escaping Load) {
        size = head.size
        revision = head.revision
        cache = [0: head.data]
        self.load = load
    }

    static func open(load: @escaping Load) async throws -> KotoMediaReader {
        try Task.checkCancellation()
        let head = try await load(0, nil)
        guard head.size > 0, !head.revision.isEmpty, head.data.count == min(head.size, stride) else {
            throw KotoSessionFileFailure.damaged
        }
        return KotoMediaReader(head, load: load)
    }

    public func read(offset: Int, count: Int) async throws -> Data {
        guard offset >= 0, offset <= size, count >= 0, count <= size - offset else {
            throw KotoSessionFileFailure.damaged
        }
        var bytes = Data()
        while bytes.count < count {
            try Task.checkCancellation()
            let position = offset + bytes.count
            let base = position - position % Self.stride
            if cache[base] == nil {
                let part = try await load(base, revision)
                guard part.size == size, part.revision == revision,
                      part.data.count == min(Self.stride, size - base) else { throw KotoSessionFileFailure.damaged }
                if cache[base] == nil {
                    if order.count == 16 { cache.removeValue(forKey: order.removeFirst()) }
                    cache[base] = part.data
                    order.append(base)
                }
            }
            guard let data = cache[base] else { throw KotoSessionFileFailure.damaged }
            bytes.append(data.dropFirst(position - base).prefix(count - bytes.count))
        }
        return bytes
    }
}

extension KotoStore {
    public func assistantMedia(_ source: String, sessionID: String) async throws -> KotoMediaReader {
        struct Request: Encodable, Sendable {
            let sessionId, path: String
            let offset: Int
            let revision: String?
        }
        struct Block: Decodable, Sendable {
            let size, offset: Int
            let revision: String
            let data: Data
        }
        let hub = try requireConnectedHubRouter()
        return try await KotoMediaReader.open { offset, revision in
            let block: Block = try await hub.sendRequest(method: "mind.media.chunk",
                params: Request(sessionId: sessionID, path: source, offset: offset, revision: revision))
            guard block.offset == offset else { throw KotoSessionFileFailure.damaged }
            return KotoMediaBlock(data: block.data, size: block.size, revision: block.revision)
        }
    }


    public func readerMedia(_ source: String, sessionID: String, document: String? = nil) async throws -> KotoMediaReader {
        guard let session = sessionsById[sessionID],
              let file = KotoSessionFileLocation(readerLink: source, cwd: session.cwd, document: document),
              file.lines == nil else { throw KotoSessionFileFailure.forbidden }
        let workspace = FileWorkspace(session)
        return try await KotoMediaReader.open { [weak self] offset, revision in
            guard let self else { throw CancellationError() }
            return try await self.readMediaBlock(sessionID, workspace, file.path, offset, revision)
        }
    }

    private func readMediaBlock(_ sessionID: String, _ workspace: FileWorkspace, _ path: String,
                                _ offset: Int, _ revision: String?) async throws -> KotoMediaBlock {
        guard sessionsById[sessionID].map(FileWorkspace.init) == workspace else { throw CancellationError() }
        let chunk: KotoProjectFileChunkResult = try await sendRoutedMachineRequest(
            targetMachineId: workspace.machine, method: "project.file.chunk",
            params: KotoProjectFileChunkParams(projectId: workspace.project, sessionId: sessionID,
                expectedCwd: workspace.cwd, path: path, offset: offset, revision: revision)
        )
        guard sessionsById[sessionID].map(FileWorkspace.init) == workspace,
              chunk.machineId == workspace.machine, chunk.projectId == workspace.project,
              chunk.path == path, chunk.sessionId == sessionID, chunk.offset == offset,
              let bytes = Data(base64Encoded: chunk.data) else { throw KotoSessionFileFailure.damaged }
        return KotoMediaBlock(data: bytes, size: chunk.size, revision: chunk.revision)
    }
}

extension KotoMediaReader {
    /// Existing message attachments arrive via the attachment cache. Reuse
    /// that download instead of interpreting its filename as a workspace path.
    public static func attachment(_ bytes: Data) async throws -> KotoMediaReader {
        try await open { offset, _ in
            KotoMediaBlock(data: Data(bytes.dropFirst(offset).prefix(stride)), size: bytes.count, revision: "attachment")
        }
    }
}

public enum KotoMediaKind: Sendable {
    case audio, video, pdf, image

    public init?(source: String) {
        guard let url = URL(string: source), url.fragment?.wholeMatch(of: /^L?[0-9]+(?:-L?[0-9]+)?$/) == nil else { return nil }
        if let host = url.host()?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".[]")),
           host == "localhost" || host.hasSuffix(".localhost") || host == "::1" || host.hasPrefix("127.")
           || host.hasPrefix("::ffff:127.") { return nil }
        switch url.pathExtension.lowercased() {
        case "mp4", "mov", "m4v", "webm": self = .video
        case "mp3", "m4a", "wav", "aac", "flac", "ogg", "opus", "aiff", "caf": self = .audio
        case "pdf": self = .pdf
        case "png", "jpg", "jpeg", "gif", "heic", "heif", "tiff", "tif", "webp", "bmp", "avif", "svg": self = .image
        default: return nil
        }
    }
}
