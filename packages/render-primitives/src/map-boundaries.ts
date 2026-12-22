import {
  areaVisualTerrain,
  PackedRTree,
  mapVectorBoundaries,
  type MapDocument,
  type Point,
  type Rect,
  type MapStyle,
  type MapVectorBoundary
} from "@wc2/domain";
import { visitMarchingSquaresCoastline } from "./marching-squares";

export type MapBoundaryKind = "coast" | "land" | "sea";
export const RASTER_BOUNDARY_ID_PREFIX = "raster-outline:";

export interface MapBoundaryPaths {
  coast: Path2D;
  land: Path2D;
  sea: Path2D;
}

export interface BoundaryStrokeOptions {
  landClip?: Path2D;
  seaClip?: Path2D;
  scale?: number;
  minimumCoast?: number;
  minimumGlow?: number;
  minimumInternal?: number;
  internalDashLength?: number;
  internalDashGap?: number;
  seaInternalDashLength?: number;
  seaInternalDashGap?: number;
  drawCoastEffects?: boolean;
}

export type BoundaryMapStyle = Pick<MapStyle,
  | "borderColor"
  | "borderWidth"
  | "borderLineStyle"
  | "seaBorderColor"
  | "seaBorderWidth"
  | "seaBorderLineStyle"
  | "coastColor"
  | "coastWidth"
  | "coastLineStyle"
  | "coastEffectMode"
  | "coastGlowEnabled"
  | "coastGlowPlacement"
  | "coastGlowColor"
  | "coastGlowWidth"
  | "coastGlowOffset"
  | "coastGlowOpacity"
  | "coastShadowEnabled"
  | "coastShadowColor"
  | "coastShadowWidth"
  | "coastShadowOffset"
  | "coastShadowOpacity"
  | "internalDashLength"
  | "internalDashGap"
  | "seaInternalDashLength"
  | "seaInternalDashGap"
>;

export type BoundaryVisitor = (
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  kind: MapBoundaryKind,
  areaA?: number,
  areaB?: number
) => void;

export function mapVectorBoundaryKind(
  map: Pick<MapDocument, "areas">,
  boundary: Pick<MapVectorBoundary, "areaA" | "areaB">
): MapBoundaryKind | null {
  const areaA = boundary.areaA >= 0 ? map.areas[boundary.areaA] : undefined;
  const areaB = boundary.areaB >= 0 ? map.areas[boundary.areaB] : undefined;
  if (!areaA && !areaB) return null;
  const areaAIsLand = areaVisualTerrain(areaA) === "land";
  const areaBIsLand = areaVisualTerrain(areaB) === "land";
  if (areaAIsLand !== areaBIsLand) return "coast";
  return areaAIsLand ? "land" : "sea";
}

export function visitMapBoundaries(
  map: MapDocument,
  visitor: BoundaryVisitor,
  startCellX = 0,
  startCellY = 0,
  endCellX = map.width / map.gridSize,
  endCellY = map.height / map.gridSize
): void {
  visitInternalMapBoundaries(map, visitor, startCellX, startCellY, endCellX, endCellY);
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const startX = Math.max(0, Math.floor(startCellX));
  const startY = Math.max(0, Math.floor(startCellY));
  const endX = Math.min(gridWidth, Math.ceil(endCellX));
  const endY = Math.min(gridHeight, Math.ceil(endCellY));
  visitMarchingSquaresCoastline(map, visitor, startX, startY, endX, endY);
}

export function visitInternalMapBoundaries(
  map: MapDocument,
  visitor: BoundaryVisitor,
  startCellX = 0,
  startCellY = 0,
  endCellX = map.width / map.gridSize,
  endCellY = map.height / map.gridSize,
  coverage?: ExactInternalBoundaryCoverage
): void {
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const startX = Math.max(0, Math.floor(startCellX));
  const startY = Math.max(0, Math.floor(startCellY));
  const endX = Math.min(gridWidth, Math.ceil(endCellX));
  const endY = Math.min(gridHeight, Math.ceil(endCellY));
  const exactCoverage = coverage ?? createExactInternalBoundaryCoverage(map);
  const isLand = (areaId: number): boolean => areaVisualTerrain(map.areas[areaId]) === "land";

  for (let cellY = startY; cellY < endY; cellY += 1) {
    for (let cellX = startX; cellX < endX; cellX += 1) {
      const index = cellY * gridWidth + cellX;
      const areaId = map.areaIds[index] ?? -1;
      if (cellX + 1 < gridWidth) {
        const neighborId = map.areaIds[index + 1] ?? -1;
        if (areaId !== neighborId) {
          if (isLand(areaId) === isLand(neighborId)) {
            const x = (cellX + 1) * map.gridSize;
            if (!exactCoverage.coversSegment(
              areaId,
              neighborId,
              x,
              cellY * map.gridSize,
              x,
              (cellY + 1) * map.gridSize
            )) {
              visitor(x, cellY * map.gridSize, x, (cellY + 1) * map.gridSize, isLand(areaId) ? "land" : "sea", areaId, neighborId);
            }
          }
        }
      }
      if (cellY + 1 < gridHeight) {
        const neighborId = map.areaIds[index + gridWidth] ?? -1;
        if (areaId !== neighborId) {
          if (isLand(areaId) === isLand(neighborId)) {
            const y = (cellY + 1) * map.gridSize;
            if (!exactCoverage.coversSegment(
              areaId,
              neighborId,
              cellX * map.gridSize,
              y,
              (cellX + 1) * map.gridSize,
              y
            )) {
              visitor(cellX * map.gridSize, y, (cellX + 1) * map.gridSize, y, isLand(areaId) ? "land" : "sea", areaId, neighborId);
            }
          }
        }
      }
    }
  }
}

interface ExactInternalBoundarySegment {
  bounds: Rect;
  start: Point;
  end: Point;
  openStart: boolean;
  openEnd: boolean;
  rasterTrace: boolean;
  tolerance: number;
}

export interface ExactInternalBoundaryCoverage {
  coversSegment(areaA: number, areaB: number, x1: number, y1: number, x2: number, y2: number): boolean;
}

export class ExactInternalBoundaryCoverageCache {
  private gridSize = -1;
  private entries = new Map<number, { boundaries: MapVectorBoundary[]; segments: ExactInternalBoundarySegment[];
    index?: PackedRTree<ExactInternalBoundarySegment> }>();

  prepare(map: MapDocument): ExactInternalBoundaryCoverage {
    if (this.gridSize !== map.gridSize) { this.entries.clear(); this.gridSize = map.gridSize; }
    const groups = new Map<number, MapVectorBoundary[]>();
    for (const boundary of mapVectorBoundaries(map)) {
      if (boundary.points.length < 2 || mapVectorBoundaryKind(map, boundary) === 'coast') continue;
      const key = areaPairKey(boundary.areaA, boundary.areaB), group = groups.get(key);
      if (group) group.push(boundary); else groups.set(key, [boundary]);
    }
    for (const key of this.entries.keys()) if (!groups.has(key)) this.entries.delete(key);
    for (const [key, boundaries] of groups) {
      const previous = this.entries.get(key);
      if (previous?.boundaries.length === boundaries.length && boundaries.every((value, i) => previous.boundaries[i] === value)) continue;
      const segments = createCoverageSegments(map, boundaries);
      this.entries.set(key, { boundaries, segments,
        ...(segments.length > 32 ? { index: new PackedRTree(segments.map(value => ({ bounds: value.bounds, value }))) } : {}) });
    }
    const entries = this.entries;
    return {
      coversSegment(areaA, areaB, x1, y1, x2, y2) {
        const entry = entries.get(areaPairKey(areaA, areaB));
        if (!entry) return false;
        const start = { x: x1, y: y1 }, end = { x: x2, y: y2 };
        const midpoint = { x: (x1 + x2) * 0.5, y: (y1 + y2) * 0.5 };
        const bounds = segmentBounds(start, end);
        return (entry.index?.search(bounds) ?? entry.segments).some(candidate => {
          const coverage = candidate.bounds;
          if (coverage.x > bounds.x + bounds.width || coverage.y > bounds.y + bounds.height
            || coverage.x + coverage.width < bounds.x || coverage.y + coverage.height < bounds.y) return false;
          const projection = projectPointToSegment(midpoint, candidate.start, candidate.end);
          if (projection.distance > candidate.tolerance) return false;
          if (candidate.rasterTrace) return true;
          const touchesOpenEndpoint = candidate.openStart && projection.ratio <= 1e-5 || candidate.openEnd && projection.ratio >= 1 - 1e-5;
          return !touchesOpenEndpoint || segmentAlignment(start, end, candidate.start, candidate.end) >= 0.85;
        });
      }
    };
  }
}

export function createExactInternalBoundaryCoverage(map: MapDocument): ExactInternalBoundaryCoverage {
  return new ExactInternalBoundaryCoverageCache().prepare(map);
}

function createCoverageSegments(map: MapDocument, boundaries: readonly MapVectorBoundary[]): ExactInternalBoundarySegment[] {
  const tolerance = Math.max(0.5, map.gridSize * 1.05);
  const segments: ExactInternalBoundarySegment[] = [];
  for (const boundary of boundaries) {
    const sourceTrace = boundary.id.startsWith('raster-outline:source:');
    const sharedTrace = boundary.id.startsWith('raster-outline:shared:');
    const segmentCount = boundary.closed ? boundary.points.length : boundary.points.length - 1;
    let boundaryTolerance = sharedTrace ? Math.max(tolerance, map.gridSize * 3) : tolerance;
    if (sourceTrace) for (let i = 0; i < segmentCount; i++) {
      const a = boundary.points[i]!, b = boundary.points[(i + 1) % boundary.points.length]!;
      boundaryTolerance = Math.max(boundaryTolerance, map.gridSize * 2, Math.hypot(b.x - a.x, b.y - a.y) * 3);
    }
    for (let index = 0; index < segmentCount; index += 1) {
      const start = boundary.points[index]!;
      const end = boundary.points[(index + 1) % boundary.points.length]!;
      segments.push({
        bounds: expandedSegmentBounds(start, end, boundaryTolerance),
        start, end,
        openStart: !boundary.closed && index === 0,
        openEnd: !boundary.closed && index === segmentCount - 1,
        rasterTrace: boundary.id.startsWith(RASTER_BOUNDARY_ID_PREFIX),
        tolerance: boundaryTolerance
      });
    }
  }
  return segments;
}

function segmentBounds(start: Point, end: Point): Rect {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y)
  };
}

function expandedSegmentBounds(start: Point, end: Point, padding: number): Rect {
  const bounds = segmentBounds(start, end);
  return {
    x: bounds.x - padding,
    y: bounds.y - padding,
    width: bounds.width + padding * 2,
    height: bounds.height + padding * 2
  };
}

function projectPointToSegment(point: Point, start: Point, end: Point): { distance: number; ratio: number } {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const ratio = lengthSquared <= 1e-12
    ? 0
    : Math.max(0, Math.min(1, ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) / lengthSquared));
  return {
    ratio,
    distance: Math.hypot(
      point.x - start.x - deltaX * ratio,
      point.y - start.y - deltaY * ratio
    )
  };
}

function segmentAlignment(leftStart: Point, leftEnd: Point, rightStart: Point, rightEnd: Point): number {
  const leftX = leftEnd.x - leftStart.x;
  const leftY = leftEnd.y - leftStart.y;
  const rightX = rightEnd.x - rightStart.x;
  const rightY = rightEnd.y - rightStart.y;
  const magnitude = Math.hypot(leftX, leftY) * Math.hypot(rightX, rightY);
  return magnitude <= 1e-12 ? 0 : Math.abs((leftX * rightX + leftY * rightY) / magnitude);
}

function areaPairKey(areaA: number, areaB: number): number {
  return (Math.min(areaA, areaB) + 1) * 65536 + Math.max(areaA, areaB) + 1;
}

export function strokeOriginalMapBoundaries(
  context: CanvasRenderingContext2D,
  paths: MapBoundaryPaths,
  style: BoundaryMapStyle,
  options: BoundaryStrokeOptions = {}
): void {
  const scale = options.scale ?? 1;
  const width = (base: number, minimum = 0): number => Math.max(minimum, base * scale);
  const setDash = (
    lineStyle: MapStyle["coastLineStyle"],
    dashLength = style.internalDashLength,
    dashGap = style.internalDashGap
  ): void => {
    context.setLineDash(lineStyle === "dashed" ? [width(dashLength, 1), width(dashGap, 1)] : []);
  };
  context.save();
  const inheritedAlpha = context.globalAlpha;
  context.lineCap = "round";
  context.lineJoin = "round";

  setDash("solid");
  if (options.drawCoastEffects !== false
    && style.coastShadowEnabled
    && style.coastShadowOpacity > 0
    && style.coastShadowWidth > 0) {
    context.strokeStyle = style.coastShadowColor;
    strokeCoastEffect(style.coastShadowWidth, style.coastShadowOpacity);
  }
  if (options.drawCoastEffects !== false
    && style.coastGlowEnabled
    && style.coastGlowOpacity > 0
    && style.coastGlowWidth > 0) {
    context.strokeStyle = style.coastGlowColor;
    if (style.coastEffectMode === "gradient") {
      strokeCoastEffect(style.coastGlowWidth * 1.55, style.coastGlowOpacity);
    } else {
      context.globalAlpha = inheritedAlpha * style.coastGlowOpacity * 0.6;
      context.lineWidth = width(style.coastGlowWidth * 1.55, options.minimumGlow ?? 0);
      context.stroke(paths.coast);
      context.globalAlpha = inheritedAlpha * style.coastGlowOpacity;
      context.lineWidth = width(style.coastGlowWidth, options.minimumGlow === undefined ? 0 : options.minimumGlow * 0.72);
      context.stroke(paths.coast);
    }
  }

  context.strokeStyle = style.borderColor;
  context.globalAlpha = inheritedAlpha * 0.62;
  context.lineWidth = width(style.borderWidth, options.minimumInternal ?? 0);
  setDash(
    style.borderLineStyle,
    options.internalDashLength ?? style.internalDashLength,
    options.internalDashGap ?? style.internalDashGap
  );
  context.save();
  if (options.landClip) context.clip(options.landClip, "evenodd");
  context.stroke(paths.land);
  context.restore();

  context.strokeStyle = style.seaBorderColor;
  context.lineWidth = width(style.seaBorderWidth, options.minimumInternal ?? 0);
  setDash(
    style.seaBorderLineStyle,
    options.seaInternalDashLength ?? style.seaInternalDashLength,
    options.seaInternalDashGap ?? style.seaInternalDashGap
  );
  context.save();
  if (options.seaClip) context.clip(options.seaClip, "evenodd");
  context.stroke(paths.sea);
  context.restore();

  setDash(style.coastLineStyle);
  context.globalAlpha = inheritedAlpha * 0.96;
  context.strokeStyle = style.coastColor;
  context.lineWidth = width(style.coastWidth, options.minimumCoast ?? 0);
  context.stroke(paths.coast);
  context.restore();

  function strokeCoastEffect(baseWidth: number, opacity: number): void {
    if (style.coastEffectMode !== "gradient") {
      context.globalAlpha = inheritedAlpha * opacity;
      context.lineWidth = width(baseWidth, options.minimumGlow ?? 0);
      context.stroke(paths.coast);
      return;
    }
    const steps = 12;
    const layerAlpha = 1 - Math.pow(1 - Math.min(1, opacity), 1 / steps);
    for (let step = steps; step >= 1; step -= 1) {
      context.globalAlpha = inheritedAlpha * layerAlpha;
      context.lineWidth = width(baseWidth * step / steps, options.minimumGlow ?? 0);
      context.stroke(paths.coast);
    }
  }
}
