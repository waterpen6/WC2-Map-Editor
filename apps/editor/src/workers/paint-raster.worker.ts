import {
  createPaintBoundaryPaths, createPaintIconStrokeCursor, PaintIconRasterCache,
  renderPaintLayerStrokes, visitPaintIconStrokeRenderInstances,
  type PaintRenderTransform
} from "@wc2/render-primitives";
import { setLocale, t } from "@wc2/i18n";
import { expandPaintRect, PAINT_TILE_GUTTER, PAINT_TILE_PIXELS, paintRectsIntersect } from "../render/paint-tile-layout";
import type { PaintTileAddress } from "../render/paint-tile-layout";
import { applyPaintScenePatch } from "../render/paint-scene-patch";
import { PaintRasterCheckpoints, setPaintRasterInteractive } from "../render/paint-raster-checkpoints";
import type {
  PaintIconTileBatch, PaintRasterRequest, PaintRasterResponse, PaintRasterScene, PaintTileContent
} from "./paint-raster-protocol";

interface WorkerContext {
  onmessage: ((event: MessageEvent<PaintRasterRequest>) => void) | null;
  postMessage(message: PaintRasterResponse, transfer?: Transferable[]): void;
}

const worker = self as unknown as WorkerContext;
let scene: PaintRasterScene | null = null;
let images = new Map<string, ImageBitmap>();
const iconCache = new PaintIconRasterCache();
const checkpoints = new PaintRasterCheckpoints();
const MAX_ICON_TILE_INSTANCES = 1024;
const MAX_ICON_TILE_PIXELS = PAINT_TILE_PIXELS * PAINT_TILE_PIXELS * 2;

worker.onmessage = (event) => { void handle(event.data); };

async function handle(request: PaintRasterRequest): Promise<void> {
  setLocale(request.locale);
  try {
    if (request.type === "interaction") { setPaintRasterInteractive(request.active); return; }
    if (request.type === "scene") {
      if (!scene || scene.width !== request.patch.width || scene.height !== request.patch.height
        || request.images.length || request.removedImages.length) checkpoints.clear();
      else checkpoints.retain(request.patch.keep);
      for (const id of request.removedImages) { images.get(id)?.close(); images.delete(id); }
      for (const [id, image] of request.images) { images.get(id)?.close(); images.set(id, image); }
      if (request.images.length || request.removedImages.length) iconCache.clear();
      scene = applyPaintScenePatch(scene, request.patch);
      worker.postMessage({ requestId: request.requestId, ok: true, content: null });
      return;
    }
    if (!scene || scene.version !== request.version) throw new Error(t("error.paintSceneVersion"));
    const content = await renderTile(scene, request.tile, request.backdrop, request.visibleKeys);
    const transfer: Transferable[] = content.kind === "raster"
      ? [content.bitmap]
      : content.batches.map((batch) => batch.instances.buffer as ArrayBuffer);
    worker.postMessage({ requestId: request.requestId, ok: true, content }, transfer);
  } catch (error) {
    worker.postMessage({ requestId: request.requestId, ok: false,
      message: error instanceof Error ? error.message : t("error.paintTileRender") });
  } finally {
    if (request.type === "tile") request.backdrop?.close();
  }
}

async function renderTile(current: PaintRasterScene, tile: PaintTileAddress, backdrop: ImageBitmap | null, visibleKeys: string[]): Promise<PaintTileContent> {
  const padding = PAINT_TILE_GUTTER;
  const visible = expandPaintRect(tile.bounds, padding / tile.scale);
  const strokes = current.strokes.filter((stroke) => paintRectsIntersect(expandPaintRect(stroke.bounds,
    stroke.mode === "icon" ? stroke.size * (1 + stroke.iconSizeJitter) : 0), visible));
  const transform: PaintRenderTransform = {
    scale: tile.scale, offsetX: -tile.bounds.x * tile.scale + padding,
    offsetY: -tile.bounds.y * tile.scale + padding, visible
  };
  if (strokes.every((stroke) => stroke.mode === "icon" && stroke.boundaryPlacement !== "below")) {
    const batches = renderIconBatches(strokes, transform);
    if (batches) return { kind: "icons", batches };
  }
  if (!current.strokes.some((stroke) => stroke.mode === "blur" || stroke.mode === "sharpen")) {
    return { kind: "raster", bitmap: await checkpoints.render(current, tile, images, iconCache, visibleKeys) };
  }
  const size = PAINT_TILE_PIXELS + padding * 2;
  const canvas = new OffscreenCanvas(size, size);
  const context = canvas.getContext("2d", { alpha: true });
  if (!context) throw new Error(t("error.paintTileCanvas"));
  const boundaryMask = current.boundaryGeometry ? {
    paths: createPaintBoundaryPaths(current.boundaryGeometry, transform,
      expandPaintRect(visible, Math.max(current.boundaryStyle.borderWidth,
        current.boundaryStyle.seaBorderWidth, current.boundaryStyle.coastWidth) + 3 / tile.scale)),
    style: current.boundaryStyle, scale: tile.scale
  } : null;
  context.save();
  context.beginPath();
  context.rect(transform.offsetX, transform.offsetY, current.width * tile.scale, current.height * tile.scale);
  context.clip();
  renderPaintLayerStrokes(context, strokes, transform, backdrop, boundaryMask, images, iconCache);
  context.restore();
  const bitmap = await createImageBitmap(canvas, padding - 2, padding - 2,
    PAINT_TILE_PIXELS + 4, PAINT_TILE_PIXELS + 4, { premultiplyAlpha: "none" });
  canvas.width = 0;
  canvas.height = 0;
  return { kind: "raster", bitmap };
}

function renderIconBatches(strokes: PaintRasterScene["strokes"], transform: PaintRenderTransform): PaintIconTileBatch[] | null {
  const batches: Array<Omit<PaintIconTileBatch, "instances"> & { values: number[] }> = [];
  let count = 0;
  let pixels = 0;
  for (const stroke of strokes) {
    const image = stroke.iconAssetId ? images.get(stroke.iconAssetId) : null;
    if (!image) continue;
    const longest = Math.max(image.width, image.height);
    let batch = batches.at(-1);
    if (!batch || batch.assetId !== stroke.iconAssetId || batch.color !== stroke.color
      || batch.tintMode !== stroke.iconTintMode || batch.opacity !== stroke.opacity) {
      batch = { assetId: stroke.iconAssetId!, color: stroke.color, tintMode: stroke.iconTintMode,
        opacity: stroke.opacity, values: [] };
      batches.push(batch);
    }
    const values = batch.values;
    const cursor = createPaintIconStrokeCursor();
    visitPaintIconStrokeRenderInstances(stroke, transform, cursor,
      image.width / longest, image.height / longest, (instance) => {
        values.push(instance.x - PAINT_TILE_GUTTER, instance.y - PAINT_TILE_GUTTER, instance.width, instance.height, instance.angle);
        count += 1;
        pixels += instance.width * instance.height * 2;
        return count <= MAX_ICON_TILE_INSTANCES && pixels <= MAX_ICON_TILE_PIXELS;
      }, true);
    
    if (count > MAX_ICON_TILE_INSTANCES || pixels > MAX_ICON_TILE_PIXELS) return null;
  }
  return batches.map(({ values, ...batch }) => ({ ...batch, instances: new Float32Array(values) }));
}
