import {
  coalesceMapVectorBoundaries,
  imageLayerBounds,
  mapVectorBoundaries,
  resolveMapObjectBoundaryPlacement,
  type BoundaryPlacement,
  type LineworkVisualLayer,
  type MapDocument,
  type MapVectorBoundary,
  type PaintVisualLayer,
  type Rect
} from "@wc2/domain";
import {
  annotationBounds,
  drawAreaColorFills,
  createExactCoastlineOverlay,
  createSmoothedCoastlinePolylines,
  hasCompleteVectorCoastline,
  pointsBounds,
  createSmoothedBoundaryPaths,
  vectorBoundaryJunctions,
  drawMapAnnotation,
  drawMapLabel,
  drawOriginalMapPatina,
  drawPaperTexture,
  getOriginalMapTextureTile,
  mapLabelBounds,
  mapVectorBoundaryKind,
  renderPaintLayerStrokes,
  strokeOriginalMapBoundaries,
  visitMapBoundaries,
  type BoundarySegment,
  type BoundaryPolyline,
  type ExactCoastlineOverlay,
  type TerrainClipPaths
} from "@wc2/render-primitives";
import { createCanvas } from "./canvas";
import type { RuntimeMapPainter } from "./types";

export interface TileBounds {
  pixelRatio?: 1 | 2;
  x: number;
  y: number;
  width: number;
  height: number;
  inset: number;
}

export interface RuntimeTileBoundaryGeometry {
  exactCoastline: ExactCoastlineOverlay;
  vectorBoundaries: MapVectorBoundary[];
  coastline?: Array<BoundaryPolyline & { bounds: Rect }>;
}

type RuntimeBoundaryPaths = ReturnType<typeof createSmoothedBoundaryPaths>;

export function visibleRuntimeLayers(map: MapDocument): MapDocument["visualLayers"] {
  const layers = map.visualLayers.filter(layer => layer.visible && layer.opacity > 0
    && (layer.kind !== "image" || layer.texture === undefined));
  if (map.layers.terrain && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(map.style.oceanColor)) {
    
    
    for (let index = layers.length - 1; index >= 0; index--) {
      const layer = layers[index]!;
      if (layer.kind === "map" && layer.opacity === 1) return layers.slice(index);
    }
  }
  return layers;
}

export function createRuntimeTileBoundaryGeometry(map: MapDocument): RuntimeTileBoundaryGeometry {
  return {
    exactCoastline: createExactCoastlineOverlay(map),
    ...(hasCompleteVectorCoastline(map) ? { coastline: createSmoothedCoastlinePolylines(map)
      .map(line => ({ ...line, bounds: pointsBounds(line.points) })) } : {}),
    vectorBoundaries: coalesceMapVectorBoundaries(mapVectorBoundaries(map))
  };
}

export function renderMapTile(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  bounds: TileBounds,
  visualImages: ReadonlyMap<string, CanvasImageSource>,
  terrain: HTMLCanvasElement | null,
  annotationImages: ReadonlyMap<string, CanvasImageSource>,
  terrainPaths: TerrainClipPaths | null,
  paperTexture: CanvasImageSource | null = null,
  boundaryGeometry?: RuntimeTileBoundaryGeometry,
  visualImagesAreTileCrops = false,
  painter?: RuntimeMapPainter,
  sharedLayerCanvas?: HTMLCanvasElement
): void {
  const { width, height, inset } = bounds;
  let resolvedBoundaryGeometry = boundaryGeometry;
  const requireBoundaryGeometry = (): RuntimeTileBoundaryGeometry => (
    resolvedBoundaryGeometry ??= createRuntimeTileBoundaryGeometry(map)
  );
  let resolvedBoundaryPaths: RuntimeBoundaryPaths | null = null;
  const requireBoundaryPaths = (): RuntimeBoundaryPaths => (
    resolvedBoundaryPaths ??= painter?.boundaryPaths(bounds)
      ?? createRuntimeBoundaryPaths(map, bounds, requireBoundaryGeometry())
  );
  context.fillStyle = map.style.oceanColor;
  context.fillRect(0, 0, context.canvas.width, context.canvas.height);
  context.save();
  context.scale(bounds.pixelRatio ?? 1, bounds.pixelRatio ?? 1);
  context.beginPath();
  context.rect(inset, inset, width, height);
  context.clip();
  const layerCanvas = sharedLayerCanvas ?? createCanvas(context.canvas.width, context.canvas.height);
  try {
    const layerContext = layerCanvas.getContext("2d", { willReadFrequently: true });
    if (!layerContext) throw new Error("Cannot allocate export layer surface");
    const layers = visibleRuntimeLayers(map);
    for (let layerIndex = 0; layerIndex < layers.length; layerIndex++) {
      const layer = layers[layerIndex]!;
      
      
      if (layerIndex === 0 && layer.kind === "map" && layer.opacity === 1
        && map.layers.terrain && /^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(map.style.oceanColor)) {
        drawMapContent(context, map, bounds, terrain, annotationImages, terrainPaths,
          paperTexture, map.layers.borders && !painter ? requireBoundaryPaths() : undefined, painter);
        continue;
      }
      layerContext.reset();
      layerContext.scale(bounds.pixelRatio ?? 1, bounds.pixelRatio ?? 1);
      if (layer.kind === "image") {
        if (map.layers.background) {
          drawImageLayer(layerContext, imageLayerBounds(layer, map), bounds, visualImages.get(layer.id) ?? null, visualImagesAreTileCrops);
        }
      } else if (layer.kind === "map") {
        drawMapContent(
          layerContext,
          map,
          bounds,
          terrain,
          annotationImages,
          terrainPaths,
          paperTexture,
          map.layers.borders && !painter ? requireBoundaryPaths() : undefined,
          painter
        );
      } else if (layer.kind === "linework") {
        drawLinework(layerContext, map, bounds, layer);
      } else {
        const paintBoundaryPaths = map.layers.borders && layer.strokes.some((stroke) =>
          stroke.mode !== "erase" && stroke.boundaryPlacement === "below"
        ) ? requireBoundaryPaths() : null;
        drawPaint(layerContext, map, bounds, layer, paintBoundaryPaths, annotationImages, context.canvas);
      }
      context.save();
      context.globalAlpha *= layer.opacity;
      context.drawImage(layerCanvas, 0, 0, layerCanvas.width / (bounds.pixelRatio ?? 1), layerCanvas.height / (bounds.pixelRatio ?? 1));
      context.restore();
    }
  } finally {
    if (!sharedLayerCanvas) layerCanvas.width = layerCanvas.height = 0;
    context.restore();
  }
}

function drawMapContent(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  bounds: TileBounds,
  terrain: HTMLCanvasElement | null,
  annotationImages: ReadonlyMap<string, CanvasImageSource>,
  terrainPaths: TerrainClipPaths | null,
  paperTexture: CanvasImageSource | null,
  boundaryPaths?: RuntimeBoundaryPaths,
  painter?: RuntimeMapPainter
): void {
  if (map.layers.terrain) {
    context.fillStyle = map.style.oceanColor;
    context.fillRect(bounds.inset, bounds.inset, bounds.width, bounds.height);
    if (painter) painter.terrain(context, bounds);
    else {
      if (!terrain || !terrainPaths) throw new Error("Export terrain resources are missing");
      drawTerrain(context, map, bounds, terrain, terrainPaths);
      drawTerrainTextures(context, map, bounds, terrainPaths, paperTexture);
    }
  }
  drawObjects(context, map, bounds, annotationImages, "below");
  if (map.layers.borders) {
    if (painter) painter.boundaries(context, bounds);
    else if (boundaryPaths) {
      if (!terrainPaths) throw new Error("Export terrain clip paths are missing");
      drawBorders(context, map, bounds, terrainPaths, boundaryPaths);
    }
  }
  drawObjects(context, map, bounds, annotationImages, "above");
}

export function drawObjects(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  bounds: TileBounds,
  annotationImages: ReadonlyMap<string, CanvasImageSource>,
  placement: BoundaryPlacement
): void {
  if (map.layers.annotations) drawAnnotations(context, map, bounds, annotationImages, placement);
  if (map.layers.labels) drawLabels(context, map, bounds, placement);
}

function drawImageLayer(
  context: CanvasRenderingContext2D,
  map: Rect,
  bounds: TileBounds,
  image: CanvasImageSource | null,
  tileCrop: boolean
): void {
  if (!image) return;
  const size = imageDimensions(image);
  if (size.width <= 0 || size.height <= 0) return;
  const sourceX = (bounds.x - map.x) / map.width * size.width;
  const sourceY = (bounds.y - map.y) / map.height * size.height;
  const sourceWidth = bounds.width / map.width * size.width;
  const sourceHeight = bounds.height / map.height * size.height;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  if (tileCrop) {
    context.drawImage(image, bounds.inset, bounds.inset, bounds.width, bounds.height);
    return;
  }
  context.drawImage(
    image,
    sourceX,
    sourceY,
    sourceWidth,
    sourceHeight,
    bounds.inset,
    bounds.inset,
    bounds.width,
    bounds.height
  );
}

function drawTerrain(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  bounds: TileBounds,
  terrain: HTMLCanvasElement,
  paths: TerrainClipPaths
): void {
  const gridWidth = map.width / map.gridSize;
  const startX = Math.max(0, Math.floor(bounds.x / map.gridSize) - 1);
  const endX = Math.min(gridWidth, Math.ceil((bounds.x + bounds.width) / map.gridSize) + 1);
  const startY = Math.max(0, Math.floor(bounds.y / map.gridSize) - 1);
  const endY = Math.min(map.height / map.gridSize, Math.ceil((bounds.y + bounds.height) / map.gridSize) + 1);
  context.save();
  context.translate(bounds.inset - bounds.x, bounds.inset - bounds.y);
  context.clip(paths.land, "evenodd");
  context.imageSmoothingEnabled = false;
  context.drawImage(
    terrain,
    startX,
    startY,
    Math.max(1, endX - startX),
    Math.max(1, endY - startY),
    startX * map.gridSize,
    startY * map.gridSize,
    Math.max(1, endX - startX) * map.gridSize,
    Math.max(1, endY - startY) * map.gridSize
  );
  drawAreaColorFills(context, map, bounds);
  context.restore();
}

function drawTerrainTextures(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  bounds: TileBounds,
  paths: TerrainClipPaths,
  paperTexture: CanvasImageSource | null
): void {
  const region = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  context.save();
  context.translate(bounds.inset - bounds.x, bounds.inset - bounds.y);
  context.clip(paths.sea, "evenodd");
  context.globalAlpha *= map.style.oceanTextureOpacity;
  drawOriginalMapPatina(context, map.width, map.height, region);
  applyTextureTint(
    context,
    region,
    map.style.oceanTextureTint,
    map.style.oceanTextureTintStrength
  );
  context.restore();
  context.save();
  context.translate(bounds.inset - bounds.x, bounds.inset - bounds.y);
  context.clip(paths.land, "evenodd");
  drawPaperTexture(context, paperTexture ?? getOriginalMapTextureTile(), region, {
    opacity: map.style.landTextureOpacity,
    scale: map.style.landTextureScale
  });
  applyTextureTint(
    context,
    region,
    map.style.landTextureTint,
    map.style.landTextureTintStrength * map.style.landTextureOpacity
  );
  context.restore();
}

function applyTextureTint(
  context: CanvasRenderingContext2D,
  region: { x: number; y: number; width: number; height: number },
  color: string,
  strength: number
): void {
  const alpha = Number.isFinite(strength) ? Math.max(0, Math.min(1, strength)) : 0;
  if (alpha <= 0 || !/^#[0-9a-f]{6}$/i.test(color)) return;
  context.save();
  context.globalCompositeOperation = "color";
  context.globalAlpha *= alpha;
  context.fillStyle = color;
  context.fillRect(region.x, region.y, region.width, region.height);
  context.restore();
}

function drawBorders(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  bounds: TileBounds,
  terrainPaths: TerrainClipPaths,
  paths: RuntimeBoundaryPaths
): void {
  drawCoastEffects(context, paths.coast, map, bounds, terrainPaths);
  const localClip = (source: Path2D): Path2D => {
    const clip = new Path2D();
    clip.addPath(source, new DOMMatrix().translate(bounds.inset - bounds.x, bounds.inset - bounds.y));
    return clip;
  };
  strokeOriginalMapBoundaries(context, paths, map.style, {
    ...(map.nativeVisuals ? {} : { landClip: localClip(terrainPaths.land), seaClip: localClip(terrainPaths.sea) }),
    internalDashLength: map.style.internalDashLength,
    internalDashGap: map.style.internalDashGap,
    seaInternalDashLength: map.style.seaInternalDashLength,
    seaInternalDashGap: map.style.seaInternalDashGap,
    drawCoastEffects: false
  });
}

export function createRuntimeBoundaryPaths(
  map: MapDocument,
  bounds: TileBounds,
  boundaryGeometry: RuntimeTileBoundaryGeometry
): RuntimeBoundaryPaths {
  const segments: BoundarySegment[] = [];
  const { exactCoastline } = boundaryGeometry;
  const padding = 4;
  const startX = Math.floor(bounds.x / map.gridSize) - padding;
  const endX = Math.ceil((bounds.x + bounds.width) / map.gridSize) + padding;
  const startY = Math.floor(bounds.y / map.gridSize) - padding;
  const endY = Math.ceil((bounds.y + bounds.height) / map.gridSize) + padding;
  visitMapBoundaries(map, (x1, y1, x2, y2, kind) => {
    if (kind === "coast" && (boundaryGeometry.coastline || exactCoastline.coversSegment(x1, y1, x2, y2))) return;
    segments.push({
      x1: bounds.inset + x1 - bounds.x,
      y1: bounds.inset + y1 - bounds.y,
      x2: bounds.inset + x2 - bounds.x,
      y2: bounds.inset + y2 - bounds.y,
      kind
    });
  }, startX, startY, endX, endY);
  const paths = createSmoothedBoundaryPaths(segments, { coastIterations: 2, internalIterations: 2,
    coastGridSize: map.gridSize, internalGridSize: map.gridSize,
    fixedJunctions: vectorBoundaryJunctions(boundaryGeometry.vectorBoundaries, {
      x: startX * map.gridSize, y: startY * map.gridSize,
      width: (endX - startX) * map.gridSize, height: (endY - startY) * map.gridSize
    }).map(point => ({ x: bounds.inset + point.x - bounds.x, y: bounds.inset + point.y - bounds.y })) });
  const margin = Math.max(map.style.coastWidth, map.style.coastGlowWidth * 1.55 + map.style.coastGlowOffset,
    map.style.coastShadowWidth + map.style.coastShadowOffset, map.style.borderWidth, map.style.seaBorderWidth);
  const visible = { x: bounds.x - margin, y: bounds.y - margin, width: bounds.width + 2 * margin, height: bounds.height + 2 * margin };
  for (const line of boundaryGeometry.coastline ?? []) {
    if (!line.points.length || !intersects(line.bounds, visible)) continue;
    const first = line.points[0]!;
    paths.coast.moveTo(bounds.inset + first.x - bounds.x, bounds.inset + first.y - bounds.y);
    for (const point of line.points.slice(1)) paths.coast.lineTo(bounds.inset + point.x - bounds.x, bounds.inset + point.y - bounds.y);
    if (line.closed) paths.coast.closePath();
  }
  for (const boundary of boundaryGeometry.vectorBoundaries) {
    const kind = mapVectorBoundaryKind(map, boundary);
    if (!kind || boundary.points.length < 2) continue;
    if (kind === 'coast' && boundaryGeometry.coastline) continue;
    if (!intersects(boundary.bounds, visible)) continue;
    const first = boundary.points[0]!;
    const path = paths[kind];
    path.moveTo(bounds.inset + first.x - bounds.x, bounds.inset + first.y - bounds.y);
    for (let index = 1; index < boundary.points.length; index += 1) {
      const point = boundary.points[index]!;
      path.lineTo(bounds.inset + point.x - bounds.x, bounds.inset + point.y - bounds.y);
    }
    if (boundary.closed) path.closePath();
  }
  return paths;
}

function drawCoastEffects(
  context: CanvasRenderingContext2D,
  coast: Path2D,
  map: MapDocument,
  bounds: TileBounds,
  terrainPaths: TerrainClipPaths
): void {
  if ((!map.style.coastGlowEnabled || map.style.coastGlowOpacity <= 0 || map.style.coastGlowWidth <= 0)
    && (!map.style.coastShadowEnabled || map.style.coastShadowOpacity <= 0 || map.style.coastShadowWidth <= 0)) return;
  const effectCanvas = createCanvas(context.canvas.width, context.canvas.height);
  const effectContext = effectCanvas.getContext("2d");
  if (!effectContext) return;
  effectContext.scale(bounds.pixelRatio ?? 1, bounds.pixelRatio ?? 1);
  const composite = (clip: Path2D): void => {
    context.save();
    const offsetX = bounds.inset - bounds.x;
    const offsetY = bounds.inset - bounds.y;
    context.translate(offsetX, offsetY);
    context.clip(clip, "evenodd");
    context.translate(-offsetX, -offsetY);
    context.drawImage(effectCanvas, 0, 0, effectCanvas.width / (bounds.pixelRatio ?? 1), effectCanvas.height / (bounds.pixelRatio ?? 1));
    context.restore();
    effectContext.clearRect(0, 0, effectCanvas.width, effectCanvas.height);
  };

  if (map.style.coastShadowEnabled && map.style.coastShadowOpacity > 0 && map.style.coastShadowWidth > 0) {
    strokeCoastEffectBands(effectContext, coast, map.style.coastShadowColor, [{
      range: map.style.coastShadowWidth,
      opacity: map.style.coastShadowOpacity
    }], map.style.coastShadowOffset, map.style.coastEffectMode === "gradient");
    composite(terrainPaths.sea);
  }
  if (map.style.coastGlowEnabled && map.style.coastGlowOpacity > 0 && map.style.coastGlowWidth > 0) {
    strokeCoastEffectBands(effectContext, coast, map.style.coastGlowColor, [
      { range: map.style.coastGlowWidth * 1.55, opacity: map.style.coastGlowOpacity * 0.6 },
      { range: map.style.coastGlowWidth, opacity: map.style.coastGlowOpacity }
    ], map.style.coastGlowOffset, map.style.coastEffectMode === "gradient");
    composite(map.style.coastGlowPlacement === "inner" ? terrainPaths.land : terrainPaths.sea);
  }
}

export function strokeCoastEffectBands(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  coast: Path2D,
  color: string,
  bands: readonly { range: number; opacity: number }[],
  distance: number,
  gradient: boolean
): void {
  context.save();
  context.lineCap = "round";
  context.lineJoin = "round";
  context.strokeStyle = color;
  context.setLineDash([]);
  for (const band of bands) {
    if (band.range <= 0 || band.opacity <= 0) continue;
    context.globalCompositeOperation = "source-over";
    if (!gradient) {
      context.globalAlpha = band.opacity;
      context.lineWidth = Math.max(0.1, (distance + band.range) * 2);
      context.stroke(coast);
      continue;
    }
    const steps = 12;
    const layerAlpha = 1 - Math.pow(1 - Math.min(1, band.opacity), 1 / steps);
    for (let step = steps; step >= 1; step -= 1) {
      context.globalAlpha = layerAlpha;
      context.lineWidth = Math.max(0.1, (distance + band.range * step / steps) * 2);
      context.stroke(coast);
    }
  }
  if (distance > 0) {
    context.globalCompositeOperation = "destination-out";
    context.globalAlpha = 1;
    context.lineWidth = distance * 2;
    context.stroke(coast);
  }
  context.restore();
}

function drawLinework(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  bounds: TileBounds,
  layer: LineworkVisualLayer
): void {
  const visible: Rect = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  context.save();
  context.translate(bounds.inset - bounds.x, bounds.inset - bounds.y);
  context.strokeStyle = map.style.borderColor;
  context.lineWidth = map.style.borderWidth;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.setLineDash([]);
  for (const stroke of layer.strokes) {
    if (stroke.points.length < 2 || !intersects(stroke.bounds, visible)) continue;
    context.beginPath();
    context.moveTo(stroke.points[0]!.x, stroke.points[0]!.y);
    for (let index = 1; index < stroke.points.length; index += 1) {
      context.lineTo(stroke.points[index]!.x, stroke.points[index]!.y);
    }
    if (stroke.closed) context.closePath();
    context.stroke();
  }
  context.restore();
}

function drawPaint(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  bounds: TileBounds,
  layer: PaintVisualLayer,
  boundaryPaths: RuntimeBoundaryPaths | null,
  iconImages: ReadonlyMap<string, CanvasImageSource>,
  backdropSource: CanvasImageSource = context.canvas
): void {
  const paintCanvas = createCanvas(context.canvas.width, context.canvas.height);
  const paintContext = paintCanvas.getContext("2d", { alpha: true });
  if (!paintContext) {
    paintCanvas.width = 0;
    paintCanvas.height = 0;
    return;
  }
  const needsBackdrop = layer.strokes.some((stroke) => stroke.mode === "blur" || stroke.mode === "sharpen");
  const backdrop = needsBackdrop ? createCanvas(context.canvas.width, context.canvas.height) : null;
  backdrop?.getContext("2d", { alpha: true })?.drawImage(backdropSource, 0, 0);
  const density = bounds.pixelRatio ?? 1;
  const scaledPaths = boundaryPaths && density !== 1 ? {
    coast: new Path2D(), land: new Path2D(), sea: new Path2D()
  } : boundaryPaths;
  if (scaledPaths && boundaryPaths && scaledPaths !== boundaryPaths) {
    for (const kind of ["coast", "land", "sea"] as const) {
      scaledPaths[kind].addPath(boundaryPaths[kind], new DOMMatrix().scale(density));
    }
  }
  const transform = {
    scale: density,
    offsetX: (bounds.inset - bounds.x) * density,
    offsetY: (bounds.inset - bounds.y) * density,
    visible: {
      x: bounds.x - bounds.inset,
      y: bounds.y - bounds.inset,
      width: bounds.width + bounds.inset * 2,
      height: bounds.height + bounds.inset * 2
    }
  };
  renderPaintLayerStrokes(
    paintContext,
    layer.strokes,
    transform,
    backdrop,
    scaledPaths ? {
      paths: scaledPaths,
      style: map.style,
      scale: density
    } : null,
    iconImages
  );
  context.drawImage(paintCanvas, 0, 0, paintCanvas.width / density, paintCanvas.height / density);
  if (backdrop) {
    backdrop.width = 0;
    backdrop.height = 0;
  }
  paintCanvas.width = 0;
  paintCanvas.height = 0;
}

function drawAnnotations(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  bounds: TileBounds,
  annotationImages: ReadonlyMap<string, CanvasImageSource>,
  placement: BoundaryPlacement
): void {
  const tile = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  context.save();
  context.translate(bounds.inset - bounds.x, bounds.inset - bounds.y);
  for (const annotation of map.annotations) {
    const area = annotationBounds(annotation);
    if (!intersects(area, tile)) continue;
    if (resolveMapObjectBoundaryPlacement(annotation.boundaryPlacement, map.style.objectBoundaryPlacement) !== placement) continue;
    drawMapAnnotation(context, annotation, annotationImages.get(annotation.assetId) ?? null);
  }
  context.restore();
}

function drawLabels(
  context: CanvasRenderingContext2D,
  map: MapDocument,
  bounds: TileBounds,
  placement: BoundaryPlacement
): void {
  const tile = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
  context.save();
  context.translate(bounds.inset - bounds.x, bounds.inset - bounds.y);
  for (const label of map.labels) {
    if (!label.visible || !label.text || !intersects(mapLabelBounds(label), tile)) continue;
    if (resolveMapObjectBoundaryPlacement(label.boundaryPlacement, map.style.objectBoundaryPlacement) !== placement) continue;
    drawMapLabel(context, label);
  }
  context.restore();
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
  return values.find((value): value is number => typeof value === "number" && Number.isFinite(value)) ?? 0;
}

function intersects(left: Rect, right: Rect): boolean {
  return left.x <= right.x + right.width &&
    left.x + left.width >= right.x &&
    left.y <= right.y + right.height &&
    left.y + left.height >= right.y;
}
