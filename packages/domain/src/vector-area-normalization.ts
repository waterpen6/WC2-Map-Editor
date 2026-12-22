import type { MapVectorAreaShape, Point, Rect } from "./types";
import { PackedRTree } from "./spatial-index";
import {
  DEFAULT_TOPOLOGY_TOLERANCE,
  normalizePolyline,
  type CanonicalPointAccumulator
} from "./vector-topology-geometry";

interface LoopEdge {
  startKey: number;
  endKey: number;
  loopIndex: number;
  preserved?: Point[];
}

export function normalizeMapVectorAreaShapes(
  shapes: readonly MapVectorAreaShape[],
  tolerance = DEFAULT_TOPOLOGY_TOLERANCE
): MapVectorAreaShape[] {
  const shapesByAreaId = new Map<number, MapVectorAreaShape>();
  for (const shape of shapes) {
    const current = shapesByAreaId.get(shape.areaId);
    const loops = [...shape.loops];
    if (current) current.loops.push(...loops);
    else shapesByAreaId.set(shape.areaId, { ...shape, loops });
  }
  return [...shapesByAreaId.values()].flatMap((shape) => {
    const loops = normalizeVectorAreaLoops(shape.loops, tolerance);
    return loops.length > 0 ? [{ ...shape, loops }] : [];
  });
}

export function normalizeVectorAreaLoops(
  sourceLoops: readonly Point[][],
  tolerance = DEFAULT_TOPOLOGY_TOLERANCE,
  changedBounds?: Rect
): Point[][] {
  let loops = sourceLoops
    .map((loop) => normalizeLoop(loop, tolerance))
    .filter((loop) => loop.length >= 3);
  if (loops.length <= 1) return loops;

  const untouched: Point[][] = [];
  const preserved = new Map<number, Map<number, Point[]>>();
  if (changedBounds) {
    const compact: Point[][] = [];
    for (const loop of loops) {
      const keep = new Set<number>();
      for (let i = 0; i < loop.length; i++) {
        const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
        if (Math.min(a.x, b.x) <= changedBounds.x + changedBounds.width + tolerance
          && Math.max(a.x, b.x) >= changedBounds.x - tolerance
          && Math.min(a.y, b.y) <= changedBounds.y + changedBounds.height + tolerance
          && Math.max(a.y, b.y) >= changedBounds.y - tolerance) { keep.add(i); keep.add((i + 1) % loop.length); }
      }
      if (!keep.size) { untouched.push(loop); continue; }
      const indexes = [...keep].sort((a, b) => a - b), chains = new Map<number, Point[]>();
      for (let i = 0; i < indexes.length; i++) {
        const start = indexes[i]!, end = indexes[(i + 1) % indexes.length]!;
        if ((start + 1) % loop.length === end) continue;
        const points = [loop[start]!];
        for (let j = (start + 1) % loop.length; j !== end; j = (j + 1) % loop.length) points.push(loop[j]!);
        points.push(loop[end]!); chains.set(i, points);
      }
      preserved.set(compact.length, chains);
      compact.push(indexes.map(i => loop[i]!));
    }
    loops = compact;
    if (!loops.length) return untouched;
  }

  const pointAccumulators: CanonicalPointAccumulator[] = [];
  const columns = new Map<number, Map<number, number>>();
  const keys = loops.map(loop => loop.map(point => {
    const x = Math.round(point.x / tolerance), y = Math.round(point.y / tolerance);
    let column = columns.get(x);
    if (!column) { column = new Map(); columns.set(x, column); }
    let id = column.get(y);
    if (id === undefined) {
      id = pointAccumulators.length; column.set(y, id);
      pointAccumulators.push({ x: point.x, y: point.y, count: 1 });
    } else {
      const sum = pointAccumulators[id]!; sum.x += point.x; sum.y += point.y; sum.count++;
    }
    return id;
  }));
  const canonicalPoints = new Map(pointAccumulators.map((sum, id) => [id, { x: sum.x / sum.count, y: sum.y / sum.count }]));
  const stride = canonicalPoints.size;
  
  
  
  const candidateEdges = new Map<number | string, LoopEdge>();
  for (let loopIndex = 0; loopIndex < loops.length; loopIndex += 1) {
    const loop = loops[loopIndex]!;
    for (let pointIndex = 0; pointIndex < loop.length; pointIndex += 1) {
      const startKey = keys[loopIndex]![pointIndex]!;
      const endKey = keys[loopIndex]![(pointIndex + 1) % loop.length]!;
      const chain = preserved.get(loopIndex)?.get(pointIndex);
      if (chain) {
        candidateEdges.set(`preserved:${loopIndex}:${pointIndex}`, { startKey, endKey, loopIndex, preserved: chain });
        continue;
      }
      toggleLoopEdge(candidateEdges, startKey, endKey, loopIndex, stride);
    }
  }
  const retainedKeys = new Set<number>();
  for (const edge of candidateEdges.values()) { retainedKeys.add(edge.startKey); retainedKeys.add(edge.endKey); }
  const inChangedBounds = (point: Point) => !changedBounds || point.x >= changedBounds.x - tolerance
    && point.y >= changedBounds.y - tolerance && point.x <= changedBounds.x + changedBounds.width + tolerance
    && point.y <= changedBounds.y + changedBounds.height + tolerance;
  const canonicalPointIndex = new PackedRTree([...canonicalPoints].filter(([key, point]) => retainedKeys.has(key) && inChangedBounds(point)).map(([key, point], order) => ({
    bounds: { x: point.x, y: point.y, width: 0, height: 0 },
    value: { key, point, order }
  })));
  const remainingEdges = new Map<number | string, LoopEdge>();
  for (const [edgeId, edge] of candidateEdges) {
      const { startKey, endKey, loopIndex } = edge;
      if (edge.preserved) { remainingEdges.set(edgeId, edge); continue; }
      if (changedBounds) {
        const a = canonicalPoints.get(startKey)!, b = canonicalPoints.get(endKey)!;
        if (Math.min(a.x, b.x) > changedBounds.x + changedBounds.width + tolerance
          || Math.max(a.x, b.x) < changedBounds.x - tolerance
          || Math.min(a.y, b.y) > changedBounds.y + changedBounds.height + tolerance
          || Math.max(a.y, b.y) < changedBounds.y - tolerance) {
          toggleLoopEdge(remainingEdges, startKey, endKey, loopIndex, stride);
          continue;
        }
      }
      const segmentKeys = splitSegmentKeys(startKey, endKey, canonicalPoints, canonicalPointIndex, tolerance);
      for (let segmentIndex = 0; segmentIndex < segmentKeys.length - 1; segmentIndex += 1) {
        toggleLoopEdge(
          remainingEdges,
          segmentKeys[segmentIndex]!,
          segmentKeys[segmentIndex + 1]!,
          loopIndex,
          stride
        );
      }
  }
  if (remainingEdges.size === 0) return untouched;
  const traced = traceLoopEdges([...remainingEdges.values()], canonicalPoints);
  return traced ? [...untouched, ...traced] : sourceLoops.map(loop => normalizeLoop(loop, tolerance)).filter(loop => loop.length >= 3);
}

function traceLoopEdges(
  edges: readonly LoopEdge[],
  canonicalPoints: ReadonlyMap<number, Point>
): Point[][] | null {
  const outgoing = new Map<number, number[]>();
  const incident = new Map<number, number[]>();
  const addIndex = (target: Map<number, number[]>, key: number, index: number): void => {
    const entries = target.get(key); if (entries) entries.push(index); else target.set(key, [index]);
  };
  for (let index = 0; index < edges.length; index += 1) {
    const edge = edges[index]!;
    addIndex(outgoing, edge.startKey, index);
    addIndex(incident, edge.startKey, index);
    addIndex(incident, edge.endKey, index);
  }
  const unused = new Set(edges.map((_, index) => index));
  const loops: Point[][] = [];
  while (unused.size > 0) {
    const seedIndex = unused.values().next().value as number;
    const seed = edges[seedIndex]!;
    unused.delete(seedIndex);
    const keys = [seed.startKey, seed.endKey];
    const traversed: Array<{ edge: LoopEdge; reversed: boolean }> = [{ edge: seed, reversed: false }];
    let currentKey = seed.endKey;
    let previousLoopIndex = seed.loopIndex;
    let steps = 1;

    while (currentKey !== seed.startKey && steps <= edges.length) {
      const directed = (outgoing.get(currentKey) ?? []).filter((index) => unused.has(index));
      let nextIndex = directed.find((index) => edges[index]!.loopIndex === previousLoopIndex) ?? directed[0];
      let reversed = false;
      if (nextIndex === undefined) {
        const candidates = (incident.get(currentKey) ?? []).filter((index) => unused.has(index));
        nextIndex = candidates.find((index) => edges[index]!.loopIndex === previousLoopIndex) ?? candidates[0];
        if (nextIndex === undefined) return null;
        reversed = edges[nextIndex]!.endKey === currentKey;
      }
      const next = edges[nextIndex]!;
      traversed.push({ edge: next, reversed });
      unused.delete(nextIndex);
      previousLoopIndex = next.loopIndex;
      currentKey = reversed ? next.startKey : next.endKey;
      keys.push(currentKey);
      steps += 1;
    }
    if (currentKey !== seed.startKey) return null;
    const points: Point[] = [];
    for (const { edge, reversed } of traversed) {
      points.push({ ...canonicalPoints.get(reversed ? edge.endKey : edge.startKey)! });
      const chain = edge.preserved;
      if (chain) {
        if (reversed) for (let i = chain.length - 2; i > 0; i--) points.push({ ...chain[i]! });
        else for (let i = 1; i + 1 < chain.length; i++) points.push({ ...chain[i]! });
      }
    }
    if (points.length < 3) return null;
    loops.push(points);
  }
  return loops;
}

function splitSegmentKeys(
  startKey: number,
  endKey: number,
  canonicalPoints: ReadonlyMap<number, Point>,
  pointIndex: PackedRTree<{ key: number; point: Point; order: number }>,
  tolerance: number
): number[] {
  if (startKey === endKey) return [startKey];
  const start = canonicalPoints.get(startKey)!;
  const end = canonicalPoints.get(endKey)!;
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  if (lengthSquared <= tolerance * tolerance) return [startKey, endKey];
  const candidates = [{ key: startKey, ratio: 0 }, { key: endKey, ratio: 1 }];
  const endpointRatioTolerance = tolerance / Math.sqrt(lengthSquared);
  for (const { key, point } of pointIndex.search({
    x: Math.min(start.x, end.x) - tolerance,
    y: Math.min(start.y, end.y) - tolerance,
    width: Math.abs(end.x - start.x) + tolerance * 2,
    height: Math.abs(end.y - start.y) + tolerance * 2
  }).sort((left, right) => left.order - right.order)) {
    if (key === startKey || key === endKey) continue;
    const ratio = ((point.x - start.x) * deltaX + (point.y - start.y) * deltaY) / lengthSquared;
    if (ratio <= endpointRatioTolerance || ratio >= 1 - endpointRatioTolerance) continue;
    const projectedX = start.x + deltaX * ratio;
    const projectedY = start.y + deltaY * ratio;
    if (Math.hypot(point.x - projectedX, point.y - projectedY) <= tolerance) {
      candidates.push({ key, ratio });
    }
  }
  candidates.sort((left, right) => left.ratio - right.ratio);
  return candidates.map((candidate) => candidate.key);
}

function toggleLoopEdge(
  remainingEdges: Map<number | string, LoopEdge>,
  startKey: number,
  endKey: number,
  loopIndex: number,
  stride: number
): void {
  if (startKey === endKey) return;
  const left = Math.min(startKey, endKey), right = Math.max(startKey, endKey);
  const key = left * stride + right;
  const edgeKey = Number.isSafeInteger(key) ? key : `${left}|${right}`;
  if (remainingEdges.has(edgeKey)) remainingEdges.delete(edgeKey);
  else remainingEdges.set(edgeKey, { startKey, endKey, loopIndex });
}

function normalizeLoop(points: readonly Point[], tolerance: number): Point[] {
  const loop = normalizePolyline(points, true, tolerance);
  if (loop.length < 3) return [];
  return signedArea(loop) < 0 ? [...loop].reverse() : loop;
}

function signedArea(points: readonly Point[]): number {
  let area = 0;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!;
    const next = points[(index + 1) % points.length]!;
    area += current.x * next.y - next.x * current.y;
  }
  return area * 0.5;
}
