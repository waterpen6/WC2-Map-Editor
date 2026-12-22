import { mapContentLayer } from './vector-topology';
import { normalizeVectorAreaLoops } from './vector-area-normalization';
import { pointsBounds } from './vector-topology-geometry';
import { PackedRTree } from './spatial-index';
import type { MapDocument, Point, Rect } from './types';
const EPSILON = 1e-6;
export interface VectorAreaBody { loops: Point[][]; bounds: Rect; size: number }

export function vectorAreaBodies(map: MapDocument, id: number): VectorAreaBody[] {
  const loops = mapContentLayer(map)?.vectorAreaShapes.filter(shape => shape.areaId === id).flatMap(shape => shape.loops);
  const source = loops?.length ? normalizeVectorAreaLoops(loops, 1e-7) : [];
  const rings = source.map(loop => ({ loop, bounds: pointsBounds(loop), size: Math.abs(signedArea(loop)), parent: -1, depth: -1 }));
  const index = new PackedRTree(rings.map((ring, i) => ({ bounds: ring.bounds, value: i })));
  for (const ring of rings) {
    const point = ring.loop[0];
    if (!point) continue;
    ring.parent = index.search({ ...point, width: 0, height: 0 }).filter(i => rings[i]!.size > ring.size + EPSILON && insideLoop(point, rings[i]!.loop))
      .sort((a, b) => rings[a]!.size - rings[b]!.size)[0] ?? -1;
  }
  const depth = (i: number): number => {
    const ring = rings[i]!;
    return ring.depth >= 0 ? ring.depth : ring.depth = ring.parent < 0 ? 0 : depth(ring.parent) + 1;
  };
  const children = new Map<number, typeof rings>();
  for (const ring of rings) {
    const siblings = children.get(ring.parent) ?? [];
    siblings.push(ring); children.set(ring.parent, siblings);
  }
  const bodies = rings.flatMap((ring, i) => depth(i) % 2 ? [] : [{ loops: [ring.loop, ...(children.get(i) ?? []).map(other => other.loop)],
    bounds: ring.bounds, size: ring.size - (children.get(i) ?? []).reduce((sum, other) => sum + other.size, 0) }]);
  if (!map.wrapX) return bodies;
  
  const parents = bodies.map((_, i) => i);
  const root = (i: number): number => parents[i] === i ? i : parents[i] = root(parents[i]!);
  const sides = [0, map.width].map(x => bodies.flatMap((body, id) => body.loops.flatMap(loop => loop.flatMap((a, i) => {
    const b = loop[(i + 1) % loop.length]!;
    return Math.abs(a.x - x) < EPSILON && Math.abs(b.x - x) < EPSILON
      ? [{ id, low: Math.min(a.y, b.y), high: Math.max(a.y, b.y) }] : [];
  }))));
  for (const side of sides) side.sort((a, b) => a.low - b.low);
  let firstRight = 0;
  for (const left of sides[0]!) {
    while (firstRight < sides[1]!.length && sides[1]![firstRight]!.high <= left.low + EPSILON) firstRight++;
    for (let i = firstRight; i < sides[1]!.length && sides[1]![i]!.low < left.high - EPSILON; i++) {
      const right = sides[1]![i]!;
      if (Math.min(left.high, right.high) - Math.max(left.low, right.low) > EPSILON) parents[root(right.id)] = root(left.id);
    }
  }
  const groups = new Map<number, VectorAreaBody>();
  for (const [i, body] of bodies.entries()) {
    const group = groups.get(root(i));
    if (!group) groups.set(root(i), { ...body, loops: [...body.loops] });
    else {
      group.loops.push(...body.loops); group.size += body.size;
      const x = Math.min(group.bounds.x, body.bounds.x), y = Math.min(group.bounds.y, body.bounds.y);
      group.bounds = { x, y, width: Math.max(group.bounds.x + group.bounds.width, body.bounds.x + body.bounds.width) - x,
        height: Math.max(group.bounds.y + group.bounds.height, body.bounds.y + body.bounds.height) - y };
    }
  }
  return [...groups.values()];
}

export function* vectorBodyProbes(body: VectorAreaBody): Generator<Point> {
  for (const loop of body.loops) {
    const sign = Math.sign(signedArea(loop));
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i]!, b = loop[(i + 1) % loop.length]!, length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length <= EPSILON) continue;
      const offset = Math.min(length / 8, 1e-4);
      const point = { x: (a.x + b.x) / 2 - sign * (b.y - a.y) / length * offset,
        y: (a.y + b.y) / 2 + sign * (b.x - a.x) / length * offset };
      if (vectorBodyContains(point, body)) yield point;
    }
  }
}

const ringIndexes = new WeakMap<readonly Point[], { bounds: Rect; edges?: PackedRTree<{ a: Point; b: Point }> }>();
function insideLoop(point: Point, loop: readonly Point[]): boolean {
  let cached = ringIndexes.get(loop);
  if (!cached) { cached = { bounds: pointsBounds(loop) }; ringIndexes.set(loop, cached); }
  const bounds = cached.bounds;
  if (point.x < bounds.x || point.x > bounds.x + bounds.width || point.y < bounds.y || point.y > bounds.y + bounds.height) return false;
  let inside = false;
  if (loop.length > 64) {
    cached.edges ??= new PackedRTree(loop.map((a, i) => {
      const b = loop[(i + 1) % loop.length]!; return { bounds: pointsBounds([a, b]), value: { a, b } };
    }));
    for (const { a, b } of cached.edges.search({ ...point, width: bounds.x + bounds.width - point.x, height: 0 })) {
      if ((a.y > point.y) !== (b.y > point.y) && point.x < a.x + (point.y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
    }
    return inside;
  }
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[j]!, b = loop[i]!;
    if ((a.y > point.y) !== (b.y > point.y) && point.x < a.x + (point.y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}
export function vectorBodyContains(point: Point, body: VectorAreaBody): boolean { return body.loops.reduce((inside, loop) => inside !== insideLoop(point, loop), false); }
function signedArea(loop: readonly Point[]): number {
  return loop.reduce((sum, a, i) => { const b = loop[(i + 1) % loop.length]!; return sum + a.x * b.y - b.x * a.y; }, 0) / 2;
}

export function visitVectorBodyCells(map: MapDocument, body: VectorAreaBody, visit: (cell: number) => boolean | void): void {
  const size = map.gridSize, width = map.width / size, height = map.height / size;
  const edges = new PackedRTree(body.loops.flatMap(loop => loop.map((a, i) => {
    const b = loop[(i + 1) % loop.length]!;
    return { bounds: pointsBounds([a, b]), value: { a, b } };
  })));
  for (let row = Math.max(0, Math.ceil(body.bounds.y / size - .5)); row < height && (row + .5) * size < body.bounds.y + body.bounds.height; row++) {
    const y = (row + .5) * size, hits: number[] = [];
    for (const { a, b } of edges.search({ x: body.bounds.x, y, width: body.bounds.width, height: 0 })) {
      if ((a.y > y) !== (b.y > y)) hits.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y));
    }
    hits.sort((a, b) => a - b);
    for (let i = 1; i < hits.length; i += 2) for (let x = Math.max(0, Math.ceil(hits[i - 1]! / size - .5)), end = Math.min(width, Math.ceil(hits[i]! / size - .5)); x < end; x++) {
      if (visit(row * width + x) === false) return;
    }
  }
}
