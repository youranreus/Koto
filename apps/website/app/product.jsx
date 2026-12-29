import approvalDark from "../assets/approval-dark.png";
import approvalLight from "../assets/approval-light.png";
import assistantDark from "../assets/assistant-dark.png";
import assistantLight from "../assets/assistant-light.png";
import workDark from "../assets/default-dark.png";
import workLight from "../assets/default-light.png";
import toolsDark from "../assets/tools-dark.png";
import toolsLight from "../assets/tools-light.png";
import { FloatingHeader, Tools } from "./controls";
export const download =
  "https://github.com/youranreus/Koto/releases/latest/download/KotoMac-arm64.dmg";
export function Nav() {
  return (
    <FloatingHeader>
      <nav>
        <a className="brand" href="/">
          <img src="/mascot.svg" alt="" width="34" />
          Koto
        </a>
        <a className="wide" href="/#features">
          功能
        </a>
        <a href="/docs/">使用指南</a>
        <a href="/changelog/">更新日志</a>
        <a href="https://github.com/youranreus/Koto">GitHub</a>
        <Tools />
        <a className="navget" href={download}>
          下载
        </a>
      </nav>
    </FloatingHeader>
  );
}
const screenshots = {
  default: { light: workLight, dark: workDark, alt: "Mac 工作台中的 Luma 相册搜索会话" },
  approval: { light: approvalLight, dark: approvalDark, alt: "在写入相册筛选代码前确认权限" },
  tools: {
    light: toolsLight,
    dark: toolsDark,
    alt: "Koto 中的 Codex 和 Claude Code 等编码工具设置",
  },
  assistant: {
    light: assistantLight,
    dark: assistantDark,
    alt: "助理根据两台 Mac 上的项目会话汇总发布进度示例",
  },
};

export function Shot({ type = "default" }) {
  const shot = screenshots[type];
  return (
    <div className="shot">
      {["light", "dark"].map((theme) => (
        <img
          key={theme}
          className={"only-" + theme}
          src={shot[theme].src}
          width={shot[theme].width / 2}
          height={shot[theme].height / 2}
          alt={shot.alt}
        />
      ))}
    </div>
  );
}
export function Footer() {
  return (
    <footer className="bottom">
      <a className="brand" href="/">
        <img width="30" src="/mascot.svg" alt="" />
        Koto
      </a>
      <a href="/docs/">使用指南</a>
      <a href="/docs/hub/">部署 Hub</a>
      <a href="https://github.com/youranreus/Koto">GitHub</a>
    </footer>
  );
}

export function Chevron() {
  return (
    <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24">
      {/* Kubai Line chevron-right */}
      <path
        d="M9.5 18L15.5 12L9.5 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="var(--koto-icon-stroke, 2)"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
