import { writeDesktopError } from "../services/desktop-logging";

export async function readExportMemory() {
  const bridge = window.wc2Desktop;
  if (!bridge?.getMemoryUsage) return null;
  try {
    const started = performance.now();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const eventLoopDelayMs = Math.max(0, performance.now() - started - 4);
    const sample = await bridge.getMemoryUsage();
    const { systemTotalBytes, systemFreeBytes, rendererBytes, availableProcessors } = sample;
    if (typeof systemTotalBytes !== "number" || !Number.isFinite(systemTotalBytes) || systemTotalBytes <= 0
      || typeof systemFreeBytes !== "number" || !Number.isFinite(systemFreeBytes) || systemFreeBytes < 0
      || typeof rendererBytes !== "number" || !Number.isFinite(rendererBytes) || rendererBytes <= 0) return null;
    const heap = (performance as Performance & {
      memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number }
    }).memory;
    return {
      systemTotalBytes, systemFreeBytes, rendererBytes, eventLoopDelayMs,
      ...(typeof availableProcessors === "number" && Number.isSafeInteger(availableProcessors) && availableProcessors > 0
        ? { availableProcessors } : {}),
      ...(heap ? { heapUsedBytes: heap.usedJSHeapSize, heapLimitBytes: heap.jsHeapSizeLimit } : {})
    };
  } catch (error) {
    
    writeDesktopError("export.memory_sample_failed", error);
    return null;
  }
}
