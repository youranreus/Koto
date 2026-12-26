import { dates, versions } from "../library";
import { Footer, Nav, Shot } from "../product";
export const metadata = { title: "更新日志" };
export default async function Page() {
  return (
    <>
      <Nav />
      <main className="log">
        <h1>更新日志</h1>
        {
          await Promise.all(
            versions.map(async (v, i) => {
              const { default: Content } = await import(`../../content/${v}.mdx`);
              return (
                <article key={v} id={"v" + v}>
                  <time>{dates[v]}</time>
                  <h2>Koto {v}</h2>
                  <Content />
                  {i === 0 && <Shot />}
                  <a href={"https://github.com/youranreus/Koto/releases/tag/v" + v}>
                    完整发布说明　→
                  </a>
                </article>
              );
            }),
          )
        }
      </main>
      <Footer />
    </>
  );
}
