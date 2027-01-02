import Foundation
import KotoCore
import Testing

@Test func subagentSummaryCompatibility() throws {
    let fields = """
    "sessionId":"s","threadId":"a","turnId":"t","title":"Review","status":"running",
    "startedAt":"2027-01-01T00:00:00Z","afterSeq":1,"firstChunk":0
    """
    let decoder = JSONDecoder()
    let legacy = try decoder.decode(KotoSubagentSummary.self, from: Data("{\(fields)}".utf8))
    #expect(legacy.origin == nil)
    #expect(legacy.preview == nil)
    #expect(legacy.stepCount == nil)
    #expect(legacy.childCount == nil)

    let current = try decoder.decode(KotoSubagentSummary.self, from: Data("""
    {\(fields),"origin":"native","preview":"Checking files","stepCount":3,"childCount":1}
    """.utf8))
    #expect(current.origin == .native)
    #expect(current.preview == "Checking files")
    #expect(current.stepCount == 3)
    #expect(current.childCount == 1)
}
