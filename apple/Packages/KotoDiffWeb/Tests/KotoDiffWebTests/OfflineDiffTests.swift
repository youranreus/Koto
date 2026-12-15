#if os(macOS)
import AppKit
import KotoDiffWeb
import Testing
import WebKit

@MainActor
@Test func packagedPierreRendersBothVersionsInUnifiedAndSplitModes() async throws {
    _ = NSApplication.shared
    let page = WebPage()
    let url = try #require(KotoDiffWebBundle.indexHTMLURL)
    for try await _ in page.load(url) {}
    let patch = """
        diff --git a/example.swift b/example.swift
        --- a/example.swift
        +++ b/example.swift
        @@ -20,1 +20,1 @@
        -let oldValue = 2
        +let newValue = 3

        """
    for mode in ["unified", "split"] {
        let result = try await page.callJavaScript("""
            const bridge = window.KotoDiffBridge;
            bridge.render({patch, viewMode: mode, theme: "light", diffHash: mode});
            for (let i = 0; i < 40; i++) {
                const host = document.querySelector('diffs-container')?.shadowRoot;
                const code = host?.querySelectorAll('code');
                if (code?.length) {
                    const text = Array.from(code).map(c => c.textContent).join(' ');
                    if (text.includes("oldValue") && text.includes("newValue")) {
                        let selected;
                        window.addEventListener("koto:diff:message", event => {
                            if (event.detail.type === "line_selection") selected = event.detail.payload;
                        }, { once: true });
                        const number = Array.from(host.querySelectorAll('[data-column-number="20"]')).at(-1);
                        for (const type of ["pointerdown", "pointerup"]) {
                            number.dispatchEvent(new PointerEvent(type, {
                                pointerId: 1, pointerType: "mouse", bubbles: true, composed: true
                            }));
                        }
                        if (selected?.path === "example.swift" && selected.startLine === 20 &&
                            selected.endLine === 20 && selected.diffHash === mode &&
                            selected.snippet === "let newValue = 3") return code.length;
                        return JSON.stringify(selected) ?? number.outerHTML;
                    }
                }
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            return document.body.innerHTML.slice(0, 800);
            """, arguments: ["patch": patch, "mode": mode])
        #expect(result as? Int == (mode == "split" ? 2 : 1), "Unexpected \(mode) result: \(String(describing: result))")
    }
}
#endif
