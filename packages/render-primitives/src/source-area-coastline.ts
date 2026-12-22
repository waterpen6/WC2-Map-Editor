import { hasDetachedSourceAreaCoasts, needsSourceCoastAlignment, mapContentLayer, type MapDocument, type Point } from '@wc2/domain';
import { CoastlineProjectionIndex, type CoastlineProjection } from './coastline-projection';
import type { BoundaryPolyline } from './smoothed-boundaries';

const pointKey = (point: Point) => `${Math.round(point.x * 1e5)}:${Math.round(point.y * 1e5)}`;
const edgeKey = (a: Point, b: Point) => {
  const first = pointKey(a), second = pointKey(b);
  return first < second ? `${first}>${second}` : `${second}>${first}`;
};

interface DetachedCoasts {
  internal: Set<string>;
  junctions: Set<string>;
  perimeter: Set<string>;
}
const detachedCache = new WeakMap<MapDocument, {
  layers: MapDocument['visualLayers']; areas: MapDocument['areas'];
  ids: Int16Array; native: MapDocument['nativeVisuals']; value: DetachedCoasts | null;
}>();



function detachedCoasts(map: MapDocument): DetachedCoasts | null {
  const previous = detachedCache.get(map);
  if (previous?.layers === map.visualLayers && previous.areas === map.areas
    && previous.ids === map.areaIds && previous.native === map.nativeVisuals) return previous.value;
  const layer = mapContentLayer(map);
  let value: DetachedCoasts | null = null;
  if (layer && hasDetachedSourceAreaCoasts(map)) {
      const internal = new Set<string>(), junctions = new Set<string>();
      const owners = new Map<string, number>();
      for (const shape of layer.vectorAreaShapes) for (const loop of shape.loops) {
        for (let i = 0; i < loop.length; i++) {
          const key = edgeKey(loop[i]!, loop[(i + 1) % loop.length]!);
          const previousOwner = owners.get(key);
          if (previousOwner !== undefined && previousOwner !== shape.areaId) internal.add(key);
          else owners.set(key, shape.areaId);
        }
      }
      for (const boundary of layer.vectorBoundaries) {
        const count = boundary.closed ? boundary.points.length : boundary.points.length - 1;
        for (let i = 0; i < count; i++) internal.add(edgeKey(boundary.points[i]!, boundary.points[(i + 1) % boundary.points.length]!));
      }
      for (const shape of layer.vectorAreaShapes) for (const loop of shape.loops) {
        for (let i = 0; i < loop.length; i++) {
          const point = loop[i]!, next = loop[(i + 1) % loop.length]!;
          const prior = loop[(i + loop.length - 1) % loop.length]!;
          if (internal.has(edgeKey(prior, point)) !== internal.has(edgeKey(point, next))) junctions.add(pointKey(point));
        }
      }
      value = { internal, junctions, perimeter: new Set([...owners.keys()].filter(key => !internal.has(key))) };
  }
  detachedCache.set(map, { layers: map.visualLayers, areas: map.areas, ids: map.areaIds,
    native: map.nativeVisuals, value });
  return value;
}

export function isDetachedSourceCoastJunction(map: MapDocument, point: Point): boolean {
  return detachedCoasts(map)?.junctions.has(pointKey(point)) ?? false;
}

 
export function createSourceAreaCoastlineResolver(map: MapDocument,
  coastline: () => readonly BoundaryPolyline[], onUnresolved?: () => void,
  onPreservedContour?: () => void): {
    (loops: Point[][]): Point[][];
    junction(point: Point): Point;
  } {
  const corrections = new Map<string, Point>();
  const junction = (point: Point): Point => corrections.get(pointKey(point)) ?? point;
  const unchanged = Object.assign((loops: Point[][]) => loops, { junction });
  if (!needsSourceCoastAlignment(map)) return unchanged;
  const source = detachedCoasts(map);
  if (!source) return unchanged;
  let lines: readonly BoundaryPolyline[] | undefined, index: CoastlineProjectionIndex | undefined;
  let renderedIndex: CoastlineProjectionIndex | undefined;
  const tolerance = Math.max(2, map.gridSize * 2.5);
  const project = (point: Point) => {
    lines ??= coastline();
    index ??= new CoastlineProjectionIndex(lines);
    renderedIndex ??= new CoastlineProjectionIndex(lines.map(({ points, closed }) => ({ points, closed })));
    
    return renderedIndex.project(point, 1e-4) ?? index.project(point, tolerance);
  };
  const resolveRun = (points: readonly Point[], closed: boolean, face: readonly Point[]): Point[] => {
    const unresolved = () => { onUnresolved?.(); return [...points]; };
    const projections = points.map(project);
    if (closed) {
      const left = Math.min(...points.map(point => point.x)) - tolerance;
      const right = Math.max(...points.map(point => point.x)) + tolerance;
      const top = Math.min(...points.map(point => point.y)) - tolerance;
      const bottom = Math.max(...points.map(point => point.y)) + tolerance;
      let best: BoundaryPolyline | undefined, bestDistance = Infinity;
      
      
      for (const pathId of new Set(projections.flatMap(hit => hit ? [hit.pathId] : []))) {
        const line = lines![pathId]!;
        if (!line.closed || line.points.some(point => point.x < left || point.x > right || point.y < top || point.y > bottom)) continue;
        const hits = points.map(point => index!.project(point, tolerance, pathId));
        if (hits.some(hit => !hit)) continue;
        const distance = hits.reduce((sum, hit) => sum + hit!.distance * hit!.distance, 0);
        if (distance < bestDistance) { best = line; bestDistance = distance; }
      }
      
      
      if (!best) onPreservedContour?.();
      return best ? [...best.points] : [...points.slice(0, -1)];
    }
    const first = projections[0], last = projections.at(-1);
    if (!first || !last || first.pathId !== last.pathId) return unresolved();
    const line = lines![first.pathId]!;
    if (!line.closed) return unresolved();
    const count = line.points.length, start = first.segmentIndex + first.ratio;
    const end = last.segmentIndex + last.ratio;
    const distance = (a: number, b: number) => ((b - a) % count + count) % count;
    const forwardSpan = distance(start, end);
    let forwardVotes = 0, backwardVotes = 0;
    for (const hit of projections) {
      if (!hit || hit.pathId !== first.pathId) continue;
      const offset = distance(start, hit.segmentIndex + hit.ratio);
      if (offset < 1e-6 || Math.abs(offset - forwardSpan) < 1e-6) continue;
      if (offset < forwardSpan) forwardVotes++; else backwardVotes++;
    }
    const arc = (from: CoastlineProjection, to: CoastlineProjection): Point[] => {
      const begin = from.segmentIndex + from.ratio;
      const finish = begin + distance(begin, to.segmentIndex + to.ratio);
      const result = [from.point];
      for (let position = Math.floor(begin) + 1; position < finish; position++) result.push(line.points[position % count]!);
      result.push(to.point);
      return result;
    };
    const forward = arc(first, last), backward = arc(last, first).reverse();
    
    
    const left = Math.min(...face.map(point => point.x)) - tolerance;
    const right = Math.max(...face.map(point => point.x)) + tolerance;
    const top = Math.min(...face.map(point => point.y)) - tolerance;
    const bottom = Math.max(...face.map(point => point.y)) + tolerance;
    const local = (run: Point[]) => run.every(point => point.x >= left && point.x <= right && point.y >= top && point.y <= bottom);
    const forwardLocal = local(forward), backwardLocal = local(backward);
    
    
    if (!forwardLocal && !backwardLocal) { onPreservedContour?.(); return [...points]; }
    corrections.set(pointKey(points[0]!), first.point);
    corrections.set(pointKey(points.at(-1)!), last.point);
    if (!forwardLocal) return backward;
    if (!backwardLocal) return forward;
    if (forwardVotes !== backwardVotes) return forwardVotes > backwardVotes ? forward : backward;
    const length = (run: Point[]) => run.slice(1).reduce((sum, point, i) => sum + Math.hypot(point.x - run[i]!.x, point.y - run[i]!.y), 0);
    return length(forward) <= length(backward) ? forward : backward;
  };
  const resolve = (loops: Point[][]) => loops.map(loop => {
    const coastal = loop.map((point, i) => {
      const next = loop[(i + 1) % loop.length]!;
      if (!source.perimeter.has(edgeKey(point, next))) return false;
      
      
      return Boolean(project(point) && project(next)
        && project({ x: (point.x + next.x) / 2, y: (point.y + next.y) / 2 }));
    });
    if (!coastal.some(Boolean)) return loop;
    if (coastal.every(Boolean)) return resolveRun([...loop, loop[0]!], true, loop);
    const start = coastal.findIndex((value, i) => value && !coastal[(i + loop.length - 1) % loop.length]);
    const result: Point[] = [];
    for (let cursor = 0; cursor < loop.length;) {
      const i = (start + cursor) % loop.length;
      if (!coastal[i]) { result.push(loop[i]!); cursor++; continue; }
      const run = [loop[i]!];
      do { cursor++; run.push(loop[(start + cursor) % loop.length]!); }
      while (cursor < loop.length && coastal[(start + cursor) % loop.length]);
      const aligned = resolveRun(run, false, loop);
      result.push(...aligned.slice(0, -1));
      
      if (cursor < loop.length) {
        result.push(aligned.at(-1)!);
        cursor++;
      }
    }
    return result;
  });
  return Object.assign(resolve, { junction });
}
