import type { PaintStroke, Rect } from "@wc2/domain";
import { t } from "@wc2/i18n";
import type { PaintRasterScene, PaintTileContent } from "@/workers/paint-raster-protocol";
import { PaintRasterWorkerClient } from "./paint-raster-worker-client";
import { schedulePaintUpload, schedulePaintWork } from "./paint-render-scheduler";
import { PaintWebglCompositor, type PaintGpuTile, type PaintTextureViewport } from "./paint-webgl-compositor";
import {
  expandPaintRect, PAINT_TILE_GUTTER, PAINT_TILE_PIXELS, paintOverviewLevel, paintRectsIntersect,
  paintTileLevel, paintTilesInRect, type PaintTileAddress
} from "./paint-tile-layout";

export type PaintSceneInput = Omit<PaintRasterScene, "version">;
interface CachedTile { gpu: PaintGpuTile; version: number; used: number; backdropCoverage: Rect | null }
const CACHE_BYTES = 48 * 1024 * 1024;
const MAX_TILE_RECORDS = 256;
const MAX_PENDING_UPLOADS = 4;
const TOTAL_CACHE_BYTES = 128 * 1024 * 1024;
const activeRenderers = new Set<PaintTileRenderer>();
const pointIds = new WeakMap<object, number>();
let nextPointId = 0;

export class PaintTileRenderer {
  private readonly worker = new PaintRasterWorkerClient();
  private readonly compositor: PaintWebglCompositor;
  private readonly tiles = new Map<string, CachedTile>();
  private readonly staged = new Map<string, CachedTile>();
  private readonly requested = new Set<string>();
  private scene: PaintRasterScene | null = null;
  private images: ReadonlyMap<string, CanvasImageSource> = new Map();
  private keys: string[] = [];
  private viewport: PaintTextureViewport | null = null;
  private visible: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private desired: PaintTileAddress[] = [];
  private queue: PaintTileAddress[] = [];
  private workerVersion = -1;
  private version = 0;
  private failedVersion = -1;
  private busy = false;
  private disposed = false;
  private pendingUploads = 0;
  private holdPresentation = false;
  private progressivePreview = false;
  private clock = 0;
  private completedTiles = 0;
  private uploadedBytes = 0;
  private sceneUpdates = 0;
  private completedScenes = 0;
  private lastPresented = -1;
  private visiblePresentationRevision = 0;
  private lastVisiblePresentationRevision = -1;
  private coverage: Rect[] = [];

  get currentCoverage(): readonly Rect[] { return this.coverage; }

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly changed: () => void,
    private readonly presented: () => void,
    private readonly captureBackdrop: (tile: PaintTileAddress) => Promise<ImageBitmap | null>
  ) {
    const compositor = PaintWebglCompositor.create(canvas);
    if (!compositor) throw new Error(t("error.paintWebglUnavailable"));
    this.compositor = compositor;
  }

  updateScene(input: PaintSceneInput, images: ReadonlyMap<string, CanvasImageSource>, backdropChanged = false): void {
    const keys = input.strokes.map(strokeKey);
    const previous = this.scene;
    const boundaryChanged = previous?.boundaryGeometry !== input.boundaryGeometry
      || JSON.stringify(previous?.boundaryStyle) !== JSON.stringify(input.boundaryStyle);
    const imagesChanged = input.strokes.some((stroke) => stroke.iconAssetId
      && this.images.get(stroke.iconAssetId) !== images.get(stroke.iconAssetId));
    const dimensionsChanged = !previous || previous.width !== input.width || previous.height !== input.height;
    const strokesChanged = keys.length !== this.keys.length || keys.some((key, index) => key !== this.keys[index]);
    const filtered = input.strokes.some(isFilter);
    const full = dimensionsChanged || imagesChanged
      || boundaryChanged && input.strokes.some((stroke) => stroke.boundaryPlacement === "below")
      || filtered && (strokesChanged || backdropChanged);
    if (!full && !strokesChanged) return;
    const dirty: Rect[] = [];
    if (!full) {
      for (let index = 0; index < Math.max(keys.length, this.keys.length); index += 1) {
        if (keys[index] === this.keys[index]) continue;
        for (const stroke of [input.strokes[index], previous?.strokes[index]]) {
          if (stroke) dirty.push(expandPaintRect(stroke.bounds, stroke.size * (1 + stroke.iconSizeJitter)));
        }
      }
    }
    this.version += 1;
    this.sceneUpdates += 1;
    this.scene = { ...input, strokes: [...input.strokes], version: this.version };
    this.images = new Map(input.strokes.flatMap((stroke) => {
      const image = stroke.iconAssetId ? images.get(stroke.iconAssetId) : null;
      return image ? [[stroke.iconAssetId!, image] as const] : [];
    }));
    this.keys = keys;
    this.failedVersion = -1;
    for (const entry of this.staged.values()) this.compositor.releaseTile(entry.gpu);
    this.staged.clear();
    for (const entry of this.tiles.values()) {
      if (!full && !dirty.some((rect) => paintRectsIntersect(rect,
        expandPaintRect(entry.gpu.address.bounds, PAINT_TILE_GUTTER / entry.gpu.address.scale)))) entry.version = this.version;
    }
    this.changed();
  }

  render(viewport: PaintTextureViewport, holdPresentation: boolean, progressivePreview = false): void {
    if (this.disposed || !this.scene) return;
    activeRenderers.add(this);
    this.viewport = viewport;
    this.worker.setInteractive(viewport.interactive ?? false);
    this.holdPresentation = holdPresentation;
    this.progressivePreview = progressivePreview;
    this.visible = { x: -viewport.pan.x / viewport.zoom, y: -viewport.pan.y / viewport.zoom,
      width: viewport.width / viewport.zoom, height: viewport.height / viewport.zoom };
    const memoryLevel = Math.floor(Math.log2(Math.sqrt(this.cacheBudget / 8
      / Math.max(1e-12, this.visible.width * this.visible.height))));
    const level = Math.min(paintTileLevel(viewport.pixelRatio * viewport.zoom), Math.max(-24, memoryLevel));
    this.desired = paintTilesInRect(this.visible, level, this.scene.width, this.scene.height);
    this.rebuildQueue(level);
    const ready = this.desired.every((tile) => this.isCurrent(tile.key));
    if (!holdPresentation || ready || progressivePreview) this.promoteStaged();
    if (ready && (this.lastPresented !== this.version || this.lastVisiblePresentationRevision !== this.visiblePresentationRevision)) {
      if (this.lastPresented !== this.version) this.completedScenes += 1;
      this.lastPresented = this.version;
      this.lastVisiblePresentationRevision = this.visiblePresentationRevision;
      this.presented();
    }
    const visibleTiles = [...this.tiles.values()]
      .filter((entry) => paintRectsIntersect(entry.gpu.address.bounds, this.visible)
        && !(holdPresentation && !ready && !progressivePreview && entry.version === this.version && entry.gpu.address.level < level)
        && (!ready || entry.version === this.version && entry.gpu.address.level >= level))
      .sort((a, b) => a.version - b.version || a.gpu.address.level - b.gpu.address.level);
    for (const entry of visibleTiles) entry.used = ++this.clock;
    this.coverage = visibleTiles.filter((entry) => entry.version === this.version)
      .map((entry) => clipped(entry.gpu.address.bounds, this.visible));
    const rendered = this.compositor.render(this.canvas, visibleTiles.map((entry) => entry.gpu), viewport);
    this.canvas.style.visibility = rendered ? "visible" : "hidden";
    this.canvas.style.transform = "none";
    this.canvas.dataset.paintBaseRebuildPending = String(!ready);
    this.canvas.dataset.paintBasePresentationPending = String(this.pendingUploads > 0);
    this.canvas.dataset.paintBaseRebuildCount = String(this.completedScenes);
    this.canvas.dataset.paintBaseRebuildStartCount = String(this.sceneUpdates);
    this.canvas.dataset.paintBaseRebuildCancelCount = "0";
    this.canvas.dataset.paintTileCount = String(this.tiles.size);
    this.canvas.dataset.paintTileCompletedCount = String(this.completedTiles);
    this.canvas.dataset.paintTileUploadBytes = String(this.uploadedBytes);
    this.canvas.dataset.paintBaseCoversViewport = String(this.desired.every((tile) =>
      coveredByTiles(clipped(tile.bounds, this.visible), visibleTiles)));
    this.canvas.dataset.paintBackend = visibleTiles.some((entry) => entry.gpu.batches.length > 0)
      ? "retained-icons-and-tiles" : "worker-tiles";
    this.canvas.dataset.paintTileResidentBytes = String([...this.tiles.values(), ...this.staged.values()]
      .reduce((sum, entry) => sum + entry.gpu.bytes, 0));
    this.trim();
    this.pump();
  }

  private isCurrent(key: string): boolean {
    const entry = this.staged.get(key) ?? this.tiles.get(key);
    return entry?.version === this.version && (!entry.backdropCoverage
      || contains(entry.backdropCoverage, clipped(entry.gpu.address.bounds, this.visible)));
  }

  private rebuildQueue(level: number): void {
    const scene = this.scene!;
    const filtered = scene.strokes.some(isFilter);
    const overviewLevel = Math.min(level, paintOverviewLevel(scene.width, scene.height));
    const overview = filtered ? [] : paintTilesInRect(
      { x: 0, y: 0, width: scene.width, height: scene.height }, overviewLevel, scene.width, scene.height);
    const centerX = this.visible.x + this.visible.width / 2;
    const centerY = this.visible.y + this.visible.height / 2;
    const byDistance = (a: PaintTileAddress, b: PaintTileAddress) =>
      Math.hypot(a.bounds.x + a.bounds.width / 2 - centerX, a.bounds.y + a.bounds.height / 2 - centerY)
      - Math.hypot(b.bounds.x + b.bounds.width / 2 - centerX, b.bounds.y + b.bounds.height / 2 - centerY);
    const visibleOverview = overview.filter((tile) => paintRectsIntersect(tile.bounds, this.visible));
    const cacheBytes = [...this.tiles.values(), ...this.staged.values()].reduce((sum, entry) => sum + entry.gpu.bytes, 0);
    const prefetch = filtered || cacheBytes > this.cacheBudget * 0.7 ? [] : paintTilesInRect(expandPaintRect(this.visible,
      PAINT_TILE_PIXELS / 2 ** level * 0.5), level, scene.width, scene.height);
    const nextLevel = filtered || level >= 5 || cacheBytes > this.cacheBudget * 0.5 ? [] : paintTilesInRect({
      x: centerX - this.visible.width / 4, y: centerY - this.visible.height / 4,
      width: this.visible.width / 2, height: this.visible.height / 2
    }, level + 1, scene.width, scene.height).sort(byDistance).slice(0, 4);
    const ordered = [...[...this.desired].sort(byDistance), ...visibleOverview.sort(byDistance),
      ...overview.sort(byDistance), ...prefetch.sort(byDistance), ...nextLevel];
    const unique = new Map(ordered.map((tile) => [tile.key, tile]));
    this.queue = [...unique.values()].filter((tile) => !this.isCurrent(tile.key)
      && !this.requested.has(`${this.version}:${tile.key}`));
  }

  private pump(): void {
    if (this.disposed || this.busy || this.failedVersion === this.version
      || this.pendingUploads >= MAX_PENDING_UPLOADS || !this.viewport || this.queue.length === 0) return;
    this.busy = true;
    schedulePaintWork(() => this.queue[0] && paintRectsIntersect(this.queue[0].bounds, this.visible) ? 0 : 1, async () => {
      let requestKey = "";
      const scene = this.scene;
      try {
        if (this.disposed || !scene || !this.viewport) return;
        const images = this.images;
        if (this.workerVersion !== scene.version) {
          await this.worker.setScene(scene, images);
          this.workerVersion = scene.version;
        }
        if (this.disposed || scene !== this.scene) return;
        const address = this.queue.shift();
        if (!address) return;
        requestKey = `${scene.version}:${address.key}`;
        this.requested.add(requestKey);
        const backdropCoverage = scene.strokes.some(isFilter) ? { ...this.visible } : null;
        const backdrop = backdropCoverage ? await this.captureBackdrop(address) : null;
        if (this.disposed || scene !== this.scene) { backdrop?.close(); return; }
        const content = await this.worker.renderTile(scene.version, address, backdrop, this.desired.map((tile) => tile.key));
        if (this.disposed || scene !== this.scene) { closeContent(content); return; }
        this.pendingUploads += 1;
        const uploadKey = requestKey;
        requestKey = "";
        schedulePaintUpload(() => {
          try {
            if (this.disposed || scene !== this.scene || !this.viewport) return;
            const gpu = this.compositor.upload(address, content, images);
            this.completedTiles += 1;
            if (this.desired.some((tile) => tile.key === address.key)) this.visiblePresentationRevision += 1;
            this.uploadedBytes += gpu.bytes;
            const previous = this.staged.get(address.key);
            if (previous) this.compositor.releaseTile(previous.gpu);
            this.staged.set(address.key, { gpu, version: scene.version, used: ++this.clock, backdropCoverage });
            if (!this.holdPresentation || this.progressivePreview) this.promoteStaged();
            delete this.canvas.dataset.paintRasterError;
            this.changed();
          } catch (error) { this.fail(scene.version, error); }
          finally {
            closeContent(content);
            this.pendingUploads -= 1;
            this.requested.delete(uploadKey);
            this.pump();
          }
        });
      } catch (error) { if (!this.disposed && this.viewport && scene === this.scene) this.fail(scene!.version, error); }
      finally {
        if (requestKey) this.requested.delete(requestKey);
        this.busy = false;
        this.pump();
      }
    });
  }

  private promoteStaged(): void {
    for (const [key, entry] of this.staged) {
      const old = this.tiles.get(key);
      if (old) this.compositor.releaseTile(old.gpu);
      this.tiles.set(key, entry);
    }
    this.staged.clear();
  }

  private trim(): void {
    let bytes = [...this.tiles.values(), ...this.staged.values()].reduce((sum, entry) => sum + entry.gpu.bytes, 0);
    const protectedKeys = new Set(this.desired.map((tile) => tile.key));
    const overview = this.scene ? paintOverviewLevel(this.scene.width, this.scene.height) : 0;
    const candidates = [...this.tiles.entries()].sort(([, a], [, b]) => a.used - b.used);
    for (const [key, entry] of candidates) {
      if (bytes <= this.cacheBudget && this.tiles.size <= MAX_TILE_RECORDS) break;
      if (protectedKeys.has(key) || entry.gpu.address.level === overview && entry.version === this.version) continue;
      this.tiles.delete(key);
      this.compositor.releaseTile(entry.gpu);
      bytes -= entry.gpu.bytes;
    }
  }

  private fail(version: number, error: unknown): void {
    this.failedVersion = version;
    this.canvas.dataset.paintRasterError = error instanceof Error ? error.message : String(error);
    console.error(t("error.paintTileUpdate"), error);
    this.changed();
  }

  private get cacheBudget(): number {
    return Math.min(CACHE_BYTES, TOTAL_CACHE_BYTES / Math.max(1, activeRenderers.size));
  }

  pause(): void {
    activeRenderers.delete(this);
    this.viewport = null;
    this.queue = [];
    this.worker.dispose();
    this.requested.clear();
    this.workerVersion = -1;
    this.coverage = [];
    for (const entry of [...this.tiles.values(), ...this.staged.values()]) this.compositor.releaseTile(entry.gpu);
    this.tiles.clear(); this.staged.clear();
    this.canvas.width = 1; this.canvas.height = 1;
  }

  dispose(): void {
    this.disposed = true;
    this.pause();
    for (const entry of [...this.tiles.values(), ...this.staged.values()]) this.compositor.releaseTile(entry.gpu);
    this.tiles.clear();
    this.staged.clear();
    this.compositor.dispose();
    this.queue = [];
  }
}

function strokeKey(stroke: PaintStroke): string {
  
  let identity = pointIds.get(stroke.points);
  if (identity === undefined) { identity = ++nextPointId; pointIds.set(stroke.points, identity); }
  return JSON.stringify({ ...stroke, points: [identity, stroke.points.length] });
}

function isFilter(stroke: PaintStroke): boolean { return stroke.mode === "blur" || stroke.mode === "sharpen"; }
function closeContent(content: PaintTileContent): void { if (content.kind === "raster") content.bitmap.close(); }
function contains(a: Rect, b: Rect): boolean {
  return a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height;
}
function clipped(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) };
}

function coveredByTiles(rect: Rect, tiles: readonly CachedTile[]): boolean {
  if (tiles.some((entry) => contains(entry.gpu.address.bounds, rect))) return true;
  
  let gaps = [rect];
  for (const entry of tiles) {
    const cover = entry.gpu.address.bounds;
    const next: Rect[] = [];
    for (const gap of gaps) {
      if (!paintRectsIntersect(cover, gap)) { next.push(gap); continue; }
      const overlap = clipped(cover, gap);
      const right = gap.x + gap.width, bottom = gap.y + gap.height;
      if (gap.x < overlap.x) next.push({ x: gap.x, y: gap.y, width: overlap.x - gap.x, height: gap.height });
      if (right > overlap.x + overlap.width) next.push({ x: overlap.x + overlap.width, y: gap.y,
        width: right - overlap.x - overlap.width, height: gap.height });
      if (gap.y < overlap.y) next.push({ x: overlap.x, y: gap.y, width: overlap.width, height: overlap.y - gap.y });
      if (bottom > overlap.y + overlap.height) next.push({ x: overlap.x, y: overlap.y + overlap.height,
        width: overlap.width, height: bottom - overlap.y - overlap.height });
    }
    gaps = next;
    if (gaps.length === 0) return true;
  }
  return false;
}
