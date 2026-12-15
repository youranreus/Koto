import Foundation
import KotoProtocol

public enum KotoProjectSearchMode: String, Sendable {
    case name, text
}

public struct KotoProjectSearchHit: Sendable, Identifiable {
    public let id: Int
    fileprivate let sessionID: String
    public let location: KotoSessionFileLocation
    public let text: String?
    public let partial: Bool
    public let lineByteOffset: Int?

    // Preserve the line start when the match fits in the first 64 KiB page.
    // Reserve room for the UTF-8 encoding of the entire 512-character query.
    public var previewOffset: Int? {
        guard let lineByteOffset, lineByteOffset > 60 * 1024 else { return nil }
        return lineByteOffset
    }
}

public struct KotoProjectSearchGroup: Sendable, Identifiable {
    public var id: String { path }
    public let path: String
    public let hits: [KotoProjectSearchHit]

    static func groups(_ result: KotoProjectSearchResult) -> [Self] {
        let hits = result.matches.enumerated().compactMap { index, match -> KotoProjectSearchHit? in
            guard let location = KotoSessionFileLocation(path: match.path, lines: match.line.map { $0...$0 }) else { return nil }
            return .init(id: index, sessionID: result.sessionId, location: location, text: match.text, partial: match.partial == true, lineByteOffset: match.lineByteOffset)
        }
        let grouped = Dictionary(grouping: hits, by: { $0.location.path })
        return grouped.keys.sorted().map { Self(path: $0, hits: grouped[$0] ?? []) }
    }
}

extension KotoStore {
    public func searchWorkspace(query: String, mode: KotoProjectSearchMode, sessionID: String) async throws -> (groups: [KotoProjectSearchGroup], truncated: Bool) {
        guard let session = sessionsById[sessionID] else { throw KotoCoreError.readOnlyDisconnected }
        let id = UUID().uuidString
        let params = KotoProjectSearchParams(
            projectId: session.projectId, sessionId: sessionID, searchId: id, query: query, mode: mode.rawValue
        )
        let response: KotoProjectSearchResult = try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await sendRoutedMachineRequest(targetMachineId: session.machineId, method: "project.search", params: params)
        } onCancel: {
            Task { @MainActor [weak self] in
                let _: [String: Bool]? = try? await self?.sendRoutedMachineRequest(
                    targetMachineId: session.machineId, method: "project.search.cancel",
                    params: KotoProjectSearchCancelParams(projectId: session.projectId, sessionId: sessionID, searchId: id)
                )
            }
        }
        try Task.checkCancellation()
        guard !response.cancelled, response.searchId == id, response.sessionId == sessionID,
              response.machineId == session.machineId, response.projectId == session.projectId else {
            throw CancellationError()
        }
        return (KotoProjectSearchGroup.groups(response), response.truncated)
    }

    @discardableResult
    public func quoteSearchHit(_ hit: KotoProjectSearchHit, sessionID: String) -> Bool {
        guard hit.sessionID == sessionID, sessionsById[sessionID] != nil else { return false }
        let path = hit.location.path
        if let lines = hit.location.lines, let text = hit.text {
            return appendFileQuote(path: path, lines: lines, snippet: hit.partial ? "…" + text + "…" : text, sessionID: sessionID)
        }
        let quote = "@" + path
        setComposerDraft(ComposerQuoteFormatting.appending(quote, to: composerDraft(for: sessionID)), for: sessionID)
        return true
    }
}
