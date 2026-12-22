import {
  areaVisualTerrain,
  mapContentLayer,
  rasterAreaExtents,
  normalizeVectorAreaLoops,
  type MapDocument,
  type MapVectorAreaShape,
  type MapVectorBoundary,
  type Point
} from "@wc2/domain";
import {
  collapseBoundaryPolyline
} from "./smoothed-boundaries";
import { smoothGeneratedBoundary, sampleRasterBoundary } from './generated-boundary-smoothing';
import {
  createSmoothedCoastlinePolylines,
  isCoastalGridPoint
} from "./coastline-geometry";
import {
  dedupePoints,
  pointsBounds
} from "./path-geometry";
import { CoastlineProjectionIndex } from "./coastline-projection";
import { traceRasterBoundaryLoops } from './raster-boundary-loops';
import { createRetainedAreaBoundaryResolver } from './retained-area-boundaries';

interface DirectedBoundaryEdge {
  start: Point;
  end: Point;
  startKey: string;
  endKey: string;
  direction: number;
}

interface CoastReferenceSegment {
  order: number;
  pathId: number;
  segmentIndex: number;
  segmentCount: number;
  closed: boolean;
  start: Point;
  end: Point;
}

interface CoastProjection {
  pathId: number;
  point: Point;
  distance: number;
  reference: CoastReferenceSegment;
  ratio: number;
}

const coastReferenceIndexes = new WeakMap<readonly CoastReferenceSegment[], { projection: CoastlineProjectionIndex; starts: number[] }>();

export interface AreaBoundaryLoop {
  points: Point[];
  closed: true;
}

export type AreaBoundaryLoops = Map<number, AreaBoundaryLoop[]>;

 
export function createExactRasterAreaBoundaryLoops(map: MapDocument, requested?: ReadonlySet<number>): AreaBoundaryLoops {
  return traceRasterBoundaryLoops(map, requested);
}

export function vectorAreaBoundaryLoops(shape: MapVectorAreaShape): AreaBoundaryLoop[] {
  return normalizeVectorAreaLoops(shape.loops, 1e-7)
    .filter((points) => points.length >= 3)
    .map((points) => ({ closed: true as const, points: points.map((point) => ({ ...point })) }));
}

export function createSmoothedAreaBoundaryTopology(
  map: MapDocument,
  iterations: number,
  requestedAreaIds: readonly number[],
  coastline?: readonly ReturnType<typeof createSmoothedCoastlinePolylines>[number][]
): { loops: AreaBoundaryLoops; boundaries: MapVectorBoundary[] } {
  const boundaries: MapVectorBoundary[] = [];
  const loops = createSmoothedAreaBoundaryLoopsFromSources(map, iterations, requestedAreaIds, true, boundaries,
    coastline ? () => createCoastReferenceSegments(coastline) : undefined);
  return { loops, boundaries };
}

export function createSmoothedAreaBoundaryLoops(
  map: MapDocument,
  iterations = 2,
  requestedAreaIds?: readonly number[],
  coastline?: readonly ReturnType<typeof createSmoothedCoastlinePolylines>[number][]
): AreaBoundaryLoops {
  return createSmoothedAreaBoundaryLoopsFromSources(map, iterations, requestedAreaIds, true, undefined,
    coastline ? () => createCoastReferenceSegments(coastline) : undefined);
}

export function createSmoothedRasterAreaBoundaryLoops(
  map: MapDocument,
  iterations = 2,
  requestedAreaIds?: readonly number[]
): AreaBoundaryLoops {
  return createSmoothedAreaBoundaryLoopsFromSources(map, iterations, requestedAreaIds, false);
}

export function createRasterAreaBoundaryLoopFactory(
  map: MapDocument, iterations = 2,
  coastline?: readonly ReturnType<typeof createSmoothedCoastlinePolylines>[number][]
): (areaId: number) => AreaBoundaryLoop[] | undefined {
  let coastReferences: CoastReferenceSegment[] | undefined;
  const references = () => coastReferences ??= createCoastReferenceSegments(coastline ?? createSmoothedCoastlinePolylines(map, iterations));
  const rasterBounds = indexRasterAreaBounds(map);
  return areaId => createSmoothedAreaBoundaryLoopsFromSources(map, iterations, [areaId], false, undefined, references, rasterBounds).get(areaId);
}

function createSmoothedAreaBoundaryLoopsFromSources(
  map: MapDocument,
  iterations: number,
  requestedAreaIds: readonly number[] | undefined,
  useVectorShapes: boolean,
  boundaries?: MapVectorBoundary[],
  getCoastReferences?: () => CoastReferenceSegment[],
  rasterBounds?: ReadonlyMap<number, RasterAreaBounds>
): AreaBoundaryLoops {
  const result: AreaBoundaryLoops = new Map();
  const requested = requestedAreaIds ? new Set(requestedAreaIds) : null;
  const vectorShapes = useVectorShapes
    ? mapContentLayer(map)?.vectorAreaShapes ?? [] : [];
  for (const shape of vectorShapes) {
    if (requested && !requested.has(shape.areaId)) continue;
    const loops = vectorAreaBoundaryLoops(shape);
    if (loops.length > 0) result.set(shape.areaId, loops);
  }
  const rasterAreaIds = requestedAreaIds?.filter((areaId) => !result.has(areaId));
  if (rasterAreaIds?.length === 0) return result;
  const edgesByArea = createAreaBoundaryTopology(map, rasterAreaIds, rasterBounds);
  if (edgesByArea.size === 0) return result;
  const rasterOwners = new Set([...edgesByArea.keys()].filter(id => !result.has(id)));
  
  
  const touching = new Set<number>();
  for (const [id, edges] of edgesByArea) for (const edge of edges) {
    const neighbor = boundaryNeighbor(map, id, edge.start, edge.end);
    if (neighbor >= 0) touching.add(neighbor);
  }
  const resolveShared = createRetainedAreaBoundaryResolver(map, rasterOwners, touching);
  let sharedCoastReferences: CoastReferenceSegment[] | null = null;
  for (const [areaId, edges] of edgesByArea) {
    if (result.has(areaId)) continue;
    const fixedNodes = collectFixedNodes(map, edges);
    const loops = traceAreaLoops(edges).map((points) => {
      const coastalNodes = new Set<string>();
      for (const point of points) if (isCoastalGridPoint(map, point)) coastalNodes.add(pointKey(point));
      for (let index = 0; index < points.length; index += 1) {
        const start = points[index]!;
        const end = points[(index + 1) % points.length]!;
        if (!isTerrainBoundarySegment(map, areaId, start, end)) continue;
        coastalNodes.add(pointKey(start));
        coastalNodes.add(pointKey(end));
      }
      const coastReferences = coastalNodes.size === 0 ? [] : sharedCoastReferences ??=
        getCoastReferences?.() ?? createCoastReferenceSegments(createSmoothedCoastlinePolylines(map, iterations));
      return {
        closed: true as const,
        points: alignCoastalRuns(
          map,
          areaId,
          smoothAreaLoop(points, fixedNodes, iterations, map.gridSize, (chain, smoothed, closed) => {
            const neighborId = boundaryNeighbor(map, areaId, chain[0]!, chain[1]!);
            const shared = resolveShared(areaId, neighborId, chain, smoothed, closed);
            if (!boundaries || neighborId < 0 || areaVisualTerrain(map.areas[neighborId]) !== areaVisualTerrain(map.areas[areaId])) return shared;
            if (rasterOwners.has(neighborId) && neighborId < areaId) return shared;
            const boundaryPoints = shared.map((point) => ({ ...point }));
            if (!closed) {
              for (const index of [0, boundaryPoints.length - 1]) {
                const point = boundaryPoints[index]!;
                if (!coastalNodes.has(pointKey(point))) continue;
                const projection = nearestCoastProjection(point, coastReferences, Math.max(2, map.gridSize * 2.5));
                if (projection) boundaryPoints[index] = { ...projection.point };
              }
            }
            boundaries.push({
              id: `area-outline:${areaId}:${boundaries.length}`,
              areaA: areaId,
              areaB: neighborId,
              points: boundaryPoints,
              bounds: pointsBounds(boundaryPoints),
              closed
            });
            return shared;
          }),
          coastReferences
        )
      };
    });
    if (loops.length > 0) result.set(areaId, loops);
  }
  return result;
}

interface RasterAreaBounds { left: number; top: number; right: number; bottom: number }



function indexRasterAreaBounds(map: MapDocument): Map<number, RasterAreaBounds> {
  const bounds = new Map<number, RasterAreaBounds>();
  const extents = rasterAreaExtents(map);
  if (extents) {
    for (const [id, extent] of extents) bounds.set(id, {
      left: extent.minX, top: extent.minY, right: extent.maxX + 1, bottom: extent.maxY + 1
    });
    return bounds;
  }
  const width = map.width / map.gridSize;
  for (let row = 0; row < map.areaIds.length; row += width) {
    const y = row / width;
    for (let x = 0; x < width;) {
      const start = x, id = map.areaIds[row + x]!;
      while (++x < width && map.areaIds[row + x] === id) {   }
      if (id < 0) continue;
      const value = bounds.get(id);
      if (value) {
        value.left = Math.min(value.left, start); value.right = Math.max(value.right, x);
        value.bottom = y + 1;
      } else bounds.set(id, { left: start, top: y, right: x, bottom: y + 1 });
    }
  }
  return bounds;
}

function createAreaBoundaryTopology(
  map: MapDocument,
  requestedAreaIds?: readonly number[],
  rasterBounds?: ReadonlyMap<number, RasterAreaBounds>
): Map<number, DirectedBoundaryEdge[]> {
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const edgesByArea = new Map<number, DirectedBoundaryEdge[]>();
  const addEdge = (areaId: number, startX: number, startY: number, endX: number, endY: number): void => {
    const start = { x: startX * map.gridSize, y: startY * map.gridSize };
    const end = { x: endX * map.gridSize, y: endY * map.gridSize };
    const startKey = pointKey(start);
    const endKey = pointKey(end);
    const edges = edgesByArea.get(areaId) ?? [];
    edges.push({ start, end, startKey, endKey, direction: edgeDirection(startX, startY, endX, endY) });
    edgesByArea.set(areaId, edges);
  };
  const areaAt = (x: number, y: number): number => {
    if (x < 0 || y < 0 || x >= gridWidth || y >= gridHeight) return -1;
    return map.areaIds[y * gridWidth + x] ?? -1;
  };
  const appendCell = (areaId: number, x: number, y: number): void => {
    if (areaAt(x, y - 1) !== areaId) addEdge(areaId, x, y, x + 1, y);
    if (areaAt(x + 1, y) !== areaId) addEdge(areaId, x + 1, y, x + 1, y + 1);
    if (areaAt(x, y + 1) !== areaId) addEdge(areaId, x + 1, y + 1, x, y + 1);
    if (areaAt(x - 1, y) !== areaId) addEdge(areaId, x, y + 1, x, y);
  };

  if (requestedAreaIds) {
    const boundsByArea = rasterBounds ?? indexRasterAreaBounds(map);
    for (const areaId of new Set(requestedAreaIds)) {
      const area = map.areas[areaId];
      if (!area) continue;
      const bounds = boundsByArea.get(areaId);
      if (!bounds) continue;
      for (let y = bounds.top; y < bounds.bottom; y++) {
        for (let x = bounds.left; x < bounds.right; x++) {
          if (areaAt(x, y) === areaId) appendCell(areaId, x, y);
        }
      }
    }
    return edgesByArea;
  }

  for (let y = 0; y < gridHeight; y += 1) {
    for (let x = 0; x < gridWidth; x += 1) {
      const areaId = areaAt(x, y);
      if (areaId >= 0) appendCell(areaId, x, y);
    }
  }
  return edgesByArea;
}

function collectFixedNodes(
  map: MapDocument,
  edges: readonly DirectedBoundaryEdge[]
): ReadonlySet<string> {
  const candidates = new Map<string, Point>();
  for (const edge of edges) {
    candidates.set(edge.startKey, edge.start);
    candidates.set(edge.endKey, edge.end);
  }
  const fixed = new Set<string>();
  for (const [key, point] of candidates) {
    if (isFixedBoundaryNode(map, point)) fixed.add(key);
  }
  return fixed;
}

function isFixedBoundaryNode(map: MapDocument, point: Point): boolean {
  if (point.x === 0 || point.y === 0 || point.x === map.width || point.y === map.height) return true;
  const gridWidth = map.width / map.gridSize;
  const x = Math.round(point.x / map.gridSize);
  const y = Math.round(point.y / map.gridSize);
  const areaAt = (cellX: number, cellY: number): number =>
    map.areaIds[cellY * gridWidth + cellX] ?? -1;
  const around = [
    areaAt(x - 1, y - 1),
    areaAt(x, y - 1),
    areaAt(x, y),
    areaAt(x - 1, y)
  ];
  let touchesLand = false;
  let touchesSea = false;
  for (const areaId of around) {
    const terrain = areaVisualTerrain(map.areas[areaId]);
    touchesLand ||= terrain === "land";
    touchesSea ||= terrain === "sea";
  }
  if (touchesLand && touchesSea) return true;
  let degree = 0;
  for (let index = 0; index < around.length; index += 1) {
    if (around[index] !== around[(index + 1) % around.length]) degree += 1;
  }
  return degree !== 2;
}

function traceAreaLoops(edges: readonly DirectedBoundaryEdge[]): Point[][] {
  const outgoing = new Map<string, number[]>();
  for (let edgeIndex = 0; edgeIndex < edges.length; edgeIndex += 1) {
    const edge = edges[edgeIndex]!;
    const candidates = outgoing.get(edge.startKey) ?? [];
    candidates.push(edgeIndex);
    outgoing.set(edge.startKey, candidates);
  }
  const used = new Uint8Array(edges.length);
  const loops: Point[][] = [];
  for (let startEdge = 0; startEdge < edges.length; startEdge += 1) {
    if (used[startEdge]) continue;
    const points = traceAreaLoop(startEdge, edges, outgoing, used);
    if (points.length >= 3) loops.push(points);
  }
  return loops;
}

function traceAreaLoop(
  startEdge: number,
  edges: readonly DirectedBoundaryEdge[],
  outgoing: ReadonlyMap<string, readonly number[]>,
  used: Uint8Array
): Point[] {
  const first = edges[startEdge]!;
  const points: Point[] = [];
  let edgeIndex = startEdge;
  for (let step = 0; step <= edges.length; step += 1) {
    if (used[edgeIndex]) break;
    const edge = edges[edgeIndex]!;
    used[edgeIndex] = 1;
    points.push({ ...edge.start });
    if (edge.endKey === first.startKey) return points;
    const next = chooseNextEdge(edge.direction, outgoing.get(edge.endKey) ?? [], edges, used);
    if (next === undefined) break;
    edgeIndex = next;
  }
  return [];
}

function chooseNextEdge(
  incomingDirection: number,
  candidates: readonly number[],
  edges: readonly DirectedBoundaryEdge[],
  used: Uint8Array
): number | undefined {
  let best: number | undefined;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const candidate of candidates) {
    if (used[candidate]) continue;
    const turn = (edges[candidate]!.direction - incomingDirection + 4) % 4;
    const rank = turn === 1 ? 0 : turn === 0 ? 1 : turn === 3 ? 2 : 3;
    if (rank >= bestRank) continue;
    best = candidate;
    bestRank = rank;
  }
  return best;
}

function smoothAreaLoop(
  points: readonly Point[],
  fixedNodes: ReadonlySet<string>,
  iterations: number,
  gridSize: number,
  onChain?: (source: readonly Point[], smoothed: Point[], closed: boolean) => Point[]
): Point[] {
  const configured = Math.max(0, Math.min(3, Math.floor(iterations)));
  if (points.length < 3) return points.map((point) => ({ ...point }));
  const fixedIndexes = points
    .map((point, index) => fixedNodes.has(pointKey(point)) ? index : -1)
    .filter((index) => index >= 0);
  if (fixedIndexes.length === 0) {
    const smoothed = collapseBoundaryPolyline(smoothGeneratedBoundary(sampleRasterBoundary(collapseBoundaryPolyline(points, true), true, gridSize), true, gridSize, gridSize, configured), true);
    return onChain?.(points, smoothed, true) ?? smoothed;
  }
  const result: Point[] = [];
  for (let fixedIndex = 0; fixedIndex < fixedIndexes.length; fixedIndex += 1) {
    const start = fixedIndexes[fixedIndex]!;
    const end = fixedIndexes[(fixedIndex + 1) % fixedIndexes.length]!;
    const chain = cyclicSlice(points, start, end);
    const smoothed = collapseBoundaryPolyline(smoothGeneratedBoundary(
      sampleRasterBoundary(collapseBoundaryPolyline(chain, false), false, gridSize),
      false,
      gridSize,
      gridSize,
      configured
    ), false);
    const resolved = onChain?.(chain, smoothed, false) ?? smoothed;
    result.push(...resolved.slice(0, -1));
  }
  return result.length >= 3 ? result : points.map((point) => ({ ...point }));
}

function boundaryNeighbor(map: MapDocument, areaId: number, start: Point, end: Point): number {
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const areaAt = (x: number, y: number): number => x < 0 || y < 0 || x >= gridWidth || y >= gridHeight
    ? -1 : map.areaIds[y * gridWidth + x] ?? -1;
  const x = Math.floor((start.x + end.x) * 0.5 / map.gridSize);
  const y = Math.floor((start.y + end.y) * 0.5 / map.gridSize);
  const first = start.x === end.x ? areaAt(x - 1, y) : areaAt(x, y - 1);
  const second = areaAt(x, y);
  return first === areaId ? second : first;
}

function createCoastReferenceSegments(
  coastlines: readonly ReturnType<typeof createSmoothedCoastlinePolylines>[number][]
): CoastReferenceSegment[] {
  const result: CoastReferenceSegment[] = [];
  const starts: number[] = [];
  for (let pathId = 0; pathId < coastlines.length; pathId += 1) {
    starts.push(result.length);
    const polyline = coastlines[pathId]!;
    const segmentCount = polyline.closed ? polyline.points.length : polyline.points.length - 1;
    for (let index = 0; index < segmentCount; index += 1) {
      const start = polyline.points[index]!;
      const end = polyline.points[(index + 1) % polyline.points.length]!;
      result.push({
        order: result.length,
        pathId,
        segmentIndex: index,
        segmentCount,
        closed: polyline.closed,
        start,
        end
      });
    }
  }
  coastReferenceIndexes.set(result, { projection: new CoastlineProjectionIndex(coastlines), starts });
  return result;
}

function alignCoastalRuns(
  map: MapDocument,
  areaId: number,
  points: readonly Point[],
  references: readonly CoastReferenceSegment[]
): Point[] {
  if (points.length < 3 || references.length === 0) return points.map((point) => ({ ...point }));
  const alignNode = (point: Point): Point => isCoastalGridPoint(map, point)
    ? nearestCoastProjection(point, references, Math.max(2, map.gridSize * 2.5))?.point ?? point : point;
  const coastal = points.map((point, index) =>
    isTerrainBoundarySegment(map, areaId, point, points[(index + 1) % points.length]!)
  );
  if (!coastal.some(Boolean)) return points.map(point => ({ ...alignNode(point) }));
  if (coastal.every(Boolean)) {
    return dedupePoints(projectCoastalRun(map, [...points, points[0]!], references));
  }

  const startIndex = coastal.findIndex((value, index) =>
    value && !coastal[(index - 1 + coastal.length) % coastal.length]
  );
  if (startIndex < 0) return points.map((point) => ({ ...point }));
  const ordered = Array.from({ length: points.length }, (_, offset) =>
    points[(startIndex + offset) % points.length]!
  );
  const orderedCoastal = Array.from({ length: points.length }, (_, offset) =>
    coastal[(startIndex + offset) % coastal.length]!
  );
  const result: Point[] = [{ ...ordered[0]! }];
  let edgeIndex = 0;
  while (edgeIndex < ordered.length) {
    if (!orderedCoastal[edgeIndex]) {
      result.push({ ...alignNode(ordered[(edgeIndex + 1) % ordered.length]!) });
      edgeIndex += 1;
      continue;
    }
    let endEdge = edgeIndex + 1;
    while (endEdge < ordered.length && orderedCoastal[endEdge]) endEdge += 1;
    const run = ordered.slice(edgeIndex, endEdge);
    run.push(ordered[endEdge % ordered.length]!);
    const projected = projectCoastalRun(map, run, references);
    result[result.length - 1] = { ...projected[0]! };
    result.push(...projected.slice(1).map((point) => ({ ...point })));
    edgeIndex = endEdge;
  }
  
  
  result.pop();
  return dedupePoints(result);
}

function projectCoastalRun(
  map: MapDocument,
  points: readonly Point[],
  references: readonly CoastReferenceSegment[]
): Point[] {
  const sampled = densifyOpenPath(points, Math.max(1, map.gridSize * 0.3));
  const tolerance = Math.max(2, map.gridSize * 2.5);
  const projected = sampled.map((point) => nearestCoastProjection(point, references, tolerance));
  if (projected.some((projection) => !projection)) return points.map((point) => ({ ...point }));
  const nextOnPath = new Int32Array(projected.length).fill(-1);
  const nextByPath = new Map<number, number>();
  for (let index = projected.length - 1; index >= 0; index--) {
    const pathId = projected[index]!.pathId;
    nextOnPath[index] = nextByPath.get(pathId) ?? -1;
    nextByPath.set(pathId, index);
  }
  const result: Point[] = [projected[0]!.point];
  const appendArc = (previous: CoastProjection, next: CoastProjection): void => {
    if (previous.pathId !== next.pathId) { result.push(next.point); return; }
    const reference = previous.reference;
    const start = reference.segmentIndex + previous.ratio;
    let end = next.reference.segmentIndex + next.ratio;
    const count = reference.segmentCount;
    if (reference.closed) {
      if (end - start > count / 2) end -= count;
      else if (start - end > count / 2) end += count;
    }
    const pathStart = reference.order - reference.segmentIndex;
    const vertex = (position: number): Point => {
      if (!reference.closed && position === count) return references[pathStart + count - 1]!.end;
      return references[pathStart + ((position % count) + count) % count]!.start;
    };
    
    
    if (end > start) {
      for (let position = Math.floor(start) + 1; position < end; position += 1) result.push(vertex(position));
    } else {
      for (let position = Math.ceil(start) - 1; position > end; position -= 1) result.push(vertex(position));
    }
    result.push(next.point);
  };
  const appendRun = (start: number, end: number): void => {
    let previous = projected[start]!;
    for (let index = start + 1; index <= end; index++) {
      const next = projected[index]!;
      if (previous.pathId !== next.pathId && next.reference.closed) {
        const resume = nextOnPath[index - 1]!;
        if (resume >= 0 && resume <= end) {
          
          
          result.push(next.point);
          appendRun(index, resume - 1);
          appendArc(projected[resume - 1]!, next);
          result.push(previous.point);
          appendArc(previous, projected[resume]!);
          previous = projected[resume]!;
          index = resume;
          continue;
        }
      }
      appendArc(previous, next);
      previous = next;
    }
  };
  appendRun(0, projected.length - 1);
  return dedupePoints(result);
}

function nearestCoastProjection(
  point: Point,
  references: readonly CoastReferenceSegment[],
  maximumDistance: number,
  pathId?: number
): CoastProjection | null {
  const index = coastReferenceIndexes.get(references)!;
  const projection = index.projection.project(point, maximumDistance, pathId);
  if (!projection) return null;
  return { ...projection, reference: references[index.starts[projection.pathId]! + projection.segmentIndex]! };
}

function densifyOpenPath(points: readonly Point[], maximumStep: number): Point[] {
  const result: Point[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const start = points[index - 1]!;
    const end = points[index]!;
    if (result.length === 0) result.push({ ...start });
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    const steps = Math.max(1, Math.ceil(length / maximumStep));
    for (let step = 1; step <= steps; step += 1) {
      const ratio = step / steps;
      result.push({
        x: start.x + (end.x - start.x) * ratio,
        y: start.y + (end.y - start.y) * ratio
      });
    }
  }
  return result;
}

function isTerrainBoundarySegment(
  map: MapDocument,
  areaId: number,
  start: Point,
  end: Point
): boolean {
  const epsilon = 1e-4;
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const areaAt = (x: number, y: number): number => {
    if (y < 0 || y >= gridHeight) return -1;
    let resolvedX = x;
    if (map.wrapX) resolvedX = (resolvedX + gridWidth) % gridWidth;
    if (resolvedX < 0 || resolvedX >= gridWidth) return -1;
    return map.areaIds[y * gridWidth + resolvedX] ?? -1;
  };
  let left = -1;
  let right = -1;
  if (Math.abs(start.x - end.x) <= epsilon) {
    const edgeX = Math.round(start.x / map.gridSize);
    const row = Math.floor((start.y + end.y) * 0.5 / map.gridSize);
    left = areaAt(edgeX - 1, row);
    right = areaAt(edgeX, row);
  } else if (Math.abs(start.y - end.y) <= epsilon) {
    const edgeY = Math.round(start.y / map.gridSize);
    const column = Math.floor((start.x + end.x) * 0.5 / map.gridSize);
    left = areaAt(column, edgeY - 1);
    right = areaAt(column, edgeY);
  } else {
    return false;
  }
  if (left !== areaId && right !== areaId) return false;
  const neighborId = left === areaId ? right : left;
  const terrain = areaVisualTerrain(map.areas[areaId]);
  const neighborTerrain = areaVisualTerrain(map.areas[neighborId]);
  return terrain !== undefined && neighborTerrain !== undefined && terrain !== neighborTerrain;
}

function cyclicSlice(points: readonly Point[], start: number, end: number): Point[] {
  const result: Point[] = [{ ...points[start]! }];
  let index = start;
  do {
    index = (index + 1) % points.length;
    result.push({ ...points[index]! });
  } while (index !== end);
  return result;
}

function edgeDirection(startX: number, startY: number, endX: number, endY: number): number {
  if (endX > startX) return 0;
  if (endY > startY) return 1;
  if (endX < startX) return 2;
  return 3;
}

function pointKey(point: Point): string {
  return `${point.x}:${point.y}`;
}
