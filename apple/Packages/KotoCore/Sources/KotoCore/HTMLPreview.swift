import Foundation
import KotoProtocol

extension KotoHtmlSnapshotReference {
    public var isValid: Bool {
        snapshotId.wholeMatch(of: /^[0-9a-f]{64}$/) != nil
            && !title.isEmpty && title.count <= 256 && (1...100_000).contains(height ?? 320)
    }
}
