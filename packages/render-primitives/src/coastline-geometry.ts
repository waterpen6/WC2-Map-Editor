import {
  areaVisualTerrain,
  hasDetachedSourceAreaCoasts,
  coalesceMapVectorBoundaries,
  PackedRTree,
  mapVectorBoundaries,
  mapContentLayer,
  normalizeVectorAreaLoops,
  SOURCE_COAST_COMPATIBILITY_VERSION,
  type MapDocument,
  type Point,
  type Rect
} from "@wc2/domain";
import {
  visitClosedMarchingSquaresCoastline,
} from "./marching-squares";
import { mapVectorBoundaryKind, RASTER_BOUNDARY_ID_PREFIX } from "./map-boundaries";
import { CoastlineProjectionIndex } from "./coastline-projection";
import { isDetachedSourceCoastJunction } from './source-area-coastline';
import {
  createSmoothedBoundaryPolylines,
  type BoundaryPolyline,
  type BoundarySegment
} from "./smoothed-boundaries";

interface ExactCoastSegment {
  start: Point;
  end: Point;
}
const sourceCoastSegmentIndexes = new WeakMap<readonly BoundaryPolyline[], PackedRTree<ExactCoastSegment>>();

export interface ExactCoastlineOverlay {
  polylines: BoundaryPolyline[];
  coversSegment(x1: number, y1: number, x2: number, y2: number): boolean;
}

export function hasSourceContourTopology(map: MapDocument): boolean {
  const layer = mapContentLayer(map);
  return map.imageImport?.mode === 'smart'
    && layer?.vectorAreaShapes.length === Object.keys(map.areas).length
    && layer.vectorBoundaries.length > 0
    && ((layer.sourceCoastVersion ?? 0) >= SOURCE_COAST_COMPATIBILITY_VERSION
      || layer.vectorBoundaries.every(boundary => boundary.id.startsWith('source-coast:') || boundary.id.startsWith('raster-outline:source:')));
}

export function hasCompleteVectorCoastline(map: MapDocument): boolean {
  if (map.nativeVisuals || hasDetachedSourceAreaCoasts(map)) return false;
  const landIds = Object.values(map.areas).filter(area => areaVisualTerrain(area) === 'land').map(area => area.id);
  const faces = new Set(mapContentLayer(map)?.vectorAreaShapes.filter(shape => shape.loops.length).map(shape => shape.areaId));
  return landIds.length > 0 && landIds.every(id => faces.has(id));
}

export function createExactCoastlineOverlay(map: MapDocument): ExactCoastlineOverlay {
  const tolerance = Math.max(1, map.gridSize * 1.75);
  const polylines: BoundaryPolyline[] = [];
  const indexedSegments: Array<{ bounds: Rect; value: ExactCoastSegment }> = [];
  const coastBoundaries = mapVectorBoundaries(map).filter(boundary =>
    
    
    
    (!boundary.id.startsWith(RASTER_BOUNDARY_ID_PREFIX)
      || boundary.id.startsWith('raster-outline:source:')
      || boundary.id.startsWith('raster-outline:shared:'))
    && boundary.points.length >= 2 && mapVectorBoundaryKind(map, boundary) === "coast");
  for (const boundary of coalesceMapVectorBoundaries(coastBoundaries)) {
    const points = boundary.points.map((point) => ({ ...point }));
    polylines.push({ points, closed: boundary.closed });
    const segmentCount = boundary.closed ? points.length : points.length - 1;
    for (let index = 0; index < segmentCount; index += 1) {
      const start = points[index]!;
      const end = points[(index + 1) % points.length]!;
      indexedSegments.push({
        bounds: expandedSegmentBounds(start, end, tolerance),
        value: { start, end }
      });
    }
  }
  let index: PackedRTree<ExactCoastSegment> | undefined;
  return {
    polylines,
    coversSegment(x1, y1, x2, y2) {
      index ??= new PackedRTree(indexedSegments);
      const start = { x: x1, y: y1 };
      const end = { x: x2, y: y2 };
      const bounds = segmentBounds(start, end);
      const midpoint = { x: (x1 + x2) * 0.5, y: (y1 + y2) * 0.5 };
      return index.search(bounds).some((candidate) => {
        const candidateMidpoint = {
          x: (candidate.start.x + candidate.end.x) * 0.5,
          y: (candidate.start.y + candidate.end.y) * 0.5
        };
        return Math.min(
          pointToSegmentDistance(midpoint, candidate.start, candidate.end),
          pointToSegmentDistance(start, candidate.start, candidate.end),
          pointToSegmentDistance(end, candidate.start, candidate.end),
          pointToSegmentDistance(candidateMidpoint, start, end)
        ) <= tolerance;
      });
    }
  };
}

export function createSmoothedCoastlinePolylines(
  map: MapDocument,
  iterations = 2
): BoundaryPolyline[] {
  
  
  if (hasCompleteVectorCoastline(map)) {
    return createTerrainCoastlinePolylines(map, iterations);
  }
  const exact = createExactCoastlineOverlay(map);
  if (hasSourceContourTopology(map)) return exact.polylines;
  const raster = createRasterCoastlinePolylines(map, iterations, exact);
  return [...raster, ...exact.polylines];
}

export function createSmoothedCoastlinePolylinesInBounds(
  map: MapDocument,
  bounds: Rect,
  iterations = 2
): BoundaryPolyline[] {
  const padding = map.gridSize * 5;
  const visible = {
    x: Math.max(0, bounds.x - padding),
    y: Math.max(0, bounds.y - padding),
    width: Math.min(map.width, bounds.x + bounds.width + padding) - Math.max(0, bounds.x - padding),
    height: Math.min(map.height, bounds.y + bounds.height + padding) - Math.max(0, bounds.y - padding)
  };
  
  
  return createSmoothedCoastlinePolylines(map, iterations)
    .filter(polyline => polylineIntersectsRect(polyline, visible));
}

export function createTerrainCoastlinePolylines(
  map: MapDocument,
  iterations = 2
): BoundaryPolyline[] {
  const shapes = mapContentLayer(map)?.vectorAreaShapes ?? [];
  const landIds = new Set(Object.values(map.areas).filter(area => areaVisualTerrain(area) === 'land').map(area => area.id));
  const landShapes = shapes.filter(shape => landIds.has(shape.areaId));
  if (!hasDetachedSourceAreaCoasts(map) && landIds.size > 0 && new Set(landShapes.map(shape => shape.areaId)).size === landIds.size) {
    return normalizeVectorAreaLoops(landShapes.flatMap(shape => shape.loops),
      (mapContentLayer(map)?.sourceCoastVersion ?? 0) >= 9 ? 1e-7 : undefined)
      .map(points => ({ points, closed: true }));
  }
  return createRasterCoastlinePolylines(map, iterations)
    .filter((polyline) => polyline.closed);
}

function createRasterCoastlinePolylines(
  map: MapDocument,
  iterations: number,
  exact?: ExactCoastlineOverlay
): BoundaryPolyline[] {
  const segments: BoundarySegment[] = [];
  visitClosedMarchingSquaresCoastline(map, (x1, y1, x2, y2, kind) => {
    if (exact?.coversSegment(x1, y1, x2, y2)) return;
    segments.push({ x1, y1, x2, y2, kind });
  });
  return createSmoothedBoundaryPolylines(segments, {
    coastIterations: iterations,
    coastGridSize: map.gridSize,
    internalIterations: 0
  }).coast;
}

const coastProjectionIndexes = new WeakMap<readonly BoundaryPolyline[], CoastlineProjectionIndex>();

export function snapInternalBoundaryEndpointsToCoastline(
  map: MapDocument,
  internal: readonly BoundaryPolyline[],
  coastline: readonly BoundaryPolyline[],
  sourceCoastline?: readonly BoundaryPolyline[]
): BoundaryPolyline[] {
  if (internal.length === 0) return [];
  const tolerance = Math.max(1, map.gridSize * 2.5);
  if (coastline.length === 0) {
    return internal.map((polyline) => ({
      closed: polyline.closed,
      points: polyline.points.map((point) => ({ ...point }))
    }));
  }
  let index = coastProjectionIndexes.get(coastline);
  const projectionIndex = () => {
    if (!index) { index = new CoastlineProjectionIndex(coastline); coastProjectionIndexes.set(coastline, index); }
    return index;
  };
  const onSourceCoast = (point: Point): boolean => {
    if (!sourceCoastline) return false;
    let sourceIndex = sourceCoastSegmentIndexes.get(sourceCoastline);
    if (!sourceIndex) {
      sourceIndex = new PackedRTree(sourceCoastline.flatMap(line =>
        line.points.slice(0, line.closed ? undefined : -1).map((start, i) => {
          const end = line.points[(i + 1) % line.points.length]!;
          return { bounds: expandedSegmentBounds(start, end, 1e-4), value: { start, end } };
        })));
      sourceCoastSegmentIndexes.set(sourceCoastline, sourceIndex);
    }
    return sourceIndex.search({ x: point.x - 1e-4, y: point.y - 1e-4, width: 2e-4, height: 2e-4 })
      .some(segment => pointToSegmentDistance(point, segment.start, segment.end) <= 1e-4);
  };
  const snapped = new Map<string, Point>();
  const snap = (point: Point): Point => {
    const key = `${point.x}:${point.y}`;
    const cached = snapped.get(key);
    if (cached) return { ...cached };
    if (!isCoastalGridPoint(map, point) && !isDetachedSourceCoastJunction(map, point) && !onSourceCoast(point)) return { ...point };
    
    
    if (projectionIndex().project(point, 1e-4)) {
      snapped.set(key, point);
      return { ...point };
    }
    const result = { ...(projectionIndex().project(point, tolerance)?.point ?? point) };
    snapped.set(key, result);
    return result;
  };

  return internal.map((polyline) => {
    const points = polyline.points.map((point) => ({ ...point }));
    if (!polyline.closed && points.length >= 2) {
      points[0] = snap(points[0]!);
      points[points.length - 1] = snap(points[points.length - 1]!);
    }
    return { closed: polyline.closed, points };
  });
}

export function createPathFromPolylines(polylines: readonly BoundaryPolyline[]): Path2D {
  const path = new Path2D();
  for (const polyline of polylines) {
    const first = polyline.points[0];
    if (!first || polyline.points.length < 2) continue;
    path.moveTo(first.x, first.y);
    for (let index = 1; index < polyline.points.length; index += 1) {
      const point = polyline.points[index]!;
      path.lineTo(point.x, point.y);
    }
    if (polyline.closed) path.closePath();
  }
  return path;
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

function pointToSegmentDistance(point: Point, start: Point, end: Point): number {
  const closest = closestPointOnSegment(point, start, end);
  return Math.hypot(point.x - closest.x, point.y - closest.y);
}

function polylineIntersectsRect(polyline: BoundaryPolyline, rect: Rect): boolean {
  if (polyline.points.length === 0) return false;
  let minX = polyline.points[0]!.x;
  let minY = polyline.points[0]!.y;
  let maxX = minX;
  let maxY = minY;
  for (const point of polyline.points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return minX <= rect.x + rect.width &&
    maxX >= rect.x &&
    minY <= rect.y + rect.height &&
    maxY >= rect.y;
}

function closestPointOnSegment(point: Point, start: Point, end: Point): Point {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const ratio = lengthSquared === 0
    ? 0
    : Math.max(0, Math.min(1, ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) / lengthSquared));
  return {
    x: start.x + deltaX * ratio,
    y: start.y + deltaY * ratio
  };
}

export function isCoastalGridPoint(map: MapDocument, point: Point): boolean {
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const gridX = Math.round(point.x / map.gridSize);
  const gridY = Math.round(point.y / map.gridSize);
  if (Math.abs(point.x - gridX * map.gridSize) > 1e-4
    || Math.abs(point.y - gridY * map.gridSize) > 1e-4) return false;
  const terrainAt = (x: number, y: number): "land" | "sea" | undefined => {
    if (y < 0 || y >= gridHeight) return undefined;
    let resolvedX = x;
    if (map.wrapX) resolvedX = (resolvedX + gridWidth) % gridWidth;
    if (resolvedX < 0 || resolvedX >= gridWidth) return undefined;
    const areaId = map.areaIds[y * gridWidth + resolvedX] ?? -1;
    return areaVisualTerrain(map.areas[areaId]);
  };
  const terrains = [
    terrainAt(gridX - 1, gridY - 1),
    terrainAt(gridX, gridY - 1),
    terrainAt(gridX, gridY),
    terrainAt(gridX - 1, gridY)
  ];
  return terrains.includes("land") && terrains.includes("sea");
}
