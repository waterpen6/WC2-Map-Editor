import {
  PackedRTree,
  mapContentLayer,
  type AreaSplitResult,
  type MapDocument,
  type MapVectorAreaShape,
  type MapVectorBoundary,
  type Point
} from "@wc2/domain";
import { createSmoothedAreaBoundaryLoops } from "./area-boundaries";
import {
  createRingMetrics,
  dedupePoints,
  intersectSegments,
  pointsBounds,
  projectToRing,
  removeClosingDuplicate,
  ringArc,
  type RingProjection
} from "./path-geometry";

type SuccessfulAreaSplit = Extract<AreaSplitResult, { ok: true }>;

export interface AreaSplitVectorTopology {
  boundary: MapVectorBoundary;
  shapes: MapVectorAreaShape[];
}

export function createAreaSplitVectorTopology(
  map: MapDocument,
  split: SuccessfulAreaSplit,
  boundaryId: string,
  coastline?: Parameters<typeof createSmoothedAreaBoundaryLoops>[3]
): AreaSplitVectorTopology | null {
  if (split.rasterTopology) return null;
  const stroke = removeClosingDuplicate(dedupePoints(split.boundaryPoints ?? split.points));
  if (stroke.length < (split.closed ? 3 : 2)) return null;
  if (!isSimplePath(stroke, split.closed)) return null;
  const sourceLoops = mapContentLayer(map)?.vectorAreaShapes.find(shape => shape.areaId === split.sourceAreaId)?.loops
    ?? createSmoothedAreaBoundaryLoops(map, 2, [split.sourceAreaId], coastline).get(split.sourceAreaId)?.map((loop) => loop.points) ?? [];
  if (sourceLoops.length === 0) return null;

  if (split.closed) {
    const ring = stroke.map((point) => ({ ...point }));
    if (polygonArea(ring) <= 1e-6) return null;
    if (!strokeStaysInsideSource(ring, true, sourceLoops)) return null;
    const container = sourceLoops.filter((loop) => pointInPolygon(ring[0]!, loop))
      .sort((left, right) => polygonArea(left) - polygonArea(right))[0];
    if (!container) return null;
    const insideLoops = [ring];
    const outsideLoops: Point[][] = [ring];
    const untouchedLoops: Point[][] = [];
    for (const loop of sourceLoops) {
      if (!loopBelongsToContainer(loop, container, sourceLoops)) untouchedLoops.push(loop);
      else if (pointInPolygon(loop[0]!, ring)) insideLoops.push(loop);
      else outsideLoops.push(loop);
    }
    
    const insideScore = detachedCellScore(map, split, ring);
    const sampleCount = Math.ceil(split.changes.length / splitSampleStride(split));
    if (insideScore === sampleCount / 2) return null;
    const newIsInside = insideScore > sampleCount / 2;
    return {
      boundary: createBoundary(boundaryId, split, ring),
      shapes: [
        { areaId: split.sourceAreaId, loops: cloneLoops([...(newIsInside ? outsideLoops : insideLoops), ...untouchedLoops]) },
        { areaId: split.newAreaId, loops: cloneLoops(newIsInside ? insideLoops : outsideLoops) }
      ]
    };
  }

  const target = closestBoundaryLoop(sourceLoops, stroke[0]!, stroke.at(-1)!);
  if (!target || Math.max(target.start.distance, target.end.distance) > map.gridSize * 2) return null;
  if (Math.hypot(target.start.point.x - target.end.point.x, target.start.point.y - target.end.point.y) <= 1e-6) return null;
  const metrics = createRingMetrics(target.loop);
  const topologyStroke = stroke.map((point) => ({ ...point }));
  topologyStroke[0] = { ...target.start.point };
  topologyStroke[topologyStroke.length - 1] = { ...target.end.point };
  if (!isSimplePath(topologyStroke, false) || !strokeStaysInsideSource(topologyStroke, false, sourceLoops)) return null;
  const forward = ringArc(metrics, target.end.position, target.start.position);
  const reverse = ringArc(metrics, target.start.position, target.end.position);
  const candidateA = dedupePoints([...topologyStroke, ...forward.slice(1)]);
  const candidateB = dedupePoints([...topologyStroke].reverse().concat(reverse.slice(1)));
  if (candidateA.length < 3 || candidateB.length < 3 ||
    polygonArea(candidateA) <= 1e-6 || polygonArea(candidateB) <= 1e-6) return null;

  const scoreA = detachedCellScore(map, split, candidateA);
  const scoreB = detachedCellScore(map, split, candidateB);
  if (scoreA === scoreB) return null;
  const newIsA = scoreA > scoreB;
  const newLoops = [newIsA ? candidateA : candidateB];
  const retainedLoops = [newIsA ? candidateB : candidateA];
  for (let index = 0; index < sourceLoops.length; index += 1) {
    if (index === target.index) continue;
    const loop = sourceLoops[index]!;
    const probe = loop[0];
    if (probe && loopBelongsToContainer(loop, target.loop, sourceLoops) && pointInPolygon(probe, newLoops[0]!)) newLoops.push(loop);
    else retainedLoops.push(loop);
  }
  return {
    boundary: createBoundary(boundaryId, split, topologyStroke),
    shapes: [
      { areaId: split.sourceAreaId, loops: retainedLoops },
      { areaId: split.newAreaId, loops: newLoops }
    ]
  };
}

function createBoundary(
  id: string,
  split: SuccessfulAreaSplit,
  points: readonly Point[]
): MapVectorBoundary {
  return {
    id,
    areaA: split.sourceAreaId,
    areaB: split.newAreaId,
    points: points.map((point) => ({ ...point })),
    bounds: pointsBounds(points),
    closed: split.closed
  };
}

function closestBoundaryLoop(
  loops: readonly Point[][],
  start: Point,
  end: Point
): { index: number; loop: Point[]; start: RingProjection; end: RingProjection } | null {
  let best: { index: number; loop: Point[]; start: RingProjection; end: RingProjection } | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < loops.length; index += 1) {
    const loop = loops[index]!;
    if (loop.length < 3) continue;
    const metrics = createRingMetrics(loop);
    const startProjection = projectToRing(metrics, start);
    const endProjection = projectToRing(metrics, end);
    const distance = startProjection.distance + endProjection.distance;
    if (distance >= bestDistance) continue;
    bestDistance = distance;
    best = { index, loop, start: startProjection, end: endProjection };
  }
  return best;
}

function detachedCellScore(map: MapDocument, split: SuccessfulAreaSplit, polygon: readonly Point[]): number {
  const gridWidth = map.width / map.gridSize;
  const stride = splitSampleStride(split);
  let score = 0;
  for (let offset = 0; offset < split.changes.length; offset += stride) {
    const index = split.changes[offset]!.index;
    const x = (index % gridWidth + 0.5) * map.gridSize;
    const y = (Math.floor(index / gridWidth) + 0.5) * map.gridSize;
    if (pointInPolygon({ x, y }, polygon)) score += 1;
  }
  return score;
}

function splitSampleStride(split: SuccessfulAreaSplit): number {
  return Math.max(1, Math.ceil(split.changes.length / 2048));
}

function cloneLoops(loops: readonly Point[][]): Point[][] {
  return loops.map((loop) => loop.map((point) => ({ ...point })));
}

function polygonArea(points: readonly Point[]): number {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const point = points[index]!;
    const next = points[(index + 1) % points.length]!;
    area += point.x * next.y - next.x * point.y;
  }
  return Math.abs(area) * 0.5;
}

function loopBelongsToContainer(loop: Point[], container: Point[], loops: readonly Point[][]): boolean {
  if (loop === container) return true;
  const probe = loop[0]!;
  if (!pointInPolygon(probe, container)) return false;
  const containerArea = polygonArea(container);
  return !loops.some((other) => other !== loop && other !== container &&
    polygonArea(other) < containerArea && pointInPolygon(probe, other));
}

function pathSegments(points: readonly Point[], closed: boolean) {
  return Array.from({ length: closed ? points.length : points.length - 1 }, (_, index) => ({
    index,
    start: points[index]!,
    end: points[(index + 1) % points.length]!
  }));
}

function segmentBounds(start: Point, end: Point) {
  return { x: Math.min(start.x, end.x) - 1e-6, y: Math.min(start.y, end.y) - 1e-6,
    width: Math.abs(end.x - start.x) + 2e-6, height: Math.abs(end.y - start.y) + 2e-6 };
}

function isSimplePath(points: readonly Point[], closed: boolean): boolean {
  if (points.some((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y))) return false;
  const segments = pathSegments(points, closed);
  const index = new PackedRTree(segments.map((segment) => ({
    bounds: segmentBounds(segment.start, segment.end), value: segment
  })));
  for (const segment of segments) {
    for (const other of index.search(segmentBounds(segment.start, segment.end))) {
      if (other.index >= segment.index || segment.index - other.index === 1 ||
        closed && segment.index - other.index === segments.length - 1) continue;
      if (intersectSegments(segment.start, segment.end, other.start, other.end)) return false;
    }
  }
  return true;
}

function strokeStaysInsideSource(points: readonly Point[], closed: boolean, loops: readonly Point[][]): boolean {
  const probe = { x: (points[0]!.x + points[1]!.x) / 2, y: (points[0]!.y + points[1]!.y) / 2 };
  if (!loops.reduce((inside, loop) => inside !== pointInPolygon(probe, loop), false)) return false;
  const segments = loops.flatMap((loop) => pathSegments(loop, true));
  const index = new PackedRTree(segments.map((segment) => ({
    bounds: segmentBounds(segment.start, segment.end), value: segment
  })));
  const strokeSegments = pathSegments(points, closed);
  for (const segment of strokeSegments) {
    for (const edge of index.search(segmentBounds(segment.start, segment.end))) {
      const hit = intersectSegments(segment.start, segment.end, edge.start, edge.end);
      if (!hit) continue;
      const endpointHit = !closed && (
        segment.index === 0 && Math.hypot(hit.point.x - points[0]!.x, hit.point.y - points[0]!.y) <= 1e-5 ||
        segment.index === strokeSegments.length - 1 &&
          Math.hypot(hit.point.x - points.at(-1)!.x, hit.point.y - points.at(-1)!.y) <= 1e-5
      );
      if (!endpointHit) return false;
    }
  }
  return true;
}

function pointInPolygon(point: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let current = 0, previous = polygon.length - 1; current < polygon.length; previous = current++) {
    const start = polygon[previous]!;
    const end = polygon[current]!;
    if ((start.y > point.y) === (end.y > point.y)) continue;
    const crossingX = (end.x - start.x) * (point.y - start.y) / (end.y - start.y) + start.x;
    if (point.x < crossingX) inside = !inside;
  }
  return inside;
}
