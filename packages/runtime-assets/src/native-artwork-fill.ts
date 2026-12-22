import { areaVisualTerrain, PackedRTree, type MapDocument, type Point, type Rect } from '@wc2/domain';
import { createAreaFillPathFromLoops, nativeAreaFillBounds, createSmoothedAreaBoundaryLoops, createSmoothedCoastlinePolylines, type BoundaryPolyline, type NativeAreaFillGeometry,
  type NativeAreaPointCorrection, type AreaBoundaryLoop } from '@wc2/render-primitives';
import { isNativeArtworkSnapshot } from './native-artwork-snapshot';

interface AlignedLine { original: BoundaryPolyline; adjusted: BoundaryPolyline }
interface Projection { line: AlignedLine; progress: number; point: Point; distance: number }
const areaLoops = new WeakMap<MapDocument, Map<number, AreaBoundaryLoop[]>>();
const areaCoasts = new WeakMap<MapDocument, BoundaryPolyline[]>();

function fillLoops(map: MapDocument, ids: number[]): Map<number, AreaBoundaryLoop[]> {
  if (!isNativeArtworkSnapshot(map)) return createSmoothedAreaBoundaryLoops(map, 2, ids);
  let cached = areaLoops.get(map);
  if (!cached) { cached = new Map(); areaLoops.set(map, cached); }
  const missing = ids.filter(id => !cached!.has(id));
  if (missing.length) {
    let coast = areaCoasts.get(map);
    if (!coast) { coast = createSmoothedCoastlinePolylines(map, 2); areaCoasts.set(map, coast); }
    const prepared = createSmoothedAreaBoundaryLoops(map, 2, missing, coast);
    for (const id of missing) cached.set(id, prepared.get(id) ?? []);
  }
  return new Map(ids.map(id => [id, cached!.get(id) ?? []]));
}



export function nativeArtworkPixelOwners(map: MapDocument, rect: Rect, scale: number,
  width: number, height: number, land: Path2D, geometryMap = map): Int16Array {
  const owners = new Int16Array(width * height); owners.fill(-1);
  const coverage = new Uint8Array(owners.length);
  const canvas = new OffscreenCanvas(1, 1), context = canvas.getContext('2d', { willReadFrequently: true })!;
  const sea = new Path2D(); sea.rect(rect.x, rect.y, rect.width, rect.height); sea.addPath(land);
  const padding = map.gridSize * 4;
  const ids = Object.values(map.areas).filter(area => area.bounds.x < rect.x + rect.width + padding
    && area.bounds.x + area.bounds.width > rect.x - padding && area.bounds.y < rect.y + rect.height + padding
    && area.bounds.y + area.bounds.height > rect.y - padding).map(area => area.id);
  try {
    for (const [id, loops] of fillLoops(map, ids)) {
      const path = createAreaFillPathFromLoops(loops, geometryMap);
      if (!path) continue;
      const bounds = nativeAreaFillBounds(geometryMap, id);
      const left = Math.max(0, Math.floor((bounds.x - padding - rect.x) * scale));
      const top = Math.max(0, Math.floor((bounds.y - padding - rect.y) * scale));
      const right = Math.min(width, Math.ceil((bounds.x + bounds.width + padding - rect.x) * scale));
      const bottom = Math.min(height, Math.ceil((bounds.y + bounds.height + padding - rect.y) * scale));
      if (right <= left || bottom <= top) continue;
      
      canvas.width = right - left; canvas.height = bottom - top;
      context.setTransform(scale, 0, 0, scale, -rect.x * scale - left, -rect.y * scale - top);
      context.clip(areaVisualTerrain(map.areas[id]) === 'land' ? land : sea, 'evenodd');
      context.fill(path, 'evenodd');
      const pixels = context.getImageData(0, 0, right - left, bottom - top).data;
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
        const pixel = y * width + x, alpha = pixels[((y - top) * (right - left) + x - left) * 4 + 3]!;
        if (alpha > coverage[pixel]!) { coverage[pixel] = alpha; owners[pixel] = id; }
      }
    }
    return owners;
  } finally { canvas.width = canvas.height = 0; }
}

const key = (p: Point) => `${Math.round(p.x * 1e5)}:${Math.round(p.y * 1e5)}`;
const mix = (a: Point, b: Point, ratio: number): Point => ({ x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio });

function lineProjector(lines: readonly AlignedLine[], rect: Rect, range: number) {
  const segments = lines.flatMap(line => {
    const count = line.original.closed ? line.original.points.length : line.original.points.length - 1;
    return line.original.points.slice(0, count).flatMap((a, index) => {
      const b = line.original.points[(index + 1) % line.original.points.length]!;
      const bounds = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
      if (bounds.x > rect.x + rect.width + range || bounds.x + bounds.width < rect.x - range
        || bounds.y > rect.y + rect.height + range || bounds.y + bounds.height < rect.y - range) return [];
      return [{ bounds, value: { a, b, index, line } }];
    });
  });
  const tree = new PackedRTree(segments);
  return (point: Point, tolerance: number, required?: AlignedLine): Projection | null => {
    let best: Projection | null = null;
    for (const { a, b, index, line } of tree.search({ x: point.x - tolerance, y: point.y - tolerance, width: tolerance * 2, height: tolerance * 2 })) {
      if (required && required !== line) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const ratio = Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      const source = mix(a, b, ratio), distance = Math.hypot(point.x - source.x, point.y - source.y);
      if (distance > tolerance || best && distance >= best.distance) continue;
      const target = line.adjusted.points;
      best = { line, progress: index + ratio, point: mix(target[index]!, target[(index + 1) % target.length]!, ratio), distance };
    }
    return best;
  };
}


function alongLine(start: Projection, end: Projection): Point[] {
  const line = start.line, count = line.original.points.length;
  const from = start.progress;
  let to = end.progress;
  if (line.original.closed) {
    if (to - from > count / 2) to -= count;
    if (from - to > count / 2) to += count;
  }
  const points: Point[] = [start.point];
  if (to >= from) {
    for (let i = Math.floor(from) + 1; i < to; i++) points.push(line.adjusted.points[(i % count + count) % count]!);
  } else {
    for (let i = Math.ceil(from) - 1; i > to; i--) points.push(line.adjusted.points[(i % count + count) % count]!);
  }
  points.push(end.point);
  return points;
}

export function nativeCoastalFillGeometry(map: MapDocument, rect: Rect,
  original: BoundaryPolyline[], coast: BoundaryPolyline[], internal: AlignedLine[],
  junctions: NativeAreaPointCorrection[]): NativeAreaFillGeometry {
  const range = map.gridSize * 4;
  const coastAt = lineProjector(original.map((line, i) => ({ original: line, adjusted: coast[i]! })), rect, range);
  const internalAt = lineProjector(internal, rect, range);
  const junctionAt = new Map(junctions.map(({ from, to }) => [key(from), to]));
  const ids = Object.values(map.areas).filter(area => area.bounds.x < rect.x + rect.width + range && area.bounds.x + area.bounds.width > rect.x - range
    && area.bounds.y < rect.y + rect.height + range && area.bounds.y + area.bounds.height > rect.y - range).map(area => area.id);
  const geometry: NativeAreaFillGeometry = { points: [], edges: [], areaIds: [],
    bounds: [],
    terrain: { bounds: rect, original: original.filter(line => line.closed).map(line => line.points),
      land: coast.filter(line => line.closed).map(line => line.points) } };
  const corrected = new Map<string, Point>();
  const owned = (p: Point) => p.x >= rect.x && p.y >= rect.y && p.x < rect.x + rect.width && p.y < rect.y + rect.height;
  for (const [areaId, loops] of fillLoops(map, ids)) {
    let changed = false;
    const bounds = { ...map.areas[areaId]!.bounds };
    const include = (point: Point): void => {
      const right = Math.max(bounds.x + bounds.width, point.x), bottom = Math.max(bounds.y + bounds.height, point.y);
      bounds.x = Math.min(bounds.x, point.x); bounds.y = Math.min(bounds.y, point.y);
      bounds.width = right - bounds.x; bounds.height = bottom - bounds.y;
    };
    for (const loop of loops) {
      for (let i = 0; i < loop.points.length; i++) {
        const start = loop.points[i]!, end = loop.points[(i + 1) % loop.points.length]!;
        const middle = mix(start, end, .5);
        if (!owned(middle)) continue;
        const match = (project: ReturnType<typeof lineProjector>, tolerance: number) => {
          const a = project(start, tolerance), b = a && project(end, tolerance, a.line);
          const center = a && project(middle, tolerance, a.line);
          return a && b && center ? { a, b, error: a.distance + b.distance + center.distance } : null;
        };
        const inner = match(internalAt, map.gridSize * .25);
        
        
        const outer = match(coastAt, Math.max(2, map.gridSize * 2.5));
        const matched = inner && (!outer || inner.error <= outer.error + 1e-4) ? inner : outer;
        if (!matched) continue;
        const { a, b } = matched;
        const points = alongLine(a, b);
        const first = junctionAt.get(key(start)) ?? a.point;
        const last = junctionAt.get(key(end)) ?? b.point;
        points[0] = first; points[points.length - 1] = last;
        const length = points.slice(1).reduce((sum, point, j) => sum + Math.hypot(point.x - points[j]!.x, point.y - points[j]!.y), 0);
        if (length > Math.hypot(end.x - start.x, end.y - start.y) + range * 2) continue;
        corrected.set(key(start), first); corrected.set(key(end), last);
        geometry.edges.push({ areaId, start, end, points });
        for (const point of points) include(point);
        changed = true;
      }
      for (const point of loop.points) {
        const to = junctionAt.get(key(point)) ?? corrected.get(key(point));
        if (to) { geometry.points.push({ from: point, to }); include(to); changed = true; }
      }
    }
    if (changed) { geometry.areaIds.push(areaId); geometry.bounds!.push({ areaId, bounds }); }
  }
  geometry.points.push(...junctions.filter(({ from }) => owned(from)));
  return geometry;
}
