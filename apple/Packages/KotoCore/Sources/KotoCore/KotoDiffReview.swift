import KotoProtocol

/// A review records the exact per-file version, never the aggregate summary hash.
public struct KotoDiffReview: Sendable, Equatable {
    private struct Key: Hashable {
        let session: String
        let branch: String?
        let base: String?
        enum Scope: Hashable { case all, staged, unstaged, unknown(String) }
        let scope: Scope
        let path: String

        init(_ file: KotoGitDiffFileSummary, _ summary: KotoSessionDiffSummaryResult, _ target: KotoWorkbenchDiff) {
            session = summary.sessionId
            branch = summary.branch
            base = summary.baseRef
            scope = switch target.scope {
            case .staged: .staged
            case .unstaged: .unstaged
            case .all: .all
            case .unknown(let value): .unknown(value)
            }
            path = file.path
        }
    }

    private var versions: [Key: String] = [:]
    public init() {}

    public mutating func toggle(_ path: String, in summary: KotoSessionDiffSummaryResult, target: KotoWorkbenchDiff) {
        guard let file = target.files(in: summary).first(where: { $0.path == path }) else { return }
        let key = Key(file, summary, target)
        guard let version = file.version(for: target.scope) else { return }
        versions[key] = versions[key] == version ? nil : version
    }

    public func progress(in summary: KotoSessionDiffSummaryResult, target: KotoWorkbenchDiff) -> KotoReviewProgress {
        let files = target.files(in: summary)
        var reviewed: Set<String> = []
        var remaining: [KotoGitDiffFileSummary] = []
        for file in files {
            if let version = file.version(for: target.scope), versions[Key(file, summary, target)] == version {
                reviewed.insert(file.path)
            } else {
                remaining.append(file)
            }
        }
        return KotoReviewProgress(files: files, reviewed: reviewed, remaining: remaining)
    }
}

extension KotoGitDiffFileSummary {
    public func version(for scope: KotoGitFileScope) -> String? {
        switch scope {
        case .staged: stagedHash
        case .unstaged: unstagedHash
        case .all: diffHash
        case .unknown: nil
        }
    }
}

public struct KotoReviewProgress: Sendable {
    public let files: [KotoGitDiffFileSummary]
    public let reviewed: Set<String>
    public let remaining: [KotoGitDiffFileSummary]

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
