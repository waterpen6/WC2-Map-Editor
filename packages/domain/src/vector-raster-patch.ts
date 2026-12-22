import { clipPolygonsToRect } from './clip-polygon';
import { areaVisualTerrain } from './map-colors';
import { PackedRTree } from './spatial-index';
import { mapContentLayer } from './vector-topology';
import { normalizeVectorAreaLoops } from './vector-area-normalization';
import { coalesceMapVectorBoundaries } from './vector-boundary-coalescing';
import { pointsBounds } from './vector-topology-geometry';
import type { MapDocument, MapVectorAreaShape, MapVectorBoundary, MapVisualLayer, Point, RasterChange, Rect, TerrainType } from './types';

interface PatchRect extends Rect { areaId: number; beforeAreaId?: number }
const EPSILON = 1e-7;

function shapeLoopIndex(shapes: readonly MapVectorAreaShape[]) {
  return new PackedRTree(shapes.flatMap(shape => shape.loops.map(loop => ({
    bounds: pointsBounds(loop), value: { shape, loop }
  }))));
}

 
export function createVectorTerrainCellHitTest(map: MapDocument, terrain: TerrainType, bounds?: Rect): (cell: number) => boolean {
  const shapes = (mapContentLayer(map)?.vectorAreaShapes ?? [])
    .filter(shape => areaVisualTerrain(map.areas[shape.areaId]) !== terrain)
    .map(shape => bounds ? { ...shape, loops: clipPolygonsToRect(shape.loops, bounds) } : shape);
  const index = new PackedRTree(shapes.flatMap(shape => shape.loops.flatMap(loop => loop.map((a, i) => {
    const b = loop[(i + 1) % loop.length]!;
    return { bounds: pointsBounds([a, b]), value: { a, b, areaId: shape.areaId } };
  }))));
  const width = map.width / map.gridSize;
  const rows = new Map<number, Array<[number, number]>>();
  return cell => {
    const rect = { x: cell % width * map.gridSize, y: Math.floor(cell / width) * map.gridSize,
      width: map.gridSize, height: map.gridSize };
    
    
    if (index.search(rect).some(({ a, b }) => segmentInterval(a, b, {
      x: rect.x + EPSILON, y: rect.y + EPSILON, width: rect.width - EPSILON * 2, height: rect.height - EPSILON * 2
    }))) return true;
    const y = rect.y + rect.height / 2;
    let spans = rows.get(y);
    if (!spans) {
      const crossings = new Map<number, number[]>();
      for (const { a, b, areaId } of index.search({ x: 0, y, width: map.width, height: 0 })) {
        if ((a.y > y) === (b.y > y)) continue;
        const points = crossings.get(areaId) ?? [];
        points.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y)); crossings.set(areaId, points);
      }
      spans = [];
      for (const points of crossings.values()) {
        points.sort((a, b) => a - b);
        for (let i = 1; i < points.length; i += 2) spans.push([points[i - 1]!, points[i]!]);
      }
      spans.sort((a, b) => a[0] - b[0]);
      const merged: Array<[number, number]> = [];
      for (const span of spans) {
        const last = merged.at(-1);
        if (last && span[0] <= last[1]) last[1] = Math.max(last[1], span[1]); else merged.push(span);
      }
      spans = merged; rows.set(y, spans);
    }
    const x = rect.x + rect.width / 2;
    let low = 0, high = spans.length;
    while (low < high) { const mid = (low + high) >>> 1; if (spans[mid]![1] <= x) low = mid + 1; else high = mid; }
    return Boolean(spans[low] && spans[low]![0] < x);
  };
}

 
export function patchMapVectorTopology(map: MapDocument, changes: readonly RasterChange[], preserveOwnership = false): MapVisualLayer[] {
  const layer = mapContentLayer(map);
  if (!layer?.vectorAreaShapes.length || !changes.length) return [...map.visualLayers];
  const rectangles = patchRectangles(map, changes, preserveOwnership);
  const rectangleIndex = new PackedRTree(rectangles.map(rect => ({ bounds: rect, value: rect })));
  const loopIndex = shapeLoopIndex(layer.vectorAreaShapes);
  const footprint = rectangles.reduce((bounds, rect) => ({
    x: Math.min(bounds.x, rect.x), y: Math.min(bounds.y, rect.y),
    right: Math.max(bounds.right, rect.x + rect.width), bottom: Math.max(bounds.bottom, rect.y + rect.height)
  }), { x: Infinity, y: Infinity, right: -Infinity, bottom: -Infinity });
  const localBounds = { x: footprint.x - map.gridSize, y: footprint.y - map.gridSize,
    width: footprint.right - footprint.x + map.gridSize * 2, height: footprint.bottom - footprint.y + map.gridSize * 2 };
  const clippers = new Map<Point[], ReturnType<typeof indexedRectangleClipper>>();
  const clipLoop = (loop: Point[], rect: Rect): Point[][] => {
    let clipper = clippers.get(loop);
    if (!clipper) { clipper = indexedRectangleClipper([loop], localBounds); clippers.set(loop, clipper); }
    return clipper(rect);
  };
  const shapeOrder = new Map(layer.vectorAreaShapes.map((shape, i) => [shape, i]));
  const localOwnerAt = (point: Point): number => {
    if (point.x < 0 || point.x >= map.width || point.y < 0 || point.y >= map.height) return -1;
    const parity = new Map<MapVectorAreaShape, boolean>();
    for (const { shape, loop } of loopIndex.search({ ...point, width: 0, height: 0 })) {
      const clipped = clipLoop(loop, { x: point.x - map.gridSize, y: point.y - map.gridSize,
        width: map.gridSize * 2, height: map.gridSize * 2 });
      let inside = parity.get(shape) ?? false;
      for (const polygon of clipped) for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const a = polygon[j]!, b = polygon[i]!;
        if ((a.y > point.y) !== (b.y > point.y)
          && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
      }
      parity.set(shape, inside);
    }
    let owner: MapVectorAreaShape | undefined;
    for (const [shape, inside] of parity) if (inside && (!owner || shapeOrder.get(shape)! < shapeOrder.get(owner)!)) owner = shape;
    return owner?.areaId ?? map.areaIds[Math.floor(point.y / map.gridSize) * (map.width / map.gridSize) + Math.floor(point.x / map.gridSize)] ?? -1;
  };
  const additions = new Map<number, Point[][]>();
  const touchedLoops = new Set<Point[]>();
  const boundaries: MapVectorBoundary[] = [];
  const append = (id: number, loops: Point[][]) => {
    const group = additions.get(id) ?? [];
    group.push(...loops); additions.set(id, group);
  };
  for (const rect of rectangles) {
    const corners = rectangleLoop(rect);
    const cuts = corners.map(() => [0, 1]);
    const splitAt = (point: Point) => {
      for (let side = 0; side < 4; side++) {
        const a = corners[side]!, b = corners[(side + 1) % 4]!;
        const vertical = a.x === b.x;
        if (Math.abs((vertical ? point.x - a.x : point.y - a.y)) > EPSILON) continue;
        const ratio = vertical ? (point.y - a.y) / (b.y - a.y) : (point.x - a.x) / (b.x - a.x);
        if (ratio > 0 && ratio < 1) cuts[side]!.push(ratio);
      }
    };
    
    
    for (const neighbor of rectangleIndex.search(rect)) {
      if (neighbor !== rect) for (const point of rectangleLoop(neighbor)) splitAt(point);
    }
    for (const { shape, loop } of loopIndex.search(rect)) {
      if (preserveOwnership && shape.areaId !== rect.beforeAreaId) continue;
      const local = clipLoop(loop, { x: rect.x - EPSILON, y: rect.y - EPSILON,
        width: rect.width + EPSILON * 2, height: rect.height + EPSILON * 2 });
      
      
      for (const polygon of local) for (const point of polygon) splitAt(point);
      const clipped = clipPolygonsToRect(local, rect).filter(hasArea);
      if (!clipped.length) continue;
      touchedLoops.add(loop);
      append(shape.areaId, clipped);
      if (preserveOwnership && rect.areaId >= 0) append(rect.areaId, clipped);
      for (const polygon of clipped) for (const point of polygon) splitAt(point);
    }
    if (!preserveOwnership && rect.areaId >= 0) append(rect.areaId, [corners]);
    for (let side = 0; side < 4; side++) {
      const a = corners[side]!, b = corners[(side + 1) % 4]!;
      const ordered = [...new Set(cuts[side])].sort((x, y) => x - y);
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      for (let i = 1; i < ordered.length; i++) {
        const start = at(a, b, ordered[i - 1]!), end = at(a, b, ordered[i]!);
        const middle = at(start, end, .5);
        const offset = Math.min(1e-3, Math.hypot(end.x - start.x, end.y - start.y) / 4);
        const outside = { x: middle.x + (b.y - a.y) / length * offset,
          y: middle.y - (b.x - a.x) / length * offset };
        if (preserveOwnership && localOwnerAt({ x: middle.x - (outside.x - middle.x),
          y: middle.y - (outside.y - middle.y) }) !== rect.beforeAreaId) continue;
        const originalNeighbor = localOwnerAt(outside);
        const otherPatch = rectangleIndex.search({ ...outside, width: 0, height: 0 })
          .find(candidate => contains(candidate, outside) && (!preserveOwnership || candidate.beforeAreaId === originalNeighbor));
        const neighbor = otherPatch?.areaId ?? originalNeighbor;
        if (neighbor === rect.areaId || otherPatch && neighbor < rect.areaId) continue;
        boundaries.push({ id: `source-coast:brush:${boundaries.length}`, areaA: rect.areaId, areaB: neighbor,
          points: [start, end], bounds: pointsBounds([start, end]), closed: false });
      }
    }
  }
  const shapes: MapVectorAreaShape[] = layer.vectorAreaShapes.map(shape => {
    const extra = additions.get(shape.areaId);
    if (!extra) return shape;
    additions.delete(shape.areaId);
    const retained = shape.loops.filter(loop => !touchedLoops.has(loop));
    const changed = shape.loops.filter(loop => touchedLoops.has(loop));
    
    
    
    const normalized = normalizeVectorAreaLoops([...changed, ...extra], EPSILON, localBounds);
    return { ...shape, loops: [...retained, ...normalized] };
  });
  for (const [areaId, loops] of additions) shapes.push({ areaId, loops: normalizeVectorAreaLoops(loops, EPSILON) });

  const retained = layer.vectorBoundaries.flatMap(boundary => {
    const candidates = rectangleIndex.search(boundary.bounds);
    if (!candidates.length) return [boundary];
    if (preserveOwnership) {
      if (!candidates.some(rect => rect.beforeAreaId === boundary.areaA || rect.beforeAreaId === boundary.areaB)) return [boundary];
      const pieces: Array<{ areaA: number; areaB: number; points: Point[] }> = [];
      let changed = false;
      const count = boundary.closed ? boundary.points.length : boundary.points.length - 1;
      for (let i = 0; i < count; i++) {
        const a = boundary.points[i]!, b = boundary.points[(i + 1) % boundary.points.length]!;
        const intervals = rectangleIndex.search(pointsBounds([a, b])).flatMap(rect => {
          if (rect.beforeAreaId !== boundary.areaA && rect.beforeAreaId !== boundary.areaB) return [];
          const range = segmentInterval(a, b, rect);
          return range ? [{ rect, range }] : [];
        });
        const cuts = [...new Set([0, 1, ...intervals.flatMap(item => item.range)])].sort((a, b) => a - b);
        for (let j = 1; j < cuts.length; j++) {
          const from = cuts[j - 1]!, to = cuts[j]!;
          if (to - from <= EPSILON) continue;
          const middle = (from + to) / 2;
          const owner = (id: number) => intervals.find(item => item.rect.beforeAreaId === id
            && item.range[0] < middle && item.range[1] > middle)?.rect.areaId ?? id;
          const areaA = owner(boundary.areaA), areaB = owner(boundary.areaB);
          changed ||= areaA !== boundary.areaA || areaB !== boundary.areaB;
          if (areaA === areaB) continue;
          const start = at(a, b, from), end = at(a, b, to), last = pieces.at(-1);
          if (last && last.areaA === areaA && last.areaB === areaB && same(last.points.at(-1)!, start)) last.points.push(end);
          else pieces.push({ areaA, areaB, points: [start, end] });
        }
      }
      if (!changed) return [boundary];
      if (boundary.closed && pieces.length > 1) {
        const first = pieces[0]!, last = pieces.at(-1)!;
        if (first.areaA === last.areaA && first.areaB === last.areaB && same(last.points.at(-1)!, first.points[0]!)) {
          pieces.pop(); first.points = [...last.points, ...first.points.slice(1)];
        }
      }
      return pieces.map((piece, i) => ({ ...boundary, ...piece, id: `${boundary.id}:split:${i}`,
        bounds: pointsBounds(piece.points), closed: same(piece.points[0]!, piece.points.at(-1)!) }));
    }
    const pieces: Point[][] = [];
    let clipped = false;
    const count = boundary.closed ? boundary.points.length : boundary.points.length - 1;
    for (let i = 0; i < count; i++) {
      const a = boundary.points[i]!, b = boundary.points[(i + 1) % boundary.points.length]!;
      const intervals = candidates.map(rect => segmentInterval(a, b, rect)).filter((v): v is [number, number] => v !== null)
        .sort((x, y) => x[0] - y[0]);
      let from = 0;
      const add = (to: number) => {
        if (to - from <= EPSILON) return;
        const start = at(a, b, from), end = at(a, b, to), last = pieces.at(-1);
        if (last && same(last.at(-1)!, start)) last.push(end); else pieces.push([start, end]);
      };
      for (const [enter, leave] of intervals) {
        if (leave <= from) continue;
        clipped = true; add(enter); from = Math.max(from, leave);
      }
      add(1);
    }
    if (!clipped) return [boundary];
    
    
    if (boundary.closed && pieces.length > 1 && same(pieces.at(-1)!.at(-1)!, pieces[0]![0]!)) {
      const last = pieces.pop()!;
      pieces[0] = [...last, ...pieces[0]!.slice(1)];
    }
    return pieces.map((points, i) => ({ ...boundary, id: `${boundary.id}:brush:${i}`, points,
      bounds: pointsBounds(points), closed: same(points[0]!, points.at(-1)!) }));
  });
  const usedIds = new Set(retained.map(boundary => boundary.id));
  let serial = 0;
  for (const boundary of boundaries) {
    while (usedIds.has(`source-coast:brush:${serial}`)) serial++;
    boundary.id = `source-coast:brush:${serial++}`;
  }
  const next = { ...layer, vectorAreaShapes: shapes.filter(shape => shape.loops.length),
    vectorBoundaries: [...retained, ...coalesceMapVectorBoundaries(boundaries)] };
  return map.visualLayers.map(candidate => candidate === layer ? next : candidate);
}




function indexedRectangleClipper(source: Point[][], extent: Rect): (rect: Rect) => Point[][] {
  interface Node { bounds: Rect; loops: Point[][]; size: number; children?: [Node, Node] }
  const node = (loops: Point[][], bounds: Rect): Node => ({ bounds, loops, size: loops.reduce((sum, loop) => sum + loop.length, 0) });
  const root = node(clipPolygonsToRect(source, extent), extent);
  const visit = (entry: Node, rect: Rect, depth: number): Point[][] => {
    const b = entry.bounds;
    if (rect.x >= b.x + b.width || rect.y >= b.y + b.height || rect.x + rect.width <= b.x || rect.y + rect.height <= b.y) return [];
    if (rect.x <= b.x && rect.y <= b.y && rect.x + rect.width >= b.x + b.width && rect.y + rect.height >= b.y + b.height) return entry.loops;
    if (entry.size <= 256 || depth >= 18 || rect.width >= b.width / 2 && rect.height >= b.height / 2) return clipPolygonsToRect(entry.loops, rect);
    if (!entry.children) {
      const horizontal = b.width >= b.height;
      const first = { ...b, ...(horizontal ? { width: b.width / 2 } : { height: b.height / 2 }) };
      const second = { ...first, ...(horizontal ? { x: b.x + first.width } : { y: b.y + first.height }) };
      entry.children = [node(clipPolygonsToRect(entry.loops, first), first), node(clipPolygonsToRect(entry.loops, second), second)];
    }
    return [...visit(entry.children[0], rect, depth + 1), ...visit(entry.children[1], rect, depth + 1)];
  };
  return rect => visit(root, rect, 0);
}

function patchRectangles(map: MapDocument, changes: readonly RasterChange[], preserveOwnership: boolean): PatchRect[] {
  const cells = [...changes].sort((a, b) => a.index - b.index);
  const width = map.width / map.gridSize, size = map.gridSize;
  const rectangles: PatchRect[] = [];
  const previous = new Map<string, PatchRect>();
  for (let i = 0; i < cells.length;) {
    const first = cells[i++]!;
    let end = first.index + 1;
    while (i < cells.length && cells[i]!.index === end && end % width && cells[i]!.after === first.after
      && (!preserveOwnership || cells[i]!.before === first.before)) { end++; i++; }
    const rect = { x: first.index % width * size, y: Math.floor(first.index / width) * size,
      width: (end - first.index) * size, height: size, areaId: first.after,
      ...(preserveOwnership ? { beforeAreaId: first.before } : {}) };
    const key = `${rect.x}:${rect.width}:${rect.areaId}:${rect.beforeAreaId ?? ''}`, above = previous.get(key);
    if (above && above.y + above.height === rect.y) above.height += size;
    else { rectangles.push(rect); previous.set(key, rect); }
  }
  return rectangles;
}

function rectangleLoop(rect: Rect): Point[] {
  return [{ x: rect.x, y: rect.y }, { x: rect.x + rect.width, y: rect.y },
    { x: rect.x + rect.width, y: rect.y + rect.height }, { x: rect.x, y: rect.y + rect.height }];
}

function hasArea(loop: Point[]): boolean {
  return Math.abs(loop.reduce((sum, p, i) => {
    const q = loop[(i + 1) % loop.length]!; return sum + p.x * q.y - q.x * p.y;
  }, 0)) > EPSILON;
}

function contains(rect: Rect, point: Point): boolean {
  return point.x > rect.x && point.x < rect.x + rect.width && point.y > rect.y && point.y < rect.y + rect.height;
}

function segmentInterval(a: Point, b: Point, rect: Rect): [number, number] | null {
  let enter = 0, leave = 1;
  for (const [origin, delta, low, high] of [[a.x, b.x - a.x, rect.x, rect.x + rect.width],
    [a.y, b.y - a.y, rect.y, rect.y + rect.height]] as const) {
    if (!delta) { if (origin < low || origin > high) return null; continue; }
    const first = (low - origin) / delta, last = (high - origin) / delta;
    enter = Math.max(enter, Math.min(first, last)); leave = Math.min(leave, Math.max(first, last));
    if (leave - enter <= EPSILON) return null;
  }
  return [enter, leave];
}

function at(a: Point, b: Point, ratio: number): Point {
  return ratio === 0 ? a : ratio === 1 ? b : { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio };
}
function same(a: Point, b: Point): boolean { return Math.abs(a.x - b.x) < EPSILON && Math.abs(a.y - b.y) < EPSILON; }
