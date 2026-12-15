import KotoProtocol

/// A review records the exact per-file version, never the aggregate summary hash.
public struct KotoDiffReview: Sendable, Equatable {
    private struct Key: Hashable {
        let session: String
        let branch: String?
        let base: String?
        let scope: String
        let path: String

        init(_ file: KotoGitDiffFileSummary, _ summary: KotoSessionDiffSummaryResult, _ target: KotoWorkbenchDiff) {
            session = summary.sessionId
            branch = summary.branch
            base = summary.baseRef
            scope = switch target.scope {
            case .staged: "staged"
            case .unstaged: "unstaged"
            default: "all"
            }
            path = file.path
        }
    }

    private var versions: [Key: String] = [:]
    public init() {}

    public mutating func toggle(_ path: String, in summary: KotoSessionDiffSummaryResult, target: KotoWorkbenchDiff) {
        guard let file = target.files(in: summary).first(where: { $0.path == path }) else { return }
        let key = Key(file, summary, target)
        let version = file.version(for: target.scope)
        versions[key] = versions[key] == version ? nil : version
    }

    public func progress(in summary: KotoSessionDiffSummaryResult, target: KotoWorkbenchDiff) -> KotoReviewProgress {
        let files = target.files(in: summary)
        let reviewed = files.compactMap { file in
            versions[Key(file, summary, target)] == file.version(for: target.scope) ? file.path : nil
        }
        return KotoReviewProgress(files: files, reviewed: Set(reviewed))
    }
}

private extension KotoGitDiffFileSummary {
    func version(for scope: KotoGitFileScope) -> String {
        switch scope {
        case .staged: stagedHash ?? diffHash
        case .unstaged: unstagedHash ?? diffHash
        default: diffHash
        }
    }
}

public struct KotoReviewProgress: Sendable {
    public let files: [KotoGitDiffFileSummary]
    public let reviewed: Set<String>
    public var remaining: [KotoGitDiffFileSummary] { files.filter { !reviewed.contains($0.path) } }

    public func jump(from path: String?, backwards: Bool) -> String? {
        let start = files.firstIndex { $0.path == path } ?? (backwards ? 0 : -1)
        for step in files.indices {
            let offset = backwards ? -step - 1 : step + 1
            let next = files[(start + offset + files.count) % files.count]
            if !reviewed.contains(next.path) { return next.path }
        }
        return nil
    }
}
