import { mapContentLayer, SOURCE_COAST_COMPATIBILITY_VERSION, type MapDocument, type MapVectorBoundary, type MapVectorAreaShape, type Point } from '@wc2/domain';
import { t } from '@wc2/i18n';
import { createExactRasterAreaBoundaryLoops, pointsBounds, smoothSourceCoastTopology } from '@wc2/render-primitives';
import type { SourceFillRegions } from './source-fill-regions';
import type { Rgb } from './types';
import { refineSourceContourCoverage } from './source-contour-coverage';
import { SourceContourIndex } from './source-contour-index';
import { sourceEdgeKey } from './source-edge-key';
import { smoothGeneratedSourceVertices } from './generated-source-boundaries';

export interface SourceContourVertex {
  source: Point;
  fitted: Point;
  neighbors: Set<number>;
  owners: Set<number>;
}
export interface SourceContourEdge { a: number; b: number; owners: number[]; origin?: number | string }
type Vertex = SourceContourVertex;
type Edge = SourceContourEdge;
export interface SourceContourCache {
  fits: Map<number, { a: number; b: number; farA: number; farB: number; first: Rgb; second: Rgb; point: Point }>;
  ridges?: { cell: number; point: Point }[];
  last?: { labels: Int32Array; key: string; boundaries: MapVectorBoundary[]; shapes: MapVectorAreaShape[] };
  flatFills?: Map<string, Uint32Array>;
}

 
export function installSourceContours(map: MapDocument, image: ImageData, source: SourceFillRegions,
  labels: Int32Array, ids: ReadonlyMap<number, number>, cache?: SourceContourCache, immutablePreview = false): void {
  const pixelScale = map.width / image.width;
  const pixelScaleY = map.height / image.height;
  const layer = mapContentLayer(map)!;
  const geometryKey = cache ? JSON.stringify([pixelScale, pixelScaleY, source.palette, source.fillByRegion, source.sourceRegionByRegion,
    Object.values(map.areas).map(area => area.terrain)]) : '';
  const last = cache?.last;
  if (last?.key === geometryKey && last.labels.length === labels.length && labels.every((label, i) => label === last.labels[i])) {
    layer.vectorBoundaries = immutablePreview ? last.boundaries : copyBoundaries(last.boundaries);
    layer.vectorAreaShapes = immutablePreview ? last.shapes : copyShapes(last.shapes);
    layer.sourceCoastVersion = SOURCE_COAST_COMPATIBILITY_VERSION;
    return;
  }
  const sourceMap = { ...map, width: image.width, height: image.height, gridSize: 1,
    areaIds: pixelScale === map.gridSize && pixelScaleY === map.gridSize ? map.areaIds
      : Int16Array.from(labels, label => label < 0 ? -1 : ids.get(label)!) };
  const loops = createExactRasterAreaBoundaryLoops(sourceMap);
  const vertices = new Map<number, Vertex>(), edges = new Map<number | string, Edge>();
  const key = (p: Point) => p.y * (image.width + 1) + p.x;
  const colors = new Map([...ids].map(([label, id]) => [id, source.palette[label]!]));
  const sourceRegions = new Map([...ids].map(([label, id]) => [id, source.sourceRegionByRegion?.[label] ?? label]));
  const flatFills = cache ? cache.flatFills ??= new Map<string, Uint32Array>() : new Map<string, Uint32Array>();
  const flatKeys = new Map<Rgb, Map<Rgb, string>>();
  const flatNeighborhood = (p: Point, radius: number, a: Rgb, b: Rgb): boolean => {
    let bySecond = flatKeys.get(a);
    if (!bySecond) { bySecond = new Map(); flatKeys.set(a, bySecond); }
    let colorKey = bySecond.get(b);
    if (colorKey === undefined) { colorKey = `${a.r}:${a.g}:${a.b}:${b.r}:${b.g}:${b.b}`; bySecond.set(b, colorKey); }
    let integral = flatFills.get(colorKey);
    const stride = image.width + 1;
    if (!integral) {
      if (flatFills.size >= 4 || image.width * image.height > 4 * 1024 * 1024) return false;
      integral = new Uint32Array(stride * (image.height + 1));
      const dr=b.r-a.r, dg=b.g-a.g, db=b.b-a.b, length=dr*dr+dg*dg+db*db;
      for(let y=0;y<image.height;y++){
        let count=0;
        for(let x=0;x<image.width;x++){
          const offset=(y*image.width+x)*4, r=image.data[offset]!-a.r, g=image.data[offset+1]!-a.g, blue=image.data[offset+2]!-a.b;
          const ratio=length<1?0:Math.max(0,Math.min(1,(r*dr+g*dg+blue*db)/length));
          count+=Number((r-ratio*dr)**2+(g-ratio*dg)**2+(blue-ratio*db)**2>8.9);
          integral[(y+1)*stride+x+1]=integral[y*stride+x+1]!+count;
        }
      }
      flatFills.set(colorKey,integral);
    }
    const left=Math.max(0,Math.floor(p.x-radius-.5)),top=Math.max(0,Math.floor(p.y-radius-.5));
    const right=Math.min(image.width,Math.floor(p.x+radius-.5)+2),bottom=Math.min(image.height,Math.floor(p.y+radius-.5)+2);
    
    return integral[bottom*stride+right]! - integral[top*stride+right]!
      - integral[bottom*stride+left]! + integral[top*stride+left]! === 0;
  };
  for (const [areaId, rings] of loops) for (const ring of rings) {
    for (let i = 0; i < ring.points.length; i++) {
      const a = ring.points[i]!, b = ring.points[(i + 1) % ring.points.length]!;
      const ak = key(a), bk = key(b);
      let av = vertices.get(ak);
      if (!av) { av = { source: a, fitted: a, neighbors: new Set<number>(), owners: new Set<number>() }; vertices.set(ak, av); }
      av.neighbors.add(bk); av.owners.add(areaId);
      let bv = vertices.get(bk);
      if (!bv) { bv = { source: b, fitted: b, neighbors: new Set<number>(), owners: new Set<number>() }; vertices.set(bk, bv); }
      bv.neighbors.add(ak); bv.owners.add(areaId);
      const ek = sourceEdgeKey(ak, bk);
      const edge = edges.get(ek) ?? { a: ak, b: bk, owners: [] };
      edge.owners.push(areaId); edges.set(ek, edge);
    }
  }
  const energy = (x: number, y: number, a: Rgb, b: Rgb): number => {
    x = Math.max(0, Math.min(image.width - 1, x - 0.5));
    y = Math.max(0, Math.min(image.height - 1, y - 0.5));
    const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
    const x1 = Math.min(image.width - 1, ix + 1), y1 = Math.min(image.height - 1, iy + 1);
    const p0 = (iy * image.width + ix) * 4, p1 = (iy * image.width + x1) * 4;
    const p2 = (y1 * image.width + ix) * 4, p3 = (y1 * image.width + x1) * 4;
    const w0 = (1 - fx) * (1 - fy), w1 = fx * (1 - fy), w2 = (1 - fx) * fy, w3 = fx * fy;
    const data = image.data;
    const r = ((data[p0]! * w0 + data[p1]! * w1) + data[p2]! * w2) + data[p3]! * w3;
    const g = ((data[p0 + 1]! * w0 + data[p1 + 1]! * w1) + data[p2 + 1]! * w2) + data[p3 + 1]! * w3;
    const blue = ((data[p0 + 2]! * w0 + data[p1 + 2]! * w1) + data[p2 + 2]! * w2) + data[p3 + 2]! * w3;
    const dr = b.r - a.r, dg = b.g - a.g, db = b.b - a.b;
    const length = dr * dr + dg * dg + db * db;
    const ratio = length < 1 ? 0 : Math.max(0, Math.min(1,
      ((r - a.r) * dr + (g - a.g) * dg + (blue - a.b) * db) / length));
    
    return Math.hypot(r - a.r - ratio * dr, g - a.g - ratio * dg, blue - a.b - ratio * db);
  };
  const samples = new Float64Array(21);
  for (const vertex of vertices.values()) {
    const p = vertex.source;
    if (p.x === 0 || p.y === 0 || p.x === image.width || p.y === image.height) continue;
    const neighbors = [...vertex.neighbors].map(k => vertices.get(k)!.source);
    if (neighbors.length !== 2) {
      const owners = [...vertex.owners], first = colors.get(owners[0]!)!, second = colors.get(owners[1]!) ?? first;
      if (new Set(owners.map(id => sourceRegions.get(id))).size < owners.length) continue;
      if (flatNeighborhood(p, 1, first, second)) continue;
      let sum = 0, sx = 0, sy = 0;
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const x = p.x + dx * .25, y = p.y + dy * .25;
        const weight = Math.max(0, energy(x, y, first, second) - 8) ** 2 * Math.exp(-(dx * dx + dy * dy) / 16);
        sum += weight; sx += x * weight; sy += y * weight;
      }
      if (sum > 0) vertex.fitted = { x: sx / sum, y: sy / sum };
      continue;
    }
    const immediateA = neighbors[0]!, immediateB = neighbors[1]!;
    const origin = { x: p.x * 0.5 + (immediateA.x + immediateB.x) * 0.25, y: p.y * 0.5 + (immediateA.y + immediateB.y) * 0.25 };
    if (vertex.owners.size < 2) { vertex.fitted = origin; continue; }
    const ownerIds = [...vertex.owners];
    if (sourceRegions.get(ownerIds[0]!) === sourceRegions.get(ownerIds[1]!)) { vertex.fitted = origin; continue; }
    const extend = (start: number): Point => {
      let previous = key(p), current = start;
      for (let step = 0; step < 2; step++) {
        const v = vertices.get(current)!;
        if (v.neighbors.size !== 2) break;
        const next = [...v.neighbors].find(k => k !== previous)!;
        previous = current; current = next;
      }
      return vertices.get(current)!.source;
    };
    const [ak, bk] = [...vertex.neighbors];
    const a = extend(ak!), b = extend(bk!);
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length === 0) continue;
    const nx = -(b.y - a.y) / length, ny = (b.x - a.x) / length;
    const owners = [...vertex.owners], first = colors.get(owners[0]!)!, second = colors.get(owners[1]!) ?? first;
    const fitKey = key(p), farA = key(a), farB = key(b);
    const cachedFit = cache?.fits.get(fitKey);
    if (cachedFit && cachedFit.a === ak && cachedFit.b === bk && cachedFit.farA === farA && cachedFit.farB === farB
      && cachedFit.first === first && cachedFit.second === second) { vertex.fitted = cachedFit.point; continue; }
    const remember = (point: Point) => {
      if (!cache) return;
      if (cache.fits.size >= 750_000 && !cache.fits.has(fitKey)) cache.fits.delete(cache.fits.keys().next().value!);
      cache.fits.set(fitKey, { a: ak!, b: bk!, farA, farB, first, second, point });
    };
    if (flatNeighborhood(origin, 3.25, first, second)) {
      vertex.fitted = origin;
      remember(origin);
      continue;
    }
    let peak = 0, best = -Infinity;
    for (let step = -10; step <= 10; step++) {
      const offset = step * 0.25;
      const x = origin.x + nx * offset, y = origin.y + ny * offset;
      const weight = (energy(x, y, first, second) * 2
        + energy(x + ny * 0.75, y - nx * 0.75, first, second)
        + energy(x - ny * 0.75, y + nx * 0.75, first, second)) / 4;
      samples[step + 10] = weight;
      const score = weight - Math.abs(offset) * 0.8;
      if (score > best) { best = score; peak = offset; }
    }
    let total = 0, moment = 0;
    for (let step = -10; step <= 10; step++) {
      const offset = step * .25;
      if (Math.abs(offset - peak) > 0.6) continue;
      const weight = Math.max(0, samples[step + 10]! - 3) ** 2;
      total += weight; moment += offset * weight;
    }
    const offset = total > 0 ? moment / total : 0;
    vertex.fitted = { x: origin.x + nx * offset, y: origin.y + ny * offset };
    remember(vertex.fitted);
  }
  const terrain=(x:number,y:number)=>{const id=sourceMap.areaIds[y*image.width+x]!;return id<0?undefined:map.areas[id]?.terrain;};
  for(const v of vertices.values()){
    let narrow=false;const {x,y}=v.source;
    for(let cy=Math.max(0,y-1);cy<=Math.min(image.height-1,y);cy++)for(let cx=Math.max(0,x-1);cx<=Math.min(image.width-1,x);cx++){
      if(cx===0||cy===0||cx+1>=image.width||cy+1>=image.height)continue;
      const kind=terrain(cx,cy);if(!kind)continue;
      narrow||=[terrain(cx-1,cy),terrain(cx+1,cy),terrain(cx,cy-1),terrain(cx,cy+1)].filter(t=>t===kind).length<=2;
    }
    if(narrow){const dx=v.fitted.x-x,dy=v.fitted.y-y,factor=.2/Math.max(.2,Math.abs(dx),Math.abs(dy));v.fitted={x:x+dx*factor,y:y+dy*factor};}
  }
  constrainSourceGraph(vertices, [...edges.values()]);
  const runs = refineSourceContourCoverage(image, source, vertices, edges,
    new Map([...ids].map(([label, id]) => [id, source.fillByRegion[label]!])), constrainSourceGraph, cache, sourceRegions);
  const originals = new Map([...vertices].map(([key, v]) => [key, v.source]));
  for (const v of vertices.values()) v.source = v.fitted;
  const generated = smoothGeneratedSourceVertices(vertices, sourceRegions);
  if (generated.size) constrainSourceGraph(vertices, [...edges.values()], generated, generated);
  for (const [key, v] of vertices) v.source = originals.get(key)!;
  const point = (k: number): Point => {
    const p = vertices.get(k)!.fitted;
    return { x: p.x * pixelScale, y: p.y * pixelScaleY };
  };
  layer.vectorAreaShapes = [];
  for (const [areaId, rings] of loops) {
    const shape: MapVectorAreaShape = { areaId, loops: [] };
    for (const ring of rings) {
      const points: Point[] = [];
      for (let i = 0; i < ring.points.length; i++) {
        const a = key(ring.points[i]!), b = key(ring.points[(i + 1) % ring.points.length]!);
        const run = runs.get(sourceEdgeKey(a, b))!;
        if (run[0] === a) for (let j = 0; j + 1 < run.length; j++) points.push(point(run[j]!));
        else for (let j = run.length - 1; j > 0; j--) points.push(point(run[j]!));
      }
      shape.loops.push(points);
    }
    layer.vectorAreaShapes.push(shape);
  }

  const groups = new Map<string, Edge[]>();
  for (const edge of edges.values()) {
    if (edge.owners.length === 1) {
      const a = vertices.get(edge.a)!.source, b = vertices.get(edge.b)!.source;
      if (a.x === b.x && (a.x === 0 || a.x === image.width)
        || a.y === b.y && (a.y === 0 || a.y === image.height)) continue;
      edge.owners.push(-1);
    }
    edge.owners.sort((a, b) => a - b);
    const pair = edge.owners.join(':');
    const group = groups.get(pair) ?? []; group.push(edge); groups.set(pair, group);
  }
  layer.vectorBoundaries = [];
  for (const group of groups.values()) {
    const incident = new Map<number, number[]>();
    group.forEach((edge, index) => {
      for (const k of [edge.a, edge.b]) {
        const list = incident.get(k) ?? []; list.push(index); incident.set(k, list);
      }
    });
    const used = new Set<number>();
    const trace = (index: number, start: number): void => {
      const keys = [start]; let current = start;
      while (!used.has(index)) {
        used.add(index);
        const edge = group[index]!;
        current = edge.a === current ? edge.b : edge.a;
        keys.push(current);
        if (current === start || vertices.get(current)!.neighbors.size !== 2) break;
        const next = (incident.get(current) ?? []).find(i => !used.has(i));
        if (next === undefined) break;
        index = next;
      }
      const closed = current === start;
      if (closed) keys.pop();
      const points = keys.map(point), [areaA, areaB] = group[index]!.owners as [number, number];
      const coast = map.areas[areaA]?.terrain !== map.areas[areaB]?.terrain;
      layer.vectorBoundaries.push({ id: `${coast ? 'source-coast:' : 'raster-outline:source:'}${layer.vectorBoundaries.length}`,
        areaA, areaB, points, bounds: pointsBounds(points), closed });
    };
    group.forEach((edge, index) => {
      if (used.has(index)) return;
      const start = [edge.a, edge.b].find(k => vertices.get(k)!.neighbors.size !== 2 || incident.get(k)!.length !== 2);
      if (start !== undefined) trace(index, start);
    });
    group.forEach((edge, index) => { if (!used.has(index)) trace(index, edge.a); });
  }
  const smoothedCoast=smoothSourceCoastTopology(layer,map,Math.min(pixelScale,pixelScaleY));
  layer.vectorBoundaries=smoothedCoast.vectorBoundaries;layer.vectorAreaShapes=smoothedCoast.vectorAreaShapes;
  if (cache) cache.last = { labels, key: geometryKey,
    boundaries: immutablePreview ? layer.vectorBoundaries : copyBoundaries(layer.vectorBoundaries),
    shapes: immutablePreview ? layer.vectorAreaShapes : copyShapes(layer.vectorAreaShapes) };
  layer.sourceCoastVersion = SOURCE_COAST_COMPATIBILITY_VERSION;
}

function copyBoundaries(boundaries: readonly MapVectorBoundary[]): MapVectorBoundary[] {
  return boundaries.map(boundary => ({ ...boundary, bounds: { ...boundary.bounds },
    points: boundary.points.map(point => ({ x: point.x, y: point.y })) }));
}

function copyShapes(shapes: readonly MapVectorAreaShape[]): MapVectorAreaShape[] {
  return shapes.map(shape => ({ areaId: shape.areaId,
    loops: shape.loops.map(loop => loop.map(point => ({ x: point.x, y: point.y }))) }));
}

function constrainSourceGraph(vertices: Map<number, Vertex>, edges: Edge[], changed?: ReadonlySet<number>, movable?: ReadonlySet<number>): void {
  const cross = (a: Point, b: Point, p: Point) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  const cornerCosine = (a: Point, center: Point, b: Point) => {
    const ax = a.x - center.x, ay = a.y - center.y, bx = b.x - center.x, by = b.y - center.y;
    return (ax * bx + ay * by) / Math.max(1e-9, Math.hypot(ax, ay) * Math.hypot(bx, by));
  };
  const entries = edges.map((edge, index) => {
    const a = vertices.get(edge.a)!, b = vertices.get(edge.b)!;
    
    return { bounds: pointsBounds([a.source, a.fitted, b.source, b.fitted]), value: { edge, index, a, b } };
  });
  const index = new SourceContourIndex(entries);
  const pairs: [typeof entries[number]['value'], typeof entries[number]['value']][] = [];
  const changesEdge = (edge: Edge) => !changed || changed.has(edge.a) || changed.has(edge.b);
  for (const entry of entries) {
    const left = entry.value, e = left.edge;
    if (!changesEdge(e)) continue;
    for (const right of index.search(entry.bounds)) {
      const f = right.edge;
      if (right.index <= left.index && changesEdge(f) || e.a === f.a || e.a === f.b || e.b === f.a || e.b === f.b) continue;
      pairs.push([left, right]);
    }
  }
  const corners: { key: number; vertex: Vertex; left: Vertex; right: Vertex; leftKey: number; rightKey: number; sourceCross: number; constrainAngle: boolean }[] = [];
  for (const [key, vertex] of vertices) {
    const neighbors = [...vertex.neighbors];
    for (let a = 0; a < neighbors.length; a++) for (let b = a + 1; b < neighbors.length; b++) {
      const leftKey = neighbors[a]!, rightKey = neighbors[b]!;
      const left = vertices.get(leftKey)!, right = vertices.get(rightKey)!;
      const sourceCross = movable?.has(key) && neighbors.length === 2 ? 0 : cross(vertex.source, left.source, right.source);
      const constrainAngle = cornerCosine(left.source, vertex.source, right.source) < .25;
      if (constrainAngle || Math.abs(sourceCross) > 1e-12) corners.push({ key, vertex, left, right, leftKey, rightKey, sourceCross, constrainAngle });
    }
  }
  let moved: ReadonlySet<number> | null = changed ?? null;
  
  
  for (let pass = 0; pass < vertices.size + 6; pass++) {
    const constrained = new Set<number>();
    for (const { key, vertex, left, right, leftKey, rightKey, sourceCross, constrainAngle } of corners) {
      if (moved && !moved.has(key) && !moved.has(leftKey) && !moved.has(rightKey)) continue;
      
      if (constrainAngle && cornerCosine(left.fitted, vertex.fitted, right.fitted) > .5
        || sourceCross * cross(vertex.fitted, left.fitted, right.fitted) < -1e-12) {
        constrained.add(key); constrained.add(leftKey); constrained.add(rightKey);
      }
    }
    for (const entry of entries) {
      const { edge, a, b } = entry.value;
      if (moved && !moved.has(edge.a) && !moved.has(edge.b)) continue;
      if (Math.hypot(a.fitted.x - b.fitted.x, a.fitted.y - b.fitted.y) < 0.02) {
        constrained.add(edge.a); constrained.add(edge.b);
      }
    }
    for (const [left, right] of pairs) {
      const e = left.edge, f = right.edge;
      if (moved && !moved.has(e.a) && !moved.has(e.b) && !moved.has(f.a) && !moved.has(f.b)) continue;
      const a = left.a.fitted, b = left.b.fitted, c = right.a.fitted, d = right.b.fitted;
      if (cross(a, b, c) * cross(a, b, d) >= -1e-12 || cross(c, d, a) * cross(c, d, b) >= -1e-12) continue;
      constrained.add(e.a); constrained.add(e.b); constrained.add(f.a); constrained.add(f.b);
    }
    if (!constrained.size) return;
    
    const corrected = new Set<number>();
    for (const key of constrained) {
      if (movable && !movable.has(key)) continue;
      const v = vertices.get(key)!;
      if (v.fitted.x === v.source.x && v.fitted.y === v.source.y) continue;
      v.fitted = pass < 6
        ? { x: (v.fitted.x + v.source.x) / 2, y: (v.fitted.y + v.source.y) / 2 }
        : v.source;
      corrected.add(key);
    }
    if (!corrected.size) break;
    moved = corrected;
  }
  throw new Error(t('error.imageStrictInvariant'));
}
