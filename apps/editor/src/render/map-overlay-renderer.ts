import { areaVisualTerrain, mapContentLayer, type MapDocument, type Point, type RasterAreaStyle, type RasterChange, type Rect } from "@wc2/domain";
import { TerrainClipCache } from "./terrain-clip-cache";
import { AreaVectorPathCache } from "./area-vector-path-cache";
import type { PreparedBoundaryGeometry } from "./boundary-instance-geometry";
import { annotationBounds, createAreaFillPath, mapLabelBounds, nativeAreaFillRevision } from "@wc2/render-primitives";
import { drawAreaIdLabels } from "./area-id-labels";
import { drawAreaPassages, type AreaPassageOverlay } from "./area-passage-overlay";
import type { BoundaryHighlight } from "./boundary-highlight";
import {
  drawAreaEconomyOverlay,
  type AreaEconomyOverlayFrame
} from "./area-economy-overlay";
import { drawBrushCursor, type BrushCursor } from "./brush-overlay";
import { objectResizeHandles, selectedObjectGeometry } from "./object-selection-geometry";
import { RasterPreviewCache, type RasterPreviewSnapshot } from "./raster-preview-cache";
import { renderPixelRatio } from "./render-pixel-ratio";
import { currentUiRenderPalette } from "./ui-palette";
import { NativeAreaSelectionCache } from './native-area-selection';

export interface OverlayFrame {
  map: MapDocument;
  geometryRevision: number;
  terrainRevision: number;
  selectionRevision: number;
  selectionOpacity: number;
  boundaryGeometry: PreparedBoundaryGeometry | null;
  boundaryGeometryPending: boolean;
  zoom: number;
  pan: Point;
  viewport: { width: number; height: number };
  viewportInteractive: boolean;
  previewSession: number;
  previewDelta: readonly RasterChange[];
  previewStyle?: RasterAreaStyle | undefined;
  pendingRasterPreviews?: readonly RasterPreviewSnapshot[];
  cutPaths: readonly (readonly Point[])[];
  cutPath: readonly Point[] | null;
  cutSnapPoint: Point | null;
  paintSnapPoint: Point | null;
  paintSnapSource: Point | null;
  boundaryHighlight: BoundaryHighlight | null;
  brushCursor: BrushCursor | null;
  selectionRect: Rect | null;
  selectionPath: readonly Point[] | null;
  selectedLabelId: string | null;
  selectedLabelIds: readonly string[];
  selectedAnnotationId: string | null;
  selectedAnnotationIds: readonly string[];
  objectResizeEnabled: boolean;
  economyOverlay: AreaEconomyOverlayFrame | null;
  selection?: readonly number[];
  showAllAreaIds?: boolean;
  passages?: AreaPassageOverlay | null;
  linkTargetPreview?: { areaId: number; alpha: number; geometryRevision: number } | null;
}

export class MapOverlayRenderer {
  private readonly nativeSelection: NativeAreaSelectionCache;
  constructor(changed: () => void = () => {}) { this.nativeSelection = new NativeAreaSelectionCache(changed); }
  private readonly terrain = new TerrainClipCache();
  private readonly areaPaths = new AreaVectorPathCache();
  private selectionPaths: { key: string; coastline: PreparedBoundaryGeometry["terrainCoastline"]; land: Path2D | null; sea: Path2D | null; needsTerrainClip: boolean } | null = null;
  private preview = new RasterPreviewCache();
  private readonly pendingPreviews = new Map<number, RasterPreviewCache>();
  private cutPathCache = new WeakMap<readonly Point[], { length: number; path: Path2D }>();
  private boundaryHighlightCache = new WeakMap<BoundaryHighlight, Path2D>();
  private renderDuration = 0;
  private dirtyScreenRect: Rect | null = null;
  private fullFrameDrawn = false;
  private linkTargetPath: { map: MapDocument; areaId: number; revision: number; fillRevision: number; path: Path2D | null } | null = null;

  render(canvas: HTMLCanvasElement, frame: OverlayFrame): void {
    const startedAt = performance.now();
    const dpr = renderPixelRatio(frame.viewport.width, frame.viewport.height);
    const width = Math.round(frame.viewport.width * dpr);
    const height = Math.round(frame.viewport.height * dpr);
    const resized = canvas.width !== width || canvas.height !== height;
    if (resized) {
      canvas.width = width;
      canvas.height = height;
      this.dirtyScreenRect = null;
      this.fullFrameDrawn = false;
    }
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) return;
    this.nativeSelection.select(`${frame.map.uid}:${frame.geometryRevision}:${frame.map.style.selectedColor}`,
      frame.linkTargetPreview ? [...(frame.selection ?? []), frame.linkTargetPreview.areaId] : frame.selection ?? []);
    if (!frame.linkTargetPreview || !frame.map.areas[frame.linkTargetPreview.areaId]) this.linkTargetPath = null;
    const pending = frame.pendingRasterPreviews?.filter(item => item.mapUid === frame.map.uid) ?? [];
    const ids = new Set(pending.map(item => item.id));
    for (const [id, cache] of this.pendingPreviews) if (!ids.has(id)) { cache.invalidate(); this.pendingPreviews.delete(id); }
    for (const item of pending) {
      if (this.pendingPreviews.has(item.id)) continue;
      const cache = this.preview.matches(item.mapUid, item.session) ? this.preview : new RasterPreviewCache();
      if (cache === this.preview) this.preview = new RasterPreviewCache();
      cache.update(frame.map, item.session ?? item.id, item.changes, item.style);
      this.pendingPreviews.set(item.id, cache);
    }
    this.preview.update(frame.map, frame.previewSession, frame.previewDelta, frame.previewStyle);
    const complex = hasComplexOverlay(frame, this.preview.hasContent || pending.length > 0);
    if (!complex && frame.viewportInteractive) {
      context.setTransform(1, 0, 0, 1, 0, 0);
      if (this.fullFrameDrawn) context.clearRect(0, 0, canvas.width, canvas.height);
      else if (this.dirtyScreenRect) clearScreenRect(context, this.dirtyScreenRect, dpr);
      this.dirtyScreenRect = null;
      this.fullFrameDrawn = false;
      this.renderDuration = performance.now() - startedAt;
      return;
    }
    if (!complex && frame.brushCursor) {
      this.renderBrushCursorOnly(context, frame, dpr);
      this.renderDuration = performance.now() - startedAt;
      return;
    }
    if (!complex) {
      context.setTransform(1, 0, 0, 1, 0, 0);
      if (this.fullFrameDrawn) context.clearRect(0, 0, canvas.width, canvas.height);
      else if (this.dirtyScreenRect) clearScreenRect(context, this.dirtyScreenRect, dpr);
      this.dirtyScreenRect = null;
      this.fullFrameDrawn = false;
      this.renderDuration = performance.now() - startedAt;
      return;
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.save();
    context.translate(frame.pan.x, frame.pan.y);
    context.scale(frame.zoom, frame.zoom);
    context.beginPath();
    context.rect(0, 0, frame.map.width, frame.map.height);
    context.clip();
    
    this.drawAreaSelection(context, frame);
    for (const cache of this.pendingPreviews.values()) cache.draw(context, frame.map, visibleMapRect(frame), frame.zoom);
    if (this.preview.hasContent) {
      context.save();
      if (frame.map.nativeVisuals) context.globalAlpha = 0.35;
      this.preview.draw(context, frame.map, visibleMapRect(frame), frame.zoom);
      context.restore();
    }
    for (const points of frame.cutPaths) {
      const path = this.updateCutPath(points);
      if (path) drawCutPath(context, path, frame.zoom);
    }
    if (frame.cutSnapPoint) {
      const endpoint = frame.cutPath?.at(-1);
      if (endpoint && !samePoint(endpoint, frame.cutSnapPoint)) {
        drawCutSnapConnection(context, endpoint, frame.cutSnapPoint, frame.zoom);
      }
      drawCutSnapPoint(context, frame.cutSnapPoint, frame.zoom);
    }
    if (frame.paintSnapPoint && frame.paintSnapSource) {
      drawPaintSnapPreview(context, frame.paintSnapSource, frame.paintSnapPoint, frame.zoom);
    }
    if (frame.boundaryHighlight) {
      drawBoundaryHighlight(
        context,
        this.boundaryHighlightPath(frame.boundaryHighlight),
        frame.zoom
      );
    }
    if (frame.selectionRect) drawSelectionRect(context, frame.selectionRect, frame.zoom);
    if (frame.selectionPath?.length) {
      const path = new Path2D();
      path.moveTo(frame.selectionPath[0]!.x, frame.selectionPath[0]!.y);
      for (const point of frame.selectionPath.slice(1)) path.lineTo(point.x, point.y);
      path.closePath();
      context.save();
      context.fillStyle = currentUiRenderPalette().selectionFill;
      context.fill(path, "evenodd");
      drawCutPath(context, path, frame.zoom);
      context.restore();
    }
    drawObjectSelection(context, frame);
    const areaIds = new Set(frame.selection ?? []);
    if (frame.passages) {
      drawAreaPassages(context, frame.map, frame.passages, frame.zoom);
      areaIds.add(frame.passages.selectedId);
      for (const arrow of frame.passages.arrows) areaIds.add(arrow.areaId);
    }
    const target = frame.linkTargetPreview;
    if (target && frame.map.areas[target.areaId]) {
      if (this.linkTargetPath?.map !== frame.map || this.linkTargetPath.areaId !== target.areaId
        || this.linkTargetPath.revision !== target.geometryRevision || this.linkTargetPath.fillRevision !== nativeAreaFillRevision(frame.map)) {
        this.linkTargetPath = { map: frame.map, areaId: target.areaId, revision: target.geometryRevision,
          fillRevision: nativeAreaFillRevision(frame.map), path: createAreaFillPath(frame.map, target.areaId) };
      }
      if (this.linkTargetPath.path) {
        context.save();
        context.globalAlpha = target.alpha;
        if (!this.nativeSelection.draw(context,frame.map,frame.geometryRevision,target.areaId,'#ffc857',visibleMapRect(frame))) {
          const clips = this.terrainClipPaths(frame);
          context.clip(areaVisualTerrain(frame.map.areas[target.areaId]) === 'land' ? clips.land : clips.sea, 'evenodd');
          context.fillStyle = "#ffc857";
          context.fill(this.linkTargetPath.path, "evenodd");
          context.strokeStyle = "#e8a926";
          context.lineWidth = 2 / Math.max(0.0001, frame.zoom);
          context.stroke(this.linkTargetPath.path);
        }
        context.restore();
      }
      areaIds.add(target.areaId);
    }
    if (frame.brushCursor) drawBrushCursor(context, frame.brushCursor, frame.zoom);
    
    drawAreaIdLabels(context, frame.map, visibleMapRect(frame), frame.zoom, [...areaIds], frame.showAllAreaIds ?? false,
      frame.selection ?? (frame.passages ? [frame.passages.selectedId] : []), frame.geometryRevision);
    context.restore();
    if (frame.economyOverlay) drawAreaEconomyOverlay(context, frame.economyOverlay);
    this.dirtyScreenRect = null;
    this.fullFrameDrawn = true;
    this.renderDuration = performance.now() - startedAt;
  }

  invalidate(): void {
    this.nativeSelection.clear();
    this.terrain.invalidate();
    this.areaPaths.invalidate();
    this.selectionPaths = null;
    this.linkTargetPath = null;
    this.preview.invalidate();
    for (const cache of this.pendingPreviews.values()) cache.invalidate();
    this.pendingPreviews.clear();
    this.cutPathCache = new WeakMap();
    this.boundaryHighlightCache = new WeakMap();
    this.dirtyScreenRect = null;
    this.fullFrameDrawn = true;
  }

  get lastRenderDuration(): number {
    return this.renderDuration;
  }

  private terrainClipPaths(frame: OverlayFrame): ReturnType<TerrainClipCache["clips"]> {
    const prepared = frame.boundaryGeometry;
    const coast = prepared?.mapUid === frame.map.uid && prepared.revision === frame.geometryRevision
      ? prepared.terrainCoast : undefined;
    return this.terrain.clips(frame.map, frame.terrainRevision, coast);
  }

  private drawAreaSelection(context: CanvasRenderingContext2D, frame: OverlayFrame): void {
    const selectedIds = frame.selection ?? [];
    if (selectedIds.length === 0) { this.selectionPaths = null; return; }
    const { map, boundaryGeometry: prepared } = frame;
    if (frame.selectionOpacity <= 0 || frame.boundaryGeometryPending
      || prepared?.mapUid !== map.uid || prepared.revision !== frame.geometryRevision) return;
    context.save();
    context.globalAlpha = 0.42 * frame.selectionOpacity;
    const viewport = visibleMapRect(frame);
    const remainingIds = selectedIds.filter(id => !this.nativeSelection.draw(context,map,frame.geometryRevision,id,map.style.selectedColor,viewport,prepared.terrainCoastline,prepared.areaFillLoops));
    context.restore();
    if (!remainingIds.length) return;
    const key = `${map.uid}:${frame.geometryRevision}:${frame.terrainRevision}:${frame.selectionRevision}:${nativeAreaFillRevision(map)}:${remainingIds.join(',')}`;
    if (this.selectionPaths?.key !== key || this.selectionPaths.coastline !== prepared.terrainCoastline) {
      this.areaPaths.usePreparedLoops(map, frame.geometryRevision, prepared.areaFillLoops, prepared.terrainCoastline);
      const path = (terrain: "land" | "sea") => this.areaPaths.combinedPath(map, frame.geometryRevision,
        remainingIds.filter(id => map.areas[id] && areaVisualTerrain(map.areas[id]) === terrain), prepared.terrainCoastline);
      const faces = new Set(mapContentLayer(map)?.vectorAreaShapes.map(shape => shape.areaId));
      this.selectionPaths = { key, coastline: prepared.terrainCoastline, land: path("land"), sea: path("sea"),
        needsTerrainClip: Boolean(map.nativeVisuals) || remainingIds.some(id => !faces.has(id)) };
    }
    const clips = this.selectionPaths.needsTerrainClip ? this.terrainClipPaths(frame) : null;
    context.save();
    context.fillStyle = map.style.selectedColor;
    context.globalAlpha = 0.42 * frame.selectionOpacity;
    for (const terrain of ["land", "sea"] as const) {
      const path = this.selectionPaths[terrain];
      if (!path) continue;
      context.save();
      if (clips) context.clip(clips[terrain], "evenodd");
      context.fill(path, "evenodd");
      context.restore();
    }
    context.restore();
  }

  private updateCutPath(points: readonly Point[]): Path2D | null {
    if (points.length < 2) return null;
    let cached = this.cutPathCache.get(points);
    if (!cached || points.length < cached.length) {
      cached = { length: 0, path: new Path2D() };
      this.cutPathCache.set(points, cached);
    }
    if (cached.length === 0) {
      cached.path.moveTo(points[0]!.x, points[0]!.y);
      cached.length = 1;
    }
    for (let index = cached.length; index < points.length; index += 1) {
      cached.path.lineTo(points[index]!.x, points[index]!.y);
    }
    cached.length = points.length;
    return cached.path;
  }

  private boundaryHighlightPath(highlight: BoundaryHighlight): Path2D {
    const cached = this.boundaryHighlightCache.get(highlight);
    if (cached) return cached;
    const path = new Path2D();
    for (const polyline of highlight.polylines) {
      const first = polyline.points[0];
      if (!first || polyline.points.length < 2) continue;
      path.moveTo(first.x, first.y);
      for (let index = 1; index < polyline.points.length; index += 1) {
        const point = polyline.points[index]!;
        path.lineTo(point.x, point.y);
      }
      if (polyline.closed) path.closePath();
    }
    for (const segment of highlight.segments) {
      path.moveTo(segment.start.x, segment.start.y);
      path.lineTo(segment.end.x, segment.end.y);
    }
    this.boundaryHighlightCache.set(highlight, path);
    return path;
  }

  private renderBrushCursorOnly(
    context: CanvasRenderingContext2D,
    frame: OverlayFrame,
    dpr: number
  ): void {
    context.setTransform(1, 0, 0, 1, 0, 0);
    if (this.fullFrameDrawn) context.clearRect(0, 0, context.canvas.width, context.canvas.height);
    else if (this.dirtyScreenRect) clearScreenRect(context, this.dirtyScreenRect, dpr);
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
    context.save();
    context.translate(frame.pan.x, frame.pan.y);
    context.scale(frame.zoom, frame.zoom);
    context.beginPath();
    context.rect(0, 0, frame.map.width, frame.map.height);
    context.clip();
    drawBrushCursor(context, frame.brushCursor!, frame.zoom);
    context.restore();
    this.dirtyScreenRect = brushCursorScreenBounds(frame);
    this.fullFrameDrawn = false;
  }
}

function hasComplexOverlay(frame: OverlayFrame, previewContent: boolean): boolean {
  return previewContent
    || Boolean(frame.showAllAreaIds || frame.selection?.length)
    || frame.cutPaths.length > 0
    || Boolean(frame.cutPath?.length)
    || Boolean(frame.selectionPath?.length)
    || Boolean(frame.cutSnapPoint || frame.paintSnapPoint || frame.boundaryHighlight || frame.selectionRect)
    || Boolean(frame.selectedLabelId || frame.selectedAnnotationId)
    || frame.selectedLabelIds.length > 0
    || frame.selectedAnnotationIds.length > 0
    || Boolean(frame.economyOverlay || frame.linkTargetPreview || frame.passages);
}

function brushCursorScreenBounds(frame: OverlayFrame): Rect {
  const cursor = frame.brushCursor!;
  const radius = Math.max(12, cursor.size * frame.zoom / 2 + 8);
  const center = {
    x: frame.pan.x + cursor.position.x * frame.zoom,
    y: frame.pan.y + cursor.position.y * frame.zoom
  };
  return {
    x: center.x - radius,
    y: center.y - radius,
    width: radius * 2,
    height: radius * 2
  };
}

function clearScreenRect(context: CanvasRenderingContext2D, rect: Rect, dpr: number): void {
  const padding = 3;
  const x = Math.floor((rect.x - padding) * dpr);
  const y = Math.floor((rect.y - padding) * dpr);
  const right = Math.ceil((rect.x + rect.width + padding) * dpr);
  const bottom = Math.ceil((rect.y + rect.height + padding) * dpr);
  context.clearRect(x, y, right - x, bottom - y);
}

function visibleMapRect(frame: OverlayFrame): Rect {
  return {
    x: -frame.pan.x / frame.zoom,
    y: -frame.pan.y / frame.zoom,
    width: frame.viewport.width / frame.zoom,
    height: frame.viewport.height / frame.zoom
  };
}

function drawCutPath(context: CanvasRenderingContext2D, path: Path2D, zoom: number): void {
  const palette = currentUiRenderPalette();
  context.save();
  context.lineCap = "round";
  context.lineJoin = "round";
  context.setLineDash([8 / zoom, 5 / zoom]);
  context.strokeStyle = palette.outlineDark;
  context.lineWidth = 4 / zoom;
  context.stroke(path);
  context.strokeStyle = palette.selectionStroke;
  context.lineWidth = 1.6 / zoom;
  context.stroke(path);
  context.restore();
}

function drawCutSnapConnection(
  context: CanvasRenderingContext2D,
  start: Point,
  end: Point,
  zoom: number
): void {
  const path = new Path2D();
  path.moveTo(start.x, start.y);
  path.lineTo(end.x, end.y);
  drawCutPath(context, path, zoom);
}

function drawCutSnapPoint(context: CanvasRenderingContext2D, point: Point, zoom: number): void {
  const palette = currentUiRenderPalette();
  context.save();
  context.setLineDash([]);
  context.beginPath();
  context.arc(point.x, point.y, 11 / zoom, 0, Math.PI * 2);
  context.fillStyle = palette.snapFill;
  context.fill();
  context.beginPath();
  context.arc(point.x, point.y, 7 / zoom, 0, Math.PI * 2);
  context.fillStyle = palette.snapInner;
  context.fill();
  context.strokeStyle = palette.snapStroke;
  context.lineWidth = 1.6 / zoom;
  context.stroke();
  context.beginPath();
  context.arc(point.x, point.y, 2.5 / zoom, 0, Math.PI * 2);
  context.fillStyle = palette.snapCenter;
  context.fill();
  context.restore();
}

function drawPaintSnapPreview(
  context: CanvasRenderingContext2D,
  source: Point,
  target: Point,
  zoom: number
): void {
  const palette = currentUiRenderPalette();
  const pixel = 1 / zoom;
  context.save();
  context.beginPath();
  context.moveTo(source.x, source.y);
  context.lineTo(target.x, target.y);
  context.setLineDash([4 * pixel, 4 * pixel]);
  context.lineWidth = 1.25 * pixel;
  context.strokeStyle = palette.paintSnapLine;
  context.stroke();
  context.setLineDash([]);
  context.beginPath();
  context.arc(target.x, target.y, 5.5 * pixel, 0, Math.PI * 2);
  context.fillStyle = palette.paintSnapFill;
  context.fill();
  context.lineWidth = 1.5 * pixel;
  context.strokeStyle = palette.paintSnapStroke;
  context.stroke();
  context.restore();
}

function drawBoundaryHighlight(context: CanvasRenderingContext2D, path: Path2D, zoom: number): void {
  const palette = currentUiRenderPalette();
  context.save();
  context.setLineDash([]);
  context.lineCap = "round";
  context.lineJoin = "round";
  context.strokeStyle = palette.boundaryHighlightOutline;
  context.lineWidth = 7 / zoom;
  context.stroke(path);
  context.strokeStyle = palette.boundaryHighlight;
  context.lineWidth = 3.2 / zoom;
  context.stroke(path);
  context.restore();
}

function samePoint(left: Point, right: Point): boolean {
  return Math.hypot(left.x - right.x, left.y - right.y) <= 1e-6;
}

function drawSelectionRect(context: CanvasRenderingContext2D, rect: Rect, zoom: number): void {
  const palette = currentUiRenderPalette();
  context.save();
  context.fillStyle = palette.selectionFill;
  context.strokeStyle = palette.selectionStroke;
  context.lineWidth = 1.4 / zoom;
  context.setLineDash([7 / zoom, 4 / zoom]);
  context.fillRect(rect.x, rect.y, rect.width, rect.height);
  context.strokeRect(rect.x, rect.y, rect.width, rect.height);
  context.restore();
}

function drawObjectSelection(context: CanvasRenderingContext2D, frame: OverlayFrame): void {
  const geometry = selectedObjectGeometry(frame.map, frame.selectedLabelId, frame.selectedAnnotationId);
  const secondaryLabels = new Set(frame.selectedLabelIds);
  if (geometry?.kind === "label") secondaryLabels.delete(geometry.id);
  for (const label of frame.map.labels) {
    if (secondaryLabels.has(label.id)) drawObjectSelectionBounds(context, mapLabelBounds(label), frame.zoom, false);
  }
  const secondaryAnnotations = new Set(frame.selectedAnnotationIds);
  if (geometry?.kind === "annotation") secondaryAnnotations.delete(geometry.id);
  for (const annotation of frame.map.annotations) {
    if (secondaryAnnotations.has(annotation.id)) drawObjectSelectionBounds(context, annotationBounds(annotation), frame.zoom, false);
  }
  if (geometry) drawObjectSelectionBounds(context, geometry.bounds, frame.zoom, frame.objectResizeEnabled);
}

function drawObjectSelectionBounds(
  context: CanvasRenderingContext2D,
  bounds: Rect,
  zoom: number,
  resizeEnabled: boolean
): void {
  const palette = currentUiRenderPalette();
  context.save();
  context.fillStyle = palette.selectionFill;
  context.strokeStyle = palette.selectionStroke;
  context.lineWidth = 1.5 / zoom;
  context.setLineDash([6 / zoom, 4 / zoom]);
  context.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
  context.strokeRect(bounds.x, bounds.y, bounds.width, bounds.height);
  context.setLineDash([]);
  if (resizeEnabled) {
    const handleSize = 8 / zoom;
    context.fillStyle = palette.handleFill;
    context.strokeStyle = palette.handleStroke;
    context.lineWidth = 1.2 / zoom;
    for (const handle of objectResizeHandles(bounds)) {
      context.fillRect(handle.x - handleSize / 2, handle.y - handleSize / 2, handleSize, handleSize);
      context.strokeRect(handle.x - handleSize / 2, handle.y - handleSize / 2, handleSize, handleSize);
    }
  }
  context.restore();
}
