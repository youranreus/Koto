import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Test @MainActor func attachmentPreviewRecoversWithoutRetryingPermanentErrors() async {
    var waits: [Int] = []
    let bytes = await AttachmentPreview.fetch(sleep: { waits.append($0) }) {
        switch waits.count {
        case 0: throw URLError(.timedOut)
        case 1: throw KotoCoreError.readOnlyDisconnected
        case 2: throw URLError(.networkConnectionLost)
        case 3: throw KotoCoreError.wire(KotoError(code: .internalError, message: "", retryable: true))
        case 4...6: return .notFound
        default: return .available(data: Data([1]), contentType: nil)
        }
    }
    #expect(bytes == Data([1]))
    #expect(waits == [1,2,4,8,16,30,30])
    for code in [KotoErrorCode.unauthorized, .forbidden, .invalidRequest] {
        let result = await AttachmentPreview.fetch(sleep: { _ in Issue.record("unexpected retry"); throw CancellationError() }) {
            throw KotoCoreError.wire(KotoError(code: code, message: "", retryable: true))
        }
        #expect(result == nil)
    }
    let expired = await AttachmentPreview.fetch(sleep: { _ in Issue.record("unexpected retry"); throw CancellationError() }) {
        .expired(metadata: nil)
    }
    #expect(expired == nil)
}

@Test func attachmentGalleryFollowsMessageOrderAndSkipsFiles() {
    let ids = AttachmentPreview.gallery(
        selected: "b", imageIDs: ["c", "b", "a"], inlineIDs: ["a", "txt", "b", "a"]
    )
    #expect(ids == ["a", "b", "c"])
    #expect(AttachmentPreview.gallery(selected: "txt", imageIDs: ["a"], inlineIDs: []) == ["txt"])
}
