import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { resetDevInstance, resolveDevInstanceConfig } from "./dev-instance.ts";

export interface ResetCliOptions {
  instance?: string | undefined;
  dataDir?: string | undefined;
  workspaceDir?: string | undefined;
  includeWorkspace: boolean;
}

export function parseResetArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): ResetCliOptions {
  let instance = env.KOTO_DEV_INSTANCE;
  let dataDir = env.KOTO_DEV_DATA_DIR;
  let workspaceDir = env.KOTO_DEV_WORKSPACE;
  let includeWorkspace = false;

  for (const arg of argv) {
    if (arg.startsWith("--instance=")) {
      instance = arg.slice("--instance=".length);
    } else if (arg.startsWith("--data-dir=")) {
      dataDir = arg.slice("--data-dir=".length);
    } else if (arg.startsWith("--workspace=")) {
      workspaceDir = arg.slice("--workspace=".length);
    } else if (arg === "--include-workspace") {
      includeWorkspace = true;
    } else {
      throw Error(`不支持的参数：${arg}`);
    }
  }

  return {
    ...(instance ? { instance } : {}),
    ...(dataDir ? { dataDir } : {}),
    ...(workspaceDir ? { workspaceDir } : {}),
    includeWorkspace,
  };
}

export async function runDevReset(argv: readonly string[] = process.argv.slice(2)) {
  const options = parseResetArgs(argv);
  const config = resolveDevInstanceConfig({
    instance: options.instance,
    dataDir: options.dataDir,
    workspaceDir: options.workspaceDir,
  });
  const result = await resetDevInstance(config, {
    includeWorkspace: options.includeWorkspace,
  });
  console.log(
    [
      `[koto:dev:reset] 已重置开发实例「${result.instance}」`,
      `  实例根目录: ${result.instanceRoot}`,
      `  已清理目录: ${result.clearedPaths.length > 0 ? result.clearedPaths.join(", ") : "无残留状态"}`,
      `  工作目录:   ${result.workspaceReset ? "已重置" : "已保留（如需一并重置请传入 --include-workspace）"}`,
      "  其他开发实例与日常数据均未受影响。",
    ].join("\n"),
  );
  return result;
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  void runDevReset(process.argv.slice(2)).catch((error) => {
    console.error("[koto:dev:reset] 重置失败：", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
