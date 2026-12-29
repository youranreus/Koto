import { KOTO_TOKENS_CSS } from "@koto/design-tokens/generated";
import share from "../assets/share.png";
import { Providers } from "./controls";
import { pages, updates } from "./library";
import "./style.css";
export const metadata = {
  metadataBase: new URL("https://koto-app.imouto.tech"),
  title: { default: "Koto · 一个助理，连接你的所有设备", template: "%s · Koto" },
  description:
    "用 Koto 在 Mac 上组织项目和编码会话，在 iPhone 上查看进度、回答问题，随时接着工作。",
  icons: { icon: "/mascot.svg" },
  openGraph: { images: [share.src], locale: "zh_CN", type: "website" },
};
export default function Layout({ children }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <style>{KOTO_TOKENS_CSS}</style>
      </head>
      <body>
        <Providers index={[...pages, ...updates]}>{children}</Providers>
      </body>
    </html>
  );
}
