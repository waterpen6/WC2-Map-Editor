import { exportMemoryBudget, type ExportMemorySample } from "./export-memory";
import { throwIfAborted } from "./task-control";

const MIB = 1024 * 1024;

export class ExportMemoryGuard {
  private nextSampleAt = 0;
  private collectedBytes: number | undefined;
  private conservative = false;

  constructor(
    private readonly readMemory: (() => Promise<ExportMemorySample | null>) | undefined,
    private readonly reclaim: (pressure: boolean) => Promise<void>,
    private readonly signal?: AbortSignal
  ) {}

  
  async checkpoint(releaseSurfaces: () => void, taskBytes = 0): Promise<void> {
    throwIfAborted(this.signal);
    if (!this.readMemory || performance.now() < this.nextSampleAt) return;
    let sample = await this.readMemory();
    this.nextSampleAt = performance.now() + 250;
    if (!sample) return;
    this.collectedBytes ??= sample.rendererBytes;
    const { minimumFreeBytes, recoveryFreeBytes } = exportMemoryBudget(sample, taskBytes);
    if (sample.systemFreeBytes >= recoveryFreeBytes) this.conservative = false;
    const unsafe = (value: ExportMemorySample): boolean => value.systemFreeBytes < minimumFreeBytes
      || Boolean(value.heapLimitBytes && (value.heapUsedBytes ?? 0) > value.heapLimitBytes * 0.8);
    const growthBudget = Math.max(64 * MIB, Math.min(512 * MIB, sample.systemTotalBytes * 0.02));
    
    
    const pressure = unsafe(sample) || !this.conservative && sample.systemFreeBytes < recoveryFreeBytes;
    if (!pressure && sample.rendererBytes - this.collectedBytes < growthBudget) return;

    releaseSurfaces();
    await this.reclaim(pressure);
    throwIfAborted(this.signal);
    sample = await this.readMemory();
    
    if (!pressure && (!sample || unsafe(sample))) {
      await this.reclaim(true);
      throwIfAborted(this.signal);
      sample = await this.readMemory();
    }
    let nextReclaimAt = performance.now() + 5000;
    while (!sample || unsafe(sample)) {
      throwIfAborted(this.signal);
      await new Promise<void>(resolve => setTimeout(resolve, 500));
      throwIfAborted(this.signal);
      if (performance.now() >= nextReclaimAt) {
        releaseSurfaces();
        await this.reclaim(true);
        nextReclaimAt = performance.now() + 5000;
        throwIfAborted(this.signal);
      }
      sample = await this.readMemory();
    }
    this.conservative = sample.systemFreeBytes < recoveryFreeBytes;
    this.collectedBytes = sample.rendererBytes;
    this.nextSampleAt = performance.now() + 250;
  }
}
