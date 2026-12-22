import { imageLayerBounds, needsNativeBoundaryUpgrade, type MapDocument, type Rect } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { nativeArtworkTileFile, nativeArtworkTileNeedsEdits, renderNativeArtworkTile } from "./native-artwork";
import { canvasToBlob, createCanvas } from "./canvas";
import { areaPackItem, createZoneAtlasLayout, serializeAtlas } from "./zone-atlases";
import { createRuntimeBoundaryPaths, createRuntimeTileBoundaryGeometry, renderMapTile, type RuntimeTileBoundaryGeometry } from "./render-tile";
import { nativeVisualForeground, nativeVisualOverlays } from "@wc2/domain";
import { publishRuntimeFile, type RuntimeAssetBundle, type RuntimeAssetFile, type RuntimeAssetOptions } from "./types";
import { throwIfAborted, yieldToBrowser } from "./task-control";
import { prepareEncodedCanvasImage, decodeCanvasImageTile, releaseCanvasImage } from "./image-source";
import { transformNativeAnnotationXml } from "./native-artwork-annotations";
import { retainedNativeAtlasFrames } from "./native-artwork-atlas";
import { annotationBounds, mapLabelBounds, clearNativeAreaFillGeometry, createAreaFillPathFactory, nativeAreaFillBounds, nativeTerrainClipPathsForRegion } from "@wc2/render-primitives";
import { createRuntimeTerrainPaths } from "./map-paths";
import { localAreaPath } from "./area-sprite";
import { drawNativeObjectOverlays } from "./native-artwork-objects";
import type { PackItem } from "./atlas-packer";
import { markNativeArtworkSnapshot } from "./native-artwork-snapshot";
import { nativeArtworkMemoryBudget } from "./export-memory";
import { setNativeArtworkImageCacheBudget } from "./native-artwork-images";
import { prepareNativeBoundaryFill } from './native-boundary-fill';
import { drawNativeArtworkSource } from './native-artwork-source';

export async function exportNativeArtworkEdits(map: MapDocument, annotationImages: ReadonlyMap<string, CanvasImageSource>, options: RuntimeAssetOptions): Promise<RuntimeAssetBundle> {
  map = markNativeArtworkSnapshot({ ...map });
  const drawingMap = markNativeArtworkSnapshot({ ...map });
  const originalFrames = retainedNativeAtlasFrames(map);
  const retainedFrames = needsNativeBoundaryUpgrade(map.nativeVisuals) ? new Map() : originalFrames;
  clearNativeAreaFillGeometry(map);
  const source = map.nativeVisuals!;
  const renderEdge = options.backgroundTextureSize === 1024 || source.files.some(file => file.name.includes('@2x')) ? 1000 : 500;
  const annotationXml = source.files.find(file => file.name === `mapannotations${source.mapId}.xml`);
  const transformedAnnotations = annotationXml ? transformNativeAnnotationXml(annotationXml.data, source, map) : undefined;
  const cache = new Map<string, ImageBitmap>();
  const atlasCache = new Map<string, ImageBitmap>();
  const encodedTiles = new Map<string, Blob>();
  let encodedBytes = 0, memory = nativeArtworkMemoryBudget(null), nextMemoryRead = 0;
  const originalFiles = new Map(source.files.map(file => [file.name, file]));
  const cleanBackground = new Map<number, boolean>();
  let lastYield = performance.now();
  const files: RuntimeAssetFile[] = [];
  const overlay = nativeVisualForeground(map);
  const overlays = nativeVisualOverlays(map);
  const objects = [...(map.layers.labels ? overlays.labels.filter(item => item.visible && item.opacity > 0).map(mapLabelBounds) : []),
    ...(map.layers.annotations ? overlays.annotations.filter(item => item.visible && item.opacity > 0).map(annotationBounds) : [])];
  const authoredLayers = map.visualLayers.some(layer => layer.kind !== 'map' && layer.visible && layer.opacity > 0
    && (layer.kind === 'image' ? layer.texture !== false && map.layers.background : layer.strokes.length > 0));
  const sameDimensions = !source.canvasBounds && source.width === map.width && source.height === map.height && source.wrapX === map.wrapX && source.gridSize === map.gridSize;
  const padding = Math.max(128, map.gridSize * 4, map.style.coastWidth * 2,
    map.style.coastGlowWidth + Math.abs(map.style.coastGlowOffset), map.style.coastShadowWidth + Math.abs(map.style.coastShadowOffset));
  const regionUnchanged = (bounds: Rect): boolean => sameDimensions && !authoredLayers
    && !objects.some(item => item.x < bounds.x + bounds.width && item.x + item.width > bounds.x
      && item.y < bounds.y + bounds.height && item.y + item.height > bounds.y)
    && !nativeArtworkTileNeedsEdits(map, { x: bounds.x - padding, y: bounds.y - padding,
      width: bounds.width + padding * 2, height: bounds.height + padding * 2 });
  const visualImages = new Map<string, Awaited<ReturnType<typeof prepareEncodedCanvasImage>>>();
  for (const layer of map.visualLayers) if (layer.kind === "image" && layer.texture === undefined && layer.visible && map.layers.background) {
    visualImages.set(layer.id, await prepareEncodedCanvasImage(layer.asset.dataUrl));
  }
  let boundaryGeometry: RuntimeTileBoundaryGeometry | undefined;
  const columns = Math.ceil(map.width / 500), rows = Math.ceil(map.height / 500);
  const spriteUnchanged = (bounds: Rect): boolean => {
    if (!sameDimensions || authoredLayers) return false;
    let clean = bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= map.width && bounds.y + bounds.height <= map.height;
    for (let y = Math.max(0, Math.floor(bounds.y / 500)); clean && y < Math.min(rows, Math.ceil((bounds.y + bounds.height) / 500)); y++) {
      for (let x = Math.max(0, Math.floor(bounds.x / 500)); x < Math.min(columns, Math.ceil((bounds.x + bounds.width) / 500)); x++) {
        if (!cleanBackground.get(y * columns + x + 1)) { clean = false; break; }
      }
    }
    return clean || regionUnchanged(bounds);
  };
  const yieldWhenNeeded = async (): Promise<void> => {
    throwIfAborted(options.signal);
    if (performance.now() - lastYield >= 8) { await yieldToBrowser(); lastYield = performance.now(); }
  };
  const release = (): void => {
    for (const group of [cache, atlasCache]) { for (const bitmap of group.values()) bitmap.close(); group.clear(); }
    encodedTiles.clear(); encodedBytes = 0;
    options.nativeArtworkRenderer?.setMemoryBudget(0, memory.workingBytes);
    setNativeArtworkImageCacheBudget(0);
  };
  const trim = (protectedImage?: ImageBitmap): void => {
    let bytes = [...cache.values(), ...atlasCache.values()].reduce((sum, image) => sum + image.width * image.height * 4, 0);
    for (const group of [cache, atlasCache]) for (const [key, image] of group) {
      if (bytes <= memory.cacheBytes) break;
      if (image === protectedImage) continue;
      bytes -= image.width * image.height * 4; image.close(); group.delete(key);
    }
    for (const [key, blob] of encodedTiles) {
      if (encodedBytes <= memory.encodedBytes) break;
      encodedBytes -= blob.size; encodedTiles.delete(key);
    }
  };
  const checkpoint = async (): Promise<void> => {
    if (performance.now() >= nextMemoryRead) {
      memory = nativeArtworkMemoryBudget(await options.readMemory?.() ?? null);
      nextMemoryRead = performance.now() + 500;
      trim();
    }
    await options.webpEncoder?.prepareConcurrency(memory.workingBytes + 16 * 1024 * 1024, 0, memory.cacheBytes + memory.encodedBytes);
    await options.webpEncoder?.checkpoint(release);
    options.nativeArtworkRenderer?.setMemoryBudget(memory.cacheBytes / 4, memory.workingBytes);
    setNativeArtworkImageCacheBudget(memory.cacheBytes / 4);
  };
  const tile = async (index: number, edge: number): Promise<ImageBitmap> => {
    const key = `${index}:${edge}`;
    let bitmap = cache.get(key);
    if (bitmap) { cache.delete(key); cache.set(key, bitmap); return bitmap; }
    const encoded = encodedTiles.get(key);
    if (encoded) {
      bitmap = await createImageBitmap(encoded);
      encodedTiles.delete(key); encodedTiles.set(key, encoded);
    } else {
      await checkpoint();
      if (cleanBackground.get(index)) {
        
        
        const x = (index - 1) % columns * 500, y = Math.floor((index - 1) / columns) * 500;
        const bounds = { x, y, width: Math.min(500, map.width - x), height: Math.min(500, map.height - y) };
        const surface = new OffscreenCanvas(Math.max(1, Math.round(bounds.width * edge / 500)), Math.max(1, Math.round(bounds.height * edge / 500)));
        try {
          await drawNativeArtworkSource(surface.getContext('2d')!, drawingMap, bounds, edge / 500, options.signal);
          bitmap = surface.transferToImageBitmap();
        } finally { surface.width = surface.height = 0; }
      } else {
        bitmap = options.nativeArtworkRenderer
          ? await options.nativeArtworkRenderer.render(drawingMap, index, edge, options.signal, () => {})
          : await renderNativeArtworkTile(drawingMap, index, edge, null, options.signal, undefined, memory.workingBytes);
      }
      if (memory.encodedBytes > 0) {
        const packed = new OffscreenCanvas(bitmap.width, bitmap.height);
        try {
          packed.getContext('2d')!.drawImage(bitmap, 0, 0);
          const blob = await packed.convertToBlob({ type: 'image/png' });
          if (blob.size <= memory.encodedBytes) { encodedTiles.set(key, blob); encodedBytes += blob.size; }
        } catch (error) { bitmap.close(); throw error; }
        finally { packed.width = packed.height = 0; }
      }
    }
    cache.set(key, bitmap);
    trim(bitmap);
    return bitmap;
  };
  const atlas = async (name: string): Promise<ImageBitmap> => {
    let image = atlasCache.get(name);
    if (image) { atlasCache.delete(name); atlasCache.set(name, image); return image; }
    const file = originalFiles.get(name);
    if (!file) throw new Error(`Missing native atlas texture ${name}`);
    image = await createImageBitmap(new Blob([file.data.slice()]));
    atlasCache.set(name, image); trim(image); return image;
  };
  const draw = async (context: CanvasRenderingContext2D, rect: Rect, width: number, height: number): Promise<void> => {
    const sx = width / rect.width, sy = height / rect.height;
    const edge = renderEdge;
    const firstWrap = map.wrapX ? Math.floor(rect.x / map.width) : 0;
    const lastWrap = map.wrapX ? Math.floor((rect.x + rect.width - .001) / map.width) : 0;
    for (let wrap = firstWrap; wrap <= lastWrap; wrap++) {
      const shift = wrap * map.width;
      const left = Math.max(0, Math.floor((rect.x - shift) / 500)), right = Math.min(columns, Math.ceil((rect.x + rect.width - shift) / 500));
      const top = Math.max(0, Math.floor(rect.y / 500)), bottom = Math.min(rows, Math.ceil((rect.y + rect.height) / 500));
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        throwIfAborted(options.signal);
        const image = await tile(y * columns + x + 1, edge);
        context.drawImage(image, (x * 500 + shift - rect.x) * sx, (y * 500 - rect.y) * sy,
          Math.min(500, map.width - x * 500) * sx, Math.min(500, map.height - y * 500) * sy);
      }
    }
  };
  const publish = async (file: RuntimeAssetFile): Promise<void> => { files.push(file); await publishRuntimeFile(file, options); };
  const canvas = createCanvas(512, 512);
  const backdrop = createCanvas(512, 512);
  try {
    for (let index = 1; index <= columns * rows; index++) {
      throwIfAborted(options.signal);
      await checkpoint();
      const original = source.width === map.width && source.height === map.height ? nativeArtworkTileFile(source, index) : null;
      const hd = original ? original.name.includes("@2x") : source.files.some(file => file.name.includes("@2x") && /\.(?:webp|png)$/.test(file.name));
      const size = options.backgroundTextureSize ?? (hd ? 1024 : 512), density = size / 512;
      canvas.width = canvas.height = size;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const x = (index - 1) % columns * 500, y = Math.floor((index - 1) / columns) * 500;
      const bounds = { x, y, width: Math.min(500, map.width - x), height: Math.min(500, map.height - y), inset: 6 };
      const unchanged = regionUnchanged({ x: x - 6, y: y - 6, width: 512, height: 512 });
      cleanBackground.set(index, unchanged);
      if (original && size === (hd ? 1024 : 512) && unchanged) {
        await publish({ name: original.name.replace(`map${source.mapId}_`, `map${map.mapId}_`), data: original.data });
        options.onProgress?.({ phase: 'background', completed: index, total: columns * rows,
          message: t('operation.backgroundTile', { current: index, total: columns * rows }) });
        await yieldWhenNeeded();
        continue;
      }
      await draw(context, { x: x - 6, y: y - 6, width: 512, height: 512 }, size, size);
      backdrop.width = backdrop.height = size;
      backdrop.getContext("2d")!.drawImage(canvas, 0, 0);
      const images = new Map<string, CanvasImageSource>();
      try {
        for (const [id, image] of visualImages) {
          const layer = map.visualLayers.find(layer => layer.id === id)!;
          if (layer.kind !== "image") continue;
          const rect = imageLayerBounds(layer, map);
          images.set(id, await decodeCanvasImageTile(image, rect.width, rect.height,
            { ...bounds, pixelRatio: density, x: bounds.x - rect.x, y: bounds.y - rect.y }));
        }
        renderMapTile(context, overlay, { ...bounds, pixelRatio: density as 1 | 2 }, images, null, annotationImages, null,
          null, undefined, true, {
            terrain(ctx) { ctx.drawImage(backdrop, 0, 0, 512, 512); },
            boundaries() {   },
            boundaryPaths(bounds) { return createRuntimeBoundaryPaths(map, bounds, boundaryGeometry ??= createRuntimeTileBoundaryGeometry(map)); }
          });
      } finally { for (const image of images.values()) releaseCanvasImage(image); }
      await publish({ name: `map${map.mapId}_${index}${density === 2 ? "@2x" : ""}.webp`, data: await canvasToBlob(canvas, "image/webp", options.webpEncoder) });
      options.onProgress?.({ phase: "background", completed: index, total: columns * rows,
        message: t("operation.backgroundTile", { current: index, total: columns * rows }) });
      await yieldToBrowser();
    }
    
    
    
    for (let index = 1; index <= columns * rows; index++) {
      await checkpoint();
      const x = (index - 1) % columns * 500, y = Math.floor((index - 1) / columns) * 500;
      await prepareNativeBoundaryFill(map, { x, y, width: Math.min(500, map.width - x), height: Math.min(500, map.height - y) }, options.signal);
      await yieldWhenNeeded();
    }
    const sprite = createCanvas(1, 1);
    const fillMask = createCanvas(1, 1);
    const frames = new Map<number, PackItem>(retainedFrames);
    const areaPath = createAreaFillPathFactory(map);
    for (const area of Object.values(map.areas)) if (!frames.has(area.id)) {
      const bounds = areaPath.bounds(area.id) ?? nativeAreaFillBounds(map, area.id);
      const original = originalFrames.get(area.id), density = original?.renderScale ?? 1;
      const x = area.bounds.x - (original?.refx ?? 0) * density, y = area.bounds.y - (original?.refy ?? 0) * density;
      
      
      frames.set(area.id, original && bounds.x >= x && bounds.y >= y
        && bounds.x + bounds.width <= x + original.width * density
        && bounds.y + bounds.height <= y + original.height * density ? original : areaPackItem(area, bounds));
    }
    const layout = createZoneAtlasLayout(map, frames);
    const terrainPaths = createRuntimeTerrainPaths(map);
    try {
      for (const [taskIndex, task] of layout.entries()) {
        throwIfAborted(options.signal);
        await checkpoint();
        const base = `m${map.mapId}_zone${task.zone}_${task.pageIndex + 1}`;
        const retainedPage = retainedFrames.get(task.page.placements[0]!.id)?.file;
        if (retainedPage && !retainedPage.includes('@2x') && task.page.placements.every(placement => {
          const frame = retainedFrames.get(placement.id), area = map.areas[placement.id]!;
          if (!frame || frame.file !== retainedPage || frame.x !== placement.x || frame.y !== placement.y) return false;
          const density = frame.renderScale ?? 1;
          return spriteUnchanged({ x: area.bounds.x - (frame.refx ?? 0) * density,
            y: area.bounds.y - (frame.refy ?? 0) * density, width: frame.width * density, height: frame.height * density });
        })) {
          const file = originalFiles.get(retainedPage)!, name = `${base}${retainedPage.endsWith('.png') ? '.png' : '.webp'}`;
          await publish({ name, data: file.data });
          await publish({ name: `${base}.xml`, data: serializeAtlas(name, task.page.placements) });
          options.onProgress?.({ phase: 'zones', completed: taskIndex + 1, total: layout.length,
            message: t('operation.zoneAtlas', { current: taskIndex + 1, total: layout.length }) });
          await yieldWhenNeeded();
          continue;
        }
        canvas.width = canvas.height = 1024;
        const context = canvas.getContext("2d", { willReadFrequently: true })!;
        for (const placement of task.page.placements) {
          const area = map.areas[placement.id]!;
          const retained = retainedFrames.get(area.id);
          sprite.width = placement.width; sprite.height = placement.height;
          const ctx = sprite.getContext("2d", { willReadFrequently: true })!;
          if (retained) {
            const density = retained.renderScale ?? 1;
            const bounds = { x: area.bounds.x - (retained.refx ?? 0) * density, y: area.bounds.y - (retained.refy ?? 0) * density,
              width: retained.width * density, height: retained.height * density };
            if (spriteUnchanged(bounds)) {
              const bitmap = await atlas(retained.file), sourceDensity = retained.file.includes('@2x') ? 2 : 1;
              if ((retained.x + retained.width) * sourceDensity > bitmap.width || (retained.y + retained.height) * sourceDensity > bitmap.height) throw new Error(`Native atlas frame out of bounds: ${retained.id}`);
              ctx.drawImage(bitmap, retained.x * sourceDensity, retained.y * sourceDensity, retained.width * sourceDensity,
                retained.height * sourceDensity, 0, 0, placement.width, placement.height);
              context.drawImage(sprite, placement.x, placement.y);
              await yieldWhenNeeded();
              continue;
            }
            await draw(ctx, { x: area.bounds.x - (retained.refx ?? 0) * density, y: area.bounds.y - (retained.refy ?? 0) * density,
              width: retained.width * density, height: retained.height * density }, placement.width, placement.height);
            await drawNativeObjectOverlays(ctx, map, { x: area.bounds.x - (retained.refx ?? 0) * density, y: area.bounds.y - (retained.refy ?? 0) * density,
              width: retained.width * density, height: retained.height * density }, 1 / density, 1 / density, "above", annotationImages);
            const bitmap = await atlas(retained.file);
            const textureDensity = retained.file.includes("@2x") ? 2 : 1;
            if ((retained.x + retained.width) * textureDensity > bitmap.width || (retained.y + retained.height) * textureDensity > bitmap.height) throw new Error(`Native atlas frame out of bounds: ${retained.id}`);
            ctx.globalCompositeOperation = "destination-in";
            ctx.drawImage(bitmap, retained.x * textureDensity, retained.y * textureDensity, retained.width * textureDensity, retained.height * textureDensity, 0, 0, placement.width, placement.height);
            ctx.globalCompositeOperation = "source-over";
          } else {
            const path = areaPath(area.id);
            if (!path) throw new Error(`Missing area outline ${area.id}`);
            const density = placement.renderScale ?? 1;
            const bounds = { x: area.bounds.x - (placement.refx ?? 0) * density, y: area.bounds.y - (placement.refy ?? 0) * density,
              width: placement.width * density, height: placement.height * density };
            const visualArea = { ...area, bounds };
            fillMask.width = placement.width; fillMask.height = placement.height;
            const mask = fillMask.getContext('2d')!;
            mask.scale(1 / density, 1 / density);
            const localTerrain = nativeTerrainClipPathsForRegion(map, bounds) ?? terrainPaths;
            mask.clip(localAreaPath(map, visualArea, (area.visualTerrain ?? area.terrain) === 'land' ? localTerrain.land : localTerrain.sea), 'evenodd');
            mask.fill(localAreaPath(map, visualArea, path), 'evenodd');
            await draw(ctx, bounds, placement.width, placement.height);
            const original = originalFrames.get(area.id);
            if (original && spriteUnchanged(bounds)) {
              const bitmap = await atlas(original.file), pixels = original.file.includes('@2x') ? 2 : 1;
              const scale = original.renderScale ?? 1;
              if ((original.x + original.width) * pixels > bitmap.width || (original.y + original.height) * pixels > bitmap.height) {
                throw new Error(`Native atlas frame out of bounds: ${area.id}`);
              }
              
              
              ctx.drawImage(bitmap, original.x * pixels, original.y * pixels, original.width * pixels, original.height * pixels,
                (area.bounds.x - (original.refx ?? 0) * scale - bounds.x) / density,
                (area.bounds.y - (original.refy ?? 0) * scale - bounds.y) / density,
                original.width * scale / density, original.height * scale / density);
            }
            await drawNativeObjectOverlays(ctx, map, bounds, 1 / density, 1 / density, "above", annotationImages);
            
            
            ctx.globalCompositeOperation = 'destination-in';
            ctx.drawImage(fillMask, 0, 0);
            ctx.globalCompositeOperation = 'source-over';
          }
          context.drawImage(sprite, placement.x, placement.y);
          await yieldToBrowser();
        }
        await publish({ name: `${base}.webp`, data: await canvasToBlob(canvas, "image/webp", options.webpEncoder) });
        await publish({ name: `${base}.xml`, data: serializeAtlas(`${base}.webp`, task.page.placements) });
        options.onProgress?.({ phase: "zones", completed: taskIndex + 1, total: layout.length,
          message: t("operation.zoneAtlas", { current: taskIndex + 1, total: layout.length }) });
      }
    } finally { sprite.width = sprite.height = fillMask.width = fillMask.height = 0; }
    if (transformedAnnotations) await publish({ name: `mapannotations${map.mapId}.xml`, data: transformedAnnotations });
  } finally { release(); canvas.width = canvas.height = 0; backdrop.width = backdrop.height = 0; }
  return { files };
}
