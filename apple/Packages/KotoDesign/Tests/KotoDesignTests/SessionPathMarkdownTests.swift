import Foundation
import KotoCore
import Testing
import Textual
@testable import KotoDesign

@MainActor
struct SessionPathMarkdownTests {
    @Test func prefetchKeepsFileDecorationsLocalToTheProject() throws {
        let cache = KotoBubbleMarkdownCache()
        let text = "[file](src/App.swift#L12)"
        _ = try cache.attributedString(for: text)
        let parser = KotoSessionPathMarkdownParser(cwd: "/repo", cache: cache)
        let rendered = try parser.attributedString(for: text)
        #expect(rendered.runs.first?.link?.absoluteString == "koto-session-file:/src/App.swift#L12")
        #expect(rendered.runs.compactMap { $0.textual.attachment }.count == 1)
        #expect(try cache.attributedString(for: text).runs.first?.link?.scheme == nil)
    }

    @Test func decoratesOnlySessionFilesAndKeepsLinkedLabels() throws {
        let parser = KotoSessionPathMarkdownParser(cwd: "/worktrees/a")
        let parsed = try parser.attributedString(for: """
        [**查看** 文件](src/App.vue#L3) and `main.swift:42` and [website](https://example.com/x.ts)

        ```
        `skip.md:1`
        ```
        """)
        #expect(parsed.runs.compactMap { $0.textual.attachment }.count == 2)
        #expect(String(parsed.characters).contains("查看 文件"))
    }

    @Test func fileLabelShowsItsLineRangeWithoutChangingTheDestination() throws {
        let parsed = try KotoSessionPathMarkdownParser(cwd: "/repo")
            .attributedString(for: "[sync.ts](src/sync.ts#L28-L31)")
        #expect(String(parsed.characters).contains("sync.ts:28–31"))
        #expect(parsed.runs.last?.link?.fragment == "L28-L31")
    }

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
        let links = parsed.runs[\.link].compactMap { $0.0?.absoluteString }
        #expect(links == ["koto-session-file:/Sources/File.swift#L12", "koto-session-file:/README#L8", "https://example.com"])
    }
}
