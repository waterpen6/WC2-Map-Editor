import type { LineworkStroke, MapDocument, Point } from "@wc2/domain";
import { createSmoothedAreaBoundaryLoops } from "./area-boundaries";
import { pointsBounds, projectPointToSegment, removeClosingDuplicate } from "./path-geometry";

export interface ReferencePath {
  id: string;
  points: Point[];
  closed: boolean;
}

export interface ReferenceSegment {
  pathId: string;
  start: Point;
  end: Point;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface ReferenceProjection {
  pathId: string;
  point: Point;
  distance: number;
}

interface EndpointReference {
  strokeIndex: number;
  pointIndex: number;
  point: Point;
}

interface ReferenceSpatialIndex {
  cellSize: number;
  originCellX: number;
  originCellY: number;
  columnCount: number;
  rowCount: number;
  buckets: Map<number, number[]>;
  largeSegments: number[];
  visited: Uint32Array;
  generation: number;
}

const referenceSpatialIndexes = new WeakMap<readonly ReferenceSegment[], ReferenceSpatialIndex>();
const MAX_BUCKETS_PER_SEGMENT = 64;

export function collectMapReferencePaths(
  map: MapDocument,
  strokes: readonly LineworkStroke[],
  tolerance: number,
  coastline?: Parameters<typeof createSmoothedAreaBoundaryLoops>[3]
): ReferencePath[] {
  const areaIds = collectNearbyAreaIds(map, strokes, tolerance);
  if (areaIds.length === 0) return [];
  const loops = createSmoothedAreaBoundaryLoops(map, 2, areaIds, coastline);
  const result: ReferencePath[] = [];
  for (const [areaId, areaLoops] of loops) {
    for (let index = 0; index < areaLoops.length; index += 1) {
      result.push({
        id: `map:${areaId}:${index}`,
        points: areaLoops[index]!.points.map((point) => ({ ...point })),
        closed: true
      });
    }
  }
  return result;
}

export function createReferenceSegments(paths: readonly ReferencePath[]): ReferenceSegment[] {
  const result: ReferenceSegment[] = [];
  for (const path of paths) {
    const points = removeClosingDuplicate(path.points);
    const segmentCount = path.closed ? points.length : Math.max(0, points.length - 1);
    for (let index = 0; index < segmentCount; index += 1) {
      const start = points[index]!;
      const end = points[(index + 1) % points.length]!;
      result.push({
        pathId: path.id,
        start,
        end,
        minX: Math.min(start.x, end.x),
        minY: Math.min(start.y, end.y),
        maxX: Math.max(start.x, end.x),
        maxY: Math.max(start.y, end.y)
      });
    }
  }
  return result;
}

export function nearestProjection(
  point: Point,
  references: readonly ReferenceSegment[],
  maximumDistance: number
): ReferenceProjection | null {
  if (references.length === 0 || maximumDistance < 0) return null;
  if (!Number.isFinite(maximumDistance)) return nearestProjectionLinear(point, references, maximumDistance);
  let index = referenceSpatialIndexes.get(references);
  if (!index) {
    index = createReferenceSpatialIndex(references);
    referenceSpatialIndexes.set(references, index);
  }
  index.generation = (index.generation + 1) >>> 0;
  if (index.generation === 0) {
    index.visited.fill(0);
    index.generation = 1;
  }
  let best: ReferenceProjection | null = null;
  let bestIndex = Number.POSITIVE_INFINITY;
  const inspect = (referenceIndex: number): void => {
    if (index!.visited[referenceIndex] === index!.generation) return;
    index!.visited[referenceIndex] = index!.generation;
    const reference = references[referenceIndex]!;
    if (point.x < reference.minX - maximumDistance || point.x > reference.maxX + maximumDistance) return;
    if (point.y < reference.minY - maximumDistance || point.y > reference.maxY + maximumDistance) return;
    const projection = projectPointToSegment(point, reference.start, reference.end);
    const bestDistance = best?.distance ?? Number.POSITIVE_INFINITY;
    if (
      projection.distance > maximumDistance ||
      projection.distance > bestDistance ||
      (projection.distance === bestDistance && referenceIndex >= bestIndex)
    ) return;
    best = { pathId: reference.pathId, point: projection.point, distance: projection.distance };
    bestIndex = referenceIndex;
  };
  for (const referenceIndex of index.largeSegments) inspect(referenceIndex);
  const startCellX = Math.max(
    index.originCellX,
    Math.floor((point.x - maximumDistance) / index.cellSize)
  );
  const endCellX = Math.min(
    index.originCellX + index.columnCount - 1,
    Math.floor((point.x + maximumDistance) / index.cellSize)
  );
  const startCellY = Math.max(
    index.originCellY,
    Math.floor((point.y - maximumDistance) / index.cellSize)
  );
  const endCellY = Math.min(
    index.originCellY + index.rowCount - 1,
    Math.floor((point.y + maximumDistance) / index.cellSize)
  );
  for (let cellY = startCellY; cellY <= endCellY; cellY += 1) {
    for (let cellX = startCellX; cellX <= endCellX; cellX += 1) {
      const key = (cellY - index.originCellY) * index.columnCount + cellX - index.originCellX;
      for (const referenceIndex of index.buckets.get(key) ?? []) inspect(referenceIndex);
    }
  }
  return best;
}

function nearestProjectionLinear(
  point: Point,
  references: readonly ReferenceSegment[],
  maximumDistance: number
): ReferenceProjection | null {
  let best: ReferenceProjection | null = null;
  for (const reference of references) {
    if (point.x < reference.minX - maximumDistance || point.x > reference.maxX + maximumDistance) continue;
    if (point.y < reference.minY - maximumDistance || point.y > reference.maxY + maximumDistance) continue;
    const projection = projectPointToSegment(point, reference.start, reference.end);
    if (projection.distance > maximumDistance || projection.distance >= (best?.distance ?? Number.POSITIVE_INFINITY)) continue;
    best = { pathId: reference.pathId, point: projection.point, distance: projection.distance };
  }
  return best;
}

function createReferenceSpatialIndex(references: readonly ReferenceSegment[]): ReferenceSpatialIndex {
  let minimumX = Number.POSITIVE_INFINITY;
  let minimumY = Number.POSITIVE_INFINITY;
  let maximumX = Number.NEGATIVE_INFINITY;
  let maximumY = Number.NEGATIVE_INFINITY;
  let totalSpan = 0;
  for (const reference of references) {
    minimumX = Math.min(minimumX, reference.minX);
    minimumY = Math.min(minimumY, reference.minY);
    maximumX = Math.max(maximumX, reference.maxX);
    maximumY = Math.max(maximumY, reference.maxY);
    totalSpan += Math.max(reference.maxX - reference.minX, reference.maxY - reference.minY);
  }
  const averageSpan = totalSpan / references.length;
  const cellSize = Math.max(8, Math.min(128, averageSpan * 4 || 32));
  const originCellX = Math.floor(minimumX / cellSize);
  const originCellY = Math.floor(minimumY / cellSize);
  const maximumCellX = Math.floor(maximumX / cellSize);
  const maximumCellY = Math.floor(maximumY / cellSize);
  const columnCount = maximumCellX - originCellX + 1;
  const rowCount = maximumCellY - originCellY + 1;
  const buckets = new Map<number, number[]>();
  const largeSegments: number[] = [];
  for (let referenceIndex = 0; referenceIndex < references.length; referenceIndex += 1) {
    const reference = references[referenceIndex]!;
    const startCellX = Math.floor(reference.minX / cellSize);
    const endCellX = Math.floor(reference.maxX / cellSize);
    const startCellY = Math.floor(reference.minY / cellSize);
    const endCellY = Math.floor(reference.maxY / cellSize);
    const bucketCount = (endCellX - startCellX + 1) * (endCellY - startCellY + 1);
    if (bucketCount > MAX_BUCKETS_PER_SEGMENT) {
      largeSegments.push(referenceIndex);
      continue;
    }
    for (let cellY = startCellY; cellY <= endCellY; cellY += 1) {
      for (let cellX = startCellX; cellX <= endCellX; cellX += 1) {
        const key = (cellY - originCellY) * columnCount + cellX - originCellX;
        const bucket = buckets.get(key) ?? [];
        bucket.push(referenceIndex);
        buckets.set(key, bucket);
      }
    }
  }
  return {
    cellSize,
    originCellX,
    originCellY,
    columnCount,
    rowCount,
    buckets,
    largeSegments,
    visited: new Uint32Array(references.length),
    generation: 0
  };
}

export function connectNearbyEndpoints(
  strokes: readonly LineworkStroke[],
  mapReferences: readonly ReferenceSegment[],
  tolerance: number
): LineworkStroke[] {
  const result = strokes.map(cloneStroke);
  const endpoints: EndpointReference[] = [];
  for (let strokeIndex = 0; strokeIndex < result.length; strokeIndex += 1) {
    const stroke = result[strokeIndex]!;
    if (stroke.closed || stroke.points.length < 2) continue;
    endpoints.push({ strokeIndex, pointIndex: 0, point: stroke.points[0]! });
    endpoints.push({ strokeIndex, pointIndex: stroke.points.length - 1, point: stroke.points.at(-1)! });
  }
  const parents = endpoints.map((_, index) => index);
  const root = (index: number): number => {
    let current = index;
    while (parents[current] !== current) {
      parents[current] = parents[parents[current]!]!;
      current = parents[current]!;
    }
    return current;
  };
  const union = (left: number, right: number): void => {
    const leftRoot = root(left);
    const rightRoot = root(right);
    if (leftRoot !== rightRoot) parents[rightRoot] = leftRoot;
  };
  for (let left = 0; left < endpoints.length; left += 1) {
    for (let right = left + 1; right < endpoints.length; right += 1) {
      if (endpoints[left]!.strokeIndex === endpoints[right]!.strokeIndex) continue;
      if (Math.hypot(
        endpoints[left]!.point.x - endpoints[right]!.point.x,
        endpoints[left]!.point.y - endpoints[right]!.point.y
      ) <= tolerance) union(left, right);
    }
  }
  const clusters = new Map<number, number[]>();
  for (let index = 0; index < endpoints.length; index += 1) {
    const key = root(index);
    const cluster = clusters.get(key) ?? [];
    cluster.push(index);
    clusters.set(key, cluster);
  }
  for (const cluster of clusters.values()) {
    if (cluster.length < 2) continue;
    const average = cluster.reduce((point, endpointIndex) => ({
      x: point.x + endpoints[endpointIndex]!.point.x / cluster.length,
      y: point.y + endpoints[endpointIndex]!.point.y / cluster.length
    }), { x: 0, y: 0 });
    const anchor = nearestProjection(average, mapReferences, tolerance)?.point ?? average;
    for (const endpointIndex of cluster) {
      const endpoint = endpoints[endpointIndex]!;
      result[endpoint.strokeIndex]!.points[endpoint.pointIndex] = { ...anchor };
      result[endpoint.strokeIndex]!.bounds = pointsBounds(result[endpoint.strokeIndex]!.points);
    }
  }
  return result;
}

export function densifyPath(points: readonly Point[], closed: boolean, maximumDistance: number): Point[] {
  const source = removeClosingDuplicate(points);
  if (source.length < 2) return source;
  const result: Point[] = [{ ...source[0]! }];
  const segmentCount = closed ? source.length : source.length - 1;
  for (let index = 0; index < segmentCount; index += 1) {
    const start = source[index]!;
    const end = source[(index + 1) % source.length]!;
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    const steps = Math.max(1, Math.ceil(distance / maximumDistance));
    for (let step = 1; step <= steps; step += 1) {
      if (closed && index === segmentCount - 1 && step === steps) continue;
      const ratio = step / steps;
      result.push({ x: start.x + (end.x - start.x) * ratio, y: start.y + (end.y - start.y) * ratio });
    }
  }
  return result;
}

export function dedupeOpenPoints(points: readonly Point[]): Point[] {
  const result: Point[] = [];
  for (const point of points) {
    const previous = result.at(-1);
    if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) <= 1e-6) continue;
    result.push({ ...point });
  }
  return result;
}

export function strokeReferencePath(stroke: LineworkStroke): ReferencePath {
  return {
    id: `linework:${stroke.id}`,
    points: stroke.points.map((point) => ({ ...point })),
    closed: stroke.closed
  };
}

export function pathLength(points: readonly Point[], closed: boolean): number {
  let length = 0;
  const segmentCount = closed ? points.length : Math.max(0, points.length - 1);
  for (let index = 0; index < segmentCount; index += 1) {
    const start = points[index]!;
    const end = points[(index + 1) % points.length]!;
    length += Math.hypot(end.x - start.x, end.y - start.y);
  }
  return length;
}

export function segmentsMayIntersect(start: Point, end: Point, reference: ReferenceSegment): boolean {
  return Math.max(start.x, end.x) >= reference.minX - 1e-6
    && Math.min(start.x, end.x) <= reference.maxX + 1e-6
    && Math.max(start.y, end.y) >= reference.minY - 1e-6
    && Math.min(start.y, end.y) <= reference.maxY + 1e-6;
}

export function segmentsAreCollinear(start: Point, end: Point, reference: ReferenceSegment): boolean {
  const strokeX = end.x - start.x;
  const strokeY = end.y - start.y;
  const referenceX = reference.end.x - reference.start.x;
  const referenceY = reference.end.y - reference.start.y;
  const crossDirection = strokeX * referenceY - strokeY * referenceX;
  const offsetX = reference.start.x - start.x;
  const offsetY = reference.start.y - start.y;
  const crossOffset = offsetX * strokeY - offsetY * strokeX;
  return Math.abs(crossDirection) <= 1e-6 && Math.abs(crossOffset) <= 1e-6;
}

export function cloneStroke(stroke: LineworkStroke): LineworkStroke {
  return {
    ...stroke,
    points: stroke.points.map((point) => ({ ...point })),
    bounds: { ...stroke.bounds }
  };
}

function collectNearbyAreaIds(
  map: MapDocument,
  strokes: readonly LineworkStroke[],
  tolerance: number
): number[] {
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const radius = Math.max(1, Math.ceil(tolerance / map.gridSize) + 1);
  const ids = new Set<number>();
  const collect = (point: Point): void => {
    const centerX = Math.floor(point.x / map.gridSize);
    const centerY = Math.floor(point.y / map.gridSize);
    for (let offsetY = -radius; offsetY <= radius; offsetY += 1) {
      const y = centerY + offsetY;
      if (y < 0 || y >= gridHeight) continue;
      for (let offsetX = -radius; offsetX <= radius; offsetX += 1) {
        let x = centerX + offsetX;
        if (map.wrapX) x = (x + gridWidth) % gridWidth;
        if (x < 0 || x >= gridWidth) continue;
        const areaId = map.areaIds[y * gridWidth + x] ?? -1;
        if (areaId >= 0) ids.add(areaId);
      }
    }
  };
  for (const stroke of strokes) {
    for (const point of densifyPath(stroke.points, stroke.closed, Math.max(1, map.gridSize * 0.65))) collect(point);
  }
  return [...ids].sort((left, right) => left - right);
}
