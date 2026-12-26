import { DocsBody, DocsPage, DocsTitle } from "fumadocs-ui/page";
import { notFound } from "next/navigation";
import { pages } from "../../library";
export const dynamicParams = false;
export function generateStaticParams() {
  return pages.map((p) => ({ slug: p.id === "intro" ? [] : [p.id] }));
}
async function lookup(params) {
  const id = (await params).slug?.[0] || "intro";
  return pages.find((p) => p.id === id) || notFound();
}
export async function generateMetadata({ params }) {
  const p = await lookup(params);
  return { title: p.name, description: p.text.slice(0, 96), alternates: { canonical: p.url } };
}
export default async function Page({ params }) {
  const p = await lookup(params);
  const { default: Content } = await import(`../../../content/${p.id}.mdx`);
  return (
    <DocsPage toc={p.toc}>
      <DocsTitle>{p.name}</DocsTitle>
      <DocsBody>
        <Content />
      </DocsBody>
    </DocsPage>
  );
}
