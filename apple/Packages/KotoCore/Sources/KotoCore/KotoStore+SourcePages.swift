import Foundation
import KotoProtocol

public struct KotoSourcePosition: Equatable, Sendable {
    public let line: Int
    public let byteOffset: Int
    var backwards = false
}

extension KotoSessionFileTab {
    private static let sourceWindowLines = 1600
    private static let sourceWindowBytes = 1024 * 1024

    // The transport bounds each response. Keep a contiguous, revision-pinned
    // window so the renderer and the quote action see exactly the same lines.
    mutating func extendSource(with page: KotoProjectFileReadResult, before: Bool) -> Bool {
        guard snapshot.revision != nil, page.revision == snapshot.revision, page.path == path,
              page.projectId == snapshot.projectId, page.machineId == snapshot.machineId,
              page.totalLines == snapshot.totalLines, page.endLine >= page.startLine else { return false }
        let left = before ? page : snapshot
        let right = before ? snapshot : page
        let fragment = left.lastLinePartial == true
        guard left.endLine + (fragment ? 0 : 1) == right.startLine,
              fragment == (right.firstLinePartial == true) else { return false }
        if fragment {
            let skip = left.startLine == left.endLine ? left.lineByteOffset ?? 0 : 0
            guard skip + (left.content.components(separatedBy: "\n").last?.utf8.count ?? 0) == right.lineByteOffset,
                  !page.content.isEmpty else { return false }
        }
        var rows = (left.content + (fragment ? "" : "\n") + right.content).components(separatedBy: "\n")[...]
        guard rows.count == right.endLine - left.startLine + 1 else { return false }
        var bytes = left.byteLength + right.byteLength + (fragment ? 0 : 1)
        while rows.count > Self.sourceWindowLines || (bytes > Self.sourceWindowBytes && rows.count > 1) {
            bytes -= (before ? rows.removeLast() : rows.removeFirst()).utf8.count + 1
        }
        // Do not keep requesting fragments of a single unbounded line.
        guard bytes <= Self.sourceWindowBytes else { return false }
        let start = left.startLine + rows.startIndex
        let end = start + rows.count - 1
        let result = KotoProjectFileReadResult(
            projectId: left.projectId, machineId: left.machineId, path: path,
            startLine: start, endLine: end, totalLines: left.totalLines,
            lastLinePartial: end == right.endLine && right.lastLinePartial == true,
            firstLinePartial: start == left.startLine && left.firstLinePartial == true,
            lineByteOffset: start == left.startLine ? left.lineByteOffset : 0,
            revision: left.revision, content: rows.joined(separator: "\n"),
            truncated: end < right.endLine || right.truncated, byteLength: bytes
        )
        if let range = selection, range.lowerBound < start || range.upperBound > end {
            selection = nil
            selectionAnchor = nil
        }
        snapshot = result
        return true
    }

    public var pageStart: KotoSourcePosition {
        KotoSourcePosition(line: snapshot.startLine, byteOffset: snapshot.lineByteOffset ?? 0)
    }

    public var nextPage: KotoSourcePosition? {
        guard snapshot.revision != nil, snapshot.truncated, snapshot.endLine > 0 else { return nil }
        if snapshot.lastLinePartial == true {
            let prior = snapshot.startLine == snapshot.endLine ? pageStart.byteOffset : 0
            let consumed = lines.last?.utf8.count ?? 0
            return KotoSourcePosition(line: snapshot.endLine, byteOffset: prior + consumed)
        }
        return KotoSourcePosition(line: snapshot.endLine + 1, byteOffset: 0)
    }

    public var previousPage: KotoSourcePosition? {
        guard snapshot.revision != nil, snapshot.startLine > 1 || pageStart.byteOffset > 0 else { return nil }
        return KotoSourcePosition(line: pageStart.line, byteOffset: pageStart.byteOffset, backwards: true)
    }
}

public enum KotoSourceAction: Sendable {
    case page(KotoSourcePosition)
    case extend(before: Bool)
    case find(String, backwards: Bool, repeatSearch: Bool)
    case reload
}

public enum KotoSourceOutcome: Equatable, Sendable {
    case loaded, missing, changed, superseded
    case failure(KotoSessionFileFailure)
}

extension KotoStore {
    /// Keep the old page readable until the matching request succeeds. In particular,
    /// a failed search must never replace its selection with an empty snapshot.
    public func readSource(_ action: KotoSourceAction, sessionID: String) async -> KotoSourceOutcome {
        guard let session = sessionsById[sessionID],
              let pane = sessionFilePanes[sessionID], pane.pendingLocation == nil,
              let tab = pane.selectedTab else { return .superseded }
        let snapshot = tab.snapshot
        var revision = snapshot.revision
        var line = snapshot.startLine
        var byteOffset: Int?
        var query: String?
        var backwards = false
        switch action {
        case .extend(let before):
            guard pane.requestID == nil, let position = before ? tab.previousPage : tab.nextPage else { return .superseded }
            line = position.line
            byteOffset = position.byteOffset
            backwards = position.backwards
        case .page(let position):
            line = position.line
            byteOffset = position.byteOffset
            backwards = position.backwards
        case .reload:
            revision = nil
            line = 1
        case .find(let text, let reverse, let repeatSearch):
            guard !text.isEmpty else { return .missing }
            query = text
            backwards = reverse
            if repeatSearch {
                line = (tab.targetLines?.lowerBound ?? line) + (reverse ? -1 : 1)
            } else {
                line = reverse ? snapshot.totalLines : 1
            }
            guard line > 0, line <= snapshot.totalLines else { return .missing }
        }

        let requestID = UUID()
        sessionFilePanes[sessionID]?.requestID = requestID
        defer {
            if sessionFilePanes[sessionID]?.requestID == requestID {
                sessionFilePanes[sessionID]?.requestID = nil
            }
        }
        do {
            let result: KotoProjectFileReadResult = try await sendRoutedMachineRequest(
                targetMachineId: session.machineId, method: "project.file.read",
                params: KotoProjectFileReadParams(
                    projectId: session.projectId, path: tab.path, sessionId: sessionID,
                    startLine: line, revision: revision, lineByteOffset: byteOffset,
                    findText: query, backwards: backwards
                )
            )
            guard !Task.isCancelled, var current = sessionFilePanes[sessionID],
                  current.requestID == requestID, current.selectedPath == tab.path,
                  let index = current.tabs.firstIndex(where: { $0.path == tab.path }) else { return .superseded }
            guard result.machineId == session.machineId, result.projectId == session.projectId,
                  result.path == tab.path else { return .failure(.failed) }
            guard revision == nil || result.revision == revision else { return .changed }
            if case .extend(let before) = action {
                guard current.tabs[index].snapshot == snapshot else { return .superseded }
                guard current.tabs[index].extendSource(with: result, before: before) else { return .failure(.failed) }
                sessionFilePanes[sessionID] = current
                return .loaded
            }
            if query != nil, result.endLine == 0 { return .missing }
            let target = query == nil ? nil : result.startLine...result.startLine
            current.tabs[index] = KotoSessionFileTab(snapshot: result, targetLines: target, sourceOverride: true,
                                                     previewY: current.tabs[index].previewY)
            current.workbench.saveDocumentState(current.tabs[index])
            current.workbench.scrollPositions[.file(tab.path)] = result.startLine
            sessionFilePanes[sessionID] = current
            return .loaded
        } catch {
            guard !Task.isCancelled, sessionFilePanes[sessionID]?.requestID == requestID else { return .superseded }
            if (error as? KotoCoreError)?.kotoError?.code == .conflict { return .changed }
            return .failure(KotoSessionFileFailure(error))
        }
    }
}
