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

extension KotoHTMLPage {
    // Preload a closed set of static references. Running scripts never receive
    // a filesystem callback, even when they can guess a project-relative URL.
    static func workspace(entry: String, read: @Sendable (String, Int) async throws -> Data) async throws -> Self {
        let outside = entry.hasPrefix("/") || entry.hasPrefix("~/")
        guard outside || valid(entry) else { throw KotoSessionFileFailure.forbidden }
        let data = try await read(entry, bodyLimit)
        guard let html = String(data: data, encoding: .utf8) else { throw KotoSessionFileFailure.damaged }
        if outside { return try Self(html: html) }
        var resources: [String: Data] = [:]
        var queue = [(entry, html)]
        var remaining = totalLimit - data.count
        while let (file, text) = queue.popLast() {
            try Task.checkCancellation()
            for link in references(text, type: mimeType(file)) {
                let raw = link.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !raw.hasPrefix("//"), URLComponents(string: raw)?.scheme == nil,
                      let path = raw.prefix(while: { $0 != "?" && $0 != "#" }).removingPercentEncoding,
                      mimeType(path) != nil else { continue }
                var components = path.hasPrefix("/") ? [] : Array(file.split(separator: "/").dropLast())
                for part in path.split(separator: "/") {
                    if part == "." { continue }
                    if part == ".." {
                        guard components.popLast() != nil else { throw KotoSessionFileFailure.forbidden }
                    } else { components.append(part) }
                }
                let next = components.joined(separator: "/")
                guard valid(next) else { throw KotoSessionFileFailure.forbidden }
                guard resources[next] == nil, let type = mimeType(next) else { continue }
                let bytes = try await read(next, remaining)
                remaining -= bytes.count
                guard remaining >= 0 else { throw KotoSessionFileFailure.tooLarge }
                resources[next] = bytes
                if type.hasPrefix("text/") { queue.append((next, String(decoding: bytes, as: UTF8.self))) }
            }
        }
        return try Self(html: html, entry: entry, resources: resources)
    }

    private static func references(_ text: String, type: String?) -> [String] {
        func css(_ source: String) -> [String] {
            source.matches(of: /(?i)\/\*[\s\S]*?\*\/|(?:url\(\s*|@import\s+)["']?([^"'\s);]+)/)
                .compactMap { $0.1.map(String.init) }
        }
        func modules(_ source: String) -> [String] {
            source.matches(of: /\/\/[^\n]*|\/\*[\s\S]*?\*\/|\b(?:import|from)\s*\(?\s*["']((?:\.{1,2})?\/[^"']+)["']/)
                .compactMap { $0.1.map(String.init) }
        }
        if type == "text/css" { return css(text) }
        if type == "text/javascript" { return modules(text) }
        var result: [String] = []
        // Consume quoted attributes and raw text before looking for another
        // start tag. Markup examples in JS, comments or text aren't elements.
        var input = text[...]
        let rawText = ["script", "style", "textarea", "title", "iframe", "xmp", "noembed", "noframes", "noscript"]
        while let start = input.firstIndex(of: "<") {
            input = input[start...]
            if input.hasPrefix("<!--") {
                guard let end = input.range(of: "-->") else { break }
                input = input[end.upperBound...]
                continue
            }
            guard let tag = input.prefixMatch(of: /(?i)<([a-z][a-z0-9:-]*)(?=[\s\/>])((?:[^"'>]|"[^"]*"|'[^']*')*)>/) else {
                input = input.dropFirst()
                continue
            }
            input = input[tag.range.upperBound...]
            let name = tag.1.lowercased()
            let attributes = tag.2
            var content = ""
            if rawText.contains(name) {
                let end = input.range(of: "</" + name + #"(?=[\s/>])[^>]*>"#, options: [.regularExpression, .caseInsensitive])
                content = String(input[..<(end?.lowerBound ?? input.endIndex)])
                input = input[(end?.upperBound ?? input.endIndex)...]
            }
            var attrs = [String: String]()
            for pair in attributes.matches(of: /(?i)\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/) {
                attrs[pair.1.lowercased()] = String(pair.2 ?? pair.3 ?? pair.4 ?? "")
            }
            if name == "style" { result += css(content) }
            if name == "script", attrs["src"] == nil, ["", "module", "text/javascript", "application/javascript"].contains(attrs["type"]?.lowercased() ?? "") {
                result += modules(content)
            }
            if let style = attrs["style"] { result += css(style) }
            if ["script", "img", "audio", "video", "source", "track"].contains(name), let src = attrs["src"] {
                result.append(src)
            }
            if name == "video", let poster = attrs["poster"] { result.append(poster) }
            if ["img", "source"].contains(name), let set = attrs["srcset"] {
                result += set.split(separator: ",").compactMap { $0.split(whereSeparator: \.isWhitespace).first.map(String.init) }
            }
            if let href = attrs["href"], ["image", "use"].contains(name)
                || (name == "link" && ["stylesheet", "modulepreload", "preload", "icon"].contains(attrs["rel"]?.lowercased() ?? "")) {
                result.append(href)
            }
        }
        return result
    }
}

extension KotoStore {
    public func htmlFile(path: String, sessionID: String) async throws -> KotoHTMLPage {
        guard let session = sessionsById[sessionID] else { throw KotoSessionFileFailure.offline }
        let workspace = FileWorkspace(session)
        return try await KotoHTMLPage.workspace(entry: path) { file, limit in
            try await self.htmlResource(file, workspace: workspace, sessionID: sessionID, limit: limit,
                                        outside: file == path && (path.hasPrefix("/") || path.hasPrefix("~/")))
        }
    }

    private func htmlResource(_ file: String, workspace: FileWorkspace, sessionID: String, limit: Int, outside: Bool) async throws -> Data {
        var bytes = Data()
        var revision: String?
        var total: Int?
        repeat {
            try Task.checkCancellation()
            let chunk: KotoProjectFileChunkResult = try await sendRoutedMachineRequest(
                targetMachineId: workspace.machine, method: outside ? "project.file.chunk" : "project.file.asset",
                params: KotoProjectFileChunkParams(projectId: workspace.project, sessionId: sessionID,
                    expectedCwd: workspace.cwd, path: file, offset: bytes.count, revision: revision)
            )
            guard sessionsById[sessionID].map(FileWorkspace.init) == workspace,
                  chunk.machineId == workspace.machine, chunk.projectId == workspace.project,
                  chunk.path == file, chunk.sessionId == sessionID, chunk.offset == bytes.count,
                  !chunk.revision.isEmpty, revision == nil || revision == chunk.revision,
                  total == nil || total == chunk.size, chunk.size >= bytes.count,
                  let part = Data(base64Encoded: chunk.data), part.count == min(262144, chunk.size - bytes.count)
            else { throw KotoSessionFileFailure.damaged }
            guard chunk.size <= limit else { throw KotoSessionFileFailure.tooLarge }
            revision = chunk.revision
            total = chunk.size
            bytes.append(part)
        } while bytes.count != total
        return bytes
    }
}

extension KotoSessionFileLocation {
    public var previewHTML: Bool {
        lines == nil && ["html", "htm"].contains((path as NSString).pathExtension.lowercased())
    }
}
