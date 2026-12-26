import { DocsLayout } from "fumadocs-ui/layouts/docs";
import { tree } from "../library";
export default function Layout({ children }) {
  return (
    <DocsLayout
      tree={tree}
      nav={{
        title: (
          <>
            <img width="28" className="rounded-lg" src="/icon.png" alt="" />
            Koto 使用指南
          </>
        ),
        url: "/",
      }}
    >
      {children}
    </DocsLayout>
  );
}
