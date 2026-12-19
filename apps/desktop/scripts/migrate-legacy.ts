import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

if (process.platform !== "darwin") {
  console.error("此迁移脚本仅支持 macOS（用于读取老版 Swift 客户端的钥匙串配对凭证与缓存摘要）。");
  process.exit(1);
}

const args = process.argv.slice(2);
const force = args.includes("--force");
const dryRun = args.includes("--dry-run");
const customAppArg = args.find((arg) => arg.startsWith("--app="))?.slice("--app=".length);

const defaultApp = resolve("dist/KotoMac.app");
const appBundlePath = customAppArg ? resolve(customAppArg) : defaultApp;
const appBinary = join(appBundlePath, "Contents/MacOS/KotoMac");

if (!existsSync(appBinary)) {
  console.error(`未找到新版桌面端签名包：${appBinary}`);
  console.error("请先运行：fnm exec --using=26 pnpm build:koto");
  process.exit(1);
}

const legacyDir = join(homedir(), "Library/Application Support/Koto");
const legacyDb = join(legacyDir, "cache.sqlite");

interface LegacyMachine {
  machineId: string;
  name: string;
}

function readLegacyCacheSummary(): {
  exists: boolean;
  machines: LegacyMachine[];
  counts: Record<string, number>;
} {
  if (!existsSync(legacyDb)) {
    return { exists: false, machines: [], counts: {} };
  }
  const counts: Record<string, number> = {};
  const machines: LegacyMachine[] = [];
  try {
    const tables = [
      "cached_machines",
      "cached_projects",
      "cached_sessions",
      "cached_mind_sessions",
      "cached_kanban_board",
      "composer_drafts",
    ];
    const sql = tables.map((t) => `SELECT '${t}', count(*) FROM "${t}";`).join(" ");
    const out = execFileSync("sqlite3", ["-readonly", "-separator", "\t", legacyDb, sql], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    for (const line of out.trim().split("\n")) {
      const [name, countStr] = line.split("\t");
      if (name && countStr !== undefined) counts[name] = Number(countStr) || 0;
    }

    const machineSql =
      "SELECT machineId, COALESCE(json_extract(CAST(payloadJson AS TEXT), '$.name'), machineId) FROM cached_machines;";
    const machineOut = execFileSync(
      "sqlite3",
      ["-readonly", "-separator", "\t", legacyDb, machineSql],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    for (const line of machineOut.trim().split("\n")) {
      if (!line.trim()) continue;
      const [machineId, name] = line.split("\t");
      if (machineId && name) machines.push({ machineId, name });
    }
  } catch {
    // Non-fatal: Hub sync will repopulate everything automatically after pairing.
  }
  return { exists: true, machines, counts };
}

const summary = readLegacyCacheSummary();
if (summary.exists) {
  console.log("已检测到老版 Swift 客户端缓存（仅只读检查，绝不修改或删除）：");
  console.log(
    `  设备：${summary.counts.cached_machines ?? 0} 台 · 项目：${summary.counts.cached_projects ?? 0} 个 · 编码会话：${summary.counts.cached_sessions ?? 0} 条 · 助理会话：${summary.counts.cached_mind_sessions ?? 0} 条 · 未发送草稿：${summary.counts.composer_drafts ?? 0} 条`,
  );
  if (summary.machines.length > 0) {
    console.log(`  设备列表：${summary.machines.map((m) => m.name).join("、")}`);
  }
} else {
  console.log("未检测到老版 cache.sqlite，将直接尝试从系统钥匙串读取 Hub 配对凭证。");
}

if (dryRun) {
  const probe = spawnSync(
    "security",
    ["find-generic-password", "-s", "dev.koto.client.hub", "-a", "hub-client-credential"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (probe.status === 0) {
    console.log("预检通过：系统钥匙串中存在老版 Hub 配对凭证（dev.koto.client.hub）。");
    console.log("去掉 --dry-run 运行即可完成加密迁移。");
    process.exit(0);
  }
  console.error("预检未在登录钥匙串中找到老版 Hub 配对凭证（dev.koto.client.hub）。");
  console.error(
    "若老版凭证保存在应用专属 Data Protection 钥匙串中，请直接在 Hub 生成新的一次性配对链接进行配对。",
  );
  process.exit(1);
}

console.log(
  "正在从 macOS 登录钥匙串读取老版 Hub 配对凭证（如系统弹出钥匙串授权提示，请点击允许）…",
);
const keychain = spawnSync(
  "security",
  ["find-generic-password", "-w", "-s", "dev.koto.client.hub", "-a", "hub-client-credential"],
  { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);

if (keychain.status !== 0 || !keychain.stdout?.trim()) {
  console.error(
    "无法读取老版 Hub 配对凭证（可能未配对、已取消授权，或凭证仅存在于应用专属钥匙串中）。",
  );
  console.error(
    "如需手动连接，可在 Hub 生成一次性客户端配对链接后于新版「设置 → 服务连接」中粘贴配对。",
  );
  process.exit(1);
}

let credentialObj: unknown;
try {
  credentialObj = JSON.parse(keychain.stdout.trim());
} catch {
  console.error("老版钥匙串中的配对数据格式无法解析，已中止迁移。");
  process.exit(1);
}

// Pipe directly in memory to the signed KotoMac.app binary so it seals credentials using its own
// Developer ID safeStorage ("Koto Safe Storage") without ever writing plaintext to disk.
const payload = JSON.stringify({
  credential: credentialObj,
  machines: summary.machines,
});

const electronArgs = ["--koto-migrate-legacy", ...(force ? ["--force"] : [])];
const migrate = spawnSync(appBinary, electronArgs, {
  input: payload,
  encoding: "utf8",
  stdio: ["pipe", "pipe", "pipe"],
  timeout: 30_000,
});

if (migrate.status === 2) {
  console.error(migrate.stderr.trim() || "请先退出正在运行的 Koto 桌面端后再执行迁移。");
  process.exit(2);
}

if (migrate.status !== 0) {
  console.error(migrate.stderr.trim() || "迁移未成功，请确认新版 Koto 已关闭且钥匙串已解锁。");
  process.exit(migrate.status ?? 1);
}

let result: {
  status?: string;
  hubId?: string;
  hubOrigin?: string;
  deviceId?: string;
  migratedMachines?: number;
  sameHub?: boolean;
};
try {
  result = JSON.parse(migrate.stdout.trim()) as typeof result;
} catch {
  console.error("迁移进程返回了意外的输出，请重试。");
  process.exit(1);
}

if (result.status === "already_paired") {
  console.log(
    result.sameHub
      ? `新版 Koto Desktop 已配对同一 Hub（${result.hubOrigin ?? result.hubId}），无需重复迁移（如需覆盖请加 --force）。`
      : `新版 Koto Desktop 已配对其他 Hub（${result.hubId}），为保护现有数据未覆盖（如需强制覆盖请加 --force）。`,
  );
  process.exit(0);
}

console.log("✅ 迁移完成！");
console.log(`  Hub 地址：${result.hubOrigin ?? "未知"}`);
console.log(`  Hub ID：${result.hubId ?? "未知"}`);
console.log(`  客户端设备 ID：${result.deviceId ?? "未知"}`);
console.log(`  已同步设备清单：${result.migratedMachines ?? 0} 台`);
console.log("  老版 Swift 客户端数据与钥匙串已完整保留，未被修改。");
console.log("");
console.log(
  "现在可以重新打开新版应用，所有远端设备、历史助理会话、任务看板与设置会自动从 Hub 同步：",
);
console.log(`  open "${appBundlePath}"`);
