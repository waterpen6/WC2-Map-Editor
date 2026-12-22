import { needsGeneratedBoundaryUpgrade, PackedRTree, type MapContentVisualLayer, type MapVectorBoundary, type Point } from '@wc2/domain';
import { smoothGeneratedBoundary } from './generated-boundary-smoothing';
import { pointsBounds } from './path-geometry';
import { CoastlineProjectionIndex } from './coastline-projection';

const key = (p: Point) => `${Math.round(p.x * 1e6)}:${Math.round(p.y * 1e6)}`;
const cross = (a: Point, b: Point, c: Point) => (b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);
const area = (loop: readonly Point[]) => {
  let result = 0;
  for (let i = 1; i + 1 < loop.length; i++) result += cross(loop[0]!, loop[i]!, loop[i+1]!);
  return result / 2;
};



export function upgradeGeneratedBoundaries(layer: MapContentVisualLayer, gridSize: number): MapContentVisualLayer {
  return smoothSharedBoundaryTopology(layer, gridSize, needsGeneratedBoundaryUpgrade,
    id => id.replace('raster-outline:shared:', 'raster-outline:shared:arc-v1:'));
}

 
export function smoothSharedBoundaryTopology(layer: MapContentVisualLayer, gridSize: number,
  shouldSmooth: (boundary: MapVectorBoundary) => boolean, convertedId: (id: string) => string,localRecovery=false): MapContentVisualLayer {
  const legacy = layer.vectorBoundaries.filter(shouldSmooth);
  if (!legacy.length) return layer;
  const owners = new Set(legacy.flatMap(boundary => [boundary.areaA, boundary.areaB]));
  const affectedShapes = layer.vectorAreaShapes.filter(shape => owners.has(shape.areaId));
  const local = legacy.reduce((bounds, boundary) => ({
    x: Math.min(bounds.x, boundary.bounds.x - gridSize), y: Math.min(bounds.y, boundary.bounds.y - gridSize),
    right: Math.max(bounds.right, boundary.bounds.x + boundary.bounds.width + gridSize),
    bottom: Math.max(bounds.bottom, boundary.bounds.y + boundary.bounds.height + gridSize)
  }), { x: Infinity, y: Infinity, right: -Infinity, bottom: -Infinity });
  const beside = (a: Point, b: Point = a) => Math.min(a.x, b.x) <= local.right && Math.max(a.x, b.x) >= local.x
    && Math.min(a.y, b.y) <= local.bottom && Math.max(a.y, b.y) >= local.y;
  const fixed = new Set<string>();
  const uses = new Map<string, number>();
  for (const boundary of layer.vectorBoundaries) {
    if (!shouldSmooth(boundary)) for (const p of boundary.points) { if (beside(p)) fixed.add(key(p)); }
    else {
      if (!boundary.closed) { fixed.add(key(boundary.points[0]!)); fixed.add(key(boundary.points.at(-1)!)); }
      for (const p of boundary.points) uses.set(key(p), (uses.get(key(p)) ?? 0) + 1);
    }
  }
  for (const [p, count] of uses) if (count > 1) fixed.add(p);
  const shapePoints = new Map(affectedShapes.map(shape => [shape.areaId,
    new Set(shape.loops.flatMap(loop => loop.filter(point => beside(point)).map(key)))]));
  const replacements = new Map<string, { before: Point; after: Point }>();
  for (const boundary of legacy) {
    for (const id of [boundary.areaA, boundary.areaB]) {
      const missing = id >= 0 ? boundary.points.find(p => !shapePoints.get(id)?.has(key(p))) : undefined;
      if (missing) {
        let nearest = Infinity;
        for (const shape of affectedShapes.filter(shape => shape.areaId === id)) for (const loop of shape.loops) for (let i = 0; i < loop.length; i++) {
          const a = loop[i]!, b = loop[(i + 1) % loop.length]!, dx = b.x - a.x, dy = b.y - a.y;
          const ratio = Math.max(0, Math.min(1, ((missing.x - a.x) * dx + (missing.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
          nearest = Math.min(nearest, Math.hypot(missing.x - a.x - ratio * dx, missing.y - a.y - ratio * dy));
        }
        throw new Error(`地块 ${id} 的分区线与填色未共享完整轮廓，已保留原地图。`,
          { cause: { boundaryId: boundary.id, areaId: id, missing, nearestContourDistance: nearest } });
      }
    }
    const smoothed = smoothGeneratedBoundary(boundary.points, boundary.closed, gridSize);
    boundary.points.forEach((p, i) => {
      if (!fixed.has(key(p)) && Math.hypot(smoothed[i]!.x - p.x, smoothed[i]!.y - p.y) > 1e-9) {
        replacements.set(key(p), { before: p, after: smoothed[i]! });
      }
    });
  }
  
  
  const edges: Array<{ a: Point; b: Point; ak: string; bk: string; changed: boolean }> = [];
  const seen = new Set<string>();
  for (const shape of layer.vectorAreaShapes) for (const loop of shape.loops) for (let i = 0; i < loop.length; i++) {
    const a = loop[i]!, b = loop[(i+1)%loop.length]!;
    if (!beside(a, b)) continue;
    const ak = key(a), bk = key(b);
    if (ak === bk) continue;
    const ek = ak < bk ? `${ak}/${bk}` : `${bk}/${ak}`;
    if (!seen.has(ek)) { seen.add(ek); edges.push({ a, b, ak, bk, changed: replacements.has(ak) || replacements.has(bk) }); }
  }
  const recovery=new Map<string,number>();
  const candidate = (p: Point, ratio: number) => {
    if (!beside(p)) return p;
    const value = replacements.get(key(p));
    ratio*=recovery.get(key(p))??1;
    return value ? { x: p.x+(value.after.x-value.before.x)*ratio, y: p.y+(value.after.y-value.before.y)*ratio } : p;
  };
  const index = new PackedRTree(edges.map((edge, id) => ({
    bounds: pointsBounds([edge.a, edge.b, candidate(edge.a, 1), candidate(edge.b, 1)]), value: id
  })));
  let accepted = 0;
  for (let pass = 0; pass < (localRecovery?replacements.size+7:7); pass++) {
    const ratio = localRecovery?1:2 ** -pass;
    const conflicts=new Set<string>();
    const reject=(keys:string[])=>{for(const k of keys)if(replacements.has(k))conflicts.add(k);};
    const projected = edges.map(e => ({ a: candidate(e.a, ratio), b: candidate(e.b, ratio) }));
    let valid=true;
    for(const shape of affectedShapes)for(const loop of shape.loops){
      if (!loop.some(point => beside(point) && replacements.has(key(point)))) continue;
      const before = area(loop), after = area(loop.map(p => candidate(p, ratio)));
      if(!(Math.abs(before) < 1e-8 || before * after > 0 && Math.abs(after) >= Math.abs(before) * .7)){
        valid=false;reject(loop.map(key));
      }
    }
    for (let i = 0; (valid||localRecovery) && i < edges.length; i++) {
      const e = edges[i]!;
      if (!e.changed) continue;
      const { a, b } = projected[i]!;
      if (Math.hypot(b.x-a.x, b.y-a.y) < 1e-6) { valid = false;reject([e.ak,e.bk]);if(!localRecovery)break; }
      for (const j of index.search(pointsBounds([a, b]))) {
        const f = edges[j]!;
        if (j === i || j < i && f.changed || e.ak === f.ak || e.ak === f.bk || e.bk === f.ak || e.bk === f.bk) continue;
        const { a: c, b: d } = projected[j]!;
        if (cross(a,b,c)*cross(a,b,d) < -1e-12 && cross(c,d,a)*cross(c,d,b) < -1e-12) {
          valid=false;reject([e.ak,e.bk,f.ak,f.bk]);if(!localRecovery)break;
        }
      }
    }
    if (valid) { accepted = ratio; break; }
    if(localRecovery){
      let changed=false;
      for(const k of conflicts){const old=recovery.get(k)??1,next=pass<6?old*.5:0;if(next!==old){recovery.set(k,next);changed=true;}}
      if(!changed)break;
    }
  }
  if (!accepted) throw new Error('分区线平滑后未通过轮廓完整性校验，已保留原地图。');
  
  
  const usedIds = new Set(layer.vectorBoundaries.filter(boundary => !shouldSmooth(boundary)).map(boundary => boundary.id));
  const convertedIds = new Map(legacy.map(boundary => {
    const preferred = convertedId(boundary.id);
    let id = preferred, suffix = 1;
    while (usedIds.has(id)) id = `${preferred}::converted:${suffix++}`;
    usedIds.add(id); return [boundary, id];
  }));
  const result = { ...layer,
    vectorAreaShapes: layer.vectorAreaShapes.map(shape => owners.has(shape.areaId) ? { ...shape, loops: shape.loops.map(loop => {
      if (!loop.some(point => beside(point) && replacements.has(key(point)))) return loop;
      return loop.map(p => candidate(p, accepted));
    }) } : shape),
    vectorBoundaries: layer.vectorBoundaries.map(boundary => {
      if (!shouldSmooth(boundary)) return boundary;
      const points = boundary.points.map(p => candidate(p, accepted));
      return { ...boundary, id: convertedIds.get(boundary)!, points, bounds: pointsBounds(points) };
    })
  };
  const shapes = new Map(result.vectorAreaShapes.map(shape => [shape.areaId, shape]));
  const indexes = new Map<number, CoastlineProjectionIndex>();
  for (let i = 0; i < layer.vectorBoundaries.length; i++) {
    if (!shouldSmooth(layer.vectorBoundaries[i]!)) continue;
    const boundary = result.vectorBoundaries[i]!;
    for (const id of [boundary.areaA, boundary.areaB]) {
      if (id < 0) continue;
      let index = indexes.get(id);
      if (!index) {
        const segments = shapes.get(id)!.loops.flatMap(points => points.flatMap((point, i) => {
          const next = points[(i + 1) % points.length]!;
          return beside(point, next) ? [{ points: [point, next], closed: false }] : [];
        }));
        index = new CoastlineProjectionIndex(segments);
        indexes.set(id, index);
      }
      const count = boundary.closed ? boundary.points.length : boundary.points.length - 1;
      for (let j = 0; j < count; j++) {
        const a = boundary.points[j]!, b = boundary.points[(j+1)%boundary.points.length]!;
        if ([a,b,{ x: (a.x+b.x)/2, y: (a.y+b.y)/2 }].some(p => !index.project(p, 1e-4))) {
          throw new Error(`地块 ${id} 的平滑线与填色轮廓不一致，已保留原地图。`);
        }
      }
    }
  }
  return result;
}
