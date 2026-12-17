import { startDevServer } from "./vite-server.ts";

const requestedPort = Number(process.env.KOTO_PREVIEW_PORT ?? "5176");
const port = Number.isFinite(requestedPort) && requestedPort > 0 ? requestedPort : 5176;

const server = await startDevServer({ port, strictPort: false });
const url = `${server.url}/${process.argv.includes("--app") ? "design" : "design-system"}`;

console.log(`Koto 预览服务已就绪：${url}`);
console.log("按 Ctrl+C 停止预览服务。");

const shutdown = async () => {
  await server.close();
  process.exit(0);
};

process.on("SIGINT", () => {
  void shutdown();
});
process.on("SIGTERM", () => {
  void shutdown();
});
