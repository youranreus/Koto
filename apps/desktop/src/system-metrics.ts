import { execFileSync } from "node:child_process";
import { readFileSync, statfsSync } from "node:fs";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import type { MachineMetricsSample } from "./system-types.ts";

interface CpuTicks {
  readonly idle: number;
  readonly total: number;
  readonly coreCount: number;
}

let lastCpuTicks: CpuTicks | undefined;

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
}

function readCpuTicks(): CpuTicks {
  const list = cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of list) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total, coreCount: Math.max(1, list.length) };
}

function readCpuUsagePercent(): { percent: number; coreCount: number } {
  const current = readCpuTicks();
  const prev = lastCpuTicks;
  lastCpuTicks = current;
  if (prev) {
    const totalDelta = current.total - prev.total;
    const idleDelta = current.idle - prev.idle;
    if (totalDelta > 0) {
      return {
        percent: clampPercent(((totalDelta - idleDelta) / totalDelta) * 100),
        coreCount: current.coreCount,
      };
    }
  }
  const load1 = loadavg()[0] ?? 0;
  return {
    percent: clampPercent((load1 / current.coreCount) * 100),
    coreCount: current.coreCount,
  };
}

function parseMacOsVmStatUsedBytes(output: string, totalBytes: number): number | null {
  const pageSizeMatch = /page size of (\d+) bytes/i.exec(output);
  const pageSize = pageSizeMatch?.[1] ? Number.parseInt(pageSizeMatch[1], 10) : 0;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null;

  const readPages = (label: string): number | null => {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`^${escaped}:\\s+(\\d+)\\.?$`, "m").exec(output);
    if (!match?.[1]) return null;
    const parsed = Number.parseInt(match[1], 10);
    return Number.isFinite(parsed) ? parsed : null;
  };

  const wired = readPages("Pages wired down") ?? 0;
  const compressed = readPages("Pages occupied by compressor") ?? 0;
  const anonymous = readPages("Anonymous pages");
  const purgeable = readPages("Pages purgeable") ?? 0;

  let usedPages: number;
  if (anonymous !== null) {
    usedPages = Math.max(0, anonymous - purgeable) + wired + compressed;
  } else {
    const active = readPages("Pages active");
    if (active === null) return null;
    usedPages = active + wired + compressed;
  }
  return Math.min(totalBytes, Math.max(0, Math.round(usedPages * pageSize)));
}

function readMemoryUsedBytes(totalBytes: number): number {
  if (process.platform === "darwin") {
    try {
      const output = execFileSync("/usr/bin/vm_stat", [], {
        encoding: "utf8",
        timeout: 1000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const parsed = parseMacOsVmStatUsedBytes(output, totalBytes);
      if (parsed !== null) return parsed;
    } catch {
      // Fallback below
    }
  } else if (process.platform === "linux") {
    try {
      const meminfo = readFileSync("/proc/meminfo", "utf8");
      const availMatch = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(meminfo);
      if (availMatch?.[1]) {
        const availableBytes = Number.parseInt(availMatch[1], 10) * 1024;
        if (Number.isFinite(availableBytes)) {
          return Math.min(totalBytes, Math.max(0, totalBytes - availableBytes));
        }
      }
    } catch {
      // Fallback below
    }
  }
  return Math.max(0, totalBytes - Math.max(0, Math.round(freemem())));
}

function readDiskStats(mountPath: string) {
  try {
    const st = statfsSync(mountPath);
    const totalBytes = Math.max(1, Number(st.bsize) * Number(st.blocks));
    const availableBytes = Math.max(0, Number(st.bsize) * Number(st.bavail));
    const usedBytes = Math.max(0, totalBytes - availableBytes);
    return {
      usedBytes: Math.round(usedBytes),
      totalBytes: Math.round(totalBytes),
      usagePercent: clampPercent((usedBytes / totalBytes) * 100),
    };
  } catch {
    return { usedBytes: 0, totalBytes: 1, usagePercent: 0 };
  }
}

export function readLocalMachineMetrics(mountPath = "/"): MachineMetricsSample {
  const cpu = readCpuUsagePercent();
  const memoryTotalBytes = Math.max(1, Math.round(totalmem()));
  const memoryUsedBytes = readMemoryUsedBytes(memoryTotalBytes);
  const memoryUsagePercent = clampPercent((memoryUsedBytes / memoryTotalBytes) * 100);
  const disk = readDiskStats(mountPath);
  return {
    cpuUsagePercent: cpu.percent,
    cpuCoreCount: cpu.coreCount,
    memoryUsedBytes,
    memoryTotalBytes,
    memoryUsagePercent,
    diskUsedBytes: disk.usedBytes,
    diskTotalBytes: disk.totalBytes,
    diskUsagePercent: disk.usagePercent,
    diskMountPath: mountPath,
  };
}
