import { imageLayerBounds, type MapDocument } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { canvasToBlob, createCanvas } from "./canvas";
import { createRuntimeTerrainPaths } from "./map-paths";
import { createRuntimeTileBoundaryGeometry, renderMapTile } from "./render-tile";
import {
  decodeCanvasImageTile,
  releaseCanvasImage,
  type EncodedCanvasImage
} from "./image-source";
import { createSerialQueue, forEachConcurrent, throwIfAborted, yieldToBrowser } from "./task-control";
import { createTerrainCanvas } from "./terrain-raster";
import type { RuntimeAssetFile, RuntimeAssetOptions } from "./types";
import { publishRuntimeFile } from "./types";

const TILE_SIZE = 500;
const TILE_INSET = 6;

export async function createBackgroundTiles(
  map: MapDocument,
  visualImages: ReadonlyMap<string, EncodedCanvasImage>,
  annotationImages: ReadonlyMap<string, CanvasImageSource>,
  paperTexture: CanvasImageSource | null,
  options: RuntimeAssetOptions = {}
): Promise<RuntimeAssetFile[]> {
  const textureSize = options.backgroundTextureSize ?? 512;
  if (textureSize !== 512 && textureSize !== 1024) throw new Error("Invalid background texture size");
  const pixelRatio = textureSize === 1024 ? 2 : 1;
  const columns = Math.ceil(map.width / TILE_SIZE);
  const rows = Math.ceil(map.height / TILE_SIZE);
  const total = columns * rows;
  
  
  const tileOrder: number[] = [];
  for (let top = 0; top < rows; top += 4) for (let left = 0; left < columns; left += 4) {
    for (let row = top; row < Math.min(rows, top + 4); row++) {
      for (let column = left; column < Math.min(columns, left + 4); column++) tileOrder.push(row * columns + column);
    }
  }
  const terrain = options.mapPainter ? null : createTerrainCanvas(map);
  const terrainPaths = options.mapPainter ? null : createRuntimeTerrainPaths(map);
  const boundaryGeometry = options.mapPainter ? undefined : createRuntimeTileBoundaryGeometry(map);
  const files: RuntimeAssetFile[] = new Array(total);
  let completed = 0;
  let renderMs = 0;
  const prepare = createSerialQueue();
  const decodeBytes = [...visualImages.values()].reduce((sum, image) => sum + image.width * image.height * 4, 0);
  const canvas = createCanvas(textureSize, textureSize);
  const layerCanvas = createCanvas(textureSize, textureSize);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error(t("error.backgroundCanvas"));
  const overviewScale = Math.min(1, 3072 / map.width, 3072 / map.height,
    Math.sqrt(6_291_456 / (map.width * map.height)));
  const overview = options.onOverview
    ? createCanvas(Math.max(1, Math.floor(map.width * overviewScale)), Math.max(1, Math.floor(map.height * overviewScale)))
    : null;
  const overviewContext = overview?.getContext("2d");
  if (overview && !overviewContext) throw new Error(t("error.backgroundCanvas"));
  if (overviewContext) {
    overviewContext.imageSmoothingEnabled = true;
    overviewContext.imageSmoothingQuality = "high";
  }
  const decodedImages = new Map<EncodedCanvasImage, ImageBitmap>();
  let decodedBytes = 0;
  const releaseDecodedImages = (): void => {
    for (const bitmap of decodedImages.values()) bitmap.close();
    decodedImages.clear();
    decodedBytes = 0;
  };
  try {
    await forEachConcurrent(total, options.webpEncoder
      ? (active) => options.webpEncoder!.prepareConcurrency(textureSize * textureSize * 12, active, decodeBytes)
      : 1, async (taskIndex) => {
      const tileIndex = tileOrder[taskIndex]!;
      const row = Math.floor(tileIndex / columns);
      const column = tileIndex % columns;
      throwIfAborted(options.signal);
      const sourceX = column * TILE_SIZE;
      const sourceY = row * TILE_SIZE;
      const width = Math.min(TILE_SIZE, map.width - sourceX);
      const height = Math.min(TILE_SIZE, map.height - sourceY);
      const bounds = { x: sourceX, y: sourceY, width, height, inset: TILE_INSET, pixelRatio } as const;
      const { encoding } = await prepare(async () => {
        throwIfAborted(options.signal);
        await options.webpEncoder?.checkpoint(() => {
          canvas.width = textureSize;
          layerCanvas.width = textureSize;
          releaseDecodedImages();
        });
        const tileImages = new Map<string, CanvasImageSource>();
        try {
          for (const [id, image] of visualImages) {
            throwIfAborted(options.signal);
            let decoded = decodedImages.get(image);
            const bytes = image.width * image.height * 4;
            if (!decoded && typeof createImageBitmap === "function" && decodedBytes + bytes <= 64 * 1024 * 1024) {
              
              
              decoded = await createImageBitmap(image.blob);
              decodedImages.set(image, decoded);
              decodedBytes += bytes;
            }
            const layer = map.visualLayers.find(layer => layer.id === id);
            const rect = layer?.kind === "image" ? imageLayerBounds(layer, map) : { x: 0, y: 0, width: map.width, height: map.height };
            tileImages.set(id, await decodeCanvasImageTile(image, rect.width, rect.height,
              { ...bounds, x: bounds.x - rect.x, y: bounds.y - rect.y }, decoded));
          }
          context.reset();
          await options.mapPainter?.prepare?.(bounds);
          const renderStarted = performance.now();
          renderMapTile(
            context,
            map,
            bounds,
            tileImages,
            terrain,
            annotationImages,
            terrainPaths,
            paperTexture,
            boundaryGeometry,
            true,
            options.mapPainter,
            layerCanvas
          );
          renderMs += performance.now() - renderStarted;
          if (overview && overviewContext) {
            const left = Math.round(sourceX * overview.width / map.width);
            const top = Math.round(sourceY * overview.height / map.height);
            const right = Math.round((sourceX + width) * overview.width / map.width);
            const bottom = Math.round((sourceY + height) * overview.height / map.height);
            overviewContext.drawImage(canvas, TILE_INSET * pixelRatio, TILE_INSET * pixelRatio,
              width * pixelRatio, height * pixelRatio, left, top, right - left, bottom - top);
          }
        } finally {
          for (const image of tileImages.values()) releaseCanvasImage(image);
        }
        
        return { encoding: canvasToBlob(canvas, "image/webp", options.webpEncoder) };
      });
      files[tileIndex] = {
        name: `map${map.mapId}_${tileIndex + 1}${pixelRatio === 2 ? "@2x" : ""}.webp`,
        data: await encoding
      };
      throwIfAborted(options.signal);
      await publishRuntimeFile(files[tileIndex]!, options);
      completed += 1;
      options.onProgress?.({
        phase: "background",
        renderMs,
        ...(options.webpEncoder ? { scheduler: options.webpEncoder.diagnostics } : {}),
        concurrency: options.webpEncoder?.concurrency ?? 1,
        recoveryCount: options.webpEncoder?.recoveryCount ?? 0,
        ...(options.webpEncoder?.lastRecoveryError ? { recoveryError: options.webpEncoder.lastRecoveryError } : {}),
        completed,
        total,
        message: t("operation.backgroundTile", { current: completed, total })
      });
      if (completed % 2 === 0) await yieldToBrowser();
    }, options.webpEncoder?.recover);
    if (overview) {
      throwIfAborted(options.signal);
      await options.onOverview?.(await canvasToBlob(overview, "image/webp", options.webpEncoder));
    }
  } finally {
    releaseDecodedImages();
    canvas.width = 0;
    canvas.height = 0;
    layerCanvas.width = layerCanvas.height = 0;
    if (overview) overview.width = overview.height = 0;
    if (terrain) {
      terrain.width = 0;
      terrain.height = 0;
    }
  }
  return files;
}
