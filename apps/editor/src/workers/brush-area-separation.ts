import { MAX_NATIVE_AREA_ID, PackedRTree, RasterPatchCommand, areaVisualTerrain, countAreaCells, edgeKey, mapContentLayer,
  remapMapVectorTopology, normalizeVectorAreaLoops, type MapContentVisualLayer, type MapDocument, type Point, type RasterChange,
  type MapVectorBoundary, type Rect } from '@wc2/domain';
import { createSmoothedAreaBoundaryLoops, createRasterAreaBoundaryLoopFactory, pointsBounds, type BoundaryPolyline } from '@wc2/render-primitives';
import { rebuildRasterVectorTopology } from './raster-topology-repair';
import { vectorAreaBodies, vectorBodyContains as insideBody, vectorBodyProbes as bodyProbes,
  visitVectorBodyCells as visitBodyCells } from '@wc2/domain';

const EPSILON = 1e-6;
interface Body { loops: Point[][]; bounds: Rect; size: number }
export type BrushAreaComponents = Map<number, Body[]>;

 
export function captureBrushAreaComponents(map: MapDocument, changes: readonly RasterChange[], coastline?: readonly BoundaryPolyline[]): BrushAreaComponents {
  const ids = new Set(changes.filter(change => change.before >= 0 && change.before !== change.after).map(change => change.before));
  const raster = createRasterAreaBoundaryLoopFactory(map, 2, coastline);
  return new Map([...ids].map(id => [id, areaBodies(map, id, raster)]));
}

 
export function legacyBrushAreaComponents(map: MapDocument): BrushAreaComponents {
  const result: BrushAreaComponents = new Map();
  if (map.nativeVisuals) return result;
  const boundaries = mapContentLayer(map)?.vectorBoundaries.filter(boundary => boundary.id.startsWith('source-coast:brush:')) ?? [];
  const ids = new Set(boundaries.flatMap(boundary => [boundary.areaA, boundary.areaB]).filter(id => areaVisualTerrain(map.areas[id]) === 'sea'));
  for (const id of ids) {
    const bodies = areaBodies(map, id).sort((a, b) => b.size - a.size);
    if (bodies.length < 2) continue;
    const edges = new PackedRTree(boundaries.filter(boundary => boundary.areaA === id || boundary.areaB === id)
      .flatMap(boundary => boundary.points.slice(0, boundary.closed ? undefined : -1).map((a, i) => {
        const b = boundary.points[(i + 1) % boundary.points.length]!;
        return { bounds: pointsBounds([a, b]), value: { a, b } };
      })));
    const enclosed = bodies.slice(1).filter(body => {
      if (body.bounds.x <= 0 || body.bounds.y <= 0 || body.bounds.x + body.bounds.width >= map.width
        || body.bounds.y + body.bounds.height >= map.height) return false;
      
      
      if (firstBodyCell(map, id, body) === undefined) return false;
      return body.loops[0]!.every((a, i, loop) => {
        const b = loop[(i + 1) % loop.length]!, dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
        if (length2 <= EPSILON * EPSILON) return true;
        const bounds = pointsBounds([a, b]);
        const intervals = edges.search({ x: bounds.x - EPSILON, y: bounds.y - EPSILON, width: bounds.width + 2 * EPSILON, height: bounds.height + 2 * EPSILON })
          .flatMap(edge => {
            const t = (p: Point) => ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2;
            if ([edge.a, edge.b].some(p => Math.abs((p.x - a.x) * dy - (p.y - a.y) * dx) > EPSILON * Math.sqrt(length2))) return [];
            return [[Math.max(0, Math.min(t(edge.a), t(edge.b))), Math.min(1, Math.max(t(edge.a), t(edge.b)))]];
          }).sort((left, right) => left[0]! - right[0]!);
        let end = 0;
        for (const interval of intervals) { if (interval[0]! > end + EPSILON) return false; end = Math.max(end, interval[1]!); }
        return end >= 1 - EPSILON;
      });
    });
    if (!enclosed.length) continue;
    const primary = bodies[0]!;
    result.set(id, [{ ...primary, loops: [...primary.loops, ...enclosed.flatMap(body => body.loops)] },
      ...bodies.slice(1).filter(body => !enclosed.includes(body))]);
  }
  return result;
}

export function separateBrushAreas(map: MapDocument, before: BrushAreaComponents,
  resolveSource: (id: number) => number | null): { command: RasterPatchCommand; changes: RasterChange[] } | null {
  const layer = mapContentLayer(map);
  if (!layer) return null;
  const separated: Array<{ source: number; id: number; body: Body }> = [];
  const currentBodies = new Map<number, Body[]>();
  const changes: RasterChange[] = [];
  const assigned = new Uint8Array(Math.ceil(map.areaIds.length / 8));
  const isAssigned = (cell: number) => (assigned[cell >>> 3]! & (1 << (cell & 7))) !== 0;
  let nextId = 0;
  const raster = createRasterAreaBoundaryLoopFactory(map);
  for (const [oldId, original] of before) {
    const source = resolveSource(oldId);
    if (source === null) continue;
    const bodies = areaBodies(map, source, raster);
    currentBodies.set(source, bodies);
    if (bodies.length <= 1) continue;
    const anchors = new Map(bodies.map(body => [body, firstBodyCell(map, source, body)]));
    const groups = new Map<Body, Body[]>();
    for (const body of bodies) {
      
      
      if (anchors.get(body) === undefined) continue;
      let parent: Body | undefined;
      for (const point of bodyProbes(body)) {
        parent = original.find(candidate => insideBody(point, candidate));
        if (parent) break;
      }
      if (!parent) throw new Error('无法确认笔触切开区域的原归属，原地图和笔触已保留。');
      const parts = groups.get(parent) ?? [];
      parts.push(body); groups.set(parent, parts);
    }
    const reserved = new Set<number>();
    for (const parts of groups.values()) {
      parts.sort((a, b) => b.size - a.size || a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x);
      
      reserved.add(anchors.get(parts[0]!)!);
    }
    let available = countAreaCells(map, source);
    for (const parts of groups.values()) {
      for (const body of parts.slice(1)) {
        const cells: number[] = [];
        visitBodyCells(map, body, index => {
          if (map.areaIds[index] === source && !isAssigned(index) && !reserved.has(index)) cells.push(index);
        });
        if (!cells.length && available > 1) {
          const anchor = firstBodyCell(map, source, body, index => !isAssigned(index) && !reserved.has(index));
          if (anchor !== undefined) cells.push(anchor);
        }
        
        
        
        if (!cells.length || cells.length >= available) continue;
        while (map.areas[nextId] && nextId <= MAX_NATIVE_AREA_ID) nextId++;
        if (nextId > MAX_NATIVE_AREA_ID) throw new Error('地块编号容量不足，无法分出封闭区域；原地图和笔触已保留。');
        const id = nextId++;
        separated.push({ source, id, body });
        for (const index of cells) {
          assigned[index >>> 3]! |= 1 << (index & 7);
          changes.push({ index, before: source, after: id });
        }
        available -= cells.length;
      }
    }
  }
  if (!separated.length) return null;
  const affected = new Set(separated.map(part => part.source));
  const legacySources = new Set([...affected].filter(id => !layer.vectorAreaShapes.some(shape => shape.areaId === id)));
  
  const shapes = layer.vectorAreaShapes.filter(shape => !affected.has(shape.areaId));
  for (const source of affected) {
    const bodies = currentBodies.get(source)!;
    const moved = separated.filter(part => part.source === source);
    const retained = bodies.filter(body => !moved.some(part => body === part.body));
    shapes.push({ ...layer.vectorAreaShapes.find(shape => shape.areaId === source), areaId: source, loops: retained.flatMap(body => body.loops) });
  }
  for (const part of separated) shapes.push({ ...layer.vectorAreaShapes.find(shape => shape.areaId === part.source), areaId: part.id, loops: part.body.loops });
  const boundaries = reassignBoundaries(layer.vectorBoundaries, separated);
  const nextLayer: MapContentVisualLayer = { ...layer, vectorAreaShapes: shapes, vectorBoundaries: boundaries };
  const passages = { blocked: new Set(map.blockedEdges),
    directed: new Set((map.oneWayEdges ?? []).map(edge => `${edge.from}:${edge.to}`)),
    costs: new Map(Object.values(map.areas).map(area => [area.id, { ...area.entryCosts }])),
    adjacency: new Map(Object.entries(map.adjacency).map(([id, row]) => [Number(id), new Set(row)])) };
  const styles = separated.map(({ source, id }) => {
    const area = map.areas[source]!;
    return { areaId: id, inheritFromAreaId: source, terrain: area.terrain, color: area.color, usesGlobalColor: area.usesGlobalColor };
  });
  const appearance = new Map(separated.map(part => [part.id, map.areas[part.source]!.visualTerrain ?? map.areas[part.source]!.terrain]));
  const beforeIds = Object.keys(map.areas).map(Number);
  const command = new RasterPatchCommand(map, changes, undefined, styles);
  command.execute();
  map.visualLayers = remapMapVectorTopology(map.visualLayers.map(item => item.kind === 'map' ? nextLayer : item), id => command.resolveAreaId(id));
  if (legacySources.size) {
    const ids = new Set([...legacySources, ...separated.filter(part => legacySources.has(part.source)).map(part => part.id)]);
    const rebuilt = rebuildRasterVectorTopology(map, [...ids].map(id => command.resolveAreaId(id)!));
    map.visualLayers = map.visualLayers.map(item => item.kind === 'map' ? rebuilt.layer : item);
  }
  const origins = new Map(separated.map(part => [command.resolveAreaId(part.id)!, part.source]));
  const originalIds = new Map(beforeIds.map(id => [command.resolveAreaId(id)!, id]));
  for (const [id, visualTerrain] of appearance) map.areas[command.resolveAreaId(id)!]!.visualTerrain = visualTerrain;
  
  for (const [id, source] of origins) for (const neighbor of map.adjacency[id] ?? []) {
    const from = origins.get(neighbor) ?? originalIds.get(neighbor)!;
    if (!passages.adjacency.get(source)?.has(from)) continue;
    const key = edgeKey(id, neighbor);
    if (passages.blocked.has(edgeKey(source, from)) && !map.blockedEdges.includes(key)) map.blockedEdges.push(key);
    const direction = passages.directed.has(`${source}:${from}`) ? { from: id, to: neighbor }
      : passages.directed.has(`${from}:${source}`) ? { from: neighbor, to: id } : null;
    if (direction && !map.oneWayEdges?.some(edge => edge.from === direction.from && edge.to === direction.to)) (map.oneWayEdges ??= []).push(direction);
    const incoming = passages.costs.get(source)?.[from], outgoing = passages.costs.get(from)?.[source];
    if (incoming !== undefined) (map.areas[id]!.entryCosts ??= {})[neighbor] = incoming;
    if (outgoing !== undefined) (map.areas[neighbor]!.entryCosts ??= {})[id] = outgoing;
  }
  map.blockedEdges.sort();
  map.oneWayEdges?.sort((a, b) => a.from - b.from || a.to - b.to);
  return { command, changes };
}

function areaBodies(map: MapDocument, id: number, raster?: ReturnType<typeof createRasterAreaBoundaryLoopFactory>): Body[] {
  if (mapContentLayer(map)?.vectorAreaShapes.some(shape => shape.areaId === id)) return vectorAreaBodies(map, id);
  const layer = mapContentLayer(map);
  if (!layer) return [];
  const loops = (raster ? raster(id) ?? [] : createSmoothedAreaBoundaryLoops(map, 2, [id]).get(id) ?? []).map(loop => loop.points);
  return vectorAreaBodies({ ...map, visualLayers: [{ ...layer, vectorAreaShapes: [{ areaId: id, loops }] }] }, id);
}

 
function firstBodyCell(map: MapDocument, source: number, body: Body,
  accept: (cell: number) => boolean = () => true): number | undefined {
  let found: number | undefined;
  visitBodyCells(map, body, cell => {
    if (map.areaIds[cell] !== source || !accept(cell)) return;
    found = cell;
    return false;
  });
  if (found !== undefined) return found;
  
  
  if (body.size < map.gridSize * map.gridSize) return undefined;
  const width = map.width / map.gridSize;
  for (const point of bodyProbes(body)) {
    if (point.x < 0 || point.x >= map.width || point.y < 0 || point.y >= map.height) continue;
    const cell = Math.floor(point.y / map.gridSize) * width + Math.floor(point.x / map.gridSize);
    if (map.areaIds[cell] === source && accept(cell)) return cell;
  }
  return undefined;
}

function reassignBoundaries(boundaries: MapVectorBoundary[], parts: Array<{ source: number; id: number; body: Body }>): MapVectorBoundary[] {
  const index = new PackedRTree(parts.map(part => ({ bounds: part.body.bounds, value: part })));
  const owner = (id: number, point: Point, normal: Point): number => {
    for (const part of index.search({ x: point.x - EPSILON, y: point.y - EPSILON, width: EPSILON * 2, height: EPSILON * 2 })) {
      if (part.source !== id) continue;
      if (insideBody({ x: point.x + normal.x, y: point.y + normal.y }, part.body)
        || insideBody({ x: point.x - normal.x, y: point.y - normal.y }, part.body)) return part.id;
    }
    return id;
  };
  return boundaries.flatMap(boundary => {
    if (!parts.some(part => part.source === boundary.areaA || part.source === boundary.areaB)) return [boundary];
    const pieces: Array<{ areaA: number; areaB: number; points: Point[] }> = [];
    for (let i = 0, count = boundary.closed ? boundary.points.length : boundary.points.length - 1; i < count; i++) {
      const a = boundary.points[i]!, b = boundary.points[(i + 1) % boundary.points.length]!, length = Math.hypot(b.x - a.x, b.y - a.y);
      if (!length) continue;
      const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, amount = Math.min(length / 8, 1e-5);
      const normal = { x: -(b.y - a.y) / length * amount, y: (b.x - a.x) / length * amount };
      const areaA = owner(boundary.areaA, middle, normal), areaB = owner(boundary.areaB, middle, normal);
      const last = pieces.at(-1);
      if (last && last.areaA === areaA && last.areaB === areaB) last.points.push(b);
      else pieces.push({ areaA, areaB, points: [a, b] });
    }
    if (pieces.length === 1) return [{ ...boundary, areaA: pieces[0]!.areaA, areaB: pieces[0]!.areaB }];
    return pieces.map((piece, i) => ({ ...boundary, ...piece, id: `${boundary.id}:component:${i}`, bounds: pointsBounds(piece.points), closed: false }));
  });
}
