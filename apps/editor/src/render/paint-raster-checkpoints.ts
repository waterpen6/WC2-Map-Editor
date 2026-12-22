import type { PaintStroke } from "@wc2/domain";
import { t } from "@wc2/i18n";
import {
  clearPaintBelowBoundaries, createPaintBoundaryPaths, createPaintIconStrokeCursor,
  PaintIconRasterCache, renderPaintIconStrokeCursorChunk, renderPaintStrokes,
  type PaintRenderTransform
} from "@wc2/render-primitives";
import type { PaintRasterScene } from "../workers/paint-raster-protocol";
import { expandPaintRect, PAINT_TILE_GUTTER, PAINT_TILE_PIXELS, paintRectsIntersect, type PaintTileAddress } from "./paint-tile-layout";

const PIXEL_WORK_PER_SLICE = 4 * 1024 * 1024;
const CHECKPOINT_BYTES = 32 * 1024 * 1024;
const MASK_BYTES = 8 * 1024 * 1024;
const SIZE = PAINT_TILE_PIXELS + PAINT_TILE_GUTTER * 2;
let yieldChannel: MessageChannel | null = null;
const yieldCallbacks: Array<() => void> = [];
let interactive = false;
export function setPaintRasterInteractive(value: boolean): void { interactive = value; }
interface Checkpoint { below: OffscreenCanvas | null; above: OffscreenCanvas | null; count: number }

export class PaintRasterCheckpoints {
  private readonly entries = new Map<string, Checkpoint>();
  private visible = new Set<string>();
  private bytes = 0;
  private readonly masks = new Map<string, OffscreenCanvas>();
  private maskGeometry: PaintRasterScene["boundaryGeometry"] = null;
  private maskStyle = "";

  retain(keep: number): void {
    for (const [key, entry] of this.entries) if (entry.count > keep) this.remove(key, entry);
  }

  clear(): void {
    for (const [key, entry] of this.entries) this.remove(key, entry);
    this.visible.clear();
    this.clearMasks();
  }

  get retainedBytes(): number { return this.bytes; }

  async render(scene: PaintRasterScene, tile: PaintTileAddress, images: ReadonlyMap<string, CanvasImageSource>,
    iconCache: PaintIconRasterCache, visibleKeys: readonly string[]): Promise<ImageBitmap> {
    this.visible = new Set(visibleKeys);
    let entry = this.entries.get(tile.key);
    if (!entry) { entry = { below: null, above: null, count: 0 }; this.entries.set(tile.key, entry); }
    this.entries.delete(tile.key); this.entries.set(tile.key, entry);
    const visible = expandPaintRect(tile.bounds, PAINT_TILE_GUTTER / tile.scale);
    const transform: PaintRenderTransform = { scale: tile.scale,
      offsetX: -tile.bounds.x * tile.scale + PAINT_TILE_GUTTER,
      offsetY: -tile.bounds.y * tile.scale + PAINT_TILE_GUTTER, visible };
    try {
      for (let index = entry.count; index < scene.strokes.length; index++) {
        const stroke = scene.strokes[index]!;
        if (!paintRectsIntersect(expandPaintRect(stroke.bounds, stroke.mode === "icon" ? stroke.size * (1 + stroke.iconSizeJitter) : 0), visible)) continue;
        for (const placement of ["below", "above"] as const) {
          if (stroke.mode !== "erase" && (stroke.boundaryPlacement ?? "above") !== placement) continue;
          if (!entry[placement]) {
            if (stroke.mode === "erase") continue;
            entry[placement] = new OffscreenCanvas(SIZE, SIZE);
            this.bytes += SIZE * SIZE * 4;
          }
          const context = entry[placement]!.getContext("2d", { alpha: true });
          if (!context) throw new Error(t("error.paintCheckpointContext"));
          context.save();
          context.beginPath();
          context.rect(transform.offsetX, transform.offsetY, scene.width * tile.scale, scene.height * tile.scale);
          context.clip();
          try { await appendStroke(context, stroke, transform, images, iconCache); }
          finally { context.restore(); }
        }
      }
      entry.count = scene.strokes.length;
      const composite = new OffscreenCanvas(SIZE, SIZE);
      try {
        const context = composite.getContext("2d", { alpha: true });
        if (!context) throw new Error(t("error.paintCheckpointComposite"));
        if (entry.below) {
          context.drawImage(entry.below, 0, 0);
          if (scene.boundaryGeometry) {
            context.globalCompositeOperation = "destination-in";
            context.drawImage(this.boundaryMask(scene, tile, transform), 0, 0);
            context.globalCompositeOperation = "source-over";
          }
        }
        if (entry.above) context.drawImage(entry.above, 0, 0);
        return await createImageBitmap(composite, PAINT_TILE_GUTTER - 2, PAINT_TILE_GUTTER - 2,
          PAINT_TILE_PIXELS + 4, PAINT_TILE_PIXELS + 4, { premultiplyAlpha: "none" });
      } finally { composite.width = 0; composite.height = 0; }
    } catch (error) {
      this.remove(tile.key, entry);
      throw error;
    } finally { this.trim(tile.key); }
  }

  private boundaryMask(scene: PaintRasterScene, tile: PaintTileAddress, transform: PaintRenderTransform): OffscreenCanvas {
    const style = JSON.stringify(scene.boundaryStyle);
    if (this.maskGeometry !== scene.boundaryGeometry || this.maskStyle !== style) {
      this.clearMasks(); this.maskGeometry = scene.boundaryGeometry; this.maskStyle = style;
    }
    const existing = this.masks.get(tile.key);
    if (existing) { this.masks.delete(tile.key); this.masks.set(tile.key, existing); return existing; }
    
    const mask = new OffscreenCanvas(SIZE, SIZE);
    const context = mask.getContext("2d", { alpha: true, willReadFrequently: true });
    if (!context) throw new Error(t("error.paintBoundaryMask"));
    context.fillStyle = "#ffffff"; context.fillRect(0, 0, SIZE, SIZE);
    clearPaintBelowBoundaries(mask, {
      paths: createPaintBoundaryPaths(scene.boundaryGeometry!, transform,
        expandPaintRect(transform.visible, Math.max(scene.boundaryStyle.borderWidth, scene.boundaryStyle.seaBorderWidth,
          scene.boundaryStyle.coastWidth) + 3 / tile.scale)),
      style: scene.boundaryStyle, scale: tile.scale
    });
    this.masks.set(tile.key, mask);
    while (this.masks.size * SIZE * SIZE * 4 > MASK_BYTES) {
      const [key, oldest] = this.masks.entries().next().value!;
      this.masks.delete(key); oldest.width = 0; oldest.height = 0;
    }
    return mask;
  }

  private clearMasks(): void {
    for (const mask of this.masks.values()) { mask.width = 0; mask.height = 0; }
    this.masks.clear(); this.maskGeometry = null; this.maskStyle = "";
  }

  private trim(current: string): void {
    for (const [key, entry] of this.entries) {
      if (this.bytes <= CHECKPOINT_BYTES) return;
      if (key === current || this.visible.has(key)) continue;
      this.remove(key, entry);
    }
    for (const [key, entry] of this.entries) {
      if (this.bytes <= CHECKPOINT_BYTES) return;
      if (key !== current) this.remove(key, entry);
    }
  }

  private remove(key: string, entry: Checkpoint): void {
    this.entries.delete(key);
    for (const canvas of [entry.below, entry.above]) {
      if (!canvas) continue;
      this.bytes -= canvas.width * canvas.height * 4;
      canvas.width = 0; canvas.height = 0;
    }
  }
}

async function appendStroke(context: OffscreenCanvasRenderingContext2D, stroke: PaintStroke,
  transform: PaintRenderTransform, images: ReadonlyMap<string, CanvasImageSource>, cache: PaintIconRasterCache): Promise<void> {
  if (stroke.mode !== "icon") { renderPaintStrokes(context, [stroke], transform, null, images, cache); return; }
  const extent = stroke.size * (1 + stroke.iconSizeJitter) * transform.scale;
  const pixels = Math.max(1, Math.min(SIZE * SIZE, extent * extent * 2));
  const count = Math.max(1, Math.min(1024, Math.floor(PIXEL_WORK_PER_SLICE / pixels)));
  const cursor = createPaintIconStrokeCursor();
  while (!renderPaintIconStrokeCursorChunk(context, stroke, transform, images, cursor, count, cache, 2048).complete) {
    
    await yieldPaintWork();
  }
}

function yieldPaintWork(): Promise<void> {
  if (interactive) return new Promise((resolve) => setTimeout(resolve, 0));
  if (!yieldChannel) {
    yieldChannel = new MessageChannel();
    yieldChannel.port1.onmessage = () => yieldCallbacks.shift()?.();
  }
  
  return new Promise((resolve) => { yieldCallbacks.push(resolve); yieldChannel!.port2.postMessage(null); });
}
