import Foundation
import KotoProtocol

public struct KotoSourcePosition: Equatable, Sendable {
    public let line: Int
    public let byteOffset: Int
    var backwards = false
}

extension KotoSessionFileTab {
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
                line += reverse ? -1 : 1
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
