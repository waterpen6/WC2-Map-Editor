import { textureImageLayers, type ImageVisualLayer, type MapDocument } from "@wc2/domain";
import { withTextureImageLayers } from "./image-texture-layers";
import { t } from "@wc2/i18n";
import { createAreaFillPathFactory } from "@wc2/render-primitives";
import { createBackgroundTiles } from "./background-tiles";
import { visibleRuntimeLayers } from "./render-tile";
import { canvasToBlob, loadCanvasImage } from "./canvas";
import { prepareEncodedCanvasImage } from "./image-source";
import { assembleBakedMap } from "./baked-source";
import { throwIfAborted } from "./task-control";
import type { RuntimeAssetBundle, RuntimeAssetFile, RuntimeAssetOptions } from "./types";
import { createZoneAtlases, createZoneAtlasLayout } from "./zone-atlases";
import { preserveNativeVisuals } from "./native-visuals";
import { WebpEncoder } from "./webp-encoder";

export type { RuntimeAssetBundle, RuntimeAssetFile, RuntimeAssetOptions, RuntimeAssetProgress, RuntimeMapPainter, RuntimeMapTileBounds } from "./types";
export { packRectangles, type PackItem, type PackedPage, type Placement } from "./atlas-packer";
export { WebpEncoder } from "./webp-encoder";
export { nativeArtworkStyle, sampledArtworkMapStyle, nativeArtworkHasEdits, nativeArtworkTileNeedsEdits, nativeArtworkTileFile, renderNativeArtworkTile } from "./native-artwork";
export { prepareNativeBoundaryFill, prepareNativeBoundaryFillRegion } from './native-boundary-fill';
export { markNativeArtworkSnapshot } from "./native-artwork-snapshot";
export { exportMemoryBudget, nativeArtworkMemoryBudget } from "./export-memory";
export { setNativeArtworkImageCacheBudget, setNativeArtworkImageLoader, withNativeArtworkImage } from "./native-artwork-images";
export { seedNativeArtworkStyle } from "./native-artwork-style";
export { readNativeAtlasFrames, seedNativeAtlasFrames, unchangedNativeAreaIds, type NativeAtlasFrame } from "./native-artwork-atlas";
export type { NativeArtworkStyle } from "./native-artwork";

export async function createRuntimeAssets(
  map: MapDocument,
  textureSource?: string,
  options: RuntimeAssetOptions = {}
): Promise<RuntimeAssetBundle> {
  throwIfAborted(options.signal);
  
  const preserveNative = Boolean(map.nativeVisuals);
  const areaFillPath = preserveNative ? undefined : options.mapPainter?.areaFillPath ?? createAreaFillPathFactory(map);
  const layout = preserveNative ? undefined : createZoneAtlasLayout(map, undefined, areaFillPath);
  const imageLayers = map.layers.background
    ? visibleRuntimeLayers(map).filter((layer): layer is ImageVisualLayer => layer.kind === "image")
    : [];
  const visualImageEntries: Array<readonly [string, Awaited<ReturnType<typeof prepareEncodedCanvasImage>>]> = [];
  let texture: HTMLImageElement | null = null;
  const annotationImages = new Map<string, HTMLImageElement>();
  const ownsEncoder = !options.webpEncoder;
  let encoder = options.webpEncoder;
  let texturePainter: ReturnType<typeof withTextureImageLayers> | undefined;
  try {
    throwIfAborted(options.signal);
    if (!preserveNative) {
      for (const layer of imageLayers) {
        throwIfAborted(options.signal);
        visualImageEntries.push([layer.id, await prepareEncodedCanvasImage(layer.asset.dataUrl)] as const);
      }
      texture = textureSource ? await loadCanvasImage(textureSource) : null;
    }
    for (const asset of map.annotationAssets) {
      throwIfAborted(options.signal);
      annotationImages.set(asset.id, await loadCanvasImage(asset.dataUrl));
    }
    throwIfAborted(options.signal);
    encoder ??= new WebpEncoder(options.signal, options.readMemory, options.onDiagnostics, options.reclaimMemory);
    options = { ...options, webpEncoder: encoder };
    if (preserveNative) return await preserveNativeVisuals(map, annotationImages, options);
    if (!options.mapPainter) throw new Error("Native export requires the editor's map painter");
    if (textureImageLayers(map).length) {
      texturePainter = withTextureImageLayers(map, options.mapPainter, options.signal);
      options = { ...options, mapPainter: texturePainter };
    }
    const background = await createBackgroundTiles(
      map,
      new Map(visualImageEntries),
      annotationImages,
      texture,
      options
    );
    options.mapPainter!.releaseBoundaryCache?.();
    const zones = await createZoneAtlases(map, texture, options, layout, areaFillPath);
    const files: RuntimeAssetFile[] = [...background, ...zones];
    if (!options.includeBakedSource) return { files };

    options.onProgress?.({ phase: "source", completed: 0, total: 1, message: t("operation.sourceGenerating") });
    const bakedCanvas = await assembleBakedMap(map, background, options.signal);
    try {
      const bakedMap = await canvasToBlob(bakedCanvas, "image/png");
      throwIfAborted(options.signal);
      options.onProgress?.({ phase: "source", completed: 1, total: 1, message: t("operation.sourceGenerated") });
      return { files, bakedMap };
    } finally {
      bakedCanvas.width = 0;
      bakedCanvas.height = 0;
    }
  } finally {
    texturePainter?.disposeTextures();
    if (ownsEncoder) encoder?.dispose();
    if (texture) texture.src = "";
    for (const image of annotationImages.values()) image.src = "";
  }
}
