import { readFileSync } from "node:fs";
import { join } from "node:path";

const sections = {
  "认识 Koto": { intro: "认识 Koto", workflow: "设备如何协作" },
  快速开始: { install: "安装 Mac 客户端", setup: "首次配置", first: "第一次会话" },
  功能指南: {
    assistant: "个人助理",
    projects: "项目与工作区",
    agents: "选择编码工具",
    sessions: "管理会话",
    devices: "管理设备",
    tasks: "任务与审批",
  },
  使用技巧: {
    parallel: "并行开发",
    handoff: "跨设备接续与会话交接",
    mobile: "在 iPhone 上跟进工作",
  },
  部署与配置: { hub: "部署 Hub", pair: "设备配对", hermes: "接入 Hermes", remote: "远程访问" },
  常见问题: { faq: "常见问题" },
};
const feed = JSON.parse(readFileSync(join(process.cwd(), "public/updates/latest.json"), "utf8"));
export const releases = [feed, ...feed.history];
export const versions = releases.map((item) => item.version);
export function article(id, name, url) {
  const raw = readFileSync(join(process.cwd(), "content", id + ".mdx"), "utf8");
  return {
    id,
    name,
    url,
    text: raw.replace(/<[^>]+>|\]\(.*?\)|[#`[\]*]/g, " ").replace(/\s+/g, " "),
    toc: [...raw.matchAll(/^## (.+)$/gm)].map(([, title]) => ({
      title,
      url: "#" + title,
      depth: 2,
    })),
  };
}
export const tree = {
  name: "Koto",
  children: Object.entries(sections)
    .map(([name, items]) => ({
      type: "folder",
      name,
      defaultOpen: true,
      children: Object.entries(items).map(([id, name]) => ({
        type: "page",
        name,
        url: id === "intro" ? "/docs/" : "/docs/" + id + "/",
        id,
      })),
    }))
    .concat({ type: "page", name: "更新日志", url: "/changelog/" }),
};
export const pages = tree.children
  .flatMap((g) => g.children || [])
  .map((p) => article(p.id, p.name, p.url));
export const updates = releases.map(({ version, notes }) => ({
  id: version,
  name: "Koto " + version,
  url: "/changelog/#v" + version,
  text: notes,
  toc: [],
}));
