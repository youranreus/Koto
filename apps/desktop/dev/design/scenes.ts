export const groups = ["需要关注", "进行中", "已完成"] as const;
export const projects = [
  { device: "林间的 MacBook", name: "潮汐", root: "/Users/lin/tide" },
  { device: "工作室 Mac mini", name: "潮汐", root: "/Users/studio/tide" },
  { device: "工作室 Mac mini", name: "岛屿手记", root: "/Users/studio/islands" },
] as const;
export type Project = (typeof projects)[number];
export type Tool = "Codex" | "Claude";
export function session(
  project: Project,
  title: string,
  tool: Tool,
  group: (typeof groups)[number],
  time: string,
  directory: string = project.root,
) {
  return {
    id: JSON.stringify([project.device, project.root, directory, title, time]),
    project,
    title,
    tool,
    group,
    time,
    directory,
  };
}
export const samples = [
  session(projects[0], "调整潮位图的时间刻度", "Codex", "需要关注", "刚刚"),
  session(projects[1], "调整潮位图的时间刻度", "Claude", "进行中", "3 分钟"),
  session(projects[0], "优化离线缓存", "Claude", "进行中", "16 分钟", "/Users/lin/tide-cache"),
  session(projects[2], "整理海岛照片索引", "Codex", "已完成", "2 小时"),
  session(projects[0], "补齐深色主题", "Codex", "已完成", "昨天"),
];
export type Session = ReturnType<typeof session>;
export function openingMessage(id: string) {
  if (id === "mind") return "你好，今天想一起做点什么？";
  const sample = samples.find((s) => s.id === id);
  return sample
    ? `我整理了「${sample.project.name}」的修改方案。可以先查看对应的代码，再对照页面效果。`
    : "";
}
export const file = "src/chart.ts:18";
export const views = ["文件", "变更", "终端", "HTML 预览"] as const;
export type Workspace = {
  draft: string;
  references: string[];
  width: number;
  open: boolean;
  view: (typeof views)[number];
  located: boolean;
  messages: string[];
  pending: boolean;
};
export function workspace(): Workspace {
  return {
    draft: "",
    references: [],
    width: 480,
    open: false,
    view: "文件",
    located: false,
    messages: [],
    pending: false,
  };
}
export const faults = ["正常", "权限不足", "离线", "连接中断", "执行失败"] as const;
export type Fault = (typeof faults)[number];
