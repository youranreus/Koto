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

@MainActor
@Test func packagedSourceViewerReachesLastBytesOfFullPage() async throws {
    _ = NSApplication.shared
    let page = WebPage()
    let url = try #require(KotoDiffWebBundle.indexHTMLURL)
    for try await _ in page.load(url) {}
    let reached = try await page.callJavaScript("""
        const content = "a".repeat(65530) + "TARGET";
        await window.KotoSource.showSource({
            path: "x.swift", content, startLine: 410, scrollLine: 410,
            theme: "dark", target: [410, 410]
        });
        const row = document.querySelector('[data-line="410"]');
        if (!row.classList.contains("target") || row.innerText !== content) return false;
        const range = document.createRange();
        const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
        let text;
        while ((text = walker.nextNode())) {
            const index = text.data.indexOf("TARGET");
            if (index < 0) continue;
            range.setStart(text, index);
            range.setEnd(text, index + 6);
            const rect = range.getBoundingClientRect();
            window.scrollTo(rect.left, 0);
            return rect.width > 0 && rect.height > 0 &&
                range.getBoundingClientRect().right <= window.innerWidth + 1;
        }
        return false;
        """)
    #expect(reached as? Bool == true)
}
#endif
