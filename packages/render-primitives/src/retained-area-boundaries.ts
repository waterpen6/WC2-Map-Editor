import { areaVisualTerrain, mapContentLayer, PackedRTree, type MapDocument, type Point } from '@wc2/domain';
import { CoastlineProjectionIndex, type CoastlineProjection } from './coastline-projection';
import { projectPointToSegment } from './path-geometry';

const key = (p: Point) => `${Math.round(p.x * 1e5)}:${Math.round(p.y * 1e5)}`;
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

 
export function createRetainedAreaBoundaryResolver(
  map: MapDocument, rebuilding: ReadonlySet<number>, touching: ReadonlySet<number>
) {
  const shapes = new Map((mapContentLayer(map)?.vectorAreaShapes ?? [])
    .filter(shape => !map.nativeVisuals && !rebuilding.has(shape.areaId) && touching.has(shape.areaId))
    .map(shape => [shape.areaId, shape]));
  const tolerance = map.gridSize * 3;
  const vertices = new Map<string, { point: Point; owners: Set<number> }>();
  for (const shape of shapes.values()) for (const loop of shape.loops) for (const point of loop) {
    const id = key(point), entry = vertices.get(id) ?? { point, owners: new Set<number>() };
    entry.owners.add(shape.areaId); vertices.set(id, entry);
  }
  const junctions = new PackedRTree([...vertices.values()].filter(v => v.owners.size > 1).map(value => ({
    bounds: { ...value.point, width: 0, height: 0 }, value
  })));
  const indexes = new Map<number, { lines: Array<{ points: Point[]; closed: true }>; index: CoastlineProjectionIndex }>();
  const indexFor = (id: number) => {
    let value = indexes.get(id);
    if (!value) {
      const lines = shapes.get(id)!.loops.map(points => ({ points, closed: true as const }));
      value = { lines, index: new CoastlineProjectionIndex(lines) }; indexes.set(id, value);
    }
    return value;
  };
  const corrections = new Map<string, Point>();
  const junction = (point: Point): Point => {
    const id = key(point), cached = corrections.get(id);
    if (cached) return cached;
    const x = Math.round(point.x / map.gridSize), y = Math.round(point.y / map.gridSize);
    const width = map.width / map.gridSize, height = map.height / map.gridSize;
    const owners = new Set<number>();
    for (const dy of [-1, 0]) for (const dx of [-1, 0]) {
      let cx = x + dx; const cy = y + dy;
      if (map.wrapX) cx = (cx % width + width) % width;
      if (cx < 0 || cx >= width || cy < 0 || cy >= height) continue;
      const owner = map.areaIds[cy * width + cx]!;
      if (shapes.has(owner)) owners.add(owner);
    }
    let resolved = point;
    if (owners.size > 1) {
      let best = Infinity;
      for (const candidate of junctions.search({ x: point.x - tolerance, y: point.y - tolerance,
        width: tolerance * 2, height: tolerance * 2 })) {
        if (![...owners].every(owner => candidate.owners.has(owner))) continue;
        const d = distance(candidate.point, point);
        if (d < best && d <= tolerance) { best = d; resolved = candidate.point; }
      }
    } else if (owners.size === 1) {
      resolved = indexFor([...owners][0]!).index.project(point, tolerance)?.point ?? point;
    }
    corrections.set(id, resolved);
    return resolved;
  };
  const arc = (points: Point[], from: CoastlineProjection, to: CoastlineProjection, fullRing = false): Point[] => {
    const count = points.length, start = from.segmentIndex + from.ratio;
    let span = ((to.segmentIndex + to.ratio - start) % count + count) % count;
    
    
    if (fullRing && span < 1e-8) span = count;
    const result = [from.point];
    for (let p = Math.floor(start) + 1; p < start + span - 1e-8; p++) result.push(points[p % count]!);
    result.push(to.point);
    return result;
  };
  const chainDistance = (point: Point, chain: readonly Point[]) => {
    let best = Infinity;
    for (let i = 1; i < chain.length; i++) best = Math.min(best, projectPointToSegment(point, chain[i - 1]!, chain[i]!).distance);
    return best;
  };
  return (areaId: number, neighbor: number, source: readonly Point[], smoothed: Point[], closed: boolean): Point[] => {
    if (!shapes.size) return smoothed;
    const start = junction(source[0]!), end = junction(source.at(-1)!);
    if (!shapes.has(neighbor) || areaVisualTerrain(map.areas[areaId]) !== areaVisualTerrain(map.areas[neighbor])) {
      if (closed) return smoothed;
      return smoothed.map((point, i) => i === 0 ? start : i === smoothed.length - 1 ? end : point);
    }
    const { lines, index } = indexFor(neighbor);
    const reference = closed ? [...source, source[0]!] : source;
    const score = (points: Point[]) => {
      let maximum = 0;
      for (const point of points) {
        maximum = Math.max(maximum, chainDistance(point, reference));
        if (maximum > tolerance) return Infinity;
      }
      for (const point of reference) {
        maximum = Math.max(maximum, chainDistance(point, points));
        if (maximum > tolerance) return Infinity;
      }
      return maximum;
    };
    let selected: { points: Point[]; first: CoastlineProjection; last: CoastlineProjection; score: number } | undefined;
    let joined = false;
    
    
    for (const pathId of index.nearbyPathIds(start, tolerance)) {
      const first = index.project(start, tolerance, pathId), last = index.project(end, tolerance, pathId);
      if (!first || !last) continue;
      joined = true;
      const line = lines[pathId]!;
      const fullRing = source.length > 2 && distance(source[0]!, source.at(-1)!) < 1e-8;
      const candidates = closed ? [[...line.points, line.points[0]!]]
        : [arc(line.points, first, last, fullRing), arc(line.points, last, first, fullRing).reverse()];
      for (const points of candidates) {
        const value = score(points);
        if (value <= tolerance && (!selected || value < selected.score)) selected = { points, first, last, score: value };
      }
    }
    if (!selected) {
      if (!joined) throw new Error(`地块 ${areaId} 与 ${neighbor} 的共享轮廓无法可靠接合，原几何已保留。`);
      throw new Error(`地块 ${areaId} 与 ${neighbor} 的共享轮廓超出原几何范围，原几何已保留。`);
    }
    if (closed) return selected.points.slice(0, -1);
    const { points: result, first, last } = selected;
    
    corrections.set(key(source[0]!), first.point);
    corrections.set(key(source.at(-1)!), last.point);
    return result;
  };
}
