import Foundation
import KotoProtocol
import Testing
@testable import KotoCore

@Suite("Session files")
@MainActor
struct SessionFilesTests {
    @Test func locationAcceptsWorkspaceLinksAndLineRanges() throws {
        let root = "/worktrees/feature"
        let relativeURL = try #require(URL(string: "Sources/File.swift#L12-L14"))
        let relative = try #require(KotoSessionFileLocation(url: relativeURL, cwd: root))
        #expect(relative.path == "Sources/File.swift")
        #expect(relative.lines == 12...14)
        let absoluteURL = try #require(URL(string: "file:///worktrees/feature/Sources/File.swift:12"))
        let absolute = try #require(KotoSessionFileLocation(url: absoluteURL, cwd: root))
        #expect(absolute.path == relative.path)
        #expect(absolute.lines == 12...12)
        #expect(KotoSessionFileLocation(url: try #require(URL(string: "https://example.com/File.swift#L12")), cwd: root) == nil)
        #expect(KotoSessionFileLocation(url: try #require(URL(string: "/worktrees/feature-other/File.swift")), cwd: root) == nil)
    }
}
