import { app, type WebContents } from "electron";

// Fixed checks only. No caller-provided code, URLs, paths or credentials.
export async function checkSandbox(content: WebContents, rejectedByMain: () => boolean) {
  try {
    const result = await content.executeJavaScript(`(async () => {
      const blocked = async (url, expected) => {
        const violation = new Promise(resolve => {
          const listener = event => {
            if (!event.isTrusted || event.effectiveDirective !== "connect-src" ||
                event.blockedURI !== expected || event.disposition !== "enforce") return;
            document.removeEventListener("securitypolicyviolation", listener);
            resolve(true);
          };
          document.addEventListener("securitypolicyviolation", listener);
        });
        const failed = await fetch(url).then(() => false, () => true);
        return failed && await violation;
      };
      const snapshot = await window.koto.readStatus();
      const illegal = await window.koto.readStatus({ path: "credentials" }).then(() => false, () => true);
      for (let i = 0; i < 100 && !document.querySelector(".desktop[data-connected]"); i++)
        await new Promise(resolve => setTimeout(resolve, 50));
      const desktop = document.querySelector(".desktop[data-connected]");
      return [
        !!desktop && desktop.clientWidth > 0 && desktop.clientHeight > 0 &&
          !window.kotoDevRuntime && !window.kotoDevMock,
        illegal,
        await window.koto.system({kind:"terminal",harness:"codex",action:"login"}).then(()=>false,()=>true),
        Object.keys(window.koto).sort().join() === "complete,copy,devService,diff,files,html,listen,listenSide,local,onSystem,onTerminal,onUpdates,projects,readStatus,settings,side,subagents,subscriptionUsage,system,terminal",
        await window.koto.settings({kind:"update",targetKey:"test",action:"install",version:"1.0.0"}).then(()=>false,()=>true),
        await window.koto.copy("sandbox").then(()=>false,()=>true),
        await window.koto.devService({kind:"external",id:"test"}).then(()=>false,()=>true),
        await window.koto.diff({kind:"file",action:"stage",path:"test",reviewId:"test",targetKey:"test",scope:"0".repeat(64),sessionId:"test"}).then(()=>false,()=>true),
        await window.koto.files({kind:"read",readId:"test",targetKey:"test",scope:"0".repeat(64),sessionId:"test",path:"../private"}).then(()=>false,()=>true),
        await window.koto.side({targetKey:"test",sessionId:"test",draftId:"test",lease:"test",close:false}).then(()=>false,()=>true),
        await window.koto.subagents({targetKey:"test",sessionId:"test"}).then(()=>false,()=>true),
        await window.koto.subscriptionUsage({targetKey:"test",sessionId:"test",force:false}).then(()=>false,()=>true),
        await window.koto.complete({kind:"file",targetKey:"test",projectId:"test",query:"",cwd:"/"}).then(()=>false,()=>true),
        await window.koto.local({kind:"pick",path:"credentials"}).then(()=>false,()=>true),
        await window.koto.local({kind:"pair",targetKey:"test",token:"test"}).then(()=>false,()=>true),
        await window.koto.local({kind:"refresh"}).then(()=>false,()=>true),
        Object.keys(snapshot).sort().join() === "browserCount,disk,service",
        typeof process === "undefined" && typeof require === "undefined",
        await blocked("file:///etc/hosts", "file"),
        await blocked("https://example.invalid", "https://example.invalid/")
      ];
    })()`);
    if (
      !Array.isArray(result) ||
      result.length !== 20 ||
      !result.every((value) => value === true) ||
      !rejectedByMain()
    )
      throw Error();
    console.info("Koto sandbox passed: IPC, credentials, Node, file, network, integrated desktop");
    app.exit(0);
  } catch {
    console.error("Koto sandbox failed");
    app.exit(1);
  }
}
