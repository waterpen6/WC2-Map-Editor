export interface ExportMemorySample {
  availableProcessors?: number;
  systemTotalBytes: number;
  systemFreeBytes: number;
  rendererBytes: number;
  eventLoopDelayMs?: number;
  heapUsedBytes?: number;
  heapLimitBytes?: number;
}

export const EXPORT_WORKER_BYTES = 160 * 1024 * 1024;
const GIB = 1024 * 1024 * 1024;

export function nativeArtworkMemoryBudget(sample: ExportMemorySample | null) {
  const mib = 1024 * 1024;
  const spare = sample ? Math.max(0, sample.systemFreeBytes - Math.max(256 * mib, sample.systemTotalBytes * .08)) : 256 * mib;
  return {
    workingBytes: Math.max(32 * mib, Math.min(192 * mib, spare / 8)),
    cacheBytes: Math.max(0, Math.min(64 * mib, spare / 32)),
    encodedBytes: Math.max(0, Math.min(32 * mib, spare / 64))
  };
}

export function exportMemoryBudget(sample: ExportMemorySample, taskBytes = 0) {
  const reserve = Math.max(GIB / 2, sample.systemTotalBytes * 0.1);
  const nextTaskBytes = EXPORT_WORKER_BYTES + Math.max(0, taskBytes);
  return {
    reserve,
    
    minimumFreeBytes: Math.min(reserve, Math.max(64 * 1024 * 1024, Math.min(GIB / 4, sample.systemTotalBytes * .04))) + nextTaskBytes,
    recoveryFreeBytes: reserve + Math.max(128 * 1024 * 1024, sample.systemTotalBytes * 0.02, nextTaskBytes * 2)
  };
}

export interface ExportSchedulerDiagnostics {
  reason: string;
  concurrency: number;
  memoryMaximum: number;
  activeWorkers: number;
  allocatedWorkers: number;
  completedEncodes: number;
  encodeRoundTripMs: number;
  retiredWorkers: number;
  retainedWasmBytes: number;
  recoveryCount: number;
  sample: ExportMemorySample | null;
}

export function exportConcurrency(sample: ExportMemorySample | null, workers: number, taskBytes: number, sharedBytes = 0): number {
  return exportConcurrencyDecision(sample, workers, taskBytes, sharedBytes).concurrency;
}

export function exportConcurrencyDecision(sample: ExportMemorySample | null, workers: number, taskBytes: number, sharedBytes = 0) {
  if (!sample) return { concurrency: 1, reason: "memory-unavailable" };
  const cores = sample.availableProcessors ?? (navigator.hardwareConcurrency || 2);
  const cpuLimit = Math.max(1, cores - Math.max(1, Math.ceil(cores * 0.1)));
  const budgetLimits = exportMemoryBudget(sample, taskBytes);
  const headroom = sample.systemFreeBytes - budgetLimits.reserve - sharedBytes;
  if (sample.heapLimitBytes && sample.heapUsedBytes !== undefined
    && sample.heapUsedBytes > sample.heapLimitBytes * 0.85) return { concurrency: 1, reason: "heap-pressure" };
  if (headroom <= 0) return { concurrency: 1, reason: "system-memory-reserve" };
  if (sample.systemFreeBytes - sharedBytes < budgetLimits.recoveryFreeBytes) {
    return { concurrency: 1, reason: "system-memory-conservative" };
  }
  
  const budget = headroom + Math.min(sample.rendererBytes, workers * EXPORT_WORKER_BYTES);
  const memoryLimit = Math.max(1, Math.floor(budget / (EXPORT_WORKER_BYTES + taskBytes)));
  return { concurrency: Math.min(cpuLimit, memoryLimit), reason: memoryLimit < cpuLimit ? "memory-capacity" : "cpu-capacity" };
}
