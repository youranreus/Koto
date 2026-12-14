import Foundation
import KotoCore
import Testing
@testable import KotoDesign

@MainActor
struct SessionPathMarkdownTests {
    @Test func explicitRelativeFileLinkHasAnAbsoluteInAppDestination() throws {
        let parser = KotoSessionPathMarkdownParser(cwd: "/worktrees/a")
        let parsed = try parser.attributedString(for: "[查看 README 第 10–15 行](README.md#L10-L15)")
        let url = try #require(parsed.runs.first?.link)
        #expect(url.scheme == "koto-session-file")
        let location = try #require(KotoSessionFileLocation(url: url, cwd: "/worktrees/a"))
        #expect(location.path == "README.md")
        #expect(location.lines == 10...15)
    }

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
        #expect(links == ["koto-session-file:/Sources/File.swift#L12", "koto-session-file:/README#L8", "https://example.com"])
    }
}
