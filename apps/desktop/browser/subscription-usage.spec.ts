import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test("远程会话切换账号忽略旧请求，只有手动重试失败才通知", async ({ page }) => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: resolve("src/design"),
      loader: "tsx",
      contents: `
 import {createRoot} from "react-dom/client";
 import {useState} from "react";
 import {SessionInfoPanel} from "./session-info-popover.tsx";
 const root=createRoot(document.body);
 function App(){
 const [scope,set]=useState("a");
 const [open,toggle]=useState(false);
 const [errors,notify]=useState([]);
 const read=(force,cacheOnly)=>cacheOnly && window.shared ? Promise.resolve(window.shared) : scope==="a"?new Promise(resolve=>(window.pending??=[]).push(()=>resolve({status:"ready",windows:[{id:"1",usedPercent:88}]}))):Promise.resolve({status:"failed",windows:[]});
 return <><button onClick={()=>set("b")}>切换账号</button><button onClick={()=>toggle(!open)}>信息</button>
 <SessionInfoPanel mode="inline" live session={{project:{device:"远端"}}} info={{remote:true,connected:true,usage:{scope,sessionId:"s",read,model:"m"}}} onNotify={text=>notify(old=>[...old,text])} open={open}/>
 {errors.map((text,i)=><div role="alert" key={i}>{text}</div>)}</>;
 }
 root.render(<App/>);
 `,
    },
    outfile: "usage.js",
    bundle: true,
    jsx: "automatic",
    loader: { ".png": "dataurl" },
    write: false,
  });
  await page.addScriptTag({ content: outputFiles[0]!.text });
  await page.waitForFunction(() => !!Reflect.get(window, "pending"));
  await page.getByText("信息", { exact: true }).click();
  await expect(page.getByText("正在读取…")).toBeVisible();
  await page.getByText("切换账号").click();
  const retry = page.getByRole("button", { name: "重试" });
  await expect(retry).toBeVisible();
  await page.evaluate(() =>
    Reflect.get(window, "pending").forEach((done: () => void) => {
      done();
    }),
  );
  await expect(page.getByRole("alert")).toHaveCount(0);
  await retry.click();
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(page.getByText("已用 88%")).toHaveCount(0);
  await page.evaluate(() =>
    Reflect.set(window, "shared", { status: "ready", windows: [{ id: "1", usedPercent: 47 }] }),
  );
  await expect(page.getByText("已用 47%")).toBeVisible();
});
