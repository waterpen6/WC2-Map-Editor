import { throwIfAborted } from "./task-control";
import { exportConcurrencyDecision, type ExportMemorySample, type ExportSchedulerDiagnostics } from "./export-memory";
import { ExportEncodingError } from "./export-encoding-error";
import { ExportMemoryGuard } from "./export-memory-guard";

export type WebpEncodeRequest = { bitmap: ImageBitmap } | {
  width: number; height: number; data: ArrayBuffer; byteOffset: number; byteLength: number;
};

interface EncoderSlot {
  worker: Worker;
  inputBytes: number;
  wasmBytes?: number | undefined;
  completion?: Promise<Blob>;
  timer?: ReturnType<typeof setTimeout>;
  pending?: { startedAt: number; resolve(blob: Blob): void; reject(error: Error): void };
}

export class WebpEncoder {
  private concurrencyLimit = 1;
  private admittedLimit = 1;
  get concurrency(): number { return this.concurrencyLimit; }
  recoveryCount = 0;
  lastRecoveryError: string | undefined;
  private readonly slots: EncoderSlot[] = [];
  private closed = false;
  private failureCeiling = Number.POSITIVE_INFINITY;
  private responsiveLimit = Number.POSITIVE_INFINITY;
  private nextGrowthAt = 0;
  private nextSampleAt = 0;
  private memoryMaximum = 1;
  private memoryReason = "memory-unavailable";
  private lastSample: ExportMemorySample | null = null;
  private lastTaskBytes = -1;
  private lastSharedBytes = -1;
  private pressureSamples = 0;
  private healthySamples = 0;
  private completedEncodes = 0;
  private encodeRoundTripMs = 0;
  private retiredWorkers = 0;
  private adjustmentReason = "initial";
  private readonly memoryGuard: ExportMemoryGuard;
  private memoryRecoveryLimit = Number.POSITIVE_INFINITY;
  private nextMemoryGrowthAt = 0;

  get diagnostics(): ExportSchedulerDiagnostics {
    return {
      reason: this.adjustmentReason, concurrency: this.concurrencyLimit,
      memoryMaximum: this.memoryMaximum,
      activeWorkers: this.slots.filter(slot => slot.pending).length,
      allocatedWorkers: this.slots.length, completedEncodes: this.completedEncodes,
      encodeRoundTripMs: this.encodeRoundTripMs, recoveryCount: this.recoveryCount,
      retiredWorkers: this.retiredWorkers,
      retainedWasmBytes: this.slots.reduce((sum, slot) => sum + (slot.wasmBytes ?? 0), 0),
      sample: this.lastSample
    };
  }

  constructor(
    private readonly signal?: AbortSignal,
    private readonly readMemory?: () => Promise<ExportMemorySample | null>,
    private readonly onDiagnostics?: (diagnostics: ExportSchedulerDiagnostics) => void,
    reclaimMemory?: (pressure: boolean) => Promise<void>
  ) {
    throwIfAborted(signal);
    this.memoryGuard = new ExportMemoryGuard(readMemory, async pressure => {
      if (pressure) {
        this.memoryRecoveryLimit = 1;
        this.concurrencyLimit = this.memoryRecoveryLimit;
        this.nextMemoryGrowthAt = performance.now() + 10_000;
      }
      this.adjustmentReason = pressure ? "memory-reclaim-pressure" : "memory-reclaim-growth";
      this.onDiagnostics?.(this.diagnostics);
      await Promise.allSettled(this.slots.flatMap(slot => slot.completion ? [slot.completion] : []));
      throwIfAborted(this.signal);
      if (pressure) {
        for (const slot of this.slots) slot.worker.terminate();
        this.slots.length = 0;
      }
      if (!reclaimMemory) throw new Error("Export memory reclamation is unavailable");
      await reclaimMemory(pressure);
      this.nextSampleAt = 0;
    }, signal);
    signal?.addEventListener("abort", this.dispose, { once: true });
  }

  async checkpoint(releaseSurfaces: () => void): Promise<void> {
    if (this.closed) throw new Error("WebP encoder is closed");
    try {
      await this.memoryGuard.checkpoint(releaseSurfaces, Math.max(0, this.lastTaskBytes));
      
      while (this.slots.filter(slot => slot.pending).length >= this.concurrencyLimit) {
        const completion = this.slots.find(slot => slot.pending)?.completion;
        if (completion) await Promise.allSettled([completion]);
        throwIfAborted(this.signal);
        if (this.closed) throw new Error("WebP encoder is closed");
      }
    } catch (error) {
      this.dispose(error);
      throw error;
    }
  }

  async prepareConcurrency(taskBytes = 0, admitted = 0, sharedBytes = 0): Promise<number> {
    throwIfAborted(this.signal);
    if (this.closed) throw new Error("WebP encoder is closed");
    let reason = this.adjustmentReason;
    const previous = this.concurrencyLimit;
    
    if (performance.now() >= this.nextSampleAt || taskBytes !== this.lastTaskBytes || sharedBytes !== this.lastSharedBytes) {
      const busy = this.slots.filter(slot => slot.pending).length;
      const sample = this.readMemory ? await this.readMemory() : null;
      throwIfAborted(this.signal);
      if (this.closed) throw new Error("WebP encoder is closed");
      const now = performance.now();
      const decision = exportConcurrencyDecision(sample, this.slots.length, taskBytes, sharedBytes);
      this.lastSample = sample;
      this.memoryMaximum = decision.concurrency;
      this.memoryReason = decision.reason;
      this.lastTaskBytes = taskBytes;
      this.lastSharedBytes = sharedBytes;
      this.nextSampleAt = now + 500;
      const delay = sample?.eventLoopDelayMs ?? 0;
      
      const saturated = busy >= Math.max(2, Math.ceil(previous * 0.75));
      this.pressureSamples = delay > 100 && saturated ? this.pressureSamples + 1 : 0;
      this.healthySamples = delay < 40 || !saturated ? this.healthySamples + 1 : 0;
      if (this.pressureSamples >= 3 && now >= this.nextGrowthAt) {
        this.responsiveLimit = Math.max(1, Math.floor(previous * 0.75));
        this.pressureSamples = 0;
        this.nextGrowthAt = now + 2000;
        reason = "sustained-encoder-contention";
      } else if (this.healthySamples >= 2 && now >= this.nextGrowthAt && this.responsiveLimit < this.memoryMaximum) {
        this.responsiveLimit = Math.min(this.memoryMaximum, Math.max(previous + 1, Math.ceil(previous * 1.5)));
        this.nextGrowthAt = now + 1000;
        reason = "responsiveness-recovered";
      }
    }
    if (performance.now() >= this.nextMemoryGrowthAt && this.memoryRecoveryLimit < this.memoryMaximum) {
      this.memoryRecoveryLimit = Math.min(this.memoryMaximum, Math.max(this.memoryRecoveryLimit + 1, Math.ceil(this.memoryRecoveryLimit * 1.5)));
      this.nextMemoryGrowthAt = performance.now() + 2000;
    }
    this.concurrencyLimit = Math.min(this.memoryMaximum, this.failureCeiling, this.responsiveLimit, this.memoryRecoveryLimit);
    if (this.concurrencyLimit === this.memoryMaximum) reason = this.memoryReason;
    else if (this.concurrencyLimit === this.failureCeiling) reason = "worker-failure-backoff";
    else if (this.concurrencyLimit === this.memoryRecoveryLimit) reason = "memory-recovery-ramp";
    this.adjustmentReason = reason;
    
    this.admittedLimit = Math.max(this.concurrencyLimit, admitted);
    this.trimIdleWorkers();
    if (previous !== this.concurrencyLimit) this.onDiagnostics?.(this.diagnostics);
    return this.concurrencyLimit;
  }

  readonly recover = (error: unknown): boolean => {
    if (this.closed || !(error instanceof ExportEncodingError)) return false;
    this.recoveryCount += 1;
    this.lastRecoveryError = error.message;
    this.failureCeiling = Math.max(1, Math.floor(this.concurrencyLimit / 2));
    this.concurrencyLimit = this.failureCeiling;
    this.adjustmentReason = "worker-failure-backoff";
    this.trimIdleWorkers();
    this.onDiagnostics?.(this.diagnostics);
    return true;
  };

  private trimIdleWorkers(): void {
    for (let index = this.slots.length - 1; index >= 0 && this.slots.length > this.concurrencyLimit; index -= 1) {
      const slot = this.slots[index]!;
      if (slot.pending) continue;
      slot.worker.terminate();
      this.slots.splice(index, 1);
    }
  }

  private failSlot(slot: EncoderSlot, error: Error): void {
    clearTimeout(slot.timer);
    slot.worker.terminate();
    const index = this.slots.indexOf(slot);
    if (index >= 0) this.slots.splice(index, 1);
    slot.pending?.reject(error);
    delete slot.pending;
  }

  async encodeCanvas(canvas: HTMLCanvasElement): Promise<Blob> {
    throwIfAborted(this.signal);
    if (typeof createImageBitmap !== "function" || typeof OffscreenCanvas !== "function") {
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Cannot read export canvas");
      return this.encode(context.getImageData(0, 0, canvas.width, canvas.height));
    }
    const bitmap = await createImageBitmap(canvas);
    try {
      
      
      while (this.slots.filter(slot => slot.pending).length >= this.concurrencyLimit) {
        const completion = this.slots.find(slot => slot.pending)?.completion;
        if (completion) await Promise.allSettled([completion]);
        throwIfAborted(this.signal);
        if (this.closed) throw new Error("WebP encoder is closed");
      }
      return await this.enqueue({ bitmap }, [bitmap], bitmap.width * bitmap.height * 4);
    } catch (error) {
      bitmap.close();
      throw error;
    }
  }

  encode(pixels: ImageData): Promise<Blob> {
    return this.enqueue({ width: pixels.width, height: pixels.height, data: pixels.data.buffer,
      byteOffset: pixels.data.byteOffset, byteLength: pixels.data.byteLength },
    [pixels.data.buffer], pixels.data.byteLength);
  }

  private enqueue(input: WebpEncodeRequest, transfer: Transferable[], inputBytes: number): Promise<Blob> {
    throwIfAborted(this.signal);
    if (this.closed) throw new Error("WebP encoder is closed");
    let slot = this.slots.find(candidate => !candidate.pending);
    if (!slot) {
      if (this.slots.length >= this.admittedLimit) throw new Error("WebP encoder concurrency exceeded");
      let worker: Worker;
      try {
        worker = new Worker(new URL("./webp-encode.worker.ts", import.meta.url), { type: "module" });
      } catch (error) {
        return Promise.reject(new ExportEncodingError(error instanceof Error ? error.message : String(error)));
      }
      slot = { worker, inputBytes: 0 };
      this.slots.push(slot);
      const current = slot;
      worker.onmessage = (event: MessageEvent<{ data: ArrayBuffer; error?: string; wasmBytes?: number }>) => {
        const pending = current.pending;
        if (!pending) return;
        try {
          if (event.data.error !== undefined) {
            const message = event.data.error;
            throw /memory|allocation|out of bounds/i.test(message)
              ? new ExportEncodingError(message) : new Error(message);
          }
          const blob = new Blob([event.data.data], { type: "image/webp" });
          this.completedEncodes += 1;
          this.encodeRoundTripMs += performance.now() - pending.startedAt;
          delete current.pending;
          delete current.completion;
          clearTimeout(current.timer);
          current.wasmBytes = event.data.wasmBytes;
          
          
          const retained = current.wasmBytes && Number.isSafeInteger(current.wasmBytes)
            ? current.wasmBytes : current.inputBytes;
          if (retained >= 128 * 1024 * 1024) {
            current.worker.terminate();
            this.slots.splice(this.slots.indexOf(current), 1);
            this.retiredWorkers += 1;
          }
          pending.resolve(blob);
          this.trimIdleWorkers();
        } catch (error) {
          this.failSlot(current, error instanceof Error ? error : new Error(String(error)));
        }
      };
      worker.onerror = (event) => {
        event.preventDefault();
        this.failSlot(current, new ExportEncodingError(event.message || "WebP worker failed"));
      };
      worker.onmessageerror = () => this.failSlot(current, new ExportEncodingError("WebP worker response could not be decoded"));
    }
    const current = slot;
    current.inputBytes += inputBytes;
    const completion = new Promise<Blob>((resolve, reject) => {
      current.pending = { startedAt: performance.now(), resolve, reject };
      current.timer = setTimeout(() => this.failSlot(current, new ExportEncodingError("WebP worker timed out")), 120_000);
      try {
        current.worker.postMessage(input, transfer);
      } catch (error) {
        this.failSlot(current, new ExportEncodingError(error instanceof Error ? error.message : String(error)));
      }
    });
    current.completion = completion;
    return completion;
  }

  readonly dispose = (reason?: unknown): void => {
    if (this.closed) return;
    this.closed = true;
    this.signal?.removeEventListener("abort", this.dispose);
    const error = reason instanceof Error ? reason : new DOMException("WebP encoding stopped", "AbortError");
    for (const slot of this.slots) {
      clearTimeout(slot.timer);
      slot.worker.terminate();
      slot.pending?.reject(error);
      delete slot.pending;
    }
    this.slots.length = 0;
  };
}
