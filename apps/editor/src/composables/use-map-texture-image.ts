import { onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { readImageDimensions } from "./image-file-policy";
import { memoryBudget } from "@/services/memory-budget";
import {
  onRenderMemoryRelease,
  onRenderMemoryRestore
} from "@/services/app-memory-pressure";


type ReleasableTexture = CanvasImageSource & {
  close?: () => void;
  src?: string;
};

export function useMapTextureImage(source: () => string, scheduleDraw: () => void) {
  const image = shallowRef<CanvasImageSource | null>(null);
  const ready = ref(false);
  let requestId = 0;
  let disposed = false;
  let suspended = false;

  const releaseCurrent = (): void => {
    releaseTexture(image.value);
    image.value = null;
  };

  const load = async (nextSource: string): Promise<void> => {
    if (suspended || disposed) return;
    const currentRequest = ++requestId;
    releaseCurrent();
    ready.value = false;
    if (!nextSource) {
      ready.value = true;
      scheduleDraw();
      return;
    }
    try {
      const next = await decodeBoundedTexture(nextSource);
      if (disposed || requestId !== currentRequest) {
        releaseTexture(next);
        return;
      }
      image.value = next;
    } catch {
      if (disposed || requestId !== currentRequest) return;
      image.value = null;
    }
    if (disposed || requestId !== currentRequest) return;
    ready.value = true;
    scheduleDraw();
  };

  watch(source, load, { immediate: true });
  const stopMemoryRelease = onRenderMemoryRelease(() => {
    suspended = true;
    requestId += 1;
    ready.value = false;
    releaseCurrent();
  });
  const stopMemoryRestore = onRenderMemoryRestore(() => { suspended = false; void load(source()); });

  onBeforeUnmount(() => {
    stopMemoryRelease();
    stopMemoryRestore();
    disposed = true;
    requestId += 1;
    releaseCurrent();
  });

  return { image, ready };
}

async function decodeBoundedTexture(source: string): Promise<ReleasableTexture> {
  const response = await fetch(source);
  const blob = await response.blob();
  if (typeof createImageBitmap === "function") {
    const header = new Uint8Array(await blob.slice(0, Math.min(blob.size, 256 * 1024)).arrayBuffer());
    const dimensions = readImageDimensions(header);
    const resize = dimensions ? boundedDimensions(dimensions.width, dimensions.height) : null;
    return createImageBitmap(blob, resize ? {
      resizeWidth: resize.width,
      resizeHeight: resize.height,
      resizeQuality: "high"
    } : undefined);
  }

  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.decoding = "async";
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error());
      element.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function boundedDimensions(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, Math.sqrt(memoryBudget().texturePixels / Math.max(1, width * height)));
  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale))
  };
}

function releaseTexture(texture: CanvasImageSource | null): void {
  if (!texture) return;
  const releasable = texture as ReleasableTexture;
  releasable.close?.();
  if (typeof releasable.src === "string") releasable.src = "";
}
