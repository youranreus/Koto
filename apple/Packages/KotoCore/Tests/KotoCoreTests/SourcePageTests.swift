import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Versioned source pages")
struct SourcePageTests {
    @Test func continuationCountsUTF8BytesOnlyOnTheLastLine() {
        var tab = KotoSessionFileTab(snapshot: KotoProjectFileReadResult(
            projectId: "p", machineId: "m", path: "log",
            startLine: 401, endLine: 402, totalLines: 405,
            lastLinePartial: true, firstLinePartial: true, lineByteOffset: 12,
            revision: "version", content: "好\n中", truncated: true, byteLength: 7
        ))
        #expect(tab.previousPage?.line == 401)
        #expect(tab.previousPage?.byteOffset == 12)
        #expect(tab.previousPage?.backwards == true)
        #expect(tab.nextPage?.line == 402)
        #expect(tab.nextPage?.byteOffset == 3)
        tab.selection = 401...401
        #expect(!tab.canQuoteSelection)
        tab.selection = 402...402
        #expect(!tab.canQuoteSelection)
    }
}
