#if os(macOS)
import AppKit
import KotoDiffWeb
import Testing
import WebKit

@MainActor
@Test func packagedSourceViewerShowsCodeAndUntrustedLogs() async throws {
    _ = NSApplication.shared
    let page = WebPage()
    let url = try #require(KotoDiffWebBundle.indexHTMLURL)
    for try await _ in page.load(url) {}
    for (path, text) in [("main.swift", "let enabled = true"), ("data.json", #"{"value":true}"#),
                         ("config.yaml", "value: true"), ("build.log", "<script>throw 1</script>")] {
        let rendered = try await page.callJavaScript("""
            await window.KotoSource.showSource({
                path, content, startLine: 410, scrollLine: 410, theme: "dark", selected: [410, 410]
            });
            const line = document.querySelector('[data-line="410"]');
            return line.textContent === content &&
                line.classList.contains('selected') &&
                document.querySelector('[data-column-number]').textContent === '410' &&
                (path === 'build.log' || line.querySelectorAll('span[style]').length > 0);
            """, arguments: ["path": path, "content": text])
        #expect(rendered as? Bool == true, "Expected visible source and absolute line number for \(path)")
    }
}
#endif
