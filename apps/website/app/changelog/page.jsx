import { releases } from "../library";
import { Chevron, Footer, Nav, Shot } from "../product";
export const metadata = { title: "更新日志" };
export default async function Page() {
  return (
    <>
      <Nav />
      <main className="log">
        <h1>更新日志</h1>
        {releases.map(({ version: v, date, notes }, i) => {
          return (
            <article key={v} id={"v" + v}>
              <time>
                {new Date(date).toLocaleDateString("zh-CN", {
                  timeZone: "Asia/Shanghai",
                  dateStyle: "long",
                })}
              </time>
              <h2>Koto {v}</h2>
              {notes
                .split(/\n+/)
                .map((line) =>
                  line.startsWith("#") ? (
                    <h3 key={line}>{line.replace(/^#+\s*/, "")}</h3>
                  ) : (
                    <p key={line}>{line.replace(/^[-*] /, "").replaceAll("**", "")}</p>
                  ),
                )}
              {i === 0 && <Shot />}
              <a href={"https://github.com/youranreus/Koto/releases/tag/v" + v}>
                完整发布说明
                <Chevron />
              </a>
            </article>
          );
        })}
      </main>
      <Footer />
    </>
  );
}
