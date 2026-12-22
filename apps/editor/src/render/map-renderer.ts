import type { AreaEffectOverride, MapDocument, Point, Rect } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { nativeAreaFillRevision } from "@wc2/render-primitives";
import { MapLayerCache } from "./map-layer-cache";
import type { PreparedBoundaryGeometry } from "./boundary-instance-geometry";
import { renderPixelRatio } from "./render-pixel-ratio";
import { memoryBudget } from "../services/memory-budget";

const SURFACE_CACHE_VIEWPORT_COVERAGE = 2.25;
const SURFACE_CACHE_MAX_PIXELS = 2 * 1024 * 1024;

export interface RenderFrame {
  nativeVisualsActive?: boolean;
  map: MapDocument;
  zoom: number;
  pan: Point;
  viewport: { width: number; height: number };
  geometryRevision: number;
  terrainRevision: number;
  appearanceRevision: number;
  appearanceInteractive: boolean;
  viewportInteractive: boolean;
  zoomInteractive: boolean;
  effectsRevision: number;
  effectPreviewRevision: number;
  effectOverride: AreaEffectOverride | null;
  effectsInteractive: boolean;
  selectionRevision: number;
  selection: readonly number[];
  showAllAreaIds: boolean;
  paperTexture: CanvasImageSource | null;
  oceanTexture: CanvasImageSource | null;
  boundaryGeometry: PreparedBoundaryGeometry | null;
  boundaryGeometryPending: boolean;
  geometryDirtyRegion?: { mapUid: string; revision: number; bounds: Rect; rasterBounds?: Rect } | null;
}

export class MapRenderer {
  private readonly cache: MapLayerCache;
  private renderSurface: OffscreenCanvas | null = null;
  private renderDuration = 0;
  private effectRenderDuration = 0;
  private terrainReady = false;
  private renderedViewportKey = "";
  private renderedTransform: {
    mapUid: string;
    zoom: number;
    pan: Point;
    viewport: { width: number; height: number };
    pixelRatio: number;
    width: number;
    height: number;
    contentKey: string;
    paperTexture: CanvasImageSource | null;
    oceanTexture: CanvasImageSource | null;
    boundaryGeometry: PreparedBoundaryGeometry | null;
  } | null = null;

  constructor(requestDraw?: () => void) {
    this.cache = new MapLayerCache(requestDraw);
  }

  render(canvas: HTMLCanvasElement, frame: RenderFrame): void {
    const startedAt = performance.now();
    
    if (this.renderedTransform?.mapUid === frame.map.uid) this.positionSurface(canvas, frame);
    else canvas.style.visibility = "hidden";
    const geometryReady = frame.boundaryGeometry?.mapUid === frame.map.uid &&
      frame.boundaryGeometry.revision === frame.geometryRevision && frame.boundaryGeometry.terrainCoast;
    if (frame.map.layers.terrain && !frame.nativeVisualsActive &&
      (frame.boundaryGeometryPending || !geometryReady) && this.renderedTransform?.mapUid === frame.map.uid) {
      if (!this.surfaceCoversViewport(this.renderedTransform, frame)) this.renderRetainedViewport(canvas, frame);
      this.terrainReady = false;
      this.renderDuration = performance.now() - startedAt;
      return;
    }
    const contentKey = this.surfaceContentKey(frame);
    if (this.canReuseSurface(canvas, frame, contentKey)) {
      this.positionSurface(canvas, frame);
      this.renderDuration = performance.now() - startedAt;
      return;
    }
    const surfaceFrame = this.surfaceCacheFrame(frame);
    const dpr = renderPixelRatio(
      surfaceFrame.viewport.width,
      surfaceFrame.viewport.height,
      frame.nativeVisualsActive ? memoryBudget().surfacePixels : SURFACE_CACHE_MAX_PIXELS
    );
    const targetWidth = Math.round(surfaceFrame.viewport.width * dpr);
    const targetHeight = Math.round(surfaceFrame.viewport.height * dpr);
    const viewportKey = [
      surfaceFrame.map.uid,
      surfaceFrame.zoom,
      surfaceFrame.pan.x,
      surfaceFrame.pan.y,
      targetWidth,
      targetHeight
    ].join(":");
    if (
      surfaceFrame.boundaryGeometryPending &&
      this.terrainReady &&
      this.renderedViewportKey === viewportKey &&
      canvas.width === targetWidth &&
      canvas.height === targetHeight
    ) {
      this.renderDuration = performance.now() - startedAt;
      return;
    }
    if (!this.renderSurface || this.renderSurface.width !== targetWidth || this.renderSurface.height !== targetHeight) {
      if (this.renderSurface) this.renderSurface.width = this.renderSurface.height = 0;
      this.renderSurface = new OffscreenCanvas(targetWidth, targetHeight);
    }
    const offscreenContext = this.renderSurface.getContext("2d", { alpha: true });
    if (!offscreenContext) throw new Error(t("error.imageCanvas"));
    const context = offscreenContext as unknown as CanvasRenderingContext2D;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.clearRect(0, 0, surfaceFrame.viewport.width, surfaceFrame.viewport.height);
    context.save();
    context.translate(surfaceFrame.pan.x, surfaceFrame.pan.y);
    context.scale(surfaceFrame.zoom, surfaceFrame.zoom);
    this.terrainReady = this.drawMap(context, surfaceFrame);
    context.restore();
    if (this.terrainReady) this.renderedViewportKey = viewportKey;
    if (this.terrainReady) {
      if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
        canvas.width = targetWidth;
        canvas.height = targetHeight;
      }
      const display = canvas.getContext("bitmaprenderer");
      if (!display) {
        this.terrainReady = false;
        this.renderDuration = performance.now() - startedAt;
        throw new Error(t("error.imageCanvas"));
      }
      display.transferFromImageBitmap(this.renderSurface.transferToImageBitmap());
      this.renderedTransform = {
        mapUid: frame.map.uid,
        zoom: surfaceFrame.zoom,
        pan: { ...surfaceFrame.pan },
        viewport: { ...surfaceFrame.viewport },
        pixelRatio: dpr,
        width: targetWidth,
        height: targetHeight,
        contentKey,
        paperTexture: frame.paperTexture,
        oceanTexture: frame.oceanTexture,
        boundaryGeometry: frame.boundaryGeometry
      };
      this.positionSurface(canvas, frame);
    }
    this.renderDuration = performance.now() - startedAt;
  }

  private renderRetainedViewport(canvas: HTMLCanvasElement, frame: RenderFrame): void {
    const previous = this.renderedTransform;
    if (!previous) return;
    const retainedFrame = this.surfaceCacheFrame(frame);
    const pixelRatio = renderPixelRatio(retainedFrame.viewport.width, retainedFrame.viewport.height, SURFACE_CACHE_MAX_PIXELS);
    const width = Math.round(retainedFrame.viewport.width * pixelRatio);
    const height = Math.round(retainedFrame.viewport.height * pixelRatio);
    if (!this.renderSurface || this.renderSurface.width !== width || this.renderSurface.height !== height) {
      if (this.renderSurface) this.renderSurface.width = this.renderSurface.height = 0;
      this.renderSurface = new OffscreenCanvas(width, height);
    }
    const context = this.renderSurface.getContext("2d", { alpha: true });
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    context.setTransform(pixelRatio * frame.zoom, 0, 0, pixelRatio * frame.zoom,
      pixelRatio * retainedFrame.pan.x, pixelRatio * retainedFrame.pan.y);
    if (!this.cache.drawRetainedTerrain(context as unknown as CanvasRenderingContext2D,
      frame.map, frame.zoom, this.visibleRect(retainedFrame, 0))) return;
    const display = canvas.getContext("bitmaprenderer");
    if (!display) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    display.transferFromImageBitmap(this.renderSurface.transferToImageBitmap());
    this.renderedTransform = { ...previous, zoom: frame.zoom, pan: { ...retainedFrame.pan },
      viewport: { ...retainedFrame.viewport }, pixelRatio, width, height };
    this.positionSurface(canvas, frame);
  }

  renderEffectPreview(canvas: HTMLCanvasElement, frame: RenderFrame): boolean {
    const startedAt = performance.now();
    this.render(canvas, frame);
    this.effectRenderDuration = performance.now() - startedAt;
    return this.terrainReady;
  }

  invalidate(): void {
    this.cache.invalidate();
    this.terrainReady = false;
    this.renderedViewportKey = "";
    this.renderedTransform = null;
    if (this.renderSurface) {
      this.renderSurface.width = 1;
      this.renderSurface.height = 1;
      this.renderSurface = null;
    }
  }

  get effectsBackend(): "none" | "webgl2" | "cpu" {
    return this.cache.effectsBackend;
  }

  get effectsDiagnostic(): string {
    return this.cache.effectsDiagnostic;
  }

  get effectPreviewCanvas(): HTMLCanvasElement | null {
    return this.cache.effectPreviewCanvas;
  }

  get lastRenderDuration(): number {
    return this.renderDuration;
  }

  get lastEffectRenderDuration(): number {
    return this.effectRenderDuration;
  }

  get isTerrainReady(): boolean {
    return this.terrainReady;
  }

  private drawMap(context: CanvasRenderingContext2D, frame: RenderFrame): boolean {
    const { map } = frame;
    let terrainReady = true;
    const visible = this.visibleRect(frame, map.gridSize * 2);
    context.save();
    context.beginPath();
    context.rect(0, 0, map.width, map.height);
    context.clip();
    if (map.layers.terrain && !frame.nativeVisualsActive) {
      context.fillStyle = map.style.oceanColor;
      context.fillRect(0, 0, map.width, map.height);
      terrainReady = this.cache.drawTerrain(
        context,
        map,
        frame.geometryRevision,
        frame.terrainRevision,
        frame.appearanceRevision,
        frame.appearanceInteractive,
        frame.viewportInteractive,
        frame.effectsRevision,
        frame.effectPreviewRevision,
        frame.effectOverride,
        frame.effectsInteractive,
        frame.paperTexture,
        frame.oceanTexture,
        frame.zoom,
        visible,
        frame.boundaryGeometry,
        frame.boundaryGeometryPending,
        frame.geometryDirtyRegion
      );
      if (terrainReady) {
        this.cache.drawAreaColors(
          context,
          map,
          frame.geometryRevision,
          frame.terrainRevision,
          visible,
          frame.boundaryGeometry,
          frame.boundaryGeometryPending
        );
      }
    }
    context.restore();
    context.strokeStyle = "rgba(215, 214, 204, 0.34)";
    context.lineWidth = 1 / frame.zoom;
    context.strokeRect(0, 0, map.width, map.height);
    return terrainReady;
  }

  get effectsError(): string { return this.cache.effectsError; }

  renderTerrainFill(canvas: HTMLCanvasElement, frame: RenderFrame, areaIds: readonly number[]): void {
    const dpr = renderPixelRatio(frame.viewport.width, frame.viewport.height);
    const width = Math.round(frame.viewport.width * dpr), height = Math.round(frame.viewport.height * dpr);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    if (!frame.map.layers.terrain || areaIds.length === 0) return;
    context.setTransform(dpr * frame.zoom, 0, 0, dpr * frame.zoom, dpr * frame.pan.x, dpr * frame.pan.y);
    context.save();
    context.beginPath();
    context.rect(0, 0, frame.map.width, frame.map.height);
    context.clip();
    this.cache.drawTerrainFill(context, frame.map, frame.geometryRevision, areaIds, frame.zoom, this.visibleRect(frame, 0), frame.boundaryGeometry);
    context.restore();
  }

  private surfaceCacheFrame(frame: RenderFrame): RenderFrame {
    const budget = frame.nativeVisualsActive ? memoryBudget().surfacePixels : SURFACE_CACHE_MAX_PIXELS;
    const ratio = Math.max(1, window.devicePixelRatio || 1);
    const coverage = Math.max(1, Math.min(SURFACE_CACHE_VIEWPORT_COVERAGE,
      Math.sqrt(budget / Math.max(1, frame.viewport.width * frame.viewport.height * ratio * ratio))));
    const width = Math.max(1, frame.viewport.width * coverage);
    const height = Math.max(1, frame.viewport.height * coverage);
    const center = {
      x: (frame.viewport.width / 2 - frame.pan.x) / frame.zoom,
      y: (frame.viewport.height / 2 - frame.pan.y) / frame.zoom
    };
    return {
      ...frame,
      pan: {
        x: width / 2 - center.x * frame.zoom,
        y: height / 2 - center.y * frame.zoom
      },
      viewport: { width, height },
      viewportInteractive: false,
      zoomInteractive: false
    };
  }

  private surfaceContentKey(frame: RenderFrame): string {
    return [
      frame.map.uid,
      frame.geometryRevision,
      nativeAreaFillRevision(frame.map),
      frame.terrainRevision,
      frame.appearanceRevision,
      frame.appearanceInteractive,
      frame.effectsRevision,
      frame.effectPreviewRevision,
      frame.effectsInteractive,
      frame.map.layers.terrain,
      frame.nativeVisualsActive,
      frame.boundaryGeometryPending
    ].join(":");
  }

  private canReuseSurface(
    target: HTMLCanvasElement,
    frame: RenderFrame,
    contentKey: string
  ): boolean {
    const rendered = this.renderedTransform;
    if (
      !this.terrainReady
      || !rendered
      || rendered.mapUid !== frame.map.uid
      || rendered.contentKey !== contentKey
      || rendered.paperTexture !== frame.paperTexture
      || rendered.oceanTexture !== frame.oceanTexture
      || rendered.boundaryGeometry?.terrainCoast !== frame.boundaryGeometry?.terrainCoast
      || rendered.pixelRatio !== renderPixelRatio(rendered.viewport.width, rendered.viewport.height,
        frame.nativeVisualsActive ? memoryBudget().surfacePixels : SURFACE_CACHE_MAX_PIXELS)
      || target.width !== rendered.width
      || target.height !== rendered.height
    ) return false;
    if (!this.surfaceCoversViewport(rendered, frame)) return false;
    if (frame.viewportInteractive) return true;
    const displayScale = frame.zoom / rendered.zoom;
    return Math.abs(displayScale - 1) < 1e-4;
  }

  private surfaceCoversViewport(
    rendered: NonNullable<MapRenderer["renderedTransform"]>,
    frame: RenderFrame
  ): boolean {
    const cache = {
      x: -rendered.pan.x / rendered.zoom,
      y: -rendered.pan.y / rendered.zoom,
      width: rendered.viewport.width / rendered.zoom,
      height: rendered.viewport.height / rendered.zoom
    };
    const visible = this.visibleRect(frame, 0);
    const left = Math.max(0, visible.x);
    const top = Math.max(0, visible.y);
    const right = Math.min(frame.map.width, visible.x + visible.width);
    const bottom = Math.min(frame.map.height, visible.y + visible.height);
    if (right <= left || bottom <= top) return true;
    const epsilon = 1 / Math.max(1e-6, rendered.zoom * rendered.pixelRatio);
    return cache.x <= left + epsilon
      && cache.y <= top + epsilon
      && cache.x + cache.width >= right - epsilon
      && cache.y + cache.height >= bottom - epsilon;
  }

  private positionSurface(target: HTMLCanvasElement, frame: RenderFrame): void {
    const rendered = this.renderedTransform;
    if (!rendered || rendered.zoom <= 0 || rendered.pixelRatio <= 0) return;
    const scale = frame.zoom / (rendered.pixelRatio * rendered.zoom);
    const offsetX = frame.pan.x - rendered.pixelRatio * rendered.pan.x * scale;
    const offsetY = frame.pan.y - rendered.pixelRatio * rendered.pan.y * scale;
    target.style.width = `${rendered.width}px`;
    target.style.height = `${rendered.height}px`;
    target.style.transform = `matrix3d(${scale},0,0,0,0,${scale},0,0,0,0,1,0,${offsetX},${offsetY},0,1)`;
    target.style.visibility = "visible";
  }

  private visibleRect(frame: RenderFrame, padding: number): Rect {
    return {
      x: -frame.pan.x / frame.zoom - padding,
      y: -frame.pan.y / frame.zoom - padding,
      width: frame.viewport.width / frame.zoom + padding * 2,
      height: frame.viewport.height / frame.zoom + padding * 2
    };
  }
}
