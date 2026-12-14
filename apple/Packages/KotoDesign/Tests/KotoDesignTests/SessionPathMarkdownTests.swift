import Foundation
import Testing
@testable import KotoDesign

@MainActor
struct SessionPathMarkdownTests {
    @Test func linksInlineLocationsWithoutChangingFencedCodeOrExistingLinks() throws {
        let parser = KotoSessionPathMarkdownParser(cwd: "/worktrees/a")
        let parsed = try parser.attributedString(for: """
        See `Sources/File.swift:12` and `README:8` and `[not a link]`.
        [Website](https://example.com)

        ```text
        `Sources/Other.swift:42`
        ```
        """)
        let links = parsed.runs.compactMap { $0.link?.absoluteString }
        #expect(links == ["Sources/File.swift:12", "README:8", "https://example.com"])
    }
}
