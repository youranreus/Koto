import Foundation
import KotoProtocol

public enum KotoSubagentOrigin: String, Decodable, Sendable {
    case native, koto
}

public struct KotoSubagentSummary: Decodable, Sendable, Hashable, Identifiable {
    public var id: String { threadId }
    public let sessionId, threadId, turnId, title, status, startedAt: String
    public let parentThreadId, endedAt, preview: String?
    public let stepCount, childCount: Int?
    /// Legacy summaries omit the origin and remain read-only.
    public let origin: KotoSubagentOrigin?
    public let afterSeq, firstChunk: Int
}

public struct KotoSubagentItem: Decodable, Sendable, Equatable, Identifiable {
    public let id, kind: String
    public let title, threadId: String?
    public fileprivate(set) var text: String
    fileprivate let append: Bool
    private let htmlSnapshot: KotoHtmlSnapshotReference?
    public var publishedPage: KotoHtmlSnapshotReference? {
        guard kind == "tool", let htmlSnapshot, htmlSnapshot.isValid else { return nil }
        return htmlSnapshot
    }
}

public struct KotoSubagentDetail: Sendable, Equatable {
    public fileprivate(set) var summary: KotoSubagentSummary
    public fileprivate(set) var description: String?
    public fileprivate(set) var partial = false
    public fileprivate(set) var gap = false
    fileprivate var records: [KotoSubagentItem] = []
    public var items: [KotoSubagentItem] {
        guard let index = positions["codex:result"],
              records.contains(where: { $0.id.hasPrefix("text:") && $0.text == records[index].text })
        else { return records }
        return records.filter { $0.id != "codex:result" }
    }
    fileprivate var positions: [String: Int] = [:]
    fileprivate var epochId: String?
    fileprivate var cursor = 0

    public init(summary: KotoSubagentSummary) { self.summary = summary }
}

private struct ChildQuery: Encodable {
    let sessionId: String
    var threadId, epochId: String?
    var after = 0
}
private struct Children: Decodable { let summaries: [KotoSubagentSummary] }
private struct ChildPage: Decodable {
    let summary: KotoSubagentSummary
    let description: String?
    let epochId: String
    let after, cursor: Int
    let partial, more: Bool
    let gap: Bool?
    let changes: [KotoSubagentItem]
}

extension KotoStore {
    public func subagents(in session: KotoCodingSession) async throws -> [KotoSubagentSummary] {
        let list: Children = try await sendRoutedMachineRequest(targetMachineId: session.machineId,
            method: "session.subagents", params: ChildQuery(sessionId: session.sessionId))
        try Task.checkCancellation()
        guard list.summaries.allSatisfy({ $0.sessionId == session.sessionId }),
              sessionsById[session.sessionId]?.machineId == session.machineId else { throw CancellationError() }
        return list.summaries
    }

    public func subagentDetail(in session: KotoCodingSession, previous: KotoSubagentDetail) async throws -> KotoSubagentDetail {
        var detail = previous
        let thread = previous.summary.threadId
        while true {
            try Task.checkCancellation()
            let page: ChildPage = try await sendRoutedMachineRequest(targetMachineId: session.machineId,
                method: "session.subagents", params: ChildQuery(sessionId: session.sessionId,
                threadId: thread, epochId: detail.epochId, after: detail.cursor))
            try Task.checkCancellation()
            guard sessionsById[session.sessionId]?.machineId == session.machineId,
                  page.summary.sessionId == session.sessionId, page.summary.threadId == thread,
                  page.cursor == page.after + page.changes.count, !page.more || !page.changes.isEmpty,
                  page.after == 0 || (page.epochId == detail.epochId && page.after == detail.cursor)
            else { throw KotoCoreError.readOnlyDisconnected }
            if page.after == 0 { detail = .init(summary: page.summary) }
            detail.summary = page.summary
            detail.description = page.description
            detail.partial = page.partial
            detail.gap = page.gap == true
            detail.epochId = page.epochId
            detail.cursor = page.cursor
            for change in page.changes {
                if let index = detail.positions[change.id] {
                    if change.append { detail.records[index].text += change.text }
                    else { detail.records[index] = change }
                } else {
                    detail.positions[change.id] = detail.records.count
                    detail.records.append(change)
                }
            }
            if !page.more { return detail }
        }
    }
}
