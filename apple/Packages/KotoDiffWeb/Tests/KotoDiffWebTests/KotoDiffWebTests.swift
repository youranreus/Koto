import Foundation
import Testing
@testable import KotoDiffWeb

@Test func offlineDiffWebBundleIsPresentAndValid() throws {
    let indexURL = try #require(KotoDiffWebBundle.indexHTMLURL)
    #expect(FileManager.default.fileExists(atPath: indexURL.path))

    let manifest = try KotoDiffWebBundle.loadManifest()
    #expect(manifest.name == "@koto/diff-web")
    #expect(manifest.entry == "index.html")
    #expect(manifest.offline == true)
    #expect(manifest.assets.contains("index.html"))
}
