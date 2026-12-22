import { PackedRTree, type Point } from '@wc2/domain';
import type { SourceFillRegions } from './source-fill-regions';
import type { SourceContourVertex, SourceContourEdge, SourceContourCache } from './source-contours';
import { sourceEdgeKey as edgeKey } from './source-edge-key';
import { SourceContourIndex } from './source-contour-index';

type SourceRidge = { cell: number; point: Point };

 
export function refineSourceContourCoverage(image: ImageData, source: SourceFillRegions,
  vertices: Map<number, SourceContourVertex>, edges: Map<number | string, SourceContourEdge>,
  areaFills: ReadonlyMap<number, number>,
  constrain: (vertices: Map<number, SourceContourVertex>, edges: SourceContourEdge[], changed?: ReadonlySet<number>) => void,
  cache?: SourceContourCache, sourceRegions?: ReadonlyMap<number, number>): Map<number | string, number[]> {
  const runs = new Map<number | string, number[]>();
  for (const [key, edge] of edges) {
    edge.origin = key;
    runs.set(key, [edge.a, edge.b]);
  }
  const followsSource = (edge: SourceContourEdge) => edge.owners.length === 2
    && areaFills.get(edge.owners[0]!) === areaFills.get(edge.owners[1]!)
    && (!sourceRegions || sourceRegions.get(edge.owners[0]!) !== sourceRegions.get(edge.owners[1]!));
  if (![...edges.values()].some(followsSource)) return runs;
  const targets = cache?.ridges ?? sourceRidges(image, source);
  if (cache) cache.ridges = targets;
  let nextKey = (image.width + 1) * (image.height + 1);
  for (let pass = 0; pass < 3; pass++) {
    
    for (const v of vertices.values()) v.source = v.fitted;
    const candidates = [...edges.values()].filter(followsSource);
    const entries = candidates.map(edge => {
      const a = vertices.get(edge.a)!.fitted, b = vertices.get(edge.b)!.fitted;
      return {
        bounds: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) },
        value: { edge, a, dx: b.x - a.x, dy: b.y - a.y,
          squared: (b.x - a.x) ** 2 + (b.y - a.y) ** 2, fill: areaFills.get(edge.owners[0]!) }
      };
    });
    const index = new SourceContourIndex(entries);
    let tieIndex: PackedRTree<typeof entries[number]['value']> | undefined;
    const insertions = new Map<SourceContourEdge, { point: Point; ratio: number; distance: number }>();
    for (const { cell, point } of targets) {
      let covered = false;
      for (const { a, dx, dy, squared, fill } of index.search({ x: point.x - .8, y: point.y - .8, width: 1.6, height: 1.6 })) {
        if (fill !== source.pixelFills[cell]) continue;
        const t = squared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / squared));
        const ex = point.x - a.x - t * dx, ey = point.y - a.y - t * dy, d2 = ex * ex + ey * ey;
        if (d2 < .64 - 1e-12 || d2 <= .64 + 1e-12 && Math.hypot(ex, ey) < .8) { covered = true; break; }
      }
      if (covered) continue;
      let best: SourceContourEdge | undefined, distance = 5, ratio = 0;
      let tied = false;
      for (const { edge, a, dx, dy, squared, fill } of index.search({ x: point.x - 5, y: point.y - 5, width: 10, height: 10 })) {
        if (fill !== source.pixelFills[cell]) continue;
        const t = squared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / squared));
        const ex = point.x - a.x - t * dx, ey = point.y - a.y - t * dy;
        if (ex * ex + ey * ey > distance * distance + 1e-10) continue;
        const d = Math.hypot(ex, ey);
        
        if (d < .8) { best = undefined; break; }
        if (d < distance) { best = edge; distance = d; ratio = t; tied = false; }
        else if (d === distance && best) tied = true;
      }
      
      if (tied) {
        tieIndex ??= new PackedRTree(entries);
        best = undefined; distance = 5;
        for (const { edge, a, dx, dy, squared, fill } of tieIndex.search({ x: point.x - 5, y: point.y - 5, width: 10, height: 10 })) {
          if (fill !== source.pixelFills[cell]) continue;
          const t = squared === 0 ? 0 : Math.max(0, Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / squared));
          const ex = point.x - a.x - t * dx, ey = point.y - a.y - t * dy;
          if (ex * ex + ey * ey > distance * distance + 1e-10) continue;
          const d = Math.hypot(ex, ey);
          if (d < distance) { best = edge; distance = d; ratio = t; }
        }
      }
      if (!best || distance < .8 || (insertions.get(best)?.distance ?? 0) >= distance) continue;
      const a = vertices.get(best.a)!.fitted, b = vertices.get(best.b)!.fitted;
      
      if (Math.hypot(b.x - a.x, b.y - a.y) < .12) continue;
      insertions.set(best, { point, ratio: Math.max(.2, Math.min(.8, ratio)), distance });
    }
    if (!insertions.size) break;
    const changed = new Set<number>();
    for (const [edge, fit] of insertions) {
      const a = vertices.get(edge.a)!, b = vertices.get(edge.b)!, key = nextKey++;
      const baseline = {
        x: a.fitted.x + (b.fitted.x - a.fitted.x) * fit.ratio,
        y: a.fitted.y + (b.fitted.y - a.fitted.y) * fit.ratio
      };
      vertices.set(key, { source: baseline, fitted: fit.point, neighbors: new Set([edge.a, edge.b]), owners: new Set(edge.owners) });
      changed.add(key);
      a.neighbors.delete(edge.b); a.neighbors.add(key);
      b.neighbors.delete(edge.a); b.neighbors.add(key);
      const run = runs.get(edge.origin!)!;
      const at = run.indexOf(edge.a), insertion = run[at + 1] === edge.b ? at + 1 : at;
      run.splice(insertion, 0, key);
      edges.delete(edgeKey(edge.a, edge.b));
      edges.set(edgeKey(edge.a, key), { ...edge, b: key });
      edges.set(edgeKey(key, edge.b), { ...edge, a: key });
    }
    
    constrain(vertices, [...edges.values()], changed);
  }
  return runs;
}

function sourceRidges(image: ImageData, source: SourceFillRegions): SourceRidge[] {
  const { width, height, data } = image;
  const strength = new Float32Array(width * height), ridges = new Uint8Array(width * height);
  const points = new Map<number, Point>();
  for (let cell = 0; cell < strength.length; cell++) {
    const fill = source.fills[source.pixelFills[cell]!], p = cell * 4;
    if (!fill || Math.max(data[p]!, data[p + 1]!, data[p + 2]!) - Math.min(data[p]!, data[p + 1]!, data[p + 2]!) > 12) continue;
    strength[cell] = Math.max(0, (fill.r + fill.g + fill.b - data[p]! - data[p + 1]! - data[p + 2]!) / 3);
  }
  
  for (let y = 1; y + 1 < height; y++) for (let x = 1; x + 1 < width; x++) {
    const cell = y * width + x, c = strength[cell]!;
    if (c < 8) continue;
    let curvature = 0, point: Point | undefined;
    for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]] as const) {
      const l = strength[cell - dy * width - dx]!, r = strength[cell + dy * width + dx]!;
      if (c < l || c < r || 2 * c - l - r <= Math.max(3, curvature)) continue;
      curvature = 2 * c - l - r;
      const shift = Math.max(-.5, Math.min(.5, .5 * (l - r) / (l - 2 * c + r)));
      point = { x: x + .5 + dx * shift, y: y + .5 + dy * shift };
    }
    if (point) { ridges[cell] = 1; points.set(cell, point); }
  }
  const result: SourceRidge[] = [];
  for (const cell of points.keys()) {
    if (!ridges[cell]) continue;
    const queue = [cell];
    ridges[cell] = 0;
    let strong = false;
    for (let head = 0; head < queue.length; head++) {
      const current = queue[head]!, x = current % width, y = Math.floor(current / width);
      strong ||= strength[current]! >= 24;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
        const n = (y + dy) * width + x + dx;
        if (ridges[n]) { ridges[n] = 0; queue.push(n); }
      }
    }
    if (queue.length < 3 || !strong && queue.length < 12) continue;
    for (const cell of queue) result.push({ cell, point: points.get(cell)! });
  }
  return result;
}
