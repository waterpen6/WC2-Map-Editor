import { imageLayerBounds, textureImageLayers, type MapDocument, type Rect, type SourceAsset } from "@wc2/domain";
import { createPathFromPolylines, createTerrainClipPaths, createTerrainCoastlinePolylines,
  nativeTerrainClipPaths, type TerrainClipPaths } from "@wc2/render-primitives";
import { decodeCanvasImageTile, prepareEncodedCanvasImage, releaseCanvasImage, type EncodedCanvasImage } from "./image-source";
import type { RuntimeMapPainter, RuntimeMapTileBounds } from "./types";

const encodedImages = new WeakMap<SourceAsset, Promise<EncodedCanvasImage>>();
function encoded(asset: SourceAsset): Promise<EncodedCanvasImage> {
  let pending = encodedImages.get(asset);
  if (!pending) {
    pending = prepareEncodedCanvasImage(asset.dataUrl).catch(error => { encodedImages.delete(asset); throw error; });
    encodedImages.set(asset, pending);
  }
  return pending;
}


export async function drawTextureImageLayers(context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  map: MapDocument, rect: Rect, scale: number, signal?: AbortSignal,
  decodedImages?: ReadonlyMap<EncodedCanvasImage, ImageBitmap>, terrainPaths?: TerrainClipPaths): Promise<void> {
  for (const layer of textureImageLayers(map)) {
    signal?.throwIfAborted();
    const bounds = imageLayerBounds(layer, map);
    const left = Math.max(rect.x, bounds.x, 0), top = Math.max(rect.y, bounds.y, 0);
    const right = Math.min(rect.x + rect.width, bounds.x + bounds.width, map.width);
    const bottom = Math.min(rect.y + rect.height, bounds.y + bounds.height, map.height);
    if (right <= left || bottom <= top) continue;
    const source = await encoded(layer.asset);
    const image = await decodeCanvasImageTile(source, bounds.width, bounds.height, {
      x: left - bounds.x, y: top - bounds.y, width: right - left, height: bottom - top, pixelRatio: scale
    }, decodedImages?.get(source));
    try {
      signal?.throwIfAborted();
      context.save();
      try {
        const terrain = layer.textureTerrain ?? "both";
        if (terrain !== "both") {
          if (!terrainPaths) throw new Error("图片纹理的海陆轮廓尚未准备完成。");
          const transform = context.getTransform();
          context.transform(scale, 0, 0, scale, -rect.x * scale, -rect.y * scale);
          context.clip(terrainPaths[terrain], "evenodd");
          context.setTransform(transform);
        }
        context.globalAlpha *= layer.opacity;
        context.drawImage(image, (left - rect.x) * scale, (top - rect.y) * scale,
          (right - left) * scale, (bottom - top) * scale);
      } finally { context.restore(); }
    } finally { releaseCanvasImage(image); }
  }
}

export function withTextureImageLayers(map: MapDocument, painter: RuntimeMapPainter, signal?: AbortSignal): RuntimeMapPainter & { disposeTextures(): void } {
  let prepared: { rect: Rect; canvas: OffscreenCanvas } | null = null;
  let terrainPaths = painter.terrainPaths;
  const needsTerrainPaths = textureImageLayers(map).some(layer => layer.textureTerrain === "land" || layer.textureTerrain === "sea");
  const decodedImages = new Map<EncodedCanvasImage, ImageBitmap>();
  let imagesPrepared = false;
  const clearPrepared = () => {
    if (prepared) prepared.canvas.width = prepared.canvas.height = 0;
    prepared = null;
  };
  const disposeTextures = () => {
    clearPrepared();
    for (const image of decodedImages.values()) image.close();
    decodedImages.clear();
    imagesPrepared = false;
  };
  const prepareImages = async () => {
    if (imagesPrepared) return;
    
    
    
    const maximumBytes = 128 * 1024 * 1024;
    let bytes = 0;
    for (const layer of textureImageLayers(map)) {
      signal?.throwIfAborted();
      const source = await encoded(layer.asset);
      if (decodedImages.has(source)) continue;
      const size = source.width * source.height * 4;
      if (bytes + size > maximumBytes) continue;
      const image = await createImageBitmap(source.blob);
      decodedImages.set(source, image);
      bytes += size;
    }
    signal?.throwIfAborted();
    imagesPrepared = true;
  };
  const draw = (context: CanvasRenderingContext2D, bounds: RuntimeMapTileBounds) => {
    if (!prepared) throw new Error("图片纹理尚未准备完成。");
    const { canvas, rect } = prepared;
    
    const shift = map.wrapX ? Math.round((rect.x - bounds.x) / map.width) * map.width : 0;
    context.drawImage(canvas, bounds.inset + rect.x - bounds.x - shift, bounds.inset + rect.y - bounds.y, rect.width, rect.height);
  };
  return {
    ...painter,
    disposeTextures,
    async prepare(bounds, scale = bounds.pixelRatio ?? 1) {
      await painter.prepare?.(bounds, scale);
      await prepareImages();
      if (needsTerrainPaths && !terrainPaths) {
        terrainPaths = nativeTerrainClipPaths(map)
          ?? createTerrainClipPaths(map, createPathFromPolylines(createTerrainCoastlinePolylines(map, 2)));
      }
      clearPrepared();
      const rect = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      const canvas = new OffscreenCanvas(Math.max(1, Math.ceil(rect.width * scale)), Math.max(1, Math.ceil(rect.height * scale)));
      try {
        const context = canvas.getContext("2d")!;
        if (map.wrapX) {
          const first = Math.floor(rect.x / map.width), last = Math.ceil((rect.x + rect.width) / map.width) - 1;
          for (let wrap = first; wrap <= last; wrap++) {
            await drawTextureImageLayers(context, map, { ...rect, x: rect.x - wrap * map.width }, scale, signal, decodedImages, terrainPaths);
          }
        } else await drawTextureImageLayers(context, map, rect, scale, signal, decodedImages, terrainPaths);
        prepared = { rect, canvas };
      } catch (error) { canvas.width = canvas.height = 0; throw error; }
    },
    terrain(context, bounds) { painter.terrain(context, bounds); draw(context, bounds); },
    areaTerrain(context, bounds) { (painter.areaTerrain ?? painter.terrain)(context, bounds); draw(context, bounds); },
    areaSprite() { return false; },
    releaseMemory() { disposeTextures(); painter.releaseMemory?.(); }
  };
}
