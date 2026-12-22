import {
  simplifyLineworkPoints,
  type BoundaryPlacement,
  type MapStyle,
  type PaintStroke,
  type Point,
  type Rect
} from "@wc2/domain";

export interface PaintRenderTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
  visible: Rect;
}

export type PaintRasterCanvas = HTMLCanvasElement | OffscreenCanvas;
export type PaintRasterContext2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

export interface PaintIconStrokeChunkResult {
  nextStampIndex: number;
  complete: boolean;
}

export interface PaintIconStrokeCursor {
  nextStampIndex: number;
  segmentIndex: number;
}

export interface PaintIconRenderInstance {
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
}

export interface PaintLayerStrokeGroups {
  below: PaintStroke[];
  above: PaintStroke[];
}

export interface PaintBoundaryGeometry {
  coast: Float32Array;
  land: Float32Array;
  sea: Float32Array;
}

export interface PaintBoundaryPaths {
  coast: Path2D;
  land: Path2D;
  sea: Path2D;
}

export interface PaintBoundaryMask {
  paths: PaintBoundaryPaths;
  style: Pick<
    MapStyle,
    "borderWidth" | "borderLineStyle" | "internalDashLength" | "internalDashGap"
      | "seaBorderWidth" | "seaBorderLineStyle" | "seaInternalDashLength" | "seaInternalDashGap"
      | "coastWidth" | "coastLineStyle"
  >;
  scale: number;
}

interface CanvasPoint {
  x: number;
  y: number;
}

const EMPTY_PAINT_ICON_IMAGES: ReadonlyMap<string, CanvasImageSource> = new Map();
const MIN_ICON_STAMP_SCREEN_SPACING = 1.25;
const ICON_PATH_LOD_MAX_SCREEN_SIZE = 2;
const ROTATED_ICON_RADIUS_FACTOR = Math.SQRT1_2;
const PAINT_ICON_RASTER_CACHE_PIXEL_BUDGET = 2 * 1024 * 1024;

interface CachedPaintIconRaster {
  source: CanvasImageSource;
  canvas: PaintRasterCanvas;
  pixels: number;
}

interface PaintStrokePathGeometry {
  pointCount: number;
  cumulativeLengths: number[];
  totalLength: number;
  initialTangent: number;
  lastTangent: number;
  hasInitialTangent: boolean;
}

const paintStrokePathGeometryCache = new WeakMap<PaintStroke["points"], PaintStrokePathGeometry>();
const paintIconLodColorCache = new WeakMap<object, string>();
const paintIconLodPointsCache = new WeakMap<PaintStroke["points"], Map<number, readonly Point[]>>();

export class PaintIconRasterCache {
  private readonly entries = new Map<string, CachedPaintIconRaster>();
  private pixels = 0;

  resolve(
    assetId: string,
    tintMode: PaintStroke["iconTintMode"],
    color: string,
    targetLongestSide: number,
    iconImages: ReadonlyMap<string, CanvasImageSource>
  ): CanvasImageSource | null {
    const source = iconImages.get(assetId);
    if (!source) return null;
    const dimensions = imageDimensions(source);
    const sourceLongestSide = Math.max(dimensions.width, dimensions.height);
    if (sourceLongestSide <= 0) return null;
    const level = paintIconRasterLevel(sourceLongestSide, targetLongestSide);
    if (tintMode === "none" && level >= sourceLongestSide) return source;
    const key = `${assetId}:${tintMode}:${color}:${level}`;
    const cached = this.entries.get(key);
    if (cached?.source === source) {
      this.entries.delete(key);
      this.entries.set(key, cached);
      return cached.canvas;
    }
    if (cached) this.delete(key, cached);
    const scale = level / sourceLongestSide;
    const width = Math.max(1, Math.round(dimensions.width * scale));
    const height = Math.max(1, Math.round(dimensions.height * scale));
    const canvas = createScratchCanvas(width, height);
    const context = canvas.getContext("2d", { alpha: true });
    if (!context) {
      releaseCanvas(canvas);
      return null;
    }
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(source, 0, 0, width, height);
    if (tintMode !== "none") {
      context.globalCompositeOperation = tintMode === "colorize" ? "source-in" : "source-atop";
      context.globalAlpha = tintMode === "colorize" ? 1 : 0.72;
      context.fillStyle = color;
      context.fillRect(0, 0, width, height);
    }
    const entry = { source, canvas, pixels: width * height };
    this.entries.set(key, entry);
    this.pixels += entry.pixels;
    this.trim();
    return canvas;
  }

  clear(): void {
    for (const entry of this.entries.values()) releaseCanvas(entry.canvas);
    this.entries.clear();
    this.pixels = 0;
  }

  private trim(): void {
    while (this.pixels > PAINT_ICON_RASTER_CACHE_PIXEL_BUDGET && this.entries.size > 1) {
      const oldest = this.entries.entries().next().value as [string, CachedPaintIconRaster] | undefined;
      if (!oldest) return;
      this.delete(oldest[0], oldest[1]);
    }
  }

  private delete(key: string, entry: CachedPaintIconRaster): void {
    this.entries.delete(key);
    this.pixels -= entry.pixels;
    releaseCanvas(entry.canvas);
  }
}

export function createPaintBoundaryPaths(
  geometry: PaintBoundaryGeometry,
  transform: Pick<PaintRenderTransform, "scale" | "offsetX" | "offsetY">,
  visible?: Rect
): PaintBoundaryPaths {
  return {
    coast: createBoundaryPath(geometry.coast, transform, visible),
    land: createBoundaryPath(geometry.land, transform, visible),
    sea: createBoundaryPath(geometry.sea, transform, visible)
  };
}

export function renderPaintLayerStrokes(
  context: PaintRasterContext2D,
  strokes: readonly PaintStroke[],
  transform: PaintRenderTransform,
  backdrop: CanvasImageSource | null = null,
  boundaryMask: PaintBoundaryMask | null = null,
  iconImages: ReadonlyMap<string, CanvasImageSource> = EMPTY_PAINT_ICON_IMAGES,
  iconRasterCache?: PaintIconRasterCache
): void {
  const { below, above } = groupPaintLayerStrokes(strokes);
  if (below.length === 0) {
    renderPaintStrokes(context, above, transform, backdrop, iconImages, iconRasterCache);
    return;
  }
  const belowCanvas = renderPaintGroup(
    context.canvas.width,
    context.canvas.height,
    below,
    transform,
    backdrop,
    iconImages,
    iconRasterCache
  );
  if (belowCanvas && boundaryMask) clearPaintBelowBoundaries(belowCanvas, boundaryMask);
  if (belowCanvas) context.drawImage(belowCanvas, 0, 0);

  let combinedBackdrop: PaintRasterCanvas | null = null;
  let aboveBackdrop = backdrop;
  if (belowCanvas && needsFilterBackdrop(above)) {
    combinedBackdrop = createScratchCanvas(context.canvas.width, context.canvas.height);
    const combinedContext = combinedBackdrop.getContext("2d", { alpha: true });
    if (combinedContext) {
      if (backdrop) combinedContext.drawImage(backdrop, 0, 0, combinedBackdrop.width, combinedBackdrop.height);
      combinedContext.drawImage(belowCanvas, 0, 0);
      aboveBackdrop = combinedBackdrop;
    }
  }
  const aboveCanvas = renderPaintGroup(
    context.canvas.width,
    context.canvas.height,
    above,
    transform,
    aboveBackdrop,
    iconImages,
    iconRasterCache
  );
  if (aboveCanvas) context.drawImage(aboveCanvas, 0, 0);

  if (belowCanvas) releaseCanvas(belowCanvas);
  if (aboveCanvas) releaseCanvas(aboveCanvas);
  if (combinedBackdrop) releaseCanvas(combinedBackdrop);
}

export function groupPaintLayerStrokes(strokes: readonly PaintStroke[]): PaintLayerStrokeGroups {
  return {
    below: strokesForPlacement(strokes, "below"),
    above: strokesForPlacement(strokes, "above")
  };
}

function renderPaintGroup(
  width: number,
  height: number,
  strokes: readonly PaintStroke[],
  transform: PaintRenderTransform,
  backdrop: CanvasImageSource | null,
  iconImages: ReadonlyMap<string, CanvasImageSource>,
  iconRasterCache?: PaintIconRasterCache
): PaintRasterCanvas | null {
  if (strokes.length === 0) return null;
  const canvas = createScratchCanvas(width, height);
  const context = canvas.getContext("2d", { alpha: true });
  if (!context) {
    releaseCanvas(canvas);
    return null;
  }
  renderPaintStrokes(context, strokes, transform, backdrop, iconImages, iconRasterCache);
  return canvas;
}

function strokesForPlacement(
  strokes: readonly PaintStroke[],
  placement: BoundaryPlacement
): PaintStroke[] {
  const hasPaint = strokes.some((stroke) =>
    stroke.mode !== "erase" && (stroke.boundaryPlacement ?? "above") === placement
  );
  if (!hasPaint) return [];
  return strokes.filter((stroke) =>
    stroke.mode === "erase" || (stroke.boundaryPlacement ?? "above") === placement
  );
}

function needsFilterBackdrop(strokes: readonly PaintStroke[]): boolean {
  return strokes.some((stroke) => stroke.mode === "blur" || stroke.mode === "sharpen");
}

export function clearPaintBelowBoundaries(canvas: PaintRasterCanvas, mask: PaintBoundaryMask): void {
  const context = canvas.getContext("2d", { alpha: true }) as PaintRasterContext2D | null;
  if (!context) return;
  clearBoundaryPath(
    context,
    mask.paths.land,
    mask.style.borderWidth,
    mask.style.borderLineStyle,
    mask.style.internalDashLength,
    mask.style.internalDashGap,
    mask.scale
  );
  clearBoundaryPath(
    context,
    mask.paths.sea,
    mask.style.seaBorderWidth,
    mask.style.seaBorderLineStyle,
    mask.style.seaInternalDashLength,
    mask.style.seaInternalDashGap,
    mask.scale
  );
  clearBoundaryPath(
    context,
    mask.paths.coast,
    mask.style.coastWidth,
    mask.style.coastLineStyle,
    mask.style.internalDashLength,
    mask.style.internalDashGap,
    mask.scale
  );
}

function clearBoundaryPath(
  context: PaintRasterContext2D,
  path: Path2D,
  width: number,
  lineStyle: "solid" | "dashed",
  dashLength: number,
  dashGap: number,
  scale: number
): void {
  if (!Number.isFinite(width) || width <= 0) return;
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  context.save();
  context.globalCompositeOperation = "destination-out";
  context.globalAlpha = 1;
  context.strokeStyle = "#000000";
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = Math.max(1.5, width * safeScale + 1.5);
  context.setLineDash(lineStyle === "dashed"
    ? [Math.max(0.5, dashLength * safeScale), Math.max(0.5, dashGap * safeScale)]
    : []);
  context.stroke(path);
  context.restore();
}

function createBoundaryPath(
  source: Float32Array,
  transform: Pick<PaintRenderTransform, "scale" | "offsetX" | "offsetY">,
  visible?: Rect
): Path2D {
  const path = new Path2D();
  for (let offset = 0; offset + 3 < source.length; offset += 6) {
    const x1 = source[offset]!;
    const y1 = source[offset + 1]!;
    const x2 = source[offset + 2]!;
    const y2 = source[offset + 3]!;
    if (visible && (
      Math.max(x1, x2) < visible.x
      || Math.min(x1, x2) > visible.x + visible.width
      || Math.max(y1, y2) < visible.y
      || Math.min(y1, y2) > visible.y + visible.height
    )) continue;
    path.moveTo(
      transform.offsetX + x1 * transform.scale,
      transform.offsetY + y1 * transform.scale
    );
    path.lineTo(
      transform.offsetX + x2 * transform.scale,
      transform.offsetY + y2 * transform.scale
    );
  }
  return path;
}

export function renderPaintStrokes(
  context: PaintRasterContext2D,
  strokes: readonly PaintStroke[],
  transform: PaintRenderTransform,
  backdrop: CanvasImageSource | null = null,
  iconImages: ReadonlyMap<string, CanvasImageSource> = EMPTY_PAINT_ICON_IMAGES,
  iconRasterCache?: PaintIconRasterCache
): void {
  if (!Number.isFinite(transform.scale) || transform.scale <= 0) return;
  const rasterCache = iconRasterCache ?? new PaintIconRasterCache();
  try {
    for (const stroke of strokes) {
      const bounds = stroke.mode === "icon"
        ? expandRect(stroke.bounds, stroke.size * (1 + stroke.iconSizeJitter) * (ROTATED_ICON_RADIUS_FACTOR - 0.5))
        : stroke.bounds;
      if (stroke.points.length === 0 || !intersects(bounds, transform.visible)) continue;
      if (stroke.mode === "icon") {
        drawIconStroke(
          context,
          stroke,
          transform,
          iconImages,
          rasterCache,
          createPaintIconStrokeCursor()
        );
      }
      else if (stroke.mode === "dissolve") drawDissolveStroke(context, stroke, transform);
      else if (stroke.mode === "blur" || stroke.mode === "sharpen") {
        applyFilterStroke(context, stroke, transform, backdrop);
      } else {
        drawStampedStroke(context, stroke, transform);
      }
    }
  } finally {
    if (!iconRasterCache) rasterCache.clear();
  }
}

export function renderPaintIconStrokeRange(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  iconImages: ReadonlyMap<string, CanvasImageSource>,
  startStampIndex = 0,
  iconRasterCache?: PaintIconRasterCache
): number {
  if (stroke.mode !== "icon") return startStampIndex;
  const cursor = createPaintIconStrokeCursor(startStampIndex);
  return renderPaintIconStrokeCursorRange(
    context,
    stroke,
    transform,
    iconImages,
    cursor,
    iconRasterCache
  ).nextStampIndex;
}

export function createPaintIconStrokeCursor(startStampIndex = 0): PaintIconStrokeCursor {
  return {
    nextStampIndex: Math.max(0, Math.floor(startStampIndex)),
    segmentIndex: 1
  };
}

export function renderPaintIconStrokeCursorRange(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  iconImages: ReadonlyMap<string, CanvasImageSource>,
  cursor: PaintIconStrokeCursor,
  iconRasterCache?: PaintIconRasterCache
): PaintIconStrokeChunkResult {
  if (stroke.mode !== "icon") return { nextStampIndex: cursor.nextStampIndex, complete: true };
  const rasterCache = iconRasterCache ?? new PaintIconRasterCache();
  try {
    return drawIconStroke(
      context,
      stroke,
      transform,
      iconImages,
      rasterCache,
      cursor,
      false
    );
  } finally {
    if (!iconRasterCache) rasterCache.clear();
  }
}

export function renderPaintIconStrokeChunk(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  iconImages: ReadonlyMap<string, CanvasImageSource>,
  startStampIndex: number,
  maximumDrawCount: number,
  iconRasterCache?: PaintIconRasterCache,
  maximumVisitCount = Math.max(maximumDrawCount, maximumDrawCount * 32)
): PaintIconStrokeChunkResult {
  const cursor = createPaintIconStrokeCursor(startStampIndex);
  return renderPaintIconStrokeCursorChunk(
    context,
    stroke,
    transform,
    iconImages,
    cursor,
    maximumDrawCount,
    iconRasterCache,
    maximumVisitCount
  );
}

export function renderPaintIconStrokeCursorChunk(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  iconImages: ReadonlyMap<string, CanvasImageSource>,
  cursor: PaintIconStrokeCursor,
  maximumDrawCount: number,
  iconRasterCache?: PaintIconRasterCache,
  maximumVisitCount = Math.max(maximumDrawCount, maximumDrawCount * 32)
): PaintIconStrokeChunkResult {
  if (stroke.mode !== "icon") return { nextStampIndex: cursor.nextStampIndex, complete: true };
  const rasterCache = iconRasterCache ?? new PaintIconRasterCache();
  try {
    return drawIconStroke(
      context,
      stroke,
      transform,
      iconImages,
      rasterCache,
      cursor,
      true,
      Math.max(1, Math.floor(maximumDrawCount)),
      Math.max(1, Math.floor(maximumVisitCount))
    );
  } finally {
    if (!iconRasterCache) rasterCache.clear();
  }
}

export function visitPaintIconStrokeRenderInstances(
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  cursor: PaintIconStrokeCursor,
  widthRatio: number,
  heightRatio: number,
  visit: (instance: PaintIconRenderInstance, stampIndex: number) => boolean | void,
  includeTerminal = false,
  maximumVisitCount = Number.POSITIVE_INFINITY
): PaintIconStrokeChunkResult {
  if (stroke.mode !== "icon") return { nextStampIndex: cursor.nextStampIndex, complete: true };
  const sourceSpacing = Math.max(0.25, stroke.size * stroke.spacing);
  const renderEvery = Math.max(1, Math.ceil(
    MIN_ICON_STAMP_SCREEN_SPACING / Math.max(1e-6, sourceSpacing * transform.scale)
  ));
  const maximumRadius = stroke.size * (1 + stroke.iconSizeJitter) * ROTATED_ICON_RADIUS_FACTOR;
  const visible = expandRect(
    transform.visible,
    maximumRadius + stroke.scatter * stroke.size + 2 / transform.scale
  );
  const fixedRotation = stroke.iconRotation * Math.PI / 180;
  const angleJitter = stroke.iconAngleJitter * Math.PI / 180;
  let visitedCount = 0;
  return visitPaintIconStrokeStamps(stroke, cursor, renderEvery, (point, tangent, stampIndex) => {
    visitedCount += 1;
    const hasVisitBudget = visitedCount < maximumVisitCount;
    if (!containsPoint(visible, point)) return hasVisitBudget;
    const random = seededRandom(hashSeed(stroke.seed, stampIndex));
    const sizeFactor = Math.max(0.05, 1 + (random() * 2 - 1) * stroke.iconSizeJitter);
    const randomAngle = (random() * 2 - 1) * angleJitter;
    const scatter = (random() * 2 - 1) * stroke.scatter * stroke.size;
    const center = project({
      x: point.x + Math.cos(tangent + Math.PI / 2) * scatter,
      y: point.y + Math.sin(tangent + Math.PI / 2) * scatter
    }, transform);
    const size = stroke.size * sizeFactor * transform.scale;
    const keepVisiting = visit({
      x: center.x,
      y: center.y,
      width: size * widthRatio,
      height: size * heightRatio,
      angle: fixedRotation
        + (stroke.iconRotationMode === "follow-path" ? tangent : 0)
        + randomAngle
    }, stampIndex);
    return hasVisitBudget && keepVisiting !== false;
  }, includeTerminal, visible);
}

function drawIconStroke(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  iconImages: ReadonlyMap<string, CanvasImageSource>,
  cache: PaintIconRasterCache,
  cursor: PaintIconStrokeCursor,
  includeTerminal = true,
  maximumDrawCount = Number.POSITIVE_INFINITY,
  maximumVisitCount = Number.POSITIVE_INFINITY
): PaintIconStrokeChunkResult {
  const assetId = stroke.iconAssetId;
  if (!assetId) return { nextStampIndex: cursor.nextStampIndex, complete: true };
  const maximumScreenSize = stroke.size * (1 + stroke.iconSizeJitter) * transform.scale;
  const icon = cache.resolve(
    assetId,
    stroke.iconTintMode,
    stroke.color,
    maximumScreenSize,
    iconImages
  );
  if (!icon) return { nextStampIndex: cursor.nextStampIndex, complete: true };
  const dimensions = imageDimensions(icon);
  const longestSide = Math.max(dimensions.width, dimensions.height);
  if (longestSide <= 0) return { nextStampIndex: cursor.nextStampIndex, complete: true };
  if (includeTerminal && maximumScreenSize <= ICON_PATH_LOD_MAX_SCREEN_SIZE) {
    return drawIconStrokePathLod(context, stroke, transform, icon, cursor);
  }
  const widthRatio = dimensions.width / longestSide;
  const heightRatio = dimensions.height / longestSide;
  context.save();
  context.globalCompositeOperation = "source-over";
  context.globalAlpha *= stroke.opacity;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  const baseTransform = context.getTransform();
  let drawCount = 0;
  const result = visitPaintIconStrokeRenderInstances(
    stroke,
    transform,
    cursor,
    widthRatio,
    heightRatio,
    (instance) => {
    const radius = Math.max(instance.width, instance.height) * ROTATED_ICON_RADIUS_FACTOR;
    if (
      instance.x + radius < 0 || instance.x - radius > context.canvas.width
      || instance.y + radius < 0 || instance.y - radius > context.canvas.height
    ) return true;
    const cosine = Math.cos(instance.angle);
    const sine = Math.sin(instance.angle);
    context.setTransform(
      baseTransform.a * cosine + baseTransform.c * sine,
      baseTransform.b * cosine + baseTransform.d * sine,
      baseTransform.c * cosine - baseTransform.a * sine,
      baseTransform.d * cosine - baseTransform.b * sine,
      baseTransform.a * instance.x + baseTransform.c * instance.y + baseTransform.e,
      baseTransform.b * instance.x + baseTransform.d * instance.y + baseTransform.f
    );
    context.drawImage(
      icon,
      -instance.width / 2,
      -instance.height / 2,
      instance.width,
      instance.height
    );
    drawCount += 1;
    return drawCount < maximumDrawCount;
  }, includeTerminal, maximumVisitCount);
  context.restore();
  return result;
}

function drawIconStrokePathLod(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  icon: CanvasImageSource,
  cursor: PaintIconStrokeCursor
): PaintIconStrokeChunkResult {
  const geometry = paintStrokePathGeometry(stroke.points);
  const spacing = Math.max(0.25, stroke.size * stroke.spacing);
  const lastRegularIndex = Math.floor(geometry.totalLength / spacing + 1e-9);
  const hasTerminal = geometry.totalLength - lastRegularIndex * spacing > 1e-6;
  cursor.nextStampIndex = lastRegularIndex + 1 + (hasTerminal ? 1 : 0);
  cursor.segmentIndex = Math.max(1, stroke.points.length - 1);
  const lodPoints = paintIconLodPoints(stroke.points, transform.scale);
  const first = lodPoints[0];
  if (!first || !intersects(stroke.bounds, transform.visible)) {
    return { nextStampIndex: cursor.nextStampIndex, complete: true };
  }
  const screenSize = Math.max(1, stroke.size * (1 + stroke.iconSizeJitter) * transform.scale);
  const lodColor = paintIconLodColor(icon, stroke.color);
  const visible = expandRect(
    transform.visible,
    stroke.size * (1 + stroke.iconSizeJitter) * ROTATED_ICON_RADIUS_FACTOR + 2 / transform.scale
  );
  context.save();
  context.globalCompositeOperation = "source-over";
  context.globalAlpha *= stroke.opacity;
  context.strokeStyle = lodColor;
  context.fillStyle = lodColor;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = screenSize;
  context.beginPath();
  const hasVisiblePath = appendVisibleProjectedPath(context, lodPoints, transform, visible);
  if (lodPoints.length === 1) {
    const start = project(first, transform);
    if (containsPoint(visible, first)) {
      context.arc(start.x, start.y, screenSize / 2, 0, Math.PI * 2);
      context.fill();
    }
  } else if (hasVisiblePath) {
    context.stroke();
  }
  context.restore();
  return { nextStampIndex: cursor.nextStampIndex, complete: true };
}

function paintIconLodPoints(points: PaintStroke["points"], scale: number): readonly Point[] {
  if (points.length <= 2) return points;
  const targetTolerance = 1.25 / Math.max(1e-6, scale);
  const tolerance = 2 ** Math.floor(Math.log2(Math.max(1, targetTolerance)));
  let entries = paintIconLodPointsCache.get(points);
  if (!entries) {
    entries = new Map();
    paintIconLodPointsCache.set(points, entries);
  }
  const cached = entries.get(tolerance);
  if (cached) return cached;
  const simplified = simplifyLineworkPoints(points, tolerance);
  entries.set(tolerance, simplified);
  return simplified;
}

function paintIconLodColor(icon: CanvasImageSource, fallback: string): string {
  const source = icon as object;
  const cached = paintIconLodColorCache.get(source);
  if (cached) return cached;
  const canvas = createScratchCanvas(1, 1);
  const context = canvas.getContext("2d", { alpha: true, willReadFrequently: true });
  if (!context) {
    releaseCanvas(canvas);
    return fallback;
  }
  let color = fallback;
  try {
    context.drawImage(icon, 0, 0, 1, 1);
    const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
    if (alpha && alpha > 0) color = `rgba(${red}, ${green}, ${blue}, ${alpha / 255})`;
  } catch {
    color = fallback;
  }
  releaseCanvas(canvas);
  paintIconLodColorCache.set(source, color);
  return color;
}

function drawStampedStroke(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform
): void {
  const radius = stroke.size * transform.scale / 2;
  if (radius <= 0) return;
  if (stroke.mode !== "airbrush") {
    drawMaskedStroke(context, stroke, transform, radius);
    return;
  }
  if (radius <= 3) {
    drawAirbrushPathLod(context, stroke, transform, radius);
    return;
  }
  context.save();
  context.globalCompositeOperation = "source-over";
  context.globalAlpha *= stroke.opacity * stroke.flow;
  const visible = expandRect(transform.visible, stroke.size / 2 + 2 / transform.scale);
  visitStrokeStamps(stroke, (point) => {
    if (!containsPoint(visible, point)) return;
    const center = project(point, transform);
    drawAirbrushStamp(context, center, radius, stroke);
  });
  context.restore();
}

function drawMaskedStroke(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  radius: number
): void {
  if (radius <= 3) {
    drawSubpixelStroke(context, stroke, transform, radius);
    return;
  }
  const region = projectedRect(stroke.bounds, transform, context.canvas.width, context.canvas.height);
  if (region.width <= 0 || region.height <= 0) return;
  const mask = createScratchCanvas(region.width, region.height);
  const maskContext = mask.getContext("2d", { alpha: true });
  if (!maskContext) {
    releaseCanvas(mask);
    return;
  }
  const stampSize = Math.max(1, Math.ceil(radius * 2) + 2);
  const stamp = createScratchCanvas(stampSize, stampSize);
  const stampContext = stamp.getContext("2d", { alpha: true });
  if (!stampContext) {
    releaseCanvas(stamp);
    releaseCanvas(mask);
    return;
  }
  const stampCenter = stampSize / 2;
  const visible = expandRect(transform.visible, stroke.size / 2 + 2 / transform.scale);
  drawSoftStamp(
    stampContext,
    { x: stampCenter, y: stampCenter },
    radius,
    stroke.hardness,
    "#ffffff"
  );
  visitStrokeStamps(stroke, (point) => {
    if (!containsPoint(visible, point)) return;
    const center = project(point, transform);
    maskContext.drawImage(
      stamp,
      center.x - region.x - stampCenter,
      center.y - region.y - stampCenter
    );
  }, 0.7 / transform.scale);
  releaseCanvas(stamp);
  maskContext.globalCompositeOperation = "source-in";
  maskContext.fillStyle = stroke.mode === "erase" ? "#000000" : stroke.color;
  maskContext.fillRect(0, 0, mask.width, mask.height);
  context.save();
  context.globalCompositeOperation = stroke.mode === "erase" ? "destination-out" : "source-over";
  context.globalAlpha *= stroke.opacity;
  context.drawImage(mask, region.x, region.y);
  context.restore();
  releaseCanvas(mask);
}

function drawSubpixelStroke(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  radius: number
): void {
  const first = stroke.points[0];
  if (!first) return;
  const visible = expandRect(transform.visible, stroke.size / 2 + 2 / transform.scale);
  context.save();
  context.globalCompositeOperation = stroke.mode === "erase" ? "destination-out" : "source-over";
  context.globalAlpha *= stroke.opacity;
  context.fillStyle = stroke.color;
  context.strokeStyle = stroke.color;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = Math.max(1, radius * 2);
  context.beginPath();
  const hasVisiblePath = appendVisibleProjectedPath(context, stroke.points, transform, visible);
  if (stroke.points.length === 1) {
    if (containsPoint(visible, first)) {
      const start = project(first, transform);
      context.arc(start.x, start.y, Math.max(0.5, radius), 0, Math.PI * 2);
      context.fill();
    }
  } else if (hasVisiblePath) {
    context.stroke();
  }
  context.restore();
}

function drawDissolveStroke(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform
): void {
  const mapRadius = stroke.size / 2;
  const canvasRadius = mapRadius * transform.scale;
  const scatterRadius = mapRadius * (1 + stroke.scatter * 2);
  const dotRadius = Math.max(0.65, Math.min(2.4, stroke.size * transform.scale * 0.012));
  const sourceDotCount = Math.max(1, Math.min(900, Math.round(
    Math.PI * mapRadius * mapRadius * 0.035 * stroke.density
  )));
  const screenDotBudget = Math.max(1, Math.round(
    Math.PI * (canvasRadius * (1 + stroke.scatter * 2)) ** 2 * 0.45
  ));
  const dotCount = Math.min(sourceDotCount, screenDotBudget);
  context.save();
  context.globalCompositeOperation = "source-over";
  context.globalAlpha *= stroke.opacity;
  context.fillStyle = stroke.color;
  context.beginPath();
  const visible = expandRect(transform.visible, scatterRadius + 2 / transform.scale);
  let stampIndex = 0;
  visitStrokeStamps(stroke, (point) => {
    if (!containsPoint(visible, point)) {
      stampIndex += 1;
      return;
    }
    const center = project(point, transform);
    const random = seededRandom(hashSeed(stroke.seed, stampIndex));
    stampIndex += 1;
    for (let index = 0; index < dotCount; index += 1) {
      const distanceRatio = Math.sqrt(random());
      const angle = random() * Math.PI * 2;
      const hardnessWeight = edgeWeight(distanceRatio, stroke.hardness);
      if (hardnessWeight <= 0 || random() > hardnessWeight) continue;
      const distance = distanceRatio * scatterRadius * transform.scale;
      const x = center.x + Math.cos(angle) * distance;
      const y = center.y + Math.sin(angle) * distance;
      if (Math.abs(x - center.x) > canvasRadius * (1 + stroke.scatter * 2) + dotRadius) continue;
      context.moveTo(x + dotRadius, y);
      context.arc(x, y, dotRadius, 0, Math.PI * 2);
    }
  });
  context.fill();
  context.restore();
}

function drawAirbrushPathLod(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  radius: number
): void {
  const first = stroke.points[0];
  if (!first) return;
  const visible = expandRect(transform.visible, stroke.size / 2 + 2 / transform.scale);
  context.save();
  context.globalCompositeOperation = "source-over";
  context.globalAlpha *= stroke.opacity * stroke.flow;
  context.strokeStyle = stroke.color;
  context.fillStyle = stroke.color;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.lineWidth = Math.max(1, radius * 2);
  context.beginPath();
  const hasVisiblePath = appendVisibleProjectedPath(context, stroke.points, transform, visible);
  if (stroke.points.length === 1) {
    if (containsPoint(visible, first)) {
      const start = project(first, transform);
      context.arc(start.x, start.y, Math.max(0.5, radius), 0, Math.PI * 2);
      context.fill();
    }
  } else if (hasVisiblePath) {
    context.stroke();
  }
  context.restore();
}

function applyFilterStroke(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  backdrop: CanvasImageSource | null
): void {
  if (stroke.mode !== "blur" && stroke.mode !== "sharpen") return;
  const width = context.canvas.width;
  const height = context.canvas.height;
  if (width <= 0 || height <= 0) return;
  const original = createScratchCanvas(width, height);
  const originalContext = original.getContext("2d", { alpha: true, willReadFrequently: true });
  if (!originalContext) {
    releaseCanvas(original);
    return;
  }
  if (backdrop) originalContext.drawImage(backdrop, 0, 0, width, height);
  originalContext.drawImage(context.canvas, 0, 0);
  try {
    const source = originalContext.getImageData(0, 0, width, height);
    const filtered = filterPaintImageData(
      source,
      stroke.mode,
      paintFilterRadius(stroke, transform),
      stroke.intensity
    );
    applyPaintFilterStrokePixels(context, stroke, transform, filtered);
  } catch {
    context.save();
    context.filter = `contrast(${1 + stroke.intensity * 0.65})`;
    context.globalAlpha *= stroke.opacity;
    context.drawImage(original, 0, 0);
    context.filter = "none";
    context.restore();
  } finally {
    releaseCanvas(original);
  }
}

export function paintFilterRadius(
  stroke: Pick<PaintStroke, "size" | "intensity">,
  transform: Pick<PaintRenderTransform, "scale">
): number {
  return Math.max(0.6, stroke.size * transform.scale * 0.08 * stroke.intensity);
}

export function applyPaintFilterStrokePixels(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform,
  filtered: ImageData
): void {
  const effect = createScratchCanvas(filtered.width, filtered.height);
  const effectContext = effect.getContext("2d", { alpha: true });
  const mask = createScratchCanvas(filtered.width, filtered.height);
  const maskContext = mask.getContext("2d", { alpha: true });
  if (!effectContext || !maskContext) {
    releaseCanvas(effect);
    releaseCanvas(mask);
    return;
  }
  effectContext.putImageData(filtered, 0, 0);
  drawFilterMask(maskContext, stroke, transform);
  effectContext.globalCompositeOperation = "destination-in";
  effectContext.drawImage(mask, 0, 0);
  effectContext.globalCompositeOperation = "source-over";
  context.save();
  context.globalAlpha *= stroke.opacity;
  context.drawImage(effect, 0, 0);
  context.restore();
  releaseCanvas(effect);
  releaseCanvas(mask);
}

function drawFilterMask(
  context: PaintRasterContext2D,
  stroke: PaintStroke,
  transform: PaintRenderTransform
): void {
  const radius = stroke.size * transform.scale / 2;
  const visible = expandRect(transform.visible, stroke.size / 2 + 2 / transform.scale);
  context.save();
  context.fillStyle = "#ffffff";
  visitStrokeStamps(stroke, (point) => {
    if (!containsPoint(visible, point)) return;
    drawSoftStamp(context, project(point, transform), radius, stroke.hardness, "#ffffff");
  });
  context.restore();
}

export function filterPaintImageData(
  source: ImageData,
  mode: "blur" | "sharpen",
  blurRadius: number,
  intensity: number
): ImageData {
  const softened = boxBlurImageData(source, Math.max(1, Math.min(24, Math.ceil(blurRadius))));
  if (mode === "blur") return softened;
  const result = new ImageData(new Uint8ClampedArray(source.data), source.width, source.height);
  const amount = intensity * 2.2;
  for (let index = 0; index < result.data.length; index += 4) {
    if (source.data[index + 3] === 0) continue;
    result.data[index] = clampByte(source.data[index]! + (source.data[index]! - softened.data[index]!) * amount);
    result.data[index + 1] = clampByte(source.data[index + 1]! + (source.data[index + 1]! - softened.data[index + 1]!) * amount);
    result.data[index + 2] = clampByte(source.data[index + 2]! + (source.data[index + 2]! - softened.data[index + 2]!) * amount);
  }
  return result;
}

function boxBlurImageData(source: ImageData, radius: number): ImageData {
  const horizontal = new Uint8ClampedArray(source.data.length);
  const result = new Uint8ClampedArray(source.data.length);
  const windowSize = radius * 2 + 1;
  for (let y = 0; y < source.height; y += 1) {
    const rowOffset = y * source.width * 4;
    for (let channel = 0; channel < 4; channel += 1) {
      let sum = 0;
      for (let offset = -radius; offset <= radius; offset += 1) {
        const x = Math.max(0, Math.min(source.width - 1, offset));
        sum += source.data[rowOffset + x * 4 + channel]!;
      }
      for (let x = 0; x < source.width; x += 1) {
        horizontal[rowOffset + x * 4 + channel] = sum / windowSize;
        const removeX = Math.max(0, x - radius);
        const addX = Math.min(source.width - 1, x + radius + 1);
        sum += source.data[rowOffset + addX * 4 + channel]!
          - source.data[rowOffset + removeX * 4 + channel]!;
      }
    }
  }
  for (let x = 0; x < source.width; x += 1) {
    for (let channel = 0; channel < 4; channel += 1) {
      let sum = 0;
      for (let offset = -radius; offset <= radius; offset += 1) {
        const y = Math.max(0, Math.min(source.height - 1, offset));
        sum += horizontal[(y * source.width + x) * 4 + channel]!;
      }
      for (let y = 0; y < source.height; y += 1) {
        result[(y * source.width + x) * 4 + channel] = sum / windowSize;
        const removeY = Math.max(0, y - radius);
        const addY = Math.min(source.height - 1, y + radius + 1);
        sum += horizontal[(addY * source.width + x) * 4 + channel]!
          - horizontal[(removeY * source.width + x) * 4 + channel]!;
      }
    }
  }
  return new ImageData(result, source.width, source.height);
}

function drawAirbrushStamp(
  context: PaintRasterContext2D,
  center: CanvasPoint,
  radius: number,
  stroke: PaintStroke
): void {
  if (radius <= 0) return;
  const [red, green, blue] = hexToRgb(stroke.color);
  const gradient = context.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius);
  gradient.addColorStop(0, `rgba(${red}, ${green}, ${blue}, 1)`);
  if (stroke.falloff === "exponential") {
    gradient.addColorStop(0.22, `rgba(${red}, ${green}, ${blue}, 0.58)`);
    gradient.addColorStop(0.52, `rgba(${red}, ${green}, ${blue}, 0.16)`);
  } else if (stroke.falloff === "soft") {
    gradient.addColorStop(Math.min(0.92, stroke.hardness * 0.75), `rgba(${red}, ${green}, ${blue}, 0.92)`);
    gradient.addColorStop(Math.min(0.97, Math.max(0.15, stroke.hardness)), `rgba(${red}, ${green}, ${blue}, 0.35)`);
  } else {
    gradient.addColorStop(0.5, `rgba(${red}, ${green}, ${blue}, 0.5)`);
  }
  gradient.addColorStop(1, `rgba(${red}, ${green}, ${blue}, 0)`);
  context.fillStyle = gradient;
  context.beginPath();
  context.arc(center.x, center.y, radius, 0, Math.PI * 2);
  context.fill();
}

function drawSoftStamp(
  context: PaintRasterContext2D,
  center: CanvasPoint,
  radius: number,
  hardness: number,
  color: string
): void {
  if (radius <= 0) return;
  if (hardness >= 0.995) {
    context.fillStyle = color;
  } else {
    const [red, green, blue] = hexToRgb(color);
    const gradient = context.createRadialGradient(center.x, center.y, 0, center.x, center.y, radius);
    const edgeStart = Math.max(0, Math.min(0.98, hardness));
    gradient.addColorStop(0, `rgba(${red}, ${green}, ${blue}, 1)`);
    gradient.addColorStop(edgeStart, `rgba(${red}, ${green}, ${blue}, 1)`);
    gradient.addColorStop(1, `rgba(${red}, ${green}, ${blue}, 0)`);
    context.fillStyle = gradient;
  }
  context.beginPath();
  context.arc(center.x, center.y, radius, 0, Math.PI * 2);
  context.fill();
}

function visitStrokeStamps(
  stroke: PaintStroke,
  visit: (point: Point, tangent: number, stampIndex: number) => boolean | void,
  minimumSpacing = 0.25,
  startStampIndex = 0,
  includeTerminal = true
): PaintIconStrokeChunkResult {
  const first = stroke.points[0];
  if (!first) return { nextStampIndex: 0, complete: true };
  let tangent = initialStrokeTangent(stroke.points);
  let stampIndex = 0;
  if (stampIndex >= startStampIndex && visit(first, tangent, stampIndex) === false) {
    return { nextStampIndex: stampIndex + 1, complete: false };
  }
  stampIndex += 1;
  let lastStamp = first;
  const spacing = Math.max(0.25, minimumSpacing, stroke.size * stroke.spacing);
  let previous = first;
  let carried = 0;
  for (let index = 1; index < stroke.points.length; index += 1) {
    const next = stroke.points[index]!;
    const deltaX = next.x - previous.x;
    const deltaY = next.y - previous.y;
    const length = Math.hypot(deltaX, deltaY);
    if (length <= 1e-6) continue;
    tangent = Math.atan2(deltaY, deltaX);
    let distance = spacing - carried;
    if (distance <= length && stampIndex < startStampIndex) {
      const available = Math.floor((length - distance) / spacing) + 1;
      const skipped = Math.min(available, startStampIndex - stampIndex);
      if (skipped > 0) {
        const lastDistance = distance + (skipped - 1) * spacing;
        const ratio = lastDistance / length;
        lastStamp = { x: previous.x + deltaX * ratio, y: previous.y + deltaY * ratio };
        distance += skipped * spacing;
        stampIndex += skipped;
      }
    }
    while (distance <= length) {
      const ratio = distance / length;
      lastStamp = { x: previous.x + deltaX * ratio, y: previous.y + deltaY * ratio };
      if (visit(lastStamp, tangent, stampIndex) === false) {
        return { nextStampIndex: stampIndex + 1, complete: false };
      }
      stampIndex += 1;
      distance += spacing;
    }
    carried = Math.max(0, length - (distance - spacing));
    previous = next;
  }
  const last = stroke.points.at(-1)!;
  if (
    includeTerminal
    && stampIndex >= startStampIndex
    && Math.hypot(last.x - lastStamp.x, last.y - lastStamp.y) > 1e-6
  ) {
    visit(last, tangent, stampIndex);
  }
  return { nextStampIndex: stampIndex, complete: true };
}

function visitPaintIconStrokeStamps(
  stroke: PaintStroke,
  cursor: PaintIconStrokeCursor,
  stampStep: number,
  visit: (point: Point, tangent: number, stampIndex: number) => boolean | void,
  includeTerminal: boolean,
  visible: Rect
): PaintIconStrokeChunkResult {
  const first = stroke.points[0];
  if (!first) return { nextStampIndex: 0, complete: true };
  const geometry = paintStrokePathGeometry(stroke.points);
  const spacing = Math.max(0.25, stroke.size * stroke.spacing);
  const step = Math.max(1, Math.floor(stampStep));
  const lastRegularIndex = Math.floor(geometry.totalLength / spacing + 1e-9);
  let candidateIndex = alignStampIndex(cursor.nextStampIndex, step);
  while (candidateIndex <= lastRegularIndex) {
    const sample = pointAlongPaintStroke(stroke.points, geometry, cursor, candidateIndex * spacing);
    if (stroke.points.length > 1 && !containsPoint(visible, sample.point)) {
      const segment = cursor.segmentIndex;
      const start = stroke.points[segment - 1]!;
      const end = stroke.points[segment]!;
      const range = paintSegmentVisibleRange(start, end, visible);
      const segmentStart = geometry.cumulativeLengths[segment - 1]!;
      const segmentEnd = geometry.cumulativeLengths[segment]!;
      const enter = range ? segmentStart + (segmentEnd - segmentStart) * range[0] : Number.POSITIVE_INFINITY;
      const leave = range ? segmentStart + (segmentEnd - segmentStart) * range[1] : Number.NEGATIVE_INFINITY;
      const distance = candidateIndex * spacing;
      
      const nextIndex = distance < enter - 1e-9 && range
        ? Math.ceil((enter - 1e-9) / spacing)
        : !range || distance > leave + 1e-9
          ? Math.floor((segmentEnd + 1e-9) / spacing) + 1
          : candidateIndex + 1;
      cursor.nextStampIndex = Math.max(candidateIndex + 1, nextIndex);
      candidateIndex = alignStampIndex(cursor.nextStampIndex, step);
      continue;
    }
    cursor.nextStampIndex = candidateIndex + 1;
    if (visit(sample.point, sample.tangent, candidateIndex) === false) {
      return { nextStampIndex: cursor.nextStampIndex, complete: false };
    }
    candidateIndex = alignStampIndex(cursor.nextStampIndex, step);
  }
  cursor.nextStampIndex = Math.max(cursor.nextStampIndex, lastRegularIndex + 1);
  const terminalDistance = geometry.totalLength - lastRegularIndex * spacing;
  if (includeTerminal && terminalDistance > 1e-6) {
    const terminalIndex = lastRegularIndex + 1;
    if (cursor.nextStampIndex <= terminalIndex) {
      cursor.nextStampIndex = terminalIndex + 1;
      if (terminalIndex % step === 0) {
        const sample = pointAlongPaintStroke(stroke.points, geometry, cursor, geometry.totalLength);
        if (visit(sample.point, sample.tangent, terminalIndex) === false) {
          return { nextStampIndex: cursor.nextStampIndex, complete: false };
        }
      }
    }
  }
  return { nextStampIndex: cursor.nextStampIndex, complete: true };
}

function paintSegmentVisibleRange(start: Point, end: Point, visible: Rect): [number, number] | null {
  let enter = 0;
  let leave = 1;
  for (const [origin, delta, minimum, maximum] of [
    [start.x, end.x - start.x, visible.x, visible.x + visible.width],
    [start.y, end.y - start.y, visible.y, visible.y + visible.height]
  ] as const) {
    if (Math.abs(delta) < 1e-12) {
      if (origin < minimum || origin > maximum) return null;
      continue;
    }
    const first = (minimum - origin) / delta;
    const last = (maximum - origin) / delta;
    enter = Math.max(enter, Math.min(first, last));
    leave = Math.min(leave, Math.max(first, last));
    if (enter > leave) return null;
  }
  return [enter, leave];
}

function alignStampIndex(index: number, step: number): number {
  const remainder = index % step;
  return remainder === 0 ? index : index + step - remainder;
}

function paintStrokePathGeometry(points: PaintStroke["points"]): PaintStrokePathGeometry {
  let geometry = paintStrokePathGeometryCache.get(points);
  if (!geometry || geometry.pointCount > points.length) {
    geometry = {
      pointCount: Math.min(1, points.length),
      cumulativeLengths: points.length > 0 ? [0] : [],
      totalLength: 0,
      initialTangent: 0,
      lastTangent: 0,
      hasInitialTangent: false
    };
    paintStrokePathGeometryCache.set(points, geometry);
  }
  for (let index = Math.max(1, geometry.pointCount); index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const point = points[index]!;
    const deltaX = point.x - previous.x;
    const deltaY = point.y - previous.y;
    const length = Math.hypot(deltaX, deltaY);
    geometry.totalLength += length;
    geometry.cumulativeLengths[index] = geometry.totalLength;
    if (length > 1e-6) {
      const tangent = Math.atan2(deltaY, deltaX);
      if (!geometry.hasInitialTangent) {
        geometry.initialTangent = tangent;
        geometry.hasInitialTangent = true;
      }
      geometry.lastTangent = tangent;
    }
  }
  geometry.pointCount = points.length;
  return geometry;
}

function pointAlongPaintStroke(
  points: readonly Point[],
  geometry: PaintStrokePathGeometry,
  cursor: PaintIconStrokeCursor,
  distance: number
): { point: Point; tangent: number } {
  const first = points[0]!;
  if (distance <= 1e-9 || points.length === 1) {
    return { point: first, tangent: geometry.initialTangent };
  }
  let segmentIndex = Math.max(1, Math.min(cursor.segmentIndex, points.length - 1));
  while (
    segmentIndex < points.length - 1
    && geometry.cumulativeLengths[segmentIndex]! < distance - 1e-9
  ) segmentIndex += 1;
  while (
    segmentIndex < points.length
    && geometry.cumulativeLengths[segmentIndex]! - geometry.cumulativeLengths[segmentIndex - 1]! <= 1e-9
  ) segmentIndex += 1;
  cursor.segmentIndex = Math.min(segmentIndex, points.length - 1);
  if (segmentIndex >= points.length) {
    return { point: points.at(-1)!, tangent: geometry.lastTangent };
  }
  const previous = points[segmentIndex - 1]!;
  const next = points[segmentIndex]!;
  const startDistance = geometry.cumulativeLengths[segmentIndex - 1]!;
  const segmentLength = geometry.cumulativeLengths[segmentIndex]! - startDistance;
  if (segmentLength <= 1e-9) return { point: next, tangent: geometry.lastTangent };
  const ratio = Math.max(0, Math.min(1, (distance - startDistance) / segmentLength));
  return {
    point: {
      x: previous.x + (next.x - previous.x) * ratio,
      y: previous.y + (next.y - previous.y) * ratio
    },
    tangent: Math.atan2(next.y - previous.y, next.x - previous.x)
  };
}

function initialStrokeTangent(points: readonly Point[]): number {
  const first = points[0];
  if (!first) return 0;
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index]!;
    const deltaX = point.x - first.x;
    const deltaY = point.y - first.y;
    if (Math.hypot(deltaX, deltaY) > 1e-6) return Math.atan2(deltaY, deltaX);
  }
  return 0;
}

function project(point: Point, transform: PaintRenderTransform): CanvasPoint {
  return {
    x: transform.offsetX + point.x * transform.scale,
    y: transform.offsetY + point.y * transform.scale
  };
}

function appendVisibleProjectedPath(
  context: PaintRasterContext2D,
  points: readonly Point[],
  transform: PaintRenderTransform,
  visible: Rect
): boolean {
  let penDown = false;
  let hasVisiblePath = false;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1]!;
    const current = points[index]!;
    const segmentVisible = Math.max(previous.x, current.x) >= visible.x
      && Math.min(previous.x, current.x) <= visible.x + visible.width
      && Math.max(previous.y, current.y) >= visible.y
      && Math.min(previous.y, current.y) <= visible.y + visible.height;
    if (!segmentVisible) {
      penDown = false;
      continue;
    }
    if (!penDown) {
      const start = project(previous, transform);
      context.moveTo(start.x, start.y);
    }
    const end = project(current, transform);
    context.lineTo(end.x, end.y);
    penDown = true;
    hasVisiblePath = true;
  }
  return hasVisiblePath;
}

function imageDimensions(source: CanvasImageSource): { width: number; height: number } {
  const value = source as unknown as {
    width?: number;
    height?: number;
    naturalWidth?: number;
    naturalHeight?: number;
    videoWidth?: number;
    videoHeight?: number;
  };
  return {
    width: numericDimension(value.naturalWidth, value.videoWidth, value.width),
    height: numericDimension(value.naturalHeight, value.videoHeight, value.height)
  };
}

function numericDimension(...values: Array<number | undefined>): number {
  const value = values.find((candidate): candidate is number =>
    typeof candidate === "number" && Number.isFinite(candidate) && candidate > 0
  );
  return value ? Math.max(1, Math.round(value)) : 0;
}

function paintIconRasterLevel(sourceLongestSide: number, targetLongestSide: number): number {
  const target = Math.max(16, Math.ceil(Math.max(1, targetLongestSide) * 1.5));
  let level = 16;
  while (level < target && level < sourceLongestSide) level *= 2;
  return Math.min(sourceLongestSide, level);
}

function projectedRect(
  rect: Rect,
  transform: PaintRenderTransform,
  canvasWidth: number,
  canvasHeight: number
): { x: number; y: number; width: number; height: number } {
  const left = Math.max(0, Math.floor(transform.offsetX + rect.x * transform.scale));
  const top = Math.max(0, Math.floor(transform.offsetY + rect.y * transform.scale));
  const right = Math.min(canvasWidth, Math.ceil(transform.offsetX + (rect.x + rect.width) * transform.scale));
  const bottom = Math.min(canvasHeight, Math.ceil(transform.offsetY + (rect.y + rect.height) * transform.scale));
  return { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
}

function createScratchCanvas(width: number, height: number): PaintRasterCanvas {
  if (typeof document === "undefined") return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function releaseCanvas(canvas: PaintRasterCanvas): void {
  canvas.width = 0;
  canvas.height = 0;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4_294_967_296;
  };
}

function hashSeed(seed: number, index: number): number {
  return (seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;
}

function edgeWeight(distanceRatio: number, hardness: number): number {
  if (distanceRatio <= hardness) return 1;
  if (hardness >= 1) return 1;
  return Math.max(0, (1 - distanceRatio) / Math.max(1e-6, 1 - hardness));
}

function hexToRgb(value: string): [number, number, number] {
  const parsed = Number.parseInt(value.slice(1), 16);
  return Number.isFinite(parsed)
    ? [(parsed >> 16) & 255, (parsed >> 8) & 255, parsed & 255]
    : [109, 151, 141];
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function intersects(left: Rect, right: Rect): boolean {
  return left.x <= right.x + right.width
    && left.x + left.width >= right.x
    && left.y <= right.y + right.height
    && left.y + left.height >= right.y;
}

function expandRect(rect: Rect, padding: number): Rect {
  return {
    x: rect.x - padding,
    y: rect.y - padding,
    width: rect.width + padding * 2,
    height: rect.height + padding * 2
  };
}

function containsPoint(rect: Rect, point: Point): boolean {
  return point.x >= rect.x && point.x <= rect.x + rect.width
    && point.y >= rect.y && point.y <= rect.y + rect.height;
}
