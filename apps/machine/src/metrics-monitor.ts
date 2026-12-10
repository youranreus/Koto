import { statfsSync } from "node:fs";
import { cpus, freemem, loadavg, totalmem } from "node:os";
import {
  type EphemeralFrame,
  ephemeralFrameSchema,
  type JsonObject,
  MACHINE_METRICS_DEFAULT_INTERVAL_MS,
  MACHINE_METRICS_MAX_INTERVAL_MS,
  MACHINE_METRICS_MIN_INTERVAL_MS,
  type MachineMetricsSnapshot,
  type MachineMetricsSubscribeResult,
  type MachineMetricsUnsubscribeResult,
  machineMetricsSnapshotSchema,
  machineMetricsSubscribeResultSchema,
  machineMetricsUnsubscribeResultSchema,
} from "@koto/protocol";
import { EVENTS_CHANNEL, type StreamMux, type TransportConnection } from "@koto/transport";

export interface CpuTickSnapshot {
  readonly idle: number;
  readonly total: number;
  readonly coreCount: number;
}

export interface MachineMetricsMonitorOptions {
  readonly machineId: string;
  readonly diskMountPath?: string;
  readonly defaultIntervalMs?: number;
  readonly allowUnclampedInterval?: boolean;
  readonly sampler?: () => MachineMetricsSnapshot;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
}

function readCpuTicks(): CpuTickSnapshot {
  const list = cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of list) {
    const times = cpu.times;
    idle += times.idle;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return {
    idle,
    total,
    coreCount: Math.max(1, list.length),
  };
}

function readDiskStats(mountPath: string): {
  readonly usedBytes: number;
  readonly totalBytes: number;
  readonly usagePercent: number;
} {
  try {
    const stat = statfsSync(mountPath);
    const totalBytes = Math.max(1, Number(stat.bsize) * Number(stat.blocks));
    const availableBytes = Math.max(0, Number(stat.bsize) * Number(stat.bavail));
    const usedBytes = Math.max(0, totalBytes - availableBytes);
    return {
      usedBytes: Math.round(usedBytes),
      totalBytes: Math.round(totalBytes),
      usagePercent: clampPercent((usedBytes / totalBytes) * 100),
    };
  } catch {
    return {
      usedBytes: 0,
      totalBytes: 1,
      usagePercent: 0,
    };
  }
}

export class MachineMetricsMonitor {
  private readonly machineId: string;
  private readonly diskMountPath: string;
  private readonly defaultIntervalMs: number;
  private readonly allowUnclampedInterval: boolean;
  private readonly customSampler: (() => MachineMetricsSnapshot) | undefined;
  private readonly subscribers = new Map<TransportConnection, StreamMux>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private activeIntervalMs: number;
  private previousCpuTicks: CpuTickSnapshot | null = null;
  private chunkIndex = 0;

  constructor(options: MachineMetricsMonitorOptions) {
    this.machineId = options.machineId;
    this.diskMountPath = options.diskMountPath ?? "/";
    this.allowUnclampedInterval = options.allowUnclampedInterval ?? false;
    this.defaultIntervalMs = this.normalizeInterval(
      options.defaultIntervalMs ?? MACHINE_METRICS_DEFAULT_INTERVAL_MS,
    );
    this.activeIntervalMs = this.defaultIntervalMs;
    this.customSampler = options.sampler;
  }

  get subscriberCount(): number {
    return this.subscribers.size;
  }

  get isSampling(): boolean {
    return this.timer !== null;
  }

  private normalizeInterval(intervalMs?: number): number {
    const candidate = intervalMs ?? this.defaultIntervalMs;
    if (this.allowUnclampedInterval) {
      return Math.max(10, Math.round(candidate));
    }
    return Math.min(
      MACHINE_METRICS_MAX_INTERVAL_MS,
      Math.max(MACHINE_METRICS_MIN_INTERVAL_MS, Math.round(candidate)),
    );
  }

  sample(): MachineMetricsSnapshot {
    if (this.customSampler !== undefined) {
      return machineMetricsSnapshotSchema.parse(this.customSampler());
    }

    const currentTicks = readCpuTicks();
    const load1m = loadavg()[0];
    let cpuUsagePercent: number;

    if (this.previousCpuTicks !== null) {
      const totalDelta = currentTicks.total - this.previousCpuTicks.total;
      const idleDelta = currentTicks.idle - this.previousCpuTicks.idle;
      if (totalDelta > 0) {
        cpuUsagePercent = clampPercent(((totalDelta - idleDelta) / totalDelta) * 100);
      } else {
        cpuUsagePercent = 0;
      }
    } else if (load1m !== undefined && Number.isFinite(load1m)) {
      cpuUsagePercent = clampPercent((load1m / currentTicks.coreCount) * 100);
    } else {
      cpuUsagePercent = 0;
    }
    this.previousCpuTicks = currentTicks;

    const memoryTotalBytes = Math.max(1, Math.round(totalmem()));
    const memoryFreeBytes = Math.max(0, Math.round(freemem()));
    const memoryUsedBytes = Math.max(0, memoryTotalBytes - memoryFreeBytes);
    const memoryUsagePercent = clampPercent((memoryUsedBytes / memoryTotalBytes) * 100);

    const disk = readDiskStats(this.diskMountPath);

    return machineMetricsSnapshotSchema.parse({
      machineId: this.machineId,
      cpuUsagePercent,
      cpuCoreCount: currentTicks.coreCount,
      ...(load1m !== undefined && Number.isFinite(load1m) && load1m >= 0
        ? { loadAverage1m: Math.round(load1m * 100) / 100 }
        : {}),
      memoryUsedBytes,
      memoryTotalBytes,
      memoryUsagePercent,
      diskUsedBytes: disk.usedBytes,
      diskTotalBytes: disk.totalBytes,
      diskUsagePercent: disk.usagePercent,
      diskMountPath: this.diskMountPath,
      sampledAt: new Date().toISOString(),
    });
  }

  subscribe(
    connection: TransportConnection,
    mux: StreamMux,
    intervalMs?: number,
  ): MachineMetricsSubscribeResult {
    const resolvedInterval = this.normalizeInterval(intervalMs);
    this.subscribers.set(connection, mux);

    const initialSnapshot = this.sample();

    if (this.timer === null || resolvedInterval !== this.activeIntervalMs) {
      this.activeIntervalMs = resolvedInterval;
      this.restartTimer();
    }

    return machineMetricsSubscribeResultSchema.parse({
      subscribed: true,
      intervalMs: this.activeIntervalMs,
      activeSubscribers: this.subscribers.size,
      initialSnapshot,
    });
  }

  unsubscribe(connection: TransportConnection): MachineMetricsUnsubscribeResult {
    this.subscribers.delete(connection);
    if (this.subscribers.size === 0) {
      this.stopTimer();
    }
    return machineMetricsUnsubscribeResultSchema.parse({
      subscribed: false,
      activeSubscribers: this.subscribers.size,
    });
  }

  removeConnection(connection: TransportConnection): void {
    if (this.subscribers.delete(connection) && this.subscribers.size === 0) {
      this.stopTimer();
    }
  }

  stop(): void {
    this.subscribers.clear();
    this.stopTimer();
    this.previousCpuTicks = null;
  }

  private restartTimer(): void {
    this.stopTimer();
    if (this.subscribers.size === 0) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, this.activeIntervalMs);
    this.timer.unref?.();
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    if (this.subscribers.size === 0) {
      this.stopTimer();
      return;
    }

    let snapshot: MachineMetricsSnapshot;
    try {
      snapshot = this.sample();
    } catch {
      return;
    }

    const frame: EphemeralFrame = ephemeralFrameSchema.parse({
      type: "ephemeral",
      channel: EVENTS_CHANNEL,
      event: "machine.metrics.updated",
      payload: snapshot as unknown as JsonObject,
      chunkIndex: this.chunkIndex,
      timestamp: snapshot.sampledAt,
    });
    this.chunkIndex += 1;

    for (const [connection, mux] of Array.from(this.subscribers.entries())) {
      if (mux.state !== "open") {
        this.subscribers.delete(connection);
        continue;
      }
      try {
        await mux.sendEphemeral(frame);
      } catch {
        this.subscribers.delete(connection);
      }
    }

    if (this.subscribers.size === 0) {
      this.stopTimer();
    }
  }
}
