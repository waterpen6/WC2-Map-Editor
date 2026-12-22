import { requestRenderBudgetChange, requestRenderMemoryRelease, requestRenderMemoryRestore } from "./app-memory-pressure";
import { nativeArtworkMemoryBudget } from "@wc2/runtime-assets";
import { writeDesktopLog } from "./desktop-logging";

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
export type MemoryTier = "normal" | "constrained" | "critical";
const budgets = {
  normal: { surfacePixels: 8 * MiB, previewScale: 1, texturePixels: MiB,
    annotationPixels: 8 * MiB, decodeConcurrency: 2, boundaryFieldPixels: 512 * 1024, sourceDetailScale: 1.5,
    sourceRecognitionPixels: 4 * MiB },
  constrained: { surfacePixels: 2 * MiB, previewScale: 0.5, texturePixels: 512 * 1024,
    annotationPixels: 3 * MiB, decodeConcurrency: 1, boundaryFieldPixels: 256 * 1024, sourceDetailScale: 1,
    sourceRecognitionPixels: 2 * MiB },
  critical: { surfacePixels: MiB, previewScale: 0.25, texturePixels: 256 * 1024,
    annotationPixels: MiB, decodeConcurrency: 1, boundaryFieldPixels: 128 * 1024, sourceDetailScale: 1,
    sourceRecognitionPixels: MiB }
} as const;
const ranks: Record<MemoryTier, number> = { normal: 0, constrained: 1, critical: 2 };
const deviceMemory = typeof navigator === "undefined" ? undefined
  : (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
let tier: MemoryTier = deviceMemory !== undefined && deviceMemory <= 2 ? "critical"
  : deviceMemory !== undefined && deviceMemory <= 4 ? "constrained" : "normal";
let recoverySamples = 0;
let nativeBudget = nativeArtworkMemoryBudget(null);

export function memoryBudget() { return budgets[tier]; }
export function memoryTier(): MemoryTier { return tier; }
export function nativeMemoryBudget() { return nativeBudget; }

export function updateMemoryBudget(sample: Wc2DesktopMemoryUsage): void {
  const total = sample.systemTotalBytes;
  const free = sample.systemFreeBytes;
  if (typeof total !== "number" || typeof free !== "number" || !Number.isFinite(total) ||
    !Number.isFinite(free) || total <= 0 || free < 0) return;
  const used = Math.max(sample.workingSetBytes, sample.privateBytes ?? 0);
  const previousBudget = nativeBudget;
  nativeBudget = nativeArtworkMemoryBudget({ systemTotalBytes: total, systemFreeBytes: free, rendererBytes: used });
  if (Math.abs(previousBudget.cacheBytes - nativeBudget.cacheBytes) > 1024 * 1024
    || Math.abs(previousBudget.workingBytes - nativeBudget.workingBytes) > 4 * 1024 * 1024) requestRenderBudgetChange();
  const criticalReserve = Math.min(512 * MiB, Math.max(256 * MiB, total * 0.06));
  const reserve = Math.min(GiB, Math.max(512 * MiB, total * 0.12));
  const recovery = tier === "normal" ? 1 : 1.35;
  const next: MemoryTier = total <= 2 * GiB || free < criticalReserve * recovery || used > total * 0.45
    ? "critical" : total <= 4 * GiB || free < reserve * recovery || used > Math.min(4 * GiB, total * 0.3)
      ? "constrained" : "normal";
  if (next === tier) { recoverySamples = 0; return; }
  
  if (ranks[next] < ranks[tier] && ++recoverySamples < 3) return;
  recoverySamples = 0;
  const previous = tier;
  tier = next;
  writeDesktopLog("info", "memory.budget_changed", "Preview memory budget changed", {
    previous, tier, systemFreeBytes: free, workingSetBytes: used
  });
  if (next === "critical") { requestRenderMemoryRelease(); requestRenderMemoryRestore(); }
  else requestRenderBudgetChange();
}

export async function refreshMemoryBudget(): Promise<void> {
  const bridge = window.wc2Desktop;
  if (!bridge?.getMemoryUsage) return;
  try { updateMemoryBudget(await bridge.getMemoryUsage()); }
  catch {   }
}
