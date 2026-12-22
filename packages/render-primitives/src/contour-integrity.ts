import { PackedRTree, mapContentLayer, vectorAreaAtPoint, createUid, type MapDocument, type MapContentVisualLayer, type MapVectorBoundary, type Point } from '@wc2/domain';
import { upgradeLegacyFaceTopology } from './legacy-face-topology';
import { projectPointToSegment, pointsBounds } from './path-geometry';

const EPSILON = 1e-8;
type EdgeRun = { loop: readonly Point[]; start: number; end: number };
type EdgeIndex = PackedRTree<EdgeRun>;
function contourEdges(map: MapDocument, affected?: ReadonlySet<number>): EdgeIndex {
  const shapes = mapContentLayer(map)?.vectorAreaShapes ?? [];
  const regions = affected && new PackedRTree(shapes.filter(shape => affected.has(shape.areaId))
    .flatMap(shape => shape.loops.map(loop => ({ bounds: pointsBounds(loop), value: true }))));
  const runs = [];
  for (const shape of shapes) for (const loop of shape.loops) {
    if (regions && !regions.search(pointsBounds(loop)).length) continue;
    for (let start = 0; start < loop.length; start += 16) {
      const end = Math.min(start + 16, loop.length);
      const points = loop.slice(start, end);
      points.push(loop[end % loop.length]!);
      runs.push({bounds: pointsBounds(points), value: {loop, start, end}});
    }
  }
  return new PackedRTree(runs);
}

function onRoundedBoundary(point: Point, edges: EdgeIndex): boolean {
  const tolerance = EPSILON * 8;
  return edges.search({ x: point.x-tolerance, y: point.y-tolerance, width:tolerance*2, height:tolerance*2 })
    .some(({loop,start,end}) => {
      for (let i=start;i<end;i++) if (projectPointToSegment(point,loop[i]!,loop[(i+1)%loop.length]!).distance <= tolerance) return true;
      return false;
    });
}

function inMap(map: MapDocument, point: Point): boolean {
  return point.x >= 0 && point.y >= 0 && point.x < map.width && point.y < map.height;
}

function ownerAt(map: MapDocument, point: Point): number {
  if (!inMap(map, point)) return -1;
  const face = vectorAreaAtPoint(map, point);
  if (face !== null) return face;
  return map.areaIds[Math.floor(point.y / map.gridSize) * (map.width / map.gridSize)
    + Math.floor(point.x / map.gridSize)] ?? -1;
}

function sidePoints(a: Point, b: Point, edges: EdgeIndex): [Point, Point] | null {
  if (![a.x, a.y, b.x, b.y].every(Number.isFinite)) throw new Error('地图轮廓坐标无效，原地图已保留。');
  const dx = b.x-a.x, dy = b.y-a.y, length = Math.hypot(dx, dy);
  if (length <= EPSILON) return null;
  let offset = Math.min(1e-4, length / 8);
  const x = (a.x+b.x)/2, y = (a.y+b.y)/2;
  for (const {loop,start,end} of edges.search({ x:x-offset, y:y-offset, width:offset*2, height:offset*2 })) for (let i=start;i<end;i++) {
    const c=loop[i]!, d=loop[(i+1)%loop.length]!;
    if (x+offset < Math.min(c.x,d.x) || x-offset > Math.max(c.x,d.x)
      || y+offset < Math.min(c.y,d.y) || y-offset > Math.max(c.y,d.y)) continue;
    const distance = projectPointToSegment({x,y}, c, d).distance;
    
    
    if (distance <= EPSILON * 8 && length > EPSILON * 64) {
      const near = (p:Point,q:Point) => Math.abs(p.x-q.x)<=EPSILON*8 && Math.abs(p.y-q.y)<=EPSILON*8;
      if (near(a,c)&&near(b,d) || near(a,d)&&near(b,c)) continue;
    }
    if (distance > Number.EPSILON*Math.max(1,Math.abs(x),Math.abs(y))*8) offset = Math.min(offset,distance/4);
  }
  return [{ x: x-dy/length*offset, y: y+dx/length*offset },
    { x: x+dy/length*offset, y: y-dx/length*offset }];
}



export function needsMapContourRepair(map: MapDocument, affected?: ReadonlySet<number>, report?: (issue: object) => void): boolean {
  return inspectContours(map, affected, report);
}

function inspectContours(map: MapDocument, affected?: ReadonlySet<number>, report?: (issue: object) => void,
  edits?: Map<MapVectorBoundary, Map<number, [number, number]>>, progress?: (stage:string)=>void): boolean {
  const damaged = (issue: object) => { report?.(issue); return true; };
  const layer = mapContentLayer(map);
  if (map.nativeVisuals || !layer?.vectorAreaShapes.length) return false;
  const edges = contourEdges(map, affected);
  let lastProgress = performance.now();
  function heartbeat() {
    if (progress && performance.now()-lastProgress>10000) {
      progress('contour-check'); lastProgress=performance.now();
    }
  }
  for (const shape of layer.vectorAreaShapes) {
    heartbeat();
    if (affected && !affected.has(shape.areaId)) continue;
    if (!map.areas[shape.areaId]) throw new Error('地图轮廓引用未知地块，原地图已保留。');
    for (const loop of shape.loops) {
      if (loop.length < 3) return damaged({ kind: 'short-loop', areaId: shape.areaId });
      for (let i = 0; i < loop.length; i++) {
        const probes = sidePoints(loop[i]!, loop[(i+1)%loop.length]!, edges);
        if (!probes) return damaged({ kind: 'short-edge', areaId: shape.areaId, points: [loop[i], loop[(i+1)%loop.length]] });
        if (probes.every(point => !inMap(map, point))) continue;
        const owners = probes.map(point => inMap(map, point) ? vectorAreaAtPoint(map, point) : null);
        if (owners[0] === shape.areaId && owners[1] === shape.areaId) return damaged({ kind: 'interior-edge', areaId: shape.areaId, probes, owners });
        if (!owners.includes(shape.areaId)) return damaged({ kind: 'unowned-edge', areaId: shape.areaId, probes, owners });
        
        
        if (probes.some((point, j) => {
          if (owners[j] !== null) return false;
          const owner = ownerAt(map, point);
          return owner >= 0 && (!affected || affected.has(owner));
        })) return damaged({ kind: 'gap', areaId: shape.areaId, probes, owners });
      }
    }
  }
  for (const boundary of layer.vectorBoundaries) {
    heartbeat();
    if (affected && !affected.has(boundary.areaA) && !affected.has(boundary.areaB)) continue;
    if ([boundary.areaA, boundary.areaB].some(id => id >= 0 && !map.areas[id])) {
      throw new Error('地图边界引用未知地块，原地图已保留。');
    }
    const count = boundary.closed ? boundary.points.length : boundary.points.length-1;
    for (let i = 0; i < count; i++) {
      const probes = sidePoints(boundary.points[i]!, boundary.points[(i+1)%boundary.points.length]!, edges);
      if (!probes) return damaged({ kind: 'short-boundary', id: boundary.id });
      if (probes.every(point => !inMap(map, point))) continue;
      const [a, b] = probes.map(point => ownerAt(map, point));
      if (a === b || !(a === boundary.areaA && b === boundary.areaB || a === boundary.areaB && b === boundary.areaA)) {
        if (!edits) return damaged({ kind: 'boundary-owners', id: boundary.id, a, b, probes });
        const parts = edits.get(boundary) ?? new Map();
        parts.set(i, [a!, b!]);
        edits.set(boundary, parts);
      }
    }
  }
  return false;
}



export function verifyContourRepair(before: MapDocument, layer: MapContentVisualLayer, affected?: ReadonlySet<number>): void {
  const after = { ...before, visualLayers: [layer] };
  const original = mapContentLayer(before)!;
  const wanted = new Set(original.vectorAreaShapes.map(shape => shape.areaId));
  const actual = new Set(layer.vectorAreaShapes.map(shape => shape.areaId));
  if ([...wanted].some(id => !actual.has(id))) throw new Error('轮廓修补不能删除已有地块，原地图已保留。');
  const sourceEdges = contourEdges(before,affected), repairedEdges = contourEdges(after,affected);
  for (const source of [original, layer]) {
    const edges = source === original ? sourceEdges : repairedEdges;
    for (const shape of source.vectorAreaShapes) for (const loop of shape.loops) {
    if(affected&&!affected.has(shape.areaId))continue;
    for (let i = 0; i < loop.length; i++) {
      for (const point of sidePoints(loop[i]!, loop[(i+1)%loop.length]!, edges) ?? []) {
        const previous = ownerAt(before, point), current = ownerAt(after, point);
        
        
        
        if (previous !== current && !(onRoundedBoundary(point,sourceEdges) && onRoundedBoundary(point,repairedEdges))) throw new Error('轮廓修补归属校验不一致，原地图已保留。',
          { cause: { point, previous, current, areaId: shape.areaId } });
      }
    }
  }
  }
  let issue: object | undefined;
  if (needsMapContourRepair(after, affected, value => { issue = value; })) throw new Error('轮廓修补后仍存在不一致，原地图已保留。', { cause: issue });
}

export function repairMapContours(map: MapDocument, affected?: ReadonlySet<number>,
  progress: (stage: string) => void = () => {}): MapContentVisualLayer | null {
  const edits = new Map<MapVectorBoundary, Map<number, [number, number]>>();
  if (!inspectContours(map, affected, undefined, edits, progress)) {
    if (!edits.size) return null;
    
    const layer = mapContentLayer(map)!;
    const vectorBoundaries = layer.vectorBoundaries.flatMap(boundary => {
      const changes = edits.get(boundary);
      if (!changes) return [boundary];
      const runs: MapVectorBoundary[] = [];
      const count = boundary.points.length - Number(!boundary.closed);
      for (let i=0;i<count;i++) {
        const [areaA,areaB] = changes.get(i) ?? [boundary.areaA,boundary.areaB];
        if (areaA === areaB) continue;
        const a=boundary.points[i]!, b=boundary.points[(i+1)%boundary.points.length]!;
        const last=runs.at(-1);
        if (last && last.points.at(-1) === a && ((last.areaA===areaA && last.areaB===areaB) || (last.areaA===areaB && last.areaB===areaA))) last.points.push(b);
        else runs.push({...boundary,id:runs.length ? createUid(boundary.id.slice(0,60)) : boundary.id, areaA,areaB,closed:false,points:[a,b]});
      }
      for (const run of runs) {
        if (boundary.closed && run.points.length>3 && run.points[0]===run.points.at(-1)) {run.points.pop(); run.closed=true;}
        run.bounds=pointsBounds(run.points);
      }
      return runs;
    });
    const repaired={...layer,vectorBoundaries};
    if (inspectContours({...map,visualLayers:[repaired]},affected,undefined,undefined,progress)) throw new Error('地图边界修补回读不一致，原地图已保留。');
    return repaired;
  }
  const repaired = upgradeLegacyFaceTopology(map, false, true, progress, affected);
  progress('contour-verify');
  verifyContourRepair(map, repaired, affected);
  return repaired;
}
