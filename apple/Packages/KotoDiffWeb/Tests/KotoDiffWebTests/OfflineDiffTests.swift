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

@MainActor
@Test func continuousReviewJumpsLoadsExpandsAndRejectsOldResponses() async throws {
    _ = NSApplication.shared
    let page = WebPage()
    let url = try #require(KotoDiffWebBundle.indexHTMLURL)
    for try await _ in page.load(url) {}
    let result = try await page.callJavaScript(#"""
        const review = window.KotoReview;
        if (!review) return "missing review";
        const files = Array.from({ length: 100 }, (_,i) => ({path: i+".ts", version:"v"+i, additions:1, deletions:1}));
        const loaded = [];
        let current;
        window.addEventListener("koto:diff:message", ({detail}) => {
            if (detail.type === "load") loaded.push(detail.payload.path);
            if (detail.type === "position") current=detail.payload.path;
        });
        const options = {id:"now", files, theme:"dark", viewMode:"unified"};
        review.show(options);
        review.jump("98.ts");
        const wait = () => new Promise(resolve=>setTimeout(resolve,100));
        await wait();
        if (!loaded.includes("98.ts") || loaded.length>=100) return "loads "+loaded;
        const header = "diff --git a/98.ts b/98.ts\n--- a/98.ts\n+++ b/98.ts\n";
        const patch = header+"@@ -12 +12 @@\n-old\n+new\n";
        const contextPatch = header+"@@ -1,12 +1,12 @@\n"+Array.from({length:11}, (_,i)=>" hidden"+i+"\n").join("")+"-old\n+new\n";
        const response = {id:"now",path:"98.ts",version:"v98",patch,contextPatch};
        review.receive({...response,id:"old"});
        if (document.querySelector("diffs-container")) return "accepted stale";
        review.receive(response);
        await wait();
        const gap = [...document.querySelectorAll("button")].find(b=>b.textContent.includes("11 行未修改"));
        if (!gap) return document.body.innerText.slice(-350);
        const code = () => document.querySelector("diffs-container")?.shadowRoot?.querySelector("code")?.textContent ?? "";
        document.querySelector('[aria-label="向上展开"]').click();
        await wait();
        if (!code().includes("hidden10") || code().includes("hidden0")) return "wrong upward expansion "+code();
        document.querySelector('[aria-label="向下展开"]').click();
        await wait();
        if (!code().includes("hidden0") || code().includes("hidden5")) return "wrong downward expansion "+code();
        const rest = [...document.querySelectorAll("button")].find(b=>b.textContent.includes("3 行未修改"));
        if (!rest) return "wrong remaining line count";
        rest.click();
        await wait();
        if (!code().includes("hidden5")) return "missing context";
        const headers=document.querySelectorAll("header");
        window.scrollBy(0,40);
        await wait();
        if(current !== "98.ts" || Math.abs(headers[98].getBoundingClientRect().top)>1) return "lost anchor "+current;
        headers[99].parentNode.scrollIntoView();
        await wait();
        if(current !== "99.ts" || Math.abs(headers[99].getBoundingClientRect().top)>1) return "did not follow "+[current,headers[99].getBoundingClientRect().top,window.scrollY,window.innerHeight,document.visibilityState];
        review.fold(true);
        if (document.querySelector("diffs-container")?.getClientRects().length) return "still visible";
        return "ok";
        """#)
    #expect(result as? String == "ok", "\(String(describing: result))")
}

@MainActor
@Test func continuousReviewKeepsOtherFilesReadableAndQuotesSelectedCode() async throws {
    _ = NSApplication.shared
    let page = WebPage()
    let url = try #require(KotoDiffWebBundle.indexHTMLURL)
    for try await _ in page.load(url) {}
    let result = try await page.callJavaScript(#"""
        const review = window.KotoReview;
        const files = [{path:"broken",version:"one"}, {path:"ok.ts",version:"two"}];
        const wait = () => new Promise(resolve=>setTimeout(resolve,100));
        let quote;
        window.addEventListener("koto:diff:message", ({detail}) => {
            if (detail.type === "quote") quote=detail.payload.selection;
        });
        review.show({id:"now",files,theme:"light",viewMode:"split"});
        review.receive({id:"now",...files[0],error:"读取失败"});
        review.jump("ok.ts");
        review.receive({id:"now",...files[1],patch:"diff --git a/ok.ts b/ok.ts\n--- a/ok.ts\n+++ b/ok.ts\n@@ -1 +1 @@\n-old\n+new\n"});
        await wait();
        if (!document.body.textContent.includes("读取失败")) return "lost error";
        const retry = [...document.querySelectorAll("button")].find(b => b.textContent === "重试");
        if (!retry) return "missing retry";
        retry.click();
        review.receive({id:"now",...files[0],patch:""});
        if (document.body.textContent.includes("读取失败") || !document.body.textContent.includes("无文本差异")) return "retry failed";
        const icon = document.querySelector("header button svg path");
        document.documentElement.style.setProperty("--koto-icon-stroke","3");
        document.documentElement.style.setProperty("--koto-hairline-width","2px");
        if (!icon || parseFloat(getComputedStyle(icon).strokeWidth)!==3) return "wrong icon stroke";
        if (getComputedStyle(document.querySelector("header")).borderBottomWidth!=="2px") return "wrong divider";
        if (document.querySelector('[aria-label="丢弃更改"]')) return "write in comparison";
        const root=document.querySelector("diffs-container")?.shadowRoot;
        const line=root?.querySelector("code[data-additions] [data-line]");
        if (!line) return "no code";
        line.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,composed:true,clientX:8}));
        const selection=window.getSelection();
        const range=document.createRange();
        range.selectNodeContents(line);
        selection.removeAllRanges();
        selection.addRange(range);
        line.dispatchEvent(new PointerEvent("pointerup",{bubbles:true,composed:true,clientX:40}));
        await wait();
        const button=document.querySelector('[aria-label="引用追问"]');
        if (!button) return "no quote "+selection.toString();
        button.click();
        if (document.querySelector('[aria-label="引用追问"]')) return "still showing";
        return [quote?.path,quote?.startLine,quote?.endLine,quote?.snippet,quote?.diffHash].join("/");
        """#)
    #expect(result as? String == "ok.ts/1/1/new/two", "\(String(describing: result))")
}
#endif

#if os(macOS)
@MainActor
@Test func sourceScrollKeepsItsAnchorAndSyntaxAcrossTransportBoundaries() async throws {
    _ = NSApplication.shared
    let page = WebPage()
    let url = try #require(KotoDiffWebBundle.indexHTMLURL)
    for try await _ in page.load(url) {}
    let result = try await page.callJavaScript(#"""
        const source = window.KotoSource;
        const lines = Array.from({length:926}, (_, i) => "let value" + (i+1) + " = " + i);
        const show = (start, end, theme) => source.showSource({
            path:"Example.swift", content:lines.slice(start-1,end).join("\n"),
            startLine:start, endLine:end, scrollLine:402, totalLines:926,
            before:start>1, after:end<926, theme, selected:[401,402]
        });
        await show(401,800,"light");
        const top = () => document.querySelector('[data-line="402"]').getBoundingClientRect().top;
        const y = top();
        await show(1,800,"");
        if (Math.abs(top()-y)>1) return "prepend moved "+y+" to "+top();
        await show(1,926,"");
        if (Math.abs(top()-y)>1) return "append moved";
        if (document.querySelectorAll('[data-line]').length !== 926) return "wrong line count";
        if (!document.querySelector('[data-line="401"].selected')) return "missing selection";
        if (!document.querySelector('[data-line="926"] span[style]')) return "missing syntax";
        return "ok";
        """#)
    #expect(result as? String == "ok", "\(String(describing: result))")
}
#endif
