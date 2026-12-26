import { pages } from "./library";
export const dynamic = "force-static";
export default function sitemap() {
  return ["/", "/changelog/", ...pages.map((p) => p.url)].map((path) => ({
    url: "https://koto-app.imouto.tech" + path,
  }));
}
