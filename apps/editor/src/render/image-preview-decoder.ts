import { memoryBudget } from "@/services/memory-budget";
import { t } from "@wc2/i18n";
import { readImageDimensions } from "@/composables/image-file-policy";
import { decodePngFileInWorker } from '@/composables/png-decode-client';
import { STREAM_IMAGE_PIXELS } from '@/services/png-stream';

export interface DecodedImagePreview {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

export interface ImagePreviewDecodeOptions {
  maxWidth: number;
  maxHeight: number;
}

let decodeQueue: Promise<void> = Promise.resolve();

interface LayerPreview {
  controller: AbortController;
  pending: Promise<DecodedImagePreview>;
  users: number;
}
const layers = new Map<string, LayerPreview>();

export async function acquireLayerPreview(url: string | Blob, width: number, height: number, signal: AbortSignal, blob?: Blob): Promise<DecodedImagePreview> {
  throwIfAborted(signal);
  const scale = Math.min(1, 4096 / Math.max(1, width, height),
    Math.sqrt(4 * 1024 * 1024 * memoryBudget().previewScale / Math.max(1, width * height)));
  const maxWidth = Math.max(1, Math.floor(width * scale));
  const maxHeight = Math.max(1, Math.floor(height * scale));
  if (typeof url !== "string" || !url.startsWith("blob:")) {
    return decodeQueuedImagePreview(url, signal, { maxWidth, maxHeight });
  }
  const key = maxWidth + ":" + maxHeight + ":" + url;
  let entry = layers.get(key);
  if (!entry) {
    const controller = new AbortController();
    entry = { controller, users: 0, pending: decodeQueuedImagePreview(blob ?? url, controller.signal, { maxWidth, maxHeight }) };
    layers.set(key, entry);
  }
  const shared = entry;
  shared.users++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    signal.removeEventListener("abort", release);
    if (--shared.users) return;
    layers.delete(key);
    shared.controller.abort();
    void shared.pending.then(preview => preview.release(), () => undefined);
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    const preview = await shared.pending;
    throwIfAborted(signal);
    signal.removeEventListener("abort", release);
    return { ...preview, release };
  } catch (error) {
    release();
    throw error;
  }
}

export function decodeQueuedImagePreview(
  source: string | Blob,
  signal: AbortSignal,
  options?: ImagePreviewDecodeOptions
): Promise<DecodedImagePreview> {
  const task = decodeQueue.then(async () => {
    throwIfAborted(signal);
    let blob: Blob;
    if (typeof source === 'string') {
      const response = await fetch(source, { signal });
      if (!response.ok) throw new Error(t("error.imagePreviewRequest", { status: response.status }));
      blob = await response.blob();
    } else blob = source;
    throwIfAborted(signal);

    const header = new Uint8Array(await blob.slice(0, 29).arrayBuffer());
    const original = readImageDimensions(header);
    if (header[0] === 137 && header[1] === 80 && original && original.width * original.height > STREAM_IMAGE_PIXELS) {
      const size = await previewDimensions(blob, options ?? { maxWidth: 4096, maxHeight: 4096 }, signal);
      const pixels = await decodePngFileInWorker(new File([blob], 'preview.png', { type: 'image/png' }), size!.width, size!.height, signal);
      const bitmap = await createImageBitmap(pixels);
      if (signal.aborted) { bitmap.close(); throw abortError(); }
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    }

    if (typeof createImageBitmap === "function") {
      try {
        const resize = options ? await previewDimensions(blob, options, signal) : null;
        const bitmap = await createImageBitmap(blob, resize ? {
          resizeWidth: resize.width,
          resizeHeight: resize.height,
          resizeQuality: "high"
        } : undefined);
        if (signal.aborted) {
          bitmap.close();
          throw abortError();
        }
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          release: () => bitmap.close()
        };
      } catch {
        if (signal.aborted) throw abortError();
      }
    }

    return decodePreviewImageFallback(blob, signal, options);
  });
  decodeQueue = task.then(() => undefined, () => undefined);
  return task;
}

async function previewDimensions(
  blob: Blob,
  options: ImagePreviewDecodeOptions,
  signal: AbortSignal
): Promise<{ width: number; height: number } | null> {
  const bytes = new Uint8Array(await blob.slice(0, Math.min(blob.size, 256 * 1024)).arrayBuffer());
  throwIfAborted(signal);
  const source = readImageDimensions(bytes);
  if (!source) return null;
  const scale = Math.min(
    1,
    Math.max(1, options.maxWidth) / source.width,
    Math.max(1, options.maxHeight) / source.height
  );
  return {
    width: Math.max(1, Math.round(source.width * scale)),
    height: Math.max(1, Math.round(source.height * scale))
  };
}

export function releasePreviewCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

async function decodePreviewImageFallback(
  blob: Blob,
  signal: AbortSignal,
  options?: ImagePreviewDecodeOptions
): Promise<DecodedImagePreview> {
  const url = URL.createObjectURL(blob);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      const onAbort = (): void => {
        element.onload = element.onerror = null;
        element.src = "";
        reject(abortError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      element.onload = () => {
        signal.removeEventListener("abort", onAbort);
        resolve(element);
      };
      element.onerror = () => {
        signal.removeEventListener("abort", onAbort);
        reject(new Error(t("error.imagePreviewDecode")));
      };
      element.src = url;
    });
    if (signal.aborted) {
      image.src = "";
      throw abortError();
    }
    if (options) {
      const scale = Math.min(1, options.maxWidth / image.naturalWidth, options.maxHeight / image.naturalHeight);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.floor(image.naturalHeight * scale));
      try {
        const context = canvas.getContext("2d");
        if (!context) throw new Error(t("error.imageCanvas"));
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        return { source: canvas, width: canvas.width, height: canvas.height,
          release: () => releasePreviewCanvas(canvas) };
      } catch (error) {
        releasePreviewCanvas(canvas);
        throw error;
      } finally { image.src = ""; }
    }
    return {
      source: image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      release: () => {
        image.src = "";
      }
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function abortError(): DOMException {
  return new DOMException("Aborted", "AbortError");
}
