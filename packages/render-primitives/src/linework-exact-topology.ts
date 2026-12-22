import {
  MAX_NATIVE_AREA_ID, PackedRTree, areaAtPoint, areaCellCounts, clipPolygonsToRect, mapContentLayer, normalizeVectorAreaLoops, physicalAreaAdjacency, shouldAutoCloseSplitStroke,
  type LineworkStroke, type MapDocument, type MapContentVisualLayer, type MapVectorAreaShape, type MapVectorBoundary,
  type Point, type RasterChange, type Rect
} from '@wc2/domain';
import { createSmoothedAreaBoundaryLoops } from './area-boundaries';
import { intersectSegments, pointsBounds, projectPointToSegment } from './path-geometry';

const EPSILON = 1e-7;
const loopRayIndexes = new WeakMap<readonly Point[], { right: number; index: PackedRTree<{ a: Point; b: Point }> }>();
interface Segment { a: Point; b: Point; path: number; strokes: Set<string>; cuts: Array<{ ratio: number; point: Point }>; preserved?: Point[] }
interface Edge { a: number; b: number; strokes: Set<string>; preserved?: Point[] }
interface Face { loops: Point[][]; edges: number[]; size: number; source: number; target: number; cells: number }
interface CellSupport { counts: Map<number, number>; projected: Map<number, number> }



export function lineworkSnapshotLayer(map: MapDocument, paths: readonly { points: readonly Point[] }[]): MapContentVisualLayer | null {
  const layer = mapContentLayer(map);
  if (!layer || !paths.length) return layer ?? null;
  const padding = map.gridSize * 1.5;
  const segments = paths.flatMap(path => path.points.map((a, i) => ({ a, b: path.points[(i + 1) % path.points.length]! })));
  const index = new PackedRTree(segments.map(segment => ({ bounds: expand(pointsBounds([segment.a, segment.b]), padding), value: segment })));
  const touches = (bounds: Rect) => index.search(bounds).some(({ a, b }) => segmentTouchesRect(a, b, expand(bounds, padding)));
  const ids = new Set(Object.values(map.areas).filter(area => touches(area.bounds)).map(area => area.id));
  
  
  for (const shape of layer.vectorAreaShapes) ids.delete(shape.areaId);
  for (const shape of layer.vectorAreaShapes) {
    if (!ids.has(shape.areaId) && touchesShape(shape, paths, touches)) ids.add(shape.areaId);
  }
  if (map.wrapX) for (const area of Object.values(map.areas)) {
    if (touches({ ...area.bounds, x: area.bounds.x - map.width }) || touches({ ...area.bounds, x: area.bounds.x + map.width })) ids.add(area.id);
  }
  const contacts = physicalAreaAdjacency(map);
  for (const id of [...ids]) for (const neighbor of contacts[id] ?? []) if (map.areas[neighbor]) ids.add(neighbor);
  
  
  const represented = new Set(layer.vectorAreaShapes.map(shape => shape.areaId));
  for (const id of [...ids]) if (!represented.has(id)) {
    for (const neighbor of contacts[id] ?? []) if (map.areas[neighbor]) ids.add(neighbor);
  }
  
  
  return { ...layer, vectorAreaShapes: layer.vectorAreaShapes.map(shape => ids.has(shape.areaId) ? shape : { ...shape, loops: [] }),
    vectorBoundaries: layer.vectorBoundaries.filter(boundary => ids.has(boundary.areaA) || ids.has(boundary.areaB)) };
}

export interface ExactLineworkTopology {
  changes: RasterChange[];
  shapes: MapVectorAreaShape[];
  boundaries: MapVectorBoundary[];
  retainedBoundaries: MapVectorBoundary[];
  sources: Map<number, number>;
  consumedStrokeIds: string[];
  completedStrokeCount: number;
}



export function createExactLineworkTopology(
  map: MapDocument, strokes: readonly LineworkStroke[], boundaryPrefix: string,
  coastline?: Parameters<typeof createSmoothedAreaBoundaryLoops>[3],
  allowEmptyAreas = true,
  onStage?: (name: string) => void
): ExactLineworkTopology | null {
  if (!strokes.length) return null;
  const padding = map.gridSize * 1.5;
  const strokeSegments = strokes.flatMap(stroke => Array.from({ length: stroke.closed ? stroke.points.length : stroke.points.length - 1 }, (_, i) => ({
    a: stroke.points[i]!, b: stroke.points[(i + 1) % stroke.points.length]!
  })));
  const strokeIndex = new PackedRTree(strokeSegments.map(segment => ({ bounds: expand(pointsBounds([segment.a, segment.b]), padding), value: segment })));
  const touchesStroke = (bounds: Rect) => strokeIndex.search(bounds).some(({ a, b }) => segmentTouchesRect(a, b, expand(bounds, padding)));
  const layer = mapContentLayer(map);
  const existing = new Map(layer?.vectorAreaShapes.map(shape => [shape.areaId, shape]));
  const eligible = new Set<number>();
  for (const stroke of strokes) {
    const runs: Array<{ area: number; length: number }> = [];
    const count = stroke.closed ? stroke.points.length : stroke.points.length - 1;
    for (let i = 0; i < count; i++) {
      const a = stroke.points[i]!, b = stroke.points[(i + 1) % stroke.points.length]!, length = distance(a, b);
      const steps = Math.max(1, Math.ceil(length / (map.gridSize * 0.5)));
      for (let step = 0; step < steps; step++) {
        const ratio = (step + 0.5) / steps;
        const area = areaAtPoint(map, { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio });
        const last = runs.at(-1);
        if (last?.area === area) last.length += length / steps; else runs.push({ area, length: length / steps });
      }
    }
    for (const [i, run] of runs.entries()) if (stroke.closed || runs.length === 1 || i > 0 && i + 1 < runs.length || run.length > padding) eligible.add(run.area);
  }
  onStage?.('linework-eligibility');
  const candidateIds = new Set(Object.values(map.areas).filter(area => touchesStroke(area.bounds)).map(area => area.id));
  for (const shape of existing.values()) {
    if (touchesShape(shape, strokes, touchesStroke)) candidateIds.add(shape.areaId);
    else candidateIds.delete(shape.areaId);
  }
  if (map.wrapX) for (const area of Object.values(map.areas)) {
    if (touchesStroke({ ...area.bounds, x: area.bounds.x - map.width })
      || touchesStroke({ ...area.bounds, x: area.bounds.x + map.width })) candidateIds.add(area.id);
  }
  
  const contacts = physicalAreaAdjacency(map);
  for (const id of [...candidateIds]) for (const neighbor of contacts[id] ?? []) {
    if (map.areas[neighbor]) candidateIds.add(neighbor);
  }
  const candidates = [...candidateIds];
  const missing = candidates.filter(id => !existing.has(id));
  const legacyLoops = missing.length ? createSmoothedAreaBoundaryLoops(map, 2, missing, coastline) : new Map();
  let sourceShapes: MapVectorAreaShape[] = candidates.map(areaId => existing.get(areaId) ?? {
    areaId, loops: (legacyLoops.get(areaId) ?? []).map((loop: { points: Point[] }) => loop.points)
  });
  const classificationShapes = sourceShapes;
  const omittedLoops = new Map<number, Point[][]>();
  const primaryPoints: Point[] = [];
  sourceShapes = sourceShapes.map(shape => {
    const omitted: Point[][] = [];
    const loops = shape.loops.filter(loop => {
      const bounds = pointsBounds(loop);
      const crossed = touchesStroke(bounds) && loop.some((a, i) => touchesStroke(pointsBounds([a, loop[(i + 1) % loop.length]!])));
      if (crossed) {
        if (eligible.has(shape.areaId)) for (const point of loop) primaryPoints.push(point);
        return true;
      }
      if (eligible.has(shape.areaId) && strokes.some(stroke => intersectsRect(bounds, { ...stroke.points[0]!, width: 0, height: 0 }) && pointInLoop(stroke.points[0]!, loop))) return true;
      omitted.push(loop); return false;
    });
    if (eligible.has(shape.areaId)) omittedLoops.set(shape.areaId, omitted);
    return { ...shape, loops };
  });
  const localBounds = expand(pointsBounds([...primaryPoints, ...strokes.flatMap(stroke => stroke.points)]), padding);
  
  
  sourceShapes = sourceShapes.map(shape => eligible.has(shape.areaId) ? shape : {
    ...shape, loops: clipPolygonsToRect(shape.loops, localBounds)
  });
  if (map.wrapX) sourceShapes = sourceShapes.map(shape => {
    const world = { x: 0, y: 0, width: map.width, height: map.height };
    return { ...shape, loops: [-map.width, 0, map.width].flatMap(offset => {
      const shifted = offset === 0 ? shape.loops : shape.loops.map(loop => loop.map(point => ({ x: point.x + offset, y: point.y })));
      return clipPolygonsToRect(shifted, world);
    }) };
  });
  onStage?.('linework-source');
  const segments: Segment[] = [];
  let nextPath = 0;
  const addPath = (points: readonly Point[], closed: boolean, ids: Iterable<string> = []) => {
    const owners = new Set(ids);
    const path = nextPath++;
    for (let i = 0, count = closed ? points.length : points.length - 1; i < count; i++) {
      const a = points[i]!, b = points[(i + 1) % points.length]!;
      if (!Number.isFinite(a.x + a.y + b.x + b.y)) throw new Error('线稿包含无效坐标，原线稿已保留。');
      if (same(a, b)) continue;
      segments.push({ a, b, path, strokes: owners, cuts: [{ ratio: 0, point: a }, { ratio: 1, point: b }] });
    }
  };
  const boundaryJunctions = new Set((layer?.vectorBoundaries ?? []).flatMap(boundary => boundary.closed || !boundary.points.length ? []
    : [boundary.points[0]!, boundary.points.at(-1)!].map(point => `${point.x}:${point.y}`)));
  for (const shape of sourceShapes) for (const loop of shape.loops) {
    const points = sourceLoopJunctions(loop, boundaryJunctions);
    const keep = new Set<number>();
    for (let i = 0; i < points.length; i++) {
      const a = points[i]!, b = points[(i + 1) % points.length]!;
      const onFrame = (point: Point) => sameX(point.x, 0) || sameX(point.x, map.width) || sameX(point.y, 0) || sameX(point.y, map.height);
      if (segmentTouchesRect(a, b, localBounds) || onFrame(a) || onFrame(b)) {
        keep.add(i); keep.add((i + 1) % points.length);
      }
    }
    if (points.length < 16 || keep.size === points.length) { addPath(points, true); continue; }
    
    
    if (keep.size < 3) for (const i of [0, Math.floor(points.length / 3), Math.floor(points.length * 2 / 3)]) keep.add(i);
    const indexes = [...keep].sort((a, b) => a - b), path = nextPath++;
    for (let i = 0; i < indexes.length; i++) {
      const from = indexes[i]!, to = indexes[(i + 1) % indexes.length]!, a = points[from]!, b = points[to]!;
      const chain = [a];
      for (let j = (from + 1) % points.length; j !== to; j = (j + 1) % points.length) chain.push(points[j]!);
      chain.push(b);
      segments.push({ a, b, path, strokes: new Set(), cuts: [{ ratio: 0, point: a }, { ratio: 1, point: b }],
        ...(chain.length > 2 ? { preserved: chain } : {}) });
    }
  }
  addPath([{ x: 0, y: 0 }, { x: map.width, y: 0 }, { x: map.width, y: map.height }, { x: 0, y: map.height }], true);
  for (const stroke of strokes) addPath(stroke.points, stroke.closed, [stroke.id]);
  const originalSegments = segments.filter(segment => !segment.preserved);
  const references = new PackedRTree(originalSegments.map(segment => ({ bounds: expand(pointsBounds([segment.a, segment.b]), EPSILON), value: segment })));
  const completed = new Set<string>();
  for (const stroke of strokes) {
    if (stroke.closed || stroke.points.length < 2) continue;
    const endpoints = [stroke.points[0]!, stroke.points.at(-1)!];
    const attached = endpoints.map((point, endpointIndex) => {
      let nearest: { point: Point; distance: number; segment: Segment } | undefined;
      for (const segment of references.search(expand({ ...point, width: 0, height: 0 }, padding))) {
        if (segment.strokes.has(stroke.id) && (same(point, segment.a) || same(point, segment.b))) continue;
        const projection = projectPointToSegment(point, segment.a, segment.b);
        
        
        if (segment.strokes.has(stroke.id) && projection.distance > EPSILON) continue;
        if (projection.distance <= padding && (!nearest || projection.distance < nearest.distance)) nearest = { ...projection, segment };
      }
      if (!nearest) return false;
      
      
      let remaining = padding;
      for (let i = endpointIndex === 0 ? 0 : stroke.points.length - 1;
        endpointIndex === 0 ? i + 1 < stroke.points.length : i > 0; i += endpointIndex === 0 ? 1 : -1) {
        const a = stroke.points[i]!, b = stroke.points[i + (endpointIndex === 0 ? 1 : -1)]!;
        const length = distance(a, b), ratio = Math.min(1, remaining / length);
        const end = ratio < 1 ? { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio } : b;
        if (references.search(expand(pointsBounds([a, end]), EPSILON)).some(reference => reference.path === nearest!.segment.path
          && intersectSegments(a, end, reference.a, reference.b, EPSILON))) return true;
        remaining -= length;
        if (remaining <= 0) break;
      }
      if (!same(point, nearest.point)) {
        addPath([point, nearest.point], false, [stroke.id]);
        completed.add(stroke.id);
      }
      return true;
    });
    
    if (!attached[0] && !attached[1] && shouldAutoCloseSplitStroke(stroke.points, map.gridSize)) {
      addPath([endpoints[1]!, endpoints[0]!], false, [stroke.id]);
      completed.add(stroke.id);
    }
  }
  if (map.wrapX) {
    const seamSegments = segments.filter(({ a, b, preserved }) => !preserved && sameX(a.x, b.x) && (sameX(a.x, 0) || sameX(a.x, map.width)));
    const heights = [...new Set(segments.flatMap(({ a, b }) => [a, b])
      .filter(point => sameX(point.x, 0) || sameX(point.x, map.width)).map(point => point.y))].sort((a, b) => a - b);
    for (const segment of seamSegments) for (const y of heights) {
      const ratio = (y - segment.a.y) / (segment.b.y - segment.a.y);
      if (ratio > 0 && ratio < 1) segment.cuts.push({ ratio, point: { x: segment.a.x, y } });
    }
  }
  const graph = createArrangement(segments, onStage);
  onStage?.('linework-arrangement');
  const sourceIndex = new PackedRTree(classificationShapes.flatMap(shape => shape.loops.map(loop => ({ bounds: pointsBounds(loop), value: { areaId: shape.areaId, loop } }))));
  const sourceAt = (point: Point): number => {
    const parity = new Map<number, boolean>();
    for (const offset of map.wrapX ? [-map.width, 0, map.width] : [0]) {
      const probe = { x: point.x + offset, y: point.y };
      for (const { areaId, loop } of sourceIndex.search({ ...probe, width: 0, height: 0 })) {
        if (pointInLoop(probe, loop)) parity.set(areaId, !parity.get(areaId));
      }
    }
    for (const [id, inside] of parity) if (inside) return id;
    
    const x = Math.floor(point.x / map.gridSize), y = Math.floor(point.y / map.gridSize);
    const width = map.width / map.gridSize;
    return x >= 0 && x < width && y >= 0 && y < map.height / map.gridSize && (map.areaIds[y * width + x] ?? -1) >= 0 ? -2 : -1;
  };
  const { faces, edgeFaces } = traceFaces(graph.points, graph.edges, sourceAt);
  onStage?.('linework-faces');
  const connected = faces.map((_, i) => i);
  const region = (id: number): number => {
    while (connected[id] !== id) { connected[id] = connected[connected[id]!]!; id = connected[id]!; }
    return id;
  };
  if (map.wrapX) {
    
    const seam = (x: number) => graph.edges.flatMap((edge, i) => {
      const a = graph.points[edge.a]!, b = graph.points[edge.b]!;
      if (Math.abs(a.x - x) > EPSILON || Math.abs(b.x - x) > EPSILON || edge.strokes.size) return [];
      const owners = [edgeFaces[i * 2]!, edgeFaces[i * 2 + 1]!].filter(id => id >= 0);
      return owners.map(face => ({ from: Math.min(a.y, b.y), to: Math.max(a.y, b.y), face }));
    }).sort((a, b) => a.from - b.from);
    const left = seam(0), right = seam(map.width);
    let i = 0, j = 0;
    while (i < left.length && j < right.length) {
      const a = left[i]!, b = right[j]!;
      if (Math.min(a.to, b.to) - Math.max(a.from, b.from) > EPSILON && faces[a.face]!.source === faces[b.face]!.source) connected[region(b.face)] = region(a.face);
      if (a.to <= b.to) i++; else j++;
    }
  }
  const parents = faces.map((_, i) => i);
  const root = (id: number): number => {
    while (parents[id] !== id) { parents[id] = parents[parents[id]!]!; id = parents[id]!; }
    return id;
  };
  const touched = new Set<number>();
  for (let i = 0; i < graph.edges.length; i++) {
    if (!graph.edges[i]!.strokes.size) continue;
    const left = edgeFaces[i * 2]!, right = edgeFaces[i * 2 + 1]!;
    if (left < 0 || right < 0) continue;
    const a = region(left), b = region(right);
    if (a === b || faces[a]!.source !== faces[b]!.source || !eligible.has(faces[a]!.source)) continue;
    touched.add(a); touched.add(b);
    parents[root(b)] = root(a);
  }
  const groups = new Map<number, number[]>();
  for (const id of touched) {
    const key = root(id), group = groups.get(key) ?? [];
    group.push(id); groups.set(key, group);
  }
  const usedIds = new Set(Object.keys(map.areas).map(Number));
  const sources = new Map<number, number>();
  const regionSizes = new Map<number, number>();
  for (let i = 0; i < faces.length; i++) regionSizes.set(region(i), (regionSizes.get(region(i)) ?? 0) + faces[i]!.size);
  let nextId = 0;
  for (const group of groups.values()) {
    const retained = (id: number) => faces[id]!.edges.some(half => graph.edges[half >>> 1]!.preserved);
    group.sort((a, b) => Number(retained(b)) - Number(retained(a)) || regionSizes.get(b)! - regionSizes.get(a)! || a - b);
    for (const [index, id] of group.entries()) {
      const face = faces[id]!;
      
      if (index === 0 || face.source < -1 || face.source < 0 && !allowEmptyAreas) continue;
      while (usedIds.has(nextId)) nextId++;
      if (nextId > MAX_NATIVE_AREA_ID) throw new Error('地块编号容量不足，无法按原线稿生成；原地图和线稿已保留。');
      face.target = nextId;
      usedIds.add(nextId); sources.set(nextId++, face.source);
    }
  }
  for (let i = 0; i < faces.length; i++) faces[i]!.target = faces[region(i)]!.target;
  
  for (let id = 0; id < faces.length; id++) {
    const face = faces[id]!;
    if (!allowEmptyAreas || !eligible.has(-1) || face.source !== -1 || face.target >= 0 || !face.edges.some(edge => graph.edges[edge >>> 1]!.strokes.size)) continue;
    const touchesFrame = face.loops[0]!.some(p => p.x <= EPSILON || p.y <= EPSILON || p.x >= map.width - EPSILON || p.y >= map.height - EPSILON);
    if (touchesFrame) continue;
    while (usedIds.has(nextId)) nextId++;
    if (nextId > MAX_NATIVE_AREA_ID) throw new Error('地块编号容量不足，原地图和线稿已保留。');
    for (let other = 0; other < faces.length; other++) if (region(other) === region(id)) faces[other]!.target = nextId;
    usedIds.add(nextId); sources.set(nextId++, -1);
  }
  if (!sources.size) return null;
  const changedSources = new Set(sources.values());
  const changedFaces = faces.filter(face => sources.has(face.target) || changedSources.has(face.source) && face.source >= 0);
  const changes: RasterChange[] = [];
  for (const face of changedFaces) {
    visitFaceCells(map, face.loops, cell => {
      
      if (map.areaIds[cell] !== face.source) return;
      face.cells++;
      if (face.target !== face.source) changes.push({ index: cell, before: face.source, after: face.target });
    });
  }
  let cellSupport: CellSupport | undefined;
  for (const [id, sourceId] of [...sources]) if (sources.has(id) && !changedFaces.some(face => face.target === id && face.cells > 0)) {
    const fragments = changedFaces.filter(face => face.target === id);
    const forbidden = new Set<number>([id]);
    const protectEdges = (parts: Face[]) => {
      for (const face of parts) for (const half of face.edges) {
        if (!graph.edges[half >>> 1]!.strokes.size) continue;
        const other = edgeFaces[half ^ 1]!;
        if (other >= 0) forbidden.add(faces[other]!.target);
      }
    };
    protectEdges(fragments);
    
    
    
    for (const [otherId, otherSource] of sources) {
      if (otherSource !== sourceId || forbidden.has(otherId)) continue;
      const parts = changedFaces.filter(face => face.target === otherId);
      if (!parts.length || parts.some(face => face.cells > 0)) continue;
      protectEdges(parts);
      for (const face of parts) face.target = id;
      fragments.push(...parts); sources.delete(otherId);
    }
    
    
    
    const probe = fragments[0]!.loops[0]![0]!;
    const candidate = changedFaces.filter(face => face.source === sourceId && face.cells > 0 && !forbidden.has(face.target))
      .map(face => {
        let nearest = Infinity;
        for (const loop of face.loops) for (const point of loop) nearest = Math.min(nearest, distance(point, probe));
        return { face, distance: nearest };
      })
      .sort((a, b) => a.distance - b.distance)[0]?.face;
    if (!candidate) {
      
      
      if (!cellSupport) {
        cellSupport = { counts: areaCellCounts(map), projected: new Map() };
        for (const change of changes) {
          cellSupport.counts.set(change.before, (cellSupport.counts.get(change.before) ?? 0) - 1);
          cellSupport.counts.set(change.after, (cellSupport.counts.get(change.after) ?? 0) + 1);
          cellSupport.projected.set(change.index, change.after);
        }
      }
      const support = reserveFaceCell(map, fragments, changedFaces, cellSupport);
      if (!support) throw new Error('线稿围出的区域小于当前地图网格可承载的范围，无法保留原形生成；原线稿已保留。', {
        cause: { targetAreaId: id, sourceAreaId: sourceId, faces: fragments.map(face => ({ size: face.size, loops: face.loops })) }
      });
      if (support.donor) support.donor.cells--;
      support.face.cells++;
      const previousOwner = cellSupport.projected.get(support.cell) ?? map.areaIds[support.cell]!;
      cellSupport.counts.set(previousOwner, (cellSupport.counts.get(previousOwner) ?? 0) - 1);
      cellSupport.counts.set(id, (cellSupport.counts.get(id) ?? 0) + 1);
      cellSupport.projected.set(support.cell, id);
      const previous = changes.find(change => change.index === support.cell);
      if (previous) previous.after = id;
      else changes.push({ index: support.cell, before: map.areaIds[support.cell]!, after: id });
      continue;
    }
    for (const face of fragments) face.target = candidate.target;
    sources.delete(id);
  }
  
  
  const allocated = new Set(Object.keys(map.areas).map(Number)), compacted = new Map<number, number>();
  const compactSources = new Map<number, number>();
  let compactId = 0;
  for (const [id, sourceId] of sources) {
    while (allocated.has(compactId)) compactId++;
    compacted.set(id, compactId); compactSources.set(compactId, sourceId); allocated.add(compactId++);
  }
  for (const face of faces) face.target = compacted.get(face.target) ?? face.target;
  for (const change of changes) change.after = compacted.get(change.after) ?? change.after;
  sources.clear(); for (const [id, sourceId] of compactSources) sources.set(id, sourceId);
  const counts = areaCellCounts(map);
  const remaining = new Map([...changedSources].map(source => [source, counts.get(source) ?? 0]));
  for (const change of changes) {
    if (remaining.has(change.before)) remaining.set(change.before, remaining.get(change.before)! - 1);
    if (remaining.has(change.after)) remaining.set(change.after, remaining.get(change.after)! + 1);
  }
  for (const source of changedSources) {
    if (source < 0) continue;
    
    
    if (remaining.get(source)! <= 0) throw new Error('按原线稿划分后原地块没有可用网格，原地图和线稿已保留。', {
      cause: { sourceAreaId: source, sourceCells: counts.get(source), remainingCells: remaining.get(source), faces: changedFaces.filter(face => face.source === source)
        .map(face => ({ target: face.target, cells: face.cells, size: face.size })) }
    });
  }
  onStage?.('linework-raster-projection');
  const shapes: MapVectorAreaShape[] = [];
  const loopsById = new Map<number, Point[][]>();
  for (const face of changedFaces) {
    const loops = loopsById.get(face.target) ?? [];
    loops.push(...face.loops); loopsById.set(face.target, loops);
  }
  const changedFaceIndex = new PackedRTree(changedFaces.map(face => ({ bounds: pointsBounds(face.loops[0]!), value: face })));
  const targetAt = (source: number, point: Point) => {
    if (!changedSources.has(source)) return source;
    for (const face of changedFaceIndex.search({ ...point, width: 0, height: 0 })) {
      if (face.source !== source) continue;
      let inside = false;
      for (const loop of face.loops) if (pointInLoop(point, loop)) inside = !inside;
      if (inside) return face.target;
    }
    return source;
  };
  
  
  for (const [source, omitted] of omittedLoops) if (changedSources.has(source)) {
    for (const loop of omitted) {
      const target = targetAt(source, loop[0]!);
      const loops = loopsById.get(target) ?? [];
      loops.push(loop); loopsById.set(target, loops);
    }
  }
  
  
  for (const source of changedSources) {
    if (source < 0) continue;
    const original = classificationShapes.find(shape => shape.areaId === source);
    if (!original) continue;
    const removed = [...sources].filter(([, origin]) => origin === source).flatMap(([id]) => loopsById.get(id) ?? []);
    const retained: Point[][] = [], local: Point[][] = [];
    for (const loop of original.loops) {
      if (intersectsRect(pointsBounds(loop), localBounds)
        && loop.some((a, i) => segmentTouchesRect(a, loop[(i + 1) % loop.length]!, localBounds))) local.push(loop);
      else retained.push(loop);
    }
    loopsById.set(source, [...retained, ...normalizeVectorAreaLoops([...local, ...removed], EPSILON, localBounds)]);
  }
  for (const [areaId, loops] of loopsById) {
    const source = sources.get(areaId) ?? areaId;
    shapes.push({ ...existing.get(source), areaId, loops });
  }
  const boundaries: MapVectorBoundary[] = [];
  const consumed = new Map(strokes.map(stroke => [stroke.id, true]));
  const changedIds = new Set(shapes.map(shape => shape.areaId));
  const seamKey = (a: Point, b: Point) => `${Math.round(Math.min(a.y, b.y) / EPSILON)}:${Math.round(Math.max(a.y, b.y) / EPSILON)}`;
  const rightSeamFaces = new Map<string, number>();
  if (map.wrapX) for (const [i, edge] of graph.edges.entries()) {
    const a = graph.points[edge.a]!, b = graph.points[edge.b]!;
    if (sameX(a.x, map.width) && sameX(b.x, map.width)) {
      const face = [edgeFaces[i * 2]!, edgeFaces[i * 2 + 1]!].find(id => id >= 0);
      if (face !== undefined) rightSeamFaces.set(seamKey(a, b), face);
    }
  }
  const localPrevious = (layer?.vectorBoundaries ?? []).filter(boundary => intersectsRect(boundary.bounds, localBounds));
  const previousBoundaries = new PackedRTree(localPrevious.flatMap(boundary =>
    boundary.points.slice(boundary.closed ? 0 : 1).map((_, i) => {
      const a = boundary.points[i]!, b = boundary.points[(i + 1) % boundary.points.length]!;
      return { bounds: expand(pointsBounds([a, b]), EPSILON), value: { a, b, boundary } };
    })));
  const replacedSegments: Array<{ a: Point; b: Point }> = [];
  for (let i = 0; i < graph.edges.length; i++) {
    const edge = graph.edges[i]!;
    if (edge.preserved) continue;
    let left = edgeFaces[i * 2]!, right = edgeFaces[i * 2 + 1]!;
    const points = [graph.points[edge.a]!, graph.points[edge.b]!];
    if (map.wrapX && sameX(points[0]!.x, map.width) && sameX(points[1]!.x, map.width)) continue;
    if (map.wrapX && sameX(points[0]!.x, 0) && sameX(points[1]!.x, 0)) {
      const opposite = rightSeamFaces.get(seamKey(points[0]!, points[1]!));
      if (opposite !== undefined) { if (left < 0) left = opposite; else if (right < 0) right = opposite; }
    }
    const prior = previousBoundaries.search(expand(pointsBounds(points), EPSILON)).find(({ a, b }) =>
      projectPointToSegment(points[0]!, a, b).distance <= EPSILON && projectPointToSegment(points[1]!, a, b).distance <= EPSILON)?.boundary;
    const owner = (face: number, side: number) => {
      if (face < 0) return -1;
      if (edge.strokes.size) return Math.max(-1, faces[face]!.target);
      if (prior) {
        const source = faces[face]!.source;
        if (source === prior.areaA || source === prior.areaB) return Math.max(-1, faces[face]!.target);
        const opposite = side === 1 ? right : left;
        const otherSource = opposite >= 0 ? faces[opposite]!.source : -1;
        const actual = prior.areaA === otherSource ? prior.areaB : prior.areaB === otherSource ? prior.areaA : undefined;
        if (actual !== undefined && !changedSources.has(actual)) return actual;
      }
      const a = points[0]!, b = points[1]!, length = distance(a, b), offset = Math.min(1e-5, length * 1e-4) * side;
      const probe = { x: (a.x + b.x) / 2 - (b.y - a.y) / length * offset,
        y: (a.y + b.y) / 2 + (b.x - a.x) / length * offset };
      const source = sourceAt(probe);
      return Math.max(-1, source === faces[face]!.source ? faces[face]!.target : source);
    };
    const areaA = owner(left, 1), areaB = owner(right, -1);
    if (areaA === areaB) { for (const id of edge.strokes) consumed.set(id, false); continue; }
    if (!changedIds.has(areaA) && !changedIds.has(areaB)) { for (const id of edge.strokes) consumed.set(id, false); continue; }
    boundaries.push({ ...prior, id: `${boundaryPrefix}:${i}`, areaA, areaB, points, bounds: pointsBounds(points), closed: false });
    replacedSegments.push({ a: points[0]!, b: points[1]! });
  }
  const replacedIndex = new PackedRTree(replacedSegments.map(segment => ({ bounds: expand(pointsBounds([segment.a, segment.b]), EPSILON), value: segment })));
  const retainedBoundaries: MapVectorBoundary[] = [];
  for (const boundary of layer?.vectorBoundaries ?? []) {
    if (!changedIds.has(boundary.areaA) && !changedIds.has(boundary.areaB)) continue;
    if (!intersectsRect(boundary.bounds, localBounds)) { retainedBoundaries.push(boundary); continue; }
    const pieces: Array<{ areaA: number; areaB: number; points: Point[] }> = [];
    let changed = false;
    for (let i = 0, count = boundary.closed ? boundary.points.length : boundary.points.length - 1; i < count; i++) {
      const a = boundary.points[i]!, b = boundary.points[(i + 1) % boundary.points.length]!;
      if (!segmentTouchesRect(a, b, localBounds)) {
        const last = pieces.at(-1);
        if (last && last.areaA === boundary.areaA && last.areaB === boundary.areaB && same(last.points.at(-1)!, a)) last.points.push(b);
        else pieces.push({ areaA: boundary.areaA, areaB: boundary.areaB, points: [a, b] });
        continue;
      }
      const cuts = [0, 1];
      const ranges: Array<[number, number]> = [];
      for (const edge of replacedIndex.search(expand(pointsBounds([a, b]), EPSILON))) {
        const dx = b.x - a.x, dy = b.y - a.y, squared = dx * dx + dy * dy;
        if (!squared) continue;
        const length = Math.sqrt(squared);
        if (Math.abs((edge.a.x - a.x) * dy - (edge.a.y - a.y) * dx) > EPSILON * length
          || Math.abs((edge.b.x - a.x) * dy - (edge.b.y - a.y) * dx) > EPSILON * length) continue;
        const first = ((edge.a.x - a.x) * dx + (edge.a.y - a.y) * dy) / squared;
        const last = ((edge.b.x - a.x) * dx + (edge.b.y - a.y) * dy) / squared;
        const from = Math.max(0, Math.min(first, last)), to = Math.min(1, Math.max(first, last));
        if (to - from <= EPSILON) continue;
        ranges.push([from, to]); cuts.push(from, to);
      }
      cuts.sort((x, y) => x - y);
      for (let j = 1; j < cuts.length; j++) {
        const from = cuts[j - 1]!, to = cuts[j]!;
        if (to - from <= EPSILON) continue;
        if (ranges.some(range => range[0] <= from + EPSILON && range[1] >= to - EPSILON)) { changed = true; continue; }
        const at = (ratio: number): Point => ratio === 0 ? a : ratio === 1 ? b : ({ x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio });
        const middle = at((from + to) / 2);
        const areaA = targetAt(boundary.areaA, middle), areaB = targetAt(boundary.areaB, middle);
        changed ||= areaA !== boundary.areaA || areaB !== boundary.areaB;
        if (areaA === areaB) continue;
        const start = at(from), end = at(to), last = pieces.at(-1);
        if (last && last.areaA === areaA && last.areaB === areaB && same(last.points.at(-1)!, start)) last.points.push(end);
        else pieces.push({ areaA, areaB, points: [start, end] });
      }
    }
    if (!changed) { retainedBoundaries.push(boundary); continue; }
    for (const [i, piece] of pieces.entries()) {
      const closed = same(piece.points[0]!, piece.points.at(-1)!);
      const points = closed ? piece.points.slice(0, -1) : piece.points;
      retainedBoundaries.push({ ...boundary, ...piece, points,
        id: `${boundary.id}:retained:${i}`, bounds: pointsBounds(points), closed });
    }
  }
  return { changes, shapes, boundaries, retainedBoundaries, sources,
    consumedStrokeIds: [...consumed].filter(([, complete]) => complete).map(([id]) => id),
    completedStrokeCount: completed.size };
}

function createArrangement(segments: Segment[], onStage?: (name: string) => void): { points: Point[]; edges: Edge[] } {
  const index = new PackedRTree(segments.flatMap((segment, id) => segment.preserved ? [] : [{ bounds: expand(pointsBounds([segment.a, segment.b]), EPSILON), value: id }]));
  onStage?.('linework-arrangement-index');
  for (let id = 0; id < segments.length; id++) {
    const segment = segments[id]!;
    if (segment.preserved) continue;
    for (const otherId of index.search(expand(pointsBounds([segment.a, segment.b]), EPSILON))) {
      if (otherId <= id) continue;
      const other = segments[otherId]!;
      const hit = intersectSegments(segment.a, segment.b, other.a, other.b, EPSILON);
      if (!hit) continue;
      segment.cuts.push({ ratio: hit.ratioA, point: hit.point });
      other.cuts.push({ ratio: hit.ratioB, point: hit.point });
      
      for (const [target, point] of [[segment, other.a], [segment, other.b], [other, segment.a], [other, segment.b]] as const) {
        const projection = projectPointToSegment(point, target.a, target.b);
        if (projection.distance <= EPSILON) target.cuts.push({ ratio: projection.ratio, point });
      }
    }
  }
  onStage?.('linework-arrangement-intersections');
  const points: Point[] = [], edges: Edge[] = [];
  const vertices = new Map<string, number[]>(), edgeByPair = new Map<string, Edge>();
  const vertexByObject = new Map<Point, number>();
  const exactVertices = new Map<string, number>();
  const vertex = (point: Point): number => {
    const cached = vertexByObject.get(point);
    if (cached !== undefined) return cached;
    const exactKey = `${point.x}:${point.y}`, exact = exactVertices.get(exactKey);
    if (exact !== undefined) { vertexByObject.set(point, exact); return exact; }
    const x = Math.floor(point.x / EPSILON), y = Math.floor(point.y / EPSILON);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const id of vertices.get(`${x + dx}:${y + dy}`) ?? []) if (same(points[id]!, point)) {
        vertexByObject.set(point, id); exactVertices.set(exactKey, id); return id;
      }
    }
    const id = points.length, key = `${x}:${y}`, bucket = vertices.get(key) ?? [];
    points.push({ ...point }); bucket.push(id); vertices.set(key, bucket);
    vertexByObject.set(point, id); exactVertices.set(exactKey, id); return id;
  };
  
  for (const segment of segments) { vertex(segment.a); vertex(segment.b); }
  for (const segment of segments) {
    if (segment.preserved) {
      edges.push({ a: vertex(segment.a), b: vertex(segment.b), strokes: new Set(), preserved: segment.preserved });
      continue;
    }
    segment.cuts.sort((a, b) => a.ratio - b.ratio);
    for (let i = 1; i < segment.cuts.length; i++) {
      const a = vertex(segment.cuts[i - 1]!.point), b = vertex(segment.cuts[i]!.point);
      if (a === b) continue;
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const prior = edgeByPair.get(key);
      if (prior) { for (const id of segment.strokes) prior.strokes.add(id); }
      else { const edge = { a, b, strokes: new Set(segment.strokes) }; edges.push(edge); edgeByPair.set(key, edge); }
    }
  }
  return { points, edges };
}

function traceFaces(points: Point[], edges: Edge[], sourceAt: (point: Point) => number) {
  const outgoing = points.map(() => [] as number[]);
  const start = (half: number) => half & 1 ? edges[half >>> 1]!.b : edges[half >>> 1]!.a;
  const end = (half: number) => start(half ^ 1);
  for (let i = 0; i < edges.length * 2; i++) outgoing[start(i)]!.push(i);
  const angles = Array.from({ length: edges.length * 2 }, (_, i) => {
    const chain = edges[i >>> 1]!.preserved, next = chain ? (i & 1 ? chain[chain.length - 2]! : chain[1]!) : points[end(i)]!;
    return Math.atan2(next.y - points[start(i)]!.y, next.x - points[start(i)]!.x);
  });
  const positions = new Int32Array(edges.length * 2);
  for (const list of outgoing) { list.sort((a, b) => angles[a]! - angles[b]!); list.forEach((half, i) => { positions[half] = i; }); }
  const cycles: Array<{ edges: number[]; loop: Point[]; size: number; probe: Point }> = [];
  const cycleByEdge = new Int32Array(edges.length * 2).fill(-1);
  for (let first = 0; first < cycleByEdge.length; first++) {
    if (cycleByEdge[first] !== -1) continue;
    const halves: number[] = [];
    let current = first;
    do {
      if (cycleByEdge[current] !== -1) throw new Error('线稿交点无法形成有效闭合面，原线稿已保留。');
      cycleByEdge[current] = cycles.length; halves.push(current);
      const list = outgoing[end(current)]!;
      current = list[(positions[current ^ 1]! + list.length - 1) % list.length]!;
    } while (current !== first);
    cycles.push({ edges: halves, loop: [], size: 0, probe: points[start(first)]! });
  }
  const faces: Face[] = [], faceByCycle = new Int32Array(cycles.length).fill(-1);
  for (const [id, cycle] of cycles.entries()) {
    
    cycle.edges = cycle.edges.filter(half => cycleByEdge[half ^ 1] !== id);
    cycle.loop = cycle.edges.flatMap(half => {
      const chain = edges[half >>> 1]!.preserved;
      return chain ? half & 1 ? [...chain].reverse().slice(0, -1) : chain.slice(0, -1) : [points[start(half)]!];
    });
    cycle.size = signedArea(cycle.loop);
    if (!cycle.edges.length) continue;
    let longest = 0;
    for (let i = 1; i < cycle.loop.length; i++) if (distance(cycle.loop[i]!, cycle.loop[(i + 1) % cycle.loop.length]!)
      > distance(cycle.loop[longest]!, cycle.loop[(longest + 1) % cycle.loop.length]!)) longest = i;
    const a = cycle.loop[longest]!, b = cycle.loop[(longest + 1) % cycle.loop.length]!, length = distance(a, b);
    const offset = Math.min(1e-5, length * 1e-4);
    cycle.probe = { x: (a.x + b.x) / 2 - (b.y - a.y) / length * offset, y: (a.y + b.y) / 2 + (b.x - a.x) / length * offset };
    if (cycle.size <= EPSILON) continue;
    const source = sourceAt(cycle.probe);
    faceByCycle[id] = faces.length;
    faces.push({ loops: [cycle.loop], edges: [...cycle.edges], size: cycle.size, source, target: source, cells: 0 });
  }
  const index = new PackedRTree(faces.map((face, id) => ({ bounds: pointsBounds(face.loops[0]!), value: id })));
  for (const [id, cycle] of cycles.entries()) {
    if (cycle.size >= -EPSILON) continue;
    const container = index.search({ ...cycle.probe, width: 0, height: 0 })
      .filter(face => pointInLoop(cycle.probe, faces[face]!.loops[0]!))
      .sort((a, b) => faces[a]!.size - faces[b]!.size)[0];
    if (container === undefined) continue;
    faceByCycle[id] = container;
    faces[container]!.loops.push(cycle.loop);
    for (const edge of cycle.edges) faces[container]!.edges.push(edge);
  }
  for (const face of faces) face.size = face.loops.reduce((sum, loop) => sum + signedArea(loop), 0);
  return { faces, edgeFaces: Int32Array.from(cycleByEdge, cycle => faceByCycle[cycle] ?? -1) };
}

function visitFaceCells(map: MapDocument, loops: Point[][], visit: (cell: number) => void): void {
  const size = map.gridSize, width = map.width / size, height = map.height / size;
  const bounds = pointsBounds(loops[0]!);
  const segments = loops.flatMap(loop => loop.map((a, i) => ({ a, b: loop[(i + 1) % loop.length]! })));
  const index = new PackedRTree(segments.map(segment => ({ bounds: pointsBounds([segment.a, segment.b]), value: segment })));
  for (let row = Math.max(0, Math.ceil(bounds.y / size - 0.5)); row < height && (row + 0.5) * size < bounds.y + bounds.height; row++) {
    const y = (row + 0.5) * size, hits: number[] = [];
    for (const { a, b } of index.search({ x: bounds.x, y, width: bounds.width, height: 0 })) {
      if ((a.y > y) !== (b.y > y)) hits.push(a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y));
    }
    hits.sort((a, b) => a - b);
    for (let i = 1; i < hits.length; i += 2) {
      const from = Math.max(0, Math.ceil(hits[i - 1]! / size - 0.5)), to = Math.min(width, Math.ceil(hits[i]! / size - 0.5));
      for (let column = from; column < to; column++) visit(row * width + column);
    }
  }
}

function reserveFaceCell(map: MapDocument, fragments: Face[], faces: Face[], { counts, projected }: CellSupport) {
  const size = map.gridSize, width = map.width / size, height = map.height / size;
  let best: { cell: number; face: Face; donor?: Face; overlap: number } | undefined;
  for (const face of fragments) {
    const candidates = new Set<number>();
    for (const loop of face.loops) for (let i = 0; i < loop.length; i++) {
      const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
      const steps = Math.max(1, Math.ceil((Math.abs(b.x - a.x) + Math.abs(b.y - a.y)) / size));
      for (let step = 0; step <= steps; step++) {
        const x = Math.floor((a.x + (b.x - a.x) * step / steps) / size);
        const y = Math.floor((a.y + (b.y - a.y) * step / steps) / size);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          if (x + dx < 0 || x + dx >= width || y + dy < 0 || y + dy >= height) continue;
          const cell = (y + dy) * width + x + dx;
          candidates.add(cell);
        }
      }
    }
    for (const cell of candidates) {
      const rect = { x: cell % width * size, y: Math.floor(cell / width) * size, width: size, height: size };
      const target = projected.get(cell) ?? map.areaIds[cell]!;
      if (target >= 0 && (counts.get(target) ?? 0) <= 1) continue;
      const overlap = Math.abs(clipPolygonsToRect(face.loops, rect).reduce((sum, loop) => sum + signedArea(loop), 0));
      if (overlap <= EPSILON || overlap <= (best?.overlap ?? 0)) continue;
      const center = { x: rect.x + size / 2, y: rect.y + size / 2 };
      const donor = faces.find(owner => owner.target === target && owner.cells > 0
        && owner.loops.reduce((inside, loop) => pointInLoop(center, loop) ? !inside : inside, false));
      if (donor?.cells === 1) continue;
      best = { cell, face, ...(donor ? { donor } : {}), overlap };
    }
  }
  return best;
}

function pointInLoop(point: Point, loop: readonly Point[]): boolean {
  if (loop.length > 64) {
    let cached = loopRayIndexes.get(loop);
    if (!cached) {
      const bounds = pointsBounds(loop);
      cached = { right: bounds.x + bounds.width, index: new PackedRTree(loop.map((a, i) => {
        const b = loop[(i + 1) % loop.length]!;
        return { bounds: pointsBounds([a, b]), value: { a, b } };
      })) };
      loopRayIndexes.set(loop, cached);
    }
    if (point.x > cached.right) return false;
    let inside = false;
    for (const { a, b } of cached.index.search({ ...point, width: cached.right - point.x, height: 0 })) {
      if ((a.y > point.y) !== (b.y > point.y) && point.x < a.x + (point.y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
    }
    return inside;
  }
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[j]!, b = loop[i]!;
    if ((a.y > point.y) !== (b.y > point.y) && point.x < a.x + (point.y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
  }
  return inside;
}
function touchesShape(shape: MapVectorAreaShape, paths: readonly { points: readonly Point[] }[], touches: (bounds: Rect) => boolean): boolean {
  const loops = shape.loops.filter(loop => touches(pointsBounds(loop)));
  if (!loops.length) return false;
  if (loops.some(loop => loop.some((a, i) => touches(pointsBounds([a, loop[(i + 1) % loop.length]!]))))) return true;
  
  
  return paths.some(path => {
    const point = path.points[0];
    if (!point) return false;
    let inside = false;
    for (const loop of shape.loops) for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const a = loop[j]!, b = loop[i]!;
      if ((a.y > point.y) !== (b.y > point.y) && point.x < a.x + (point.y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
    }
    return inside;
  });
}
function signedArea(loop: readonly Point[]): number {
  if (!loop.length) return 0;
  const origin = loop[0]!;
  let area = 0;
  for (let i = 0; i < loop.length; i++) { const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
    area += (a.x - origin.x) * (b.y - origin.y) - (b.x - origin.x) * (a.y - origin.y); }
  return area / 2;
}
function distance(a: Point, b: Point): number { return Math.hypot(a.x - b.x, a.y - b.y); }
function same(a: Point, b: Point): boolean { return distance(a, b) <= EPSILON; }
function sameX(a: number, b: number): boolean { return Math.abs(a - b) <= EPSILON; }


function sourceLoopJunctions(loop: readonly Point[], junctions: ReadonlySet<string>): Point[] {
  const unique = loop.filter((point, i) => { const before = loop[(i + loop.length - 1) % loop.length]!; return point.x !== before.x || point.y !== before.y; });
  return unique.filter((point, i) => {
    if (junctions.has(`${point.x}:${point.y}`)) return true;
    const before = unique[(i + unique.length - 1) % unique.length]!, after = unique[(i + 1) % unique.length]!;
    const ax = point.x - before.x, ay = point.y - before.y, bx = after.x - point.x, by = after.y - point.y;
    return ax * by - ay * bx !== 0 || ax * bx + ay * by < 0;
  });
}
function intersectsRect(a: Rect, b: Rect): boolean { return a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height; }
function expand(rect: Rect, amount: number): Rect { return { x: rect.x - amount, y: rect.y - amount, width: rect.width + amount * 2, height: rect.height + amount * 2 }; }
function segmentTouchesRect(a: Point, b: Point, rect: Rect): boolean {
  let enter = 0, leave = 1;
  for (const [origin, delta, low, high] of [[a.x, b.x - a.x, rect.x, rect.x + rect.width], [a.y, b.y - a.y, rect.y, rect.y + rect.height]]) {
    if (!delta) { if (origin! < low! || origin! > high!) return false; continue; }
    const first = (low! - origin!) / delta, last = (high! - origin!) / delta;
    enter = Math.max(enter, Math.min(first, last)); leave = Math.min(leave, Math.max(first, last));
    if (enter > leave) return false;
  }
  return true;
}
