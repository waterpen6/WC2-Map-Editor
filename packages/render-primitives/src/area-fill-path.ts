import { mapContentLayer, type MapDocument, type MapVectorAreaShape, type Point, type Rect } from "@wc2/domain";
import { createSmoothedAreaBoundaryLoops, createRasterAreaBoundaryLoopFactory,
  type AreaBoundaryLoop } from "./area-boundaries";
import { createPathFromPolylines, createTerrainCoastlinePolylines } from "./coastline-geometry";
import { createTerrainClipPaths, type TerrainClipPaths } from "./terrain-clips";

export interface NativeAreaPointCorrection { from: Point; to: Point }
export interface NativeAreaFillGeometry {
  points: NativeAreaPointCorrection[];
  edges: Array<{ areaId: number; start: Point; end: Point; points: Point[] }>;
  areaIds: number[];
  bounds?: Array<{ areaId: number; bounds: Rect }>;
  terrain?: { bounds: Rect; original: Point[][]; land: Point[][] };
}
interface NativeFillCache {
  areas: MapDocument['areas'];
  ids: Int16Array;
  layers: MapDocument['visualLayers'];
  source: MapDocument['nativeVisuals'];
  revision: number;
  areaRevisions: Map<number, number>;
  points: Map<string, Point>;
  edges: Map<string, Point[]>;
  areaIds: Set<number>;
  bounds: Map<number, Rect>;
  terrain: Map<string, NonNullable<NativeAreaFillGeometry['terrain']>>;
  baseLand: Path2D | null;
  terrainPaths: TerrainClipPaths | null;
}
const nativePoints = new WeakMap<MapDocument, NativeFillCache>();
let nativeRevision = 0;
const pointKey = (p: Point) => `${Math.round(p.x * 1e5)}:${Math.round(p.y * 1e5)}`;
const edgeKey = (a: Point, b: Point) => `${pointKey(a)}>${pointKey(b)}`;
function currentPoints(map: MapDocument) {
  const value = nativePoints.get(map);
  return value?.areas === map.areas && value.ids === map.areaIds && value.layers === map.visualLayers
    && value.source === map.nativeVisuals ? value : undefined;
}
export function nativeAreaFillRevision(map: MapDocument): number { return currentPoints(map)?.revision ?? 0; }
export function nativeAreaFillAreaRevision(map: MapDocument, areaId: number): number {
  return currentPoints(map)?.areaRevisions.get(areaId) ?? 0;
}
export function hasNativeAreaFillGeometry(map: MapDocument, areaId: number): boolean {
  return currentPoints(map)?.areaIds.has(areaId) ?? false;
}
export function clearNativeAreaFillGeometry(map: MapDocument): void { nativePoints.delete(map); }
export function nativeAreaFillBounds(map: MapDocument, areaId: number): Rect {
  return currentPoints(map)?.bounds.get(areaId) ?? map.areas[areaId]!.bounds;
}


export function nativeTerrainClipPathsForRegion(map: MapDocument, bounds: Rect): TerrainClipPaths | null {
  const value = currentPoints(map);
  if (!value?.terrain.size) return null;
  const first = map.wrapX ? Math.floor(bounds.x / map.width) : 0;
  const last = map.wrapX ? Math.ceil((bounds.x + bounds.width) / map.width) - 1 : 0;
  const land = new Path2D(), seen = new Set<string>();
  for (let wrap = first; wrap <= last; wrap++) {
    const left = Math.max(0, bounds.x - wrap * map.width), right = Math.min(map.width, bounds.x + bounds.width - wrap * map.width);
    const top = Math.max(0, bounds.y), bottom = Math.min(map.height, bounds.y + bounds.height);
    for (let y = Math.floor(top / 500) * 500; y < bottom; y += 500) for (let x = Math.floor(left / 500) * 500; x < right; x += 500) {
      const width = Math.min(500, map.width - x), height = Math.min(500, map.height - y);
      const key = `${x}:${y}:${width}:${height}`;
      const tile = value.terrain.get(key);
      if (!tile) return null;
      if (seen.has(key)) continue;
      seen.add(key);
      
      
      for (const points of tile.land) {
        if (points.length < 3) continue;
        land.moveTo(points[0]!.x, points[0]!.y);
        for (const point of points.slice(1)) land.lineTo(point.x, point.y);
        land.closePath();
      }
    }
  }
  return seen.size ? createTerrainClipPaths(map, land) : null;
}
export function nativeTerrainClipPaths(map: MapDocument, _createBase?: () => Path2D): TerrainClipPaths | null {
  const value = currentPoints(map);
  if (!value?.terrain.size) return null;
  if (value.terrainPaths) return value.terrainPaths;
  const completed = nativeTerrainClipPathsForRegion(map, { x: 0, y: 0, width: map.width, height: map.height });
  if (completed) return value.terrainPaths = completed;
  
  
  value.baseLand ??= createPathFromPolylines(createTerrainCoastlinePolylines(map));
  const land = new Path2D(value.baseLand);
  for (const tile of value.terrain.values()) {
    
    for (const loops of [tile.original, tile.land]) for (const points of loops) {
      if (points.length < 3) continue;
      land.moveTo(points[0]!.x, points[0]!.y);
      for (const point of points.slice(1)) land.lineTo(point.x, point.y);
      land.closePath();
    }
  }
  return value.terrainPaths = createTerrainClipPaths(map, land);
}
export function installNativeAreaFillGeometry(map: MapDocument, geometry: NativeAreaFillGeometry): boolean {
  if (!geometry.areaIds.length && !geometry.terrain) return false;
  let value = currentPoints(map);
  if (!value) {
    value = { areas: map.areas, ids: map.areaIds, layers: map.visualLayers, source: map.nativeVisuals,
      revision: 0, areaRevisions: new Map(), points: new Map(), edges: new Map(), areaIds: new Set(), bounds: new Map(),
      terrain: new Map(), baseLand: null, terrainPaths: null };
    nativePoints.set(map, value);
  }
  let changed = false;
  for (const { areaId, bounds } of geometry.bounds ?? []) {
    if (!map.areas[areaId]) continue;
    const previous = value.bounds.get(areaId) ?? map.areas[areaId]!.bounds;
    const x = Math.min(previous.x, bounds.x), y = Math.min(previous.y, bounds.y);
    value.bounds.set(areaId, { x, y, width: Math.max(previous.x + previous.width, bounds.x + bounds.width) - x,
      height: Math.max(previous.y + previous.height, bounds.y + bounds.height) - y });
    changed = true;
  }
  if (geometry.terrain) {
    const { bounds } = geometry.terrain;
    value.terrain.set(`${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}`, geometry.terrain);
    value.terrainPaths = null;
    changed = true;
  }
  for (const { from, to } of geometry.points) {
    const key = pointKey(from), previous = value.points.get(key);
    if (previous && Math.abs(previous.x-to.x)<1e-5 && Math.abs(previous.y-to.y)<1e-5) continue;
    value.points.set(key, to); changed = true;
  }
  for (const { areaId, start, end, points } of geometry.edges) {
    const bounds = value.bounds.get(areaId) ?? map.areas[areaId]!.bounds;
    let left = bounds.x, top = bounds.y, right = left + bounds.width, bottom = top + bounds.height;
    for (const point of points) {
      left = Math.min(left, point.x); top = Math.min(top, point.y);
      right = Math.max(right, point.x); bottom = Math.max(bottom, point.y);
    }
    value.bounds.set(areaId, { x: left, y: top, width: right - left, height: bottom - top });
    const key = edgeKey(start, end), previous = value.edges.get(key);
    if (previous?.length === points.length && previous.every((point, i) => pointKey(point) === pointKey(points[i]!))) continue;
    value.edges.set(key, points);
    value.edges.set(edgeKey(end, start), [...points].reverse());
    changed = true;
  }
  for (const id of geometry.areaIds) if (!value.areaIds.has(id)) { value.areaIds.add(id); changed = true; }
  if (changed) {
    value.revision = ++nativeRevision;
    const affected = new Set(geometry.areaIds);
    for (const { areaId } of geometry.edges) affected.add(areaId);
    
    
    const points = geometry.points.map(point => point.from);
    if (points.length) {
      let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
      for (const point of points) { left=Math.min(left,point.x); top=Math.min(top,point.y); right=Math.max(right,point.x); bottom=Math.max(bottom,point.y); }
      const padding = map.gridSize * 6;
      for (const area of Object.values(map.areas)) {
        const b=value.bounds.get(area.id) ?? area.bounds;
        if (b.x <= right+padding && b.x+b.width >= left-padding && b.y <= bottom+padding && b.y+b.height >= top-padding) affected.add(area.id);
      }
    }
    for (const id of affected) value.areaRevisions.set(id, value.revision);
  }
  return changed;
}

 
export function createAreaFillPath(map: MapDocument, areaId: number): Path2D | null {
  const loops = createSmoothedAreaBoundaryLoops(map, 2, [areaId]).get(areaId);
  return createAreaFillPathFromLoops(loops, map);
}

 
export function createAreaFillPathFactory(
  map: MapDocument,
  coastline?: Parameters<typeof createRasterAreaBoundaryLoopFactory>[2],
  preparedRasterLoops?: ReadonlyMap<number, AreaBoundaryLoop[]>
): {
  (areaId: number): Path2D | null;
  bounds(areaId: number): Rect | null;
} {
  const shapes = new Map<number, MapVectorAreaShape[]>();
  for (const shape of mapContentLayer(map)?.vectorAreaShapes ?? []) {
    const group = shapes.get(shape.areaId);
    if (group) group.push(shape);
    else shapes.set(shape.areaId, [shape]);
  }
  let rasterLoops: ReturnType<typeof createRasterAreaBoundaryLoopFactory> | undefined;
  const recent = new Map<number, { loops: AreaBoundaryLoop[] | undefined; bounds: Rect; path?: Path2D | null; revision?: number }>();
  const geometry = (areaId: number) => {
    const cached = recent.get(areaId);
    if (cached) return cached;
    const area = map.areas[areaId];
    if (!area) return null;
    let loops: AreaBoundaryLoop[] | undefined;
    for (const shape of shapes.get(areaId) ?? []) {
      
      
      const candidate = shape.loops.filter(points => points.length >= 3).map(points => ({ points, closed: true as const }));
      if (candidate.length > 0) {
        loops ??= [];
        loops.push(...candidate);
      }
    }
    loops ??= preparedRasterLoops?.get(areaId)
      ?? (rasterLoops ??= createRasterAreaBoundaryLoopFactory(map, 2, coastline))(areaId);
    const source = nativeAreaFillBounds(map, areaId);
    let left = source.x, top = source.y, right = left + source.width, bottom = top + source.height;
    const center = area.bounds.x + area.bounds.width / 2;
    for (const loop of loops ?? []) for (const point of loop.points) {
      const x = map.wrapX ? point.x + Math.round((center - point.x) / map.width) * map.width : point.x;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, point.y); bottom = Math.max(bottom, point.y);
    }
    const value: { loops: AreaBoundaryLoop[] | undefined; bounds: Rect; path?: Path2D | null; revision?: number } =
      { loops, bounds: { x: left, y: top, width: right - left, height: bottom - top } };
    recent.set(areaId, value);
    if (recent.size > 64) recent.delete(recent.keys().next().value!);
    return value;
  };
  const path = (areaId: number): Path2D | null => {
    const value = geometry(areaId);
    if (!value) return null;
    const revision = nativeAreaFillAreaRevision(map, areaId);
    if (value.path === undefined || value.revision !== revision) {
      value.path = createAreaFillPathFromLoops(value.loops, map);
      value.revision = revision;
    }
    return value.path;
  };
  return Object.assign(path, { bounds: (areaId: number) => geometry(areaId)?.bounds ?? null });
}

const loopFillPaths = new WeakMap<readonly Point[], Path2D>();

 
export async function prepareAreaFillPaths(shapes: readonly MapVectorAreaShape[],
  options: { includeSmall?: boolean; isCurrent?: () => boolean } = {}): Promise<void> {
  let started = performance.now(), count = 0;
  for (const shape of shapes) for (const points of shape.loops) {
    if (!options.includeSmall && points.length < 2048 && shape.loops.length < 64 || loopFillPaths.has(points)) continue;
    const path = new Path2D();
    path.moveTo(points[0]!.x, points[0]!.y);
    for (let i = 1; i < points.length; i++) {
      path.lineTo(points[i]!.x, points[i]!.y);
      if ((++count & 1023) === 0 && performance.now() - started > 4) {
        await new Promise(resolve => setTimeout(resolve, 0));
        if (options.isCurrent && !options.isCurrent()) return;
        started = performance.now();
      }
    }
    path.closePath();
    loopFillPaths.set(points, path);
    if (performance.now() - started > 4) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (options.isCurrent && !options.isCurrent()) return;
      started = performance.now();
    }
  }
}

export function createAreaFillPathFromLoops(loops: readonly AreaBoundaryLoop[] | undefined, map: MapDocument): Path2D | null {
  if (!loops?.length) return null;
  const path = new Path2D();
  const geometry = currentPoints(map);
  if (!geometry) {
    for (const loop of loops) {
      if (loop.points.length < 3) continue;
      let outline = loopFillPaths.get(loop.points);
      if (!outline) {
        outline = new Path2D(`M${loop.points.map(point => `${point.x} ${point.y}`).join('L')}Z`);
        loopFillPaths.set(loop.points, outline);
      }
      path.addPath(outline);
    }
    return path;
  }
  const corrections = geometry?.points;
  const adjusted = (p: Point): Point => corrections?.get(pointKey(p)) ?? p;
  for (const loop of loops) {
    if (loop.points.length < 3) continue;
    const start = adjusted(loop.points[0]!);
    path.moveTo(start.x, start.y);
    for (let index = 0; index < loop.points.length; index++) {
      const from = loop.points[index]!, to = loop.points[(index + 1) % loop.points.length]!;
      const edge = geometry?.edges.get(edgeKey(from, to));
      if (edge) for (const point of edge.slice(1, -1)) path.lineTo(point.x, point.y);
      const point = adjusted(to);
      path.lineTo(point.x, point.y);
    }
    path.closePath();
  }
  return path;
}
