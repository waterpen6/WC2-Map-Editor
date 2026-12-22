import { nextTick, onBeforeUnmount, ref, shallowRef, watch, type Ref } from "vue";
import type { MapAnnotationAsset, MapDocument } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { onRenderMemoryRelease, onRenderMemoryRestore } from "@/services/app-memory-pressure";
import { memoryBudget } from "@/services/memory-budget";

const MAX_ASSET_PIXELS = 1024 * 1024;
const assetIdentities = new WeakMap<object, number>();
let nextAssetIdentity = 0;
type ReleasableImage = CanvasImageSource & { close?: () => void; src?: string };
interface CachedImage { sourceKey: string; width: number; height: number; image: ReleasableImage }

export function useAnnotationAssets(
  map: Readonly<Ref<MapDocument>>,
  appearanceRevision: Ref<number>,
  scheduleDraw: () => void,
  additionalAssetIds?: Readonly<Ref<readonly string[]>>
) {
  const images = shallowRef<ReadonlyMap<string, CanvasImageSource>>(new Map());
  const ready = ref(false);
  const cache = new Map<string, CachedImage>();
  let generation = 0;
  let disposed = false;
  let suspended = false;
  let loadedKey: string | null = null;

  const publish = (): void => {
    images.value = new Map([...cache].map(([id, cached]) => [id, cached.image]));
    scheduleDraw();
  };

  const reload = async (): Promise<void> => {
    if (disposed || suspended) return;
    const assets = visibleAnnotationAssets(map.value, additionalAssetIds?.value ?? []);
    const totalPixels = assets.reduce((sum, asset) => sum + Math.min(MAX_ASSET_PIXELS, Math.max(1, asset.width * asset.height)), 0);
    const budgetScale = Math.min(1, memoryBudget().annotationPixels / Math.max(1, totalPixels));
    const requests = assets.map((asset) => {
      const pixels = Math.min(MAX_ASSET_PIXELS, Math.max(1, asset.width * asset.height)) * budgetScale;
      const scale = Math.min(1, Math.sqrt(pixels / Math.max(1, asset.width * asset.height)));
      const width = Math.max(1, Math.floor(asset.width * scale));
      const height = Math.max(1, Math.floor(asset.height * scale));
      return { asset, width, height, sourceKey: `${map.value.uid}:${assetIdentity(asset)}:${asset.width}:${asset.height}` };
    });
    const key = requests.map((request) => `${request.asset.id}:${request.sourceKey}:${request.width}:${request.height}`).join("|");
    if (key === loadedKey) return;
    loadedKey = key;
    const currentGeneration = ++generation;
    ready.value = false;
    const requestedById = new Map(requests.map((request) => [request.asset.id, request]));
    const retired: ReleasableImage[] = [];
    for (const [id, cached] of cache) {
      const requested = requestedById.get(id);
      if (requested?.sourceKey === cached.sourceKey) continue;
      cache.delete(id);
      retired.push(cached.image);
    }
    publish();
    await nextTick();
    releaseImages(retired);
    const pending = requests.filter((request) => {
      const cached = cache.get(request.asset.id);
      return !cached || cached.sourceKey !== request.sourceKey || cached.width !== request.width || cached.height !== request.height;
    });
    let index = 0;
    const decode = async (): Promise<void> => {
      while (index < pending.length && !disposed && currentGeneration === generation) {
        const request = pending[index++]!;
        try {
          const image = await loadBoundedImage(request.asset, request.width, request.height);
          if (disposed || currentGeneration !== generation) { releaseImages([image]); return; }
          const previous = cache.get(request.asset.id);
          cache.set(request.asset.id, { sourceKey: request.sourceKey, width: request.width, height: request.height, image });
          publish();
          await nextTick();
          if (previous) releaseImages([previous.image]);
        } catch {
          
          console.warn(t("error.annotationDecode"), request.asset.id);
        }
      }
    };
    await Promise.all(Array.from({ length: memoryBudget().decodeConcurrency }, decode));
    if (!disposed && currentGeneration === generation) {
      ready.value = true;
      scheduleDraw();
    }
  };

  const release = (): void => {
    generation += 1;
    loadedKey = null;
    ready.value = false;
    releaseImages([...cache.values()].map((entry) => entry.image));
    cache.clear();
    images.value = new Map();
  };
  const stopMemoryRelease = onRenderMemoryRelease(() => { suspended = true; release(); });
  const stopMemoryRestore = onRenderMemoryRestore(() => { suspended = false; void reload(); });
  watch([() => map.value.uid, () => map.value.layers.annotations, appearanceRevision,
    () => (additionalAssetIds?.value ?? []).join("|")],
    () => { void reload(); }, { immediate: true });
  onBeforeUnmount(() => { disposed = true; stopMemoryRelease(); stopMemoryRestore(); release(); });
  return { images, ready };
}

function visibleAnnotationAssets(map: MapDocument, additionalAssetIds: readonly string[]): MapAnnotationAsset[] {
  const usedIds = new Set(additionalAssetIds);
  if (map.layers.annotations) {
    for (const annotation of map.annotations) if (annotation.visible && annotation.opacity > 0) usedIds.add(annotation.assetId);
  }
  for (const layer of map.visualLayers) {
    if (layer.kind !== "paint" || !layer.visible || layer.opacity <= 0) continue;
    for (const stroke of layer.strokes) if (stroke.mode === "icon" && stroke.iconAssetId) usedIds.add(stroke.iconAssetId);
  }
  return map.annotationAssets.filter((asset) => usedIds.has(asset.id));
}

function assetIdentity(asset: MapAnnotationAsset): number {
  let identity = assetIdentities.get(asset);
  if (identity === undefined) { identity = ++nextAssetIdentity; assetIdentities.set(asset, identity); }
  return identity;
}

async function loadBoundedImage(asset: MapAnnotationAsset, width: number, height: number): Promise<ReleasableImage> {
  const blob = asset.blob ?? await (await fetch(asset.dataUrl)).blob();
  if (typeof createImageBitmap === "function") {
    return createImageBitmap(blob, { resizeWidth: width, resizeHeight: height, resizeQuality: "high", premultiplyAlpha: "none" });
  }
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(t("error.annotationDecode")));
      image.src = url;
    });
  } finally { URL.revokeObjectURL(url); }
}

function releaseImages(images: Iterable<ReleasableImage>): void {
  for (const image of images) {
    image.close?.();
    if (typeof image.src === "string") image.src = "";
  }
}
