import type { ImageImportOptions, ImageImportProgress, ImageImportResult } from "@wc2/image-import";
import { getLocale, message, t, type MessageDescriptor, type MessageKey } from "@wc2/i18n";
import { writeDesktopLog } from "@/services/desktop-logging";
import type { ImageImportResponse } from "../workers/image-import-protocol";
import { nativeImageError } from '../services/native-image-error';

const STAGE_MESSAGES: Record<ImageImportProgress["stage"], MessageKey> = {
  sampling: "operation.imageSampling",
  terrain: "operation.imageTerrain",
  regions: "operation.imageRegions",
  capacity: "operation.imageCapacity",
  partition: "operation.imagePartition",
  compaction: "operation.imageCompaction",
  geometry: "operation.imageGeometry"
};

export function importImageInWorker(
  image: ImageData,
  options: ImageImportOptions,
  terrainImage?: ImageData,
  signal?: AbortSignal,
  onProgress?: (detail: MessageDescriptor, percent: number | null) => void
): Promise<ImageImportResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../workers/image-import.worker.ts", import.meta.url), { type: "module" });
    let settled = false;
    let previousStage: ImageImportProgress["stage"] | undefined;
    const startedAt = performance.now();
    const nativeId=crypto.randomUUID();
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      void window.wc2Desktop?.cancelImagePreview?.(nativeId);
      worker.terminate();
      action();
    };
    const abort = (): void => finish(() => reject(abortError()));
    worker.onmessage = (event: MessageEvent<ImageImportResponse>) => {
      if (settled) return;
      const response = event.data;
      if ("progress" in response) {
        const progress = response.progress;
        if (progress.stage !== previousStage) {
          previousStage = progress.stage;
          writeDesktopLog("info", "image_import.progress", "Image import stage started", {
            stage: progress.stage,
            elapsedMs: Math.round(performance.now() - startedAt)
          });
        }
        const percent = progress.completed !== undefined && progress.total !== undefined && progress.total > 0
          ? Math.max(0, Math.min(100, progress.completed / progress.total * 100))
          : null;
        onProgress?.(progress.stage === "compaction" && progress.completed !== undefined && progress.total !== undefined
          ? message("operation.imageCompactionProgress", { current: progress.completed, total: progress.total })
          : message(STAGE_MESSAGES[progress.stage]), percent);
        return;
      }
      if ('type' in response) {
        if(response.type==='native-contours') {
          void window.wc2Desktop!.calculateImagePreview!(nativeId,response.data).then(data=>{
            if(!settled)worker.postMessage({type:'native-result',requestId:1,data},[data]);
          },error=>{
            if(!settled)worker.postMessage({type:'native-result',requestId:1,error:nativeImageError(error).message});
          });
        }
        return;
      }
      finish(() => response.ok ? resolve(response.result) : reject(new Error(response.message)));
    };
    worker.onerror = (event) => {
      finish(() => reject(new Error(event.message || t("error.workerImageThread"))));
    };
    worker.onmessageerror = () => finish(() => reject(new Error(t("error.workerImageThread"))));
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    const pixels = image.data.buffer as ArrayBuffer;
    const terrain = terrainImage
      ? {
          width: terrainImage.width,
          height: terrainImage.height,
          pixels: terrainImage.data.buffer as ArrayBuffer
        }
      : undefined;
    const transfer = terrain && terrain.pixels !== pixels ? [pixels, terrain.pixels] : [pixels];
    try {
      worker.postMessage({ width: image.width, height: image.height, pixels, terrain, options, locale: getLocale(),
        requestId:1,sourceId:1,nativeContours:!!window.wc2Desktop?.calculateImagePreview }, transfer);
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(t("error.workerImageThread"))));
    }
  });
}

function abortError(): Error {
  const error = new Error(t("error.operationCanceled"));
  error.name = "AbortError";
  return error;
}
