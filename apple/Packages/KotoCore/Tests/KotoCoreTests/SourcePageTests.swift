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

    @Test func joinsUTF8FragmentsWithoutAddingANewline() {
        var tab = KotoSessionFileTab(snapshot: .init(
            projectId: "p", machineId: "m", path: "log", startLine: 1, endLine: 1,
            totalLines: 2, lastLinePartial: true, revision: "v", content: "中", truncated: true, byteLength: 3
        ))
        let tail = KotoProjectFileReadResult(
            projectId: "p", machineId: "m", path: "log", startLine: 1, endLine: 2,
            totalLines: 2, firstLinePartial: true, lineByteOffset: 3,
            revision: "v", content: "文\n", truncated: false, byteLength: 4
        )
        let joined = tab.extendSource(with: tail, before: false)
        #expect(joined)
        #expect(tab.lines == ["中文", ""])
        #expect(tab.nextPage == nil)
    }

    private func page(_ range: ClosedRange<Int>, revision: String = "v1") -> KotoProjectFileReadResult {
        let text = range.map { "line \($0)" }.joined(separator: "\n")
        return .init(projectId: "p", machineId: "m", path: "main.swift",
                     startLine: range.lowerBound, endLine: range.upperBound, totalLines: 2000,
                     revision: revision, content: text, truncated: range.upperBound < 2000, byteLength: text.utf8.count)
    }

    @Test func continuousSourceKeepsAbsoluteLinesAndSelectionAcrossPages() {
        var tab = KotoSessionFileTab(snapshot: page(401...800), targetLines: 430...430)
        tab.selection = 401...402
        #expect(tab.extendSource(with: page(801...1200, revision: "v2"), before: false) == false)
        #expect(tab.extendSource(with: page(802...1200), before: false) == false)
        #expect(tab.extendSource(with: page(1...400), before: true) == true)
        #expect(tab.extendSource(with: page(801...1200), before: false) == true)
        #expect(tab.lines[399...400] == ["line 400", "line 401"])
        #expect(tab.lines.count == 1200)
        #expect(tab.selection == 401...402)
        #expect(tab.targetLines == 430...430)
        tab.selection = 399...402
        #expect(tab.canQuoteSelection)
        #expect(tab.extendSource(with: page(1201...1600), before: false) == true)
        #expect(tab.extendSource(with: page(1601...2000), before: false) == true)
        #expect(tab.snapshot.startLine == 401)
        #expect(tab.nextPage == nil)
        #expect(tab.selection == nil)
        #expect(tab.extendSource(with: page(1...400), before: true) == true)
        #expect(tab.lines.first == "line 1")
        #expect(tab.nextPage?.line == 1601)
    }
}
