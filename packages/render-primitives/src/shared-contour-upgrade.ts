import { PackedRTree, coalesceMapVectorBoundaries, normalizeVectorAreaLoops,
  type MapContentVisualLayer, type MapVectorBoundary, type Point } from '@wc2/domain';
import { intersectSegments, pointsBounds, projectPointToSegment } from './path-geometry';
import { CoastlineProjectionIndex } from './coastline-projection';

const EPSILON = 1e-7;
const key = (p: Point) => `${Math.round(p.x / EPSILON)}:${Math.round(p.y / EPSILON)}`;
const edgeKey = (a: Point, b: Point) => key(a) < key(b) ? `${key(a)}/${key(b)}` : `${key(b)}/${key(a)}`;
const bounds = (a: Point, b: Point) => ({ x: Math.min(a.x, b.x) - EPSILON, y: Math.min(a.y, b.y) - EPSILON,
  width: Math.abs(a.x - b.x) + EPSILON * 2, height: Math.abs(a.y - b.y) + EPSILON * 2 });



export function upgradeSharedContours(layer: MapContentVisualLayer): MapContentVisualLayer {
  if (!layer.vectorAreaShapes.length) return layer;
  const shapes = layer.vectorAreaShapes.map(shape => ({ ...shape, loops: normalizeVectorAreaLoops(shape.loops, EPSILON) }));
  const segments = shapes.flatMap(shape => shape.loops.flatMap(loop => loop.map((a, i) => ({
    a, b: loop[(i + 1) % loop.length]!, areaId: shape.areaId
  }))));
  const index = new PackedRTree(segments.map((segment, id) => ({ bounds: bounds(segment.a, segment.b), value: { ...segment, id } })));
  const vertices = new Map<string, Point>();
  const vertex = (point: Point) => {
    const id = key(point), previous = vertices.get(id);
    if (previous) return previous;
    vertices.set(id, point); return point;
  };
  const edges = new Map<string, { a: Point; b: Point; owners: Set<number> }>();
  const noded = new Map<string, Point[]>();
  for (const [id, segment] of segments.entries()) {
    const { a, b, areaId } = segment;
    if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) throw new Error(`地块 ${areaId} 的旧轮廓坐标无效，原件已保留。`);
    if (key(a) === key(b)) continue;
    const points = [{ ratio: 0, point: a }, { ratio: 1, point: b }];
    for (const other of index.search(bounds(a, b))) {
      if (other.id === id) continue;
      const hit = intersectSegments(a, b, other.a, other.b, EPSILON);
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const otherLength = Math.hypot(other.b.x - other.a.x, other.b.y - other.a.y);
      if (hit && hit.ratioA * length > EPSILON && (1 - hit.ratioA) * length > EPSILON
        && hit.ratioB * otherLength > EPSILON && (1 - hit.ratioB) * otherLength > EPSILON
        && Math.abs((b.x - a.x) * (other.b.y - other.a.y) - (b.y - a.y) * (other.b.x - other.a.x)) > EPSILON * length * otherLength) {
        throw new Error(`地块 ${areaId} 与 ${other.areaId} 的旧填色轮廓相交，无法无损确定归属，原件已保留。`);
      }
      for (const point of [other.a, other.b]) {
        const projection = projectPointToSegment(point, a, b);
        if (projection.distance <= EPSILON && projection.ratio > 0 && projection.ratio < 1) points.push({ ratio: projection.ratio, point });
      }
    }
    points.sort((left, right) => left.ratio - right.ratio);
    const chain = points.map(item => vertex(item.point)).filter((point, i, all) => !i || key(point) !== key(all[i - 1]!));
    noded.set(`${key(a)}>${key(b)}`, chain);
    for (let i = 1; i < chain.length; i++) {
      const start = chain[i - 1]!, end = chain[i]!, id = edgeKey(start, end);
      const edge = edges.get(id) ?? { a: start, b: end, owners: new Set<number>() };
      
      if (edge.owners.has(areaId)) edge.owners.delete(areaId); else edge.owners.add(areaId);
      edges.set(id, edge);
    }
  }
  const oldSegments = layer.vectorBoundaries.flatMap(boundary => boundary.points.slice(0, boundary.closed ? undefined : -1).map((a, i) => ({
    a, b: boundary.points[(i + 1) % boundary.points.length]!, boundary
  })));
  const oldIndex = new PackedRTree(oldSegments.map(segment => ({ bounds: bounds(segment.a, segment.b), value: segment })));
  const boundaries: MapVectorBoundary[] = [];
  for (const edge of edges.values()) {
    const owners = [...edge.owners].sort((a, b) => a - b);
    if (!owners.length) continue;
    if (owners.length > 2) throw new Error('旧地图同一轮廓存在多个地块归属，原件已保留。');
    const areaA = owners[0]!, areaB = owners[1] ?? -1;
    const previous = oldIndex.search(bounds(edge.a, edge.b)).find(({ a, b, boundary }) =>
      (boundary.areaA === areaA && boundary.areaB === areaB || boundary.areaA === areaB && boundary.areaB === areaA)
      && projectPointToSegment(edge.a, a, b).distance <= EPSILON && projectPointToSegment(edge.b, a, b).distance <= EPSILON)?.boundary;
    const points = [edge.a, edge.b];
    boundaries.push({ ...previous, id: previous?.id ?? `source-coast:topology-v1:${boundaries.length}`,
      areaA, areaB, points, bounds: pointsBounds(points), closed: false });
  }
  
  
  const vectorAreaShapes = shapes.map(shape => ({ ...shape, loops: shape.loops.map(loop => loop.flatMap((a, i) => {
    const b = loop[(i + 1) % loop.length]!;
    return noded.get(`${key(a)}>${key(b)}`)?.slice(0, -1) ?? [a];
  })) }));
  const usedIds = new Set<string>();
  const vectorBoundaries = coalesceMapVectorBoundaries(boundaries, EPSILON).map((boundary, i) => {
    let id = boundary.id;
    if (usedIds.has(id)) id = `${id.slice(0, 60)}::topology-v1:${i}`;
    while (usedIds.has(id)) id += ':';
    usedIds.add(id);
    return id === boundary.id ? boundary : { ...boundary, id };
  });
  const faceIndexes = new Map(vectorAreaShapes.map(shape => [shape.areaId,
    new CoastlineProjectionIndex(shape.loops.map(points => ({ points, closed: true })))]));
  for (const boundary of vectorBoundaries) for (const areaId of [boundary.areaA, boundary.areaB]) {
    if (areaId < 0) continue;
    const face = faceIndexes.get(areaId);
    for (let i = 0, count = boundary.closed ? boundary.points.length : boundary.points.length - 1; i < count; i++) {
      const a = boundary.points[i]!, b = boundary.points[(i + 1) % boundary.points.length]!;
      if ([a, b, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }].some(point => !face?.project(point, EPSILON * 2))) {
        throw new Error(`地块 ${areaId} 的升级边界与填色校验不一致，原件已保留。`);
      }
    }
  }
  return { ...layer, vectorAreaShapes, vectorBoundaries };
}
