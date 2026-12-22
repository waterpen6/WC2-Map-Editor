import {
  type MapArea,
  type MapDocument,
  type RasterChange,
  type RasterChangeCollection,
  type Rect
} from "./types";
import { createArea } from "./defaults";

interface AreaExtent {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  count: number;
}

interface WeightedAdjacencyEdge {
  left: number;
  right: number;
  weight: number;
}

interface TopologyCache {
  extents: Map<number, AreaExtent>;
  adjacencyEdges: Map<string, WeightedAdjacencyEdge>;
}

export interface AreaGeometrySnapshot {
  width: number;
  height: number;
  gridSize: number;
  wrapX: boolean;
  extents: Array<[number, AreaExtent]>;
  adjacencyEdges: Array<[string, WeightedAdjacencyEdge]>;
}

const topologyCaches = new WeakMap<MapDocument, TopologyCache>();
const MAX_INCREMENTAL_CHANGE_RATIO = 0.08;
const TOPOLOGY_PRIME_CHUNK_CELLS = 128 * 1024;

function wrappedColumnSpan(columns: ReadonlySet<number>, columnCount: number): { start: number; length: number } {
  const ordered = [...columns].sort((left, right) => left - right);
  if (ordered.length === 0) return { start: 0, length: 0 };
  let largestGap = -1;
  let start = ordered[0]!;
  for (let index = 0; index < ordered.length; index += 1) {
    const current = ordered[index]!;
    const next = ordered[(index + 1) % ordered.length]!;
    const gap = (next - current - 1 + columnCount) % columnCount;
    if (gap > largestGap) {
      largestGap = gap;
      start = next;
    }
  }
  return { start, length: columnCount - largestGap };
}

export function edgeKey(left: number, right: number): string {
  return left < right ? `${left}:${right}` : `${right}:${left}`;
}

export function gridDimensions(map: Pick<MapDocument, "width" | "height" | "gridSize">): { width: number; height: number } {
  return {
    width: Math.floor(map.width / map.gridSize),
    height: Math.floor(map.height / map.gridSize)
  };
}

export function buildAdjacency(
  areaIds: Int16Array,
  width: number,
  height: number,
  wrapX = true
): Record<number, number[]> {
  const areaSet = new Set<number>();
  const edges = new Map<string, WeightedAdjacencyEdge>();

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const current = areaIds[index] ?? -1;
      if (current >= 0) areaSet.add(current);
      if (x + 1 < width) addAdjacencyEdge(edges, current, areaIds[index + 1] ?? -1);
      if (y + 1 < height) addAdjacencyEdge(edges, current, areaIds[index + width] ?? -1);
    }
    if (wrapX && width > 1) {
      addAdjacencyEdge(edges, areaIds[y * width] ?? -1, areaIds[y * width + width - 1] ?? -1);
    }
  }

  return finalizeAdjacency(areaSet, edges);
}

function addAdjacencyEdge(
  edges: Map<string, WeightedAdjacencyEdge>,
  source: number,
  target: number
): void {
  if (source < 0 || target < 0 || source === target) return;
  const left = Math.min(source, target);
  const right = Math.max(source, target);
  const key = edgeKey(left, right);
  const current = edges.get(key);
  if (current) current.weight += 1;
  else edges.set(key, { left, right, weight: 1 });
}

function adjustAdjacencyEdge(
  edges: Map<string, WeightedAdjacencyEdge>,
  source: number,
  target: number,
  delta: number
): void {
  if (source < 0 || target < 0 || source === target || delta === 0) return;
  const left = Math.min(source, target);
  const right = Math.max(source, target);
  const key = edgeKey(left, right);
  const weight = (edges.get(key)?.weight ?? 0) + delta;
  if (weight <= 0) edges.delete(key);
  else edges.set(key, { left, right, weight });
}

function finalizeAdjacency(
  areaSet: ReadonlySet<number>,
  edges: ReadonlyMap<string, WeightedAdjacencyEdge>
): Record<number, number[]> {
  const selected = new Map<number, number[]>();
  for (const id of areaSet) selected.set(id, []);
  for (const edge of edges.values()) {
    const left = selected.get(edge.left)!;
    const right = selected.get(edge.right)!;
    left.push(edge.right);
    right.push(edge.left);
  }

  const result: Record<number, number[]> = {};
  for (const [id, neighbors] of selected) result[id] = neighbors.sort((left, right) => left - right);
  return result;
}

 
export function physicalAreaAdjacency(map: MapDocument): Record<number, number[]> {
  const cache = topologyCaches.get(map);
  return cache ? finalizeAdjacency(new Set(cache.extents.keys()), cache.adjacencyEdges)
    : buildAdjacency(map.areaIds, map.width / map.gridSize, map.height / map.gridSize, map.wrapX);
}

export function recomputeAreaGeometry(map: MapDocument): void {
  recomputeAreaGeometryInternal(map);
}

 
export function nonContactAdjacency(map: MapDocument): MapDocument["adjacency"] {
  const steps = nonContactAdjacencySteps(map);
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}

export function* nonContactAdjacencySteps(map: MapDocument): Generator<void, MapDocument["adjacency"]> {
  const contacts = topologyCaches.get(map)?.adjacencyEdges;
  const code = (a: number, b: number): number => Math.min(a, b) * 32768 + Math.max(a, b);
  const candidates = new Set<number>();
  let processed = 0;
  for (const [id, neighbors] of Object.entries(map.adjacency)) {
    for (const neighbor of neighbors) {
      if (!contacts?.has(edgeKey(Number(id), neighbor))) candidates.add(code(Number(id), neighbor));
    }
    if (++processed % 512 === 0) yield;
  }
  if (!contacts && candidates.size) {
    const grid = gridDimensions(map);
    const remove = (a: number, b: number) => { if (a >= 0 && b >= 0 && a !== b) candidates.delete(code(a, b)); };
    for (let y = 0; y < grid.height; y += 1) {
      const row = y * grid.width;
      for (let x = 0; x < grid.width;) {
        const start = x, id = map.areaIds[row + x]!;
        while (++x < grid.width && map.areaIds[row + x] === id) {   }
        if (x < grid.width) remove(id, map.areaIds[row + x]!);
        if (y + 1 >= grid.height) continue;
        for (let below = start; below < x;) {
          const neighbor = map.areaIds[row + grid.width + below]!;
          remove(id, neighbor);
          while (++below < x && map.areaIds[row + grid.width + below] === neighbor) {   }
        }
      }
      if (map.wrapX && grid.width > 1) {
        remove(map.areaIds[y * grid.width] ?? -1,
          map.areaIds[(y + 1) * grid.width - 1] ?? -1);
      }
      if (y % 8 === 7) yield;
    }
  }
  const result: MapDocument["adjacency"] = {};
  for (const [idText, neighbors] of Object.entries(map.adjacency)) {
    const id = Number(idText);
    const retained = neighbors.filter(neighbor => candidates.has(code(id, neighbor)));
    if (retained.length) result[id] = retained;
    if (++processed % 512 === 0) yield;
  }
  return result;
}

 
export function restoreNonContactPassages(
  map: MapDocument,
  adjacency: MapDocument["adjacency"],
  rules: Pick<MapDocument, "blockedEdges" | "oneWayEdges">
): void {
  for (const [idText, neighbors] of Object.entries(adjacency)) {
    const id = Number(idText);
    if (!map.areas[id]) continue;
    map.adjacency[id] = [...new Set([
      ...(map.adjacency[id] ?? []), ...neighbors.filter(neighbor => Boolean(map.areas[neighbor]))
    ])].sort((left, right) => left - right);
  }
  map.blockedEdges = rules.blockedEdges.filter(key => {
    const [left, right] = key.split(":").map(Number);
    return map.adjacency[left!]?.includes(right!);
  });
  map.oneWayEdges = rules.oneWayEdges?.filter(edge => map.adjacency[edge.from]?.includes(edge.to))
    .map(edge => ({ ...edge }));
}

export function remapAreaIdsAndRecomputeGeometry(
  map: MapDocument,
  remap: ReadonlyMap<number, number>
): void {
  recomputeAreaGeometryInternal(map, remap);
}

function recomputeAreaGeometryInternal(
  map: MapDocument,
  remap?: ReadonlyMap<number, number>
): void {
  const grid = gridDimensions(map);
  const extents = new Map<number, AreaExtent>();
  const adjacencyEdges = new Map<string, WeightedAdjacencyEdge>();
  const previous = remap ? topologyCaches.get(map) : undefined;
  if (remap) {
    const lookup = new Int16Array(32768).fill(-1);
    for (const [source, target] of remap) lookup[source] = target;
    for (let index = 0; index < map.areaIds.length; index += 1) {
      const source = map.areaIds[index]!;
      map.areaIds[index] = source < 0 ? -1 : lookup[source]!;
    }
  }
  if (previous && remap) {
    for (const [source, extent] of previous.extents) {
      const id = remap.get(source);
      if (id === undefined || id < 0) continue;
      const current = extents.get(id);
      if (!current) extents.set(id, { ...extent });
      else {
        current.minX = Math.min(current.minX, extent.minX); current.maxX = Math.max(current.maxX, extent.maxX);
        current.minY = Math.min(current.minY, extent.minY); current.maxY = Math.max(current.maxY, extent.maxY);
        current.count += extent.count;
      }
    }
    for (const edge of previous.adjacencyEdges.values()) {
      adjustAdjacencyEdge(adjacencyEdges, remap.get(edge.left) ?? -1, remap.get(edge.right) ?? -1, edge.weight);
    }
  } else for (let y = 0; y < grid.height; y += 1) {
    collectGeometryRow(map.areaIds, grid.width, grid.height, y, map.wrapX, extents, adjacencyEdges);
  }

  const wrappedColumns = new Map<number, Set<number>>();
  if (map.wrapX) {
    for (const [id, extent] of extents) {
      if (extent.minX === 0 && extent.maxX === grid.width - 1) wrappedColumns.set(id, new Set<number>());
    }
    if (wrappedColumns.size > 0) {
      for (let index = 0; index < map.areaIds.length; index += 1) {
        const columns = wrappedColumns.get(map.areaIds[index] ?? -1);
        if (columns) columns.add(index % grid.width);
      }
    }
  }

  const nextAreas: Record<number, MapArea> = {};
  const originsByTarget = new Map<number, Set<number>>();
  const xmlOriginsByTarget = new Map<number, Set<number>>();
  if (remap) {
    const changedTargets = new Set<number>();
    for (const [source, target] of remap) if (source !== target) changedTargets.add(target);
    for (const [source, target] of remap) {
      if (!changedTargets.has(target)) continue;
      const origins = originsByTarget.get(target) ?? new Set<number>();
      for (const origin of map.areas[source]?.sourceAreaIds ?? []) origins.add(origin);
      originsByTarget.set(target, origins);
      const xmlOrigins = xmlOriginsByTarget.get(target) ?? new Set<number>();
      for (const origin of map.areas[source]?.sourceXmlIds ?? []) xmlOrigins.add(origin);
      xmlOriginsByTarget.set(target, xmlOrigins);
    }
  }
  for (const [id, extent] of extents.entries()) {
    const wrapped = wrappedColumns.get(id);
    const horizontal = wrapped
      ? wrappedColumnSpan(wrapped, grid.width)
      : { start: extent.minX, length: extent.maxX - extent.minX + 1 };
    const bounds: Rect = {
      x: horizontal.start * map.gridSize,
      y: extent.minY * map.gridSize,
      width: horizontal.length * map.gridSize,
      height: (extent.maxY - extent.minY + 1) * map.gridSize
    };
    const centerX = bounds.x + bounds.width / 2;
    const center = {
      x: map.wrapX ? centerX % map.width : centerX,
      y: bounds.y + bounds.height / 2
    };
    const existing = map.areas[id];
    nextAreas[id] = existing
      ? { ...existing, bounds }
      : { ...createArea(id, center), bounds };
    if (originsByTarget.has(id)) nextAreas[id]!.sourceAreaIds = [...originsByTarget.get(id)!].sort((a, b) => a - b);
    if (xmlOriginsByTarget.has(id)) nextAreas[id]!.sourceXmlIds = [...xmlOriginsByTarget.get(id)!].sort((a, b) => a - b);
  }
  if (map.unmappedAreaIds) {
    const retained: number[] = [];
    for (const source of map.unmappedAreaIds) {
      const target = remap ? remap.get(source) : source;
      if (target === undefined || !map.areas[source] || extents.has(target)) continue;
      nextAreas[target] = { ...map.areas[source]!, id: target };
      retained.push(target);
    }
    map.unmappedAreaIds = [...new Set(retained)].sort((a,b)=>a-b);
  }
  map.areas = nextAreas;
  map.adjacency = finalizeAdjacency(new Set(Object.keys(nextAreas).map(Number)), adjacencyEdges);
  map.oneWayEdges = map.oneWayEdges?.filter(edge => map.adjacency[edge.from]?.includes(edge.to));
  map.blockedEdges = map.blockedEdges.filter((key) => {
    const [left, right] = key.split(":").map(Number);
    return Number.isInteger(left) && Number.isInteger(right) && map.adjacency[left!]?.includes(right!);
  });
  topologyCaches.set(map, { extents, adjacencyEdges });
}


function collectGeometryRow(
  ids: Int16Array,
  width: number,
  height: number,
  y: number,
  wrapX: boolean,
  extents: Map<number, AreaExtent>,
  edges: Map<string, WeightedAdjacencyEdge>
): void {
  const row = y * width;
  for (let x = 0; x < width;) {
    const start = x;
    const id = ids[row + x]!;
    while (++x < width && ids[row + x] === id) {   }
    if (id < 0) continue;
    const current = extents.get(id);
    if (current) {
      current.minX = Math.min(current.minX, start);
      current.maxX = Math.max(current.maxX, x - 1);
      current.maxY = y;
      current.count += x - start;
    } else {
      extents.set(id, { minX: start, minY: y, maxX: x - 1, maxY: y, count: x - start });
    }
    if (x < width) addAdjacencyEdge(edges, id, ids[row + x]!);
    if (y + 1 >= height) continue;
    for (let belowX = start; belowX < x;) {
      const contactStart = belowX;
      const belowId = ids[row + width + belowX]!;
      while (++belowX < x && ids[row + width + belowX] === belowId) {   }
      adjustAdjacencyEdge(edges, id, belowId, belowX - contactStart);
    }
  }
  if (wrapX && width > 1) addAdjacencyEdge(edges, ids[row]!, ids[row + width - 1]!);
}

export function recomputeAreaGeometryAfterRasterChanges(
  map: MapDocument,
  changes: RasterChangeCollection
): void {
  const normalized = normalizeRasterChanges(changes);
  const cache = topologyCaches.get(map);
  if (
    normalized.length === 0 ||
    !cache ||
    normalized.length > map.areaIds.length * MAX_INCREMENTAL_CHANGE_RATIO ||
    !canApplyIncrementalChanges(cache, normalized)
  ) {
    recomputeAreaGeometry(map);
    return;
  }

  updateIncrementalAdjacency(map, cache.adjacencyEdges, normalized);
  const boundsDirty = updateIncrementalExtents(map, cache.extents, normalized);
  const grid = gridDimensions(map);
  const nextAreas = { ...map.areas };
  for (const id of boundsDirty) {
    const extent = cache.extents.get(id);
    if (!extent || extent.count <= 0) {
      delete nextAreas[id];
      continue;
    }
    const bounds = boundsForArea(map, id, extent, grid.width);
    const existing = nextAreas[id];
    const centerX = bounds.x + bounds.width / 2;
    nextAreas[id] = existing
      ? { ...existing, bounds }
      : {
          ...createArea(id, {
            x: map.wrapX ? centerX % map.width : centerX,
            y: bounds.y + bounds.height / 2
          }),
          bounds
        };
  }
  map.areas = nextAreas;
  if (map.unmappedAreaIds) map.unmappedAreaIds = map.unmappedAreaIds.filter(id => Boolean(nextAreas[id]) && !cache.extents.has(id));
  map.adjacency = finalizeAdjacency(new Set(Object.keys(nextAreas).map(Number)), cache.adjacencyEdges);
  map.oneWayEdges = map.oneWayEdges?.filter(edge => map.adjacency[edge.from]?.includes(edge.to));
  map.blockedEdges = map.blockedEdges.filter((key) => {
    const [left, right] = key.split(":").map(Number);
    return Number.isInteger(left) && Number.isInteger(right) && map.adjacency[left!]?.includes(right!);
  });
}

export function areaCellCounts(map: MapDocument): Map<number, number> {
  const cached = topologyCaches.get(map);
  if (cached) {
    return new Map([...cached.extents].map(([id, extent]) => [id, extent.count]));
  }
  const counts = new Map<number, number>();
  for (const id of map.areaIds) {
    if (id >= 0) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

export function invalidateAreaGeometryCache(map: MapDocument): void {
  topologyCaches.delete(map);
}

 
export function rasterAreaExtents(map: MapDocument): ReadonlyMap<number, Readonly<AreaExtent>> | undefined {
  return topologyCaches.get(map)?.extents;
}

 
export function snapshotAreaGeometryCache(map: MapDocument): AreaGeometrySnapshot | null {
  const cache = topologyCaches.get(map);
  if (!cache) return null;
  return {
    width: map.width, height: map.height, gridSize: map.gridSize, wrapX: map.wrapX,
    extents: [...cache.extents].map(([id, extent]) => [id, { ...extent }]),
    adjacencyEdges: [...cache.adjacencyEdges].map(([key, edge]) => [key, { ...edge }])
  };
}

 
export function restoreAreaGeometryCache(map: MapDocument, snapshot: AreaGeometrySnapshot | null | undefined): void {
  if (!snapshot || snapshot.width !== map.width || snapshot.height !== map.height ||
    snapshot.gridSize !== map.gridSize || snapshot.wrapX !== map.wrapX) {
    invalidateAreaGeometryCache(map);
    return;
  }
  topologyCaches.set(map, {
    extents: new Map(snapshot.extents.map(([id, extent]) => [id, { ...extent }])),
    adjacencyEdges: new Map(snapshot.adjacencyEdges.map(([key, edge]) => [key, { ...edge }]))
  });
}

export async function primeAreaGeometryCache(
  map: MapDocument,
  isCurrent: () => boolean = () => true
): Promise<boolean> {
  if (topologyCaches.has(map)) return true;
  if (!isCurrent()) return false;
  if (Object.keys(map.areas).length === 0) {
    topologyCaches.set(map, { extents: new Map(), adjacencyEdges: new Map() });
    return true;
  }

  const grid = gridDimensions(map);
  const extents = new Map<number, AreaExtent>();
  const adjacencyEdges = new Map<string, WeightedAdjacencyEdge>();
  const rowsPerChunk = Math.max(1, Math.floor(TOPOLOGY_PRIME_CHUNK_CELLS / Math.max(1, grid.width)));
  for (let y = 0; y < grid.height; y += 1) {
    collectGeometryRow(map.areaIds, grid.width, grid.height, y, map.wrapX, extents, adjacencyEdges);
    if ((y + 1) % rowsPerChunk === 0 && y + 1 < grid.height) {
      await yieldTopologyPrime();
      if (!isCurrent()) return false;
      if (topologyCaches.has(map)) return true;
    }
  }
  if (!isCurrent()) return false;
  if (!topologyCaches.has(map)) topologyCaches.set(map, { extents, adjacencyEdges });
  return true;
}

function yieldTopologyPrime(): Promise<void> {
  const scheduler = (globalThis as typeof globalThis & {
    scheduler?: { yield?: () => Promise<void> };
  }).scheduler;
  return scheduler?.yield?.() ?? new Promise((resolve) => setTimeout(resolve, 0));
}

export function remapAreaGeometryIds(
  map: MapDocument,
  remap: ReadonlyMap<number, number>
): boolean {
  const cache = topologyCaches.get(map);
  if (!cache) return false;

  const extents = new Map<number, AreaExtent>();
  for (const [source, extent] of cache.extents) {
    const target = remap.get(source) ?? source;
    if (extents.has(target)) {
      topologyCaches.delete(map);
      return false;
    }
    extents.set(target, extent);
  }

  const adjacencyEdges = new Map<string, WeightedAdjacencyEdge>();
  for (const edge of cache.adjacencyEdges.values()) {
    const source = remap.get(edge.left) ?? edge.left;
    const target = remap.get(edge.right) ?? edge.right;
    adjustAdjacencyEdge(adjacencyEdges, source, target, edge.weight);
  }
  map.adjacency = finalizeAdjacency(new Set(extents.keys()), adjacencyEdges);
  topologyCaches.set(map, { extents, adjacencyEdges });
  return true;
}

function normalizeRasterChanges(changes: RasterChangeCollection): RasterChangeCollection {
  if (changes.normalized) return changes;
  const normalized = new Map<number, RasterChange>();
  for (const change of changes) {
    const current = normalized.get(change.index);
    normalized.set(change.index, current
      ? { index: change.index, before: current.before, after: change.after }
      : { ...change });
  }
  return [...normalized.values()].filter((change) => change.before !== change.after);
}

function canApplyIncrementalChanges(cache: TopologyCache, changes: RasterChangeCollection): boolean {
  const removed = new Map<number, number>();
  for (const change of changes) {
    if (change.before < 0) continue;
    if (!cache.extents.has(change.before)) return false;
    removed.set(change.before, (removed.get(change.before) ?? 0) + 1);
  }
  for (const [id, count] of removed) {
    if ((cache.extents.get(id)?.count ?? 0) < count) return false;
  }
  return true;
}

function updateIncrementalAdjacency(
  map: MapDocument,
  edges: Map<string, WeightedAdjacencyEdge>,
  changes: RasterChangeCollection
): void {
  const grid = gridDimensions(map);
  const beforeByIndex = new Map<number, number>();
  for (const change of changes) beforeByIndex.set(change.index, change.before);
  const beforeAt = (index: number): number => beforeByIndex.get(index) ?? map.areaIds[index] ?? -1;
  const edgeCodes = new Set<number>();
  for (const change of changes) {
    const x = change.index % grid.width;
    const y = Math.floor(change.index / grid.width);
    if (x + 1 < grid.width || (map.wrapX && grid.width > 1)) edgeCodes.add(change.index * 2);
    if (x > 0) edgeCodes.add((change.index - 1) * 2);
    else if (map.wrapX && grid.width > 1) edgeCodes.add((change.index + grid.width - 1) * 2);
    if (y + 1 < grid.height) edgeCodes.add(change.index * 2 + 1);
    if (y > 0) edgeCodes.add((change.index - grid.width) * 2 + 1);
  }

  for (const code of edgeCodes) {
    const vertical = code % 2 === 1;
    const sourceIndex = Math.floor(code / 2);
    const sourceX = sourceIndex % grid.width;
    const targetIndex = vertical
      ? sourceIndex + grid.width
      : sourceX + 1 < grid.width
        ? sourceIndex + 1
        : sourceIndex - grid.width + 1;
    const beforeSource = beforeAt(sourceIndex);
    const beforeTarget = beforeAt(targetIndex);
    const afterSource = map.areaIds[sourceIndex] ?? -1;
    const afterTarget = map.areaIds[targetIndex] ?? -1;
    adjustAdjacencyEdge(edges, beforeSource, beforeTarget, -1);
    adjustAdjacencyEdge(edges, afterSource, afterTarget, 1);
  }
}

function updateIncrementalExtents(
  map: MapDocument,
  extents: Map<number, AreaExtent>,
  changes: RasterChangeCollection
): Set<number> {
  const grid = gridDimensions(map);
  const boundsDirty = new Set<number>();
  const shrinkDirty = new Set<number>();
  for (const change of changes) {
    const x = change.index % grid.width;
    const y = Math.floor(change.index / grid.width);
    if (change.before >= 0) {
      const extent = extents.get(change.before)!;
      extent.count -= 1;
      if (extent.count <= 0) {
        extents.delete(change.before);
        boundsDirty.add(change.before);
      } else if (x === extent.minX || x === extent.maxX || y === extent.minY || y === extent.maxY) {
        shrinkDirty.add(change.before);
      }
    }
    if (change.after < 0) continue;
    const extent = extents.get(change.after);
    if (!extent) {
      extents.set(change.after, { minX: x, minY: y, maxX: x, maxY: y, count: 1 });
      boundsDirty.add(change.after);
      continue;
    }
    extent.count += 1;
    if (x < extent.minX || x > extent.maxX || y < extent.minY || y > extent.maxY) {
      extent.minX = Math.min(extent.minX, x);
      extent.minY = Math.min(extent.minY, y);
      extent.maxX = Math.max(extent.maxX, x);
      extent.maxY = Math.max(extent.maxY, y);
      boundsDirty.add(change.after);
    }
  }

  for (const id of shrinkDirty) {
    const extent = extents.get(id);
    if (!extent) continue;
    const rescanned = rescanAreaExtent(map, id, extent, grid.width);
    if (rescanned) extents.set(id, rescanned);
    else extents.delete(id);
    boundsDirty.add(id);
  }
  return boundsDirty;
}

function rescanAreaExtent(
  map: MapDocument,
  areaId: number,
  extent: AreaExtent,
  gridWidth: number
): AreaExtent | null {
  
  let { minX, minY, maxX, maxY } = extent;
  const rowHasArea = (y: number): boolean => {
    for (let x = minX; x <= maxX; x += 1) {
      if (map.areaIds[y * gridWidth + x] === areaId) return true;
    }
    return false;
  };
  const columnHasArea = (x: number): boolean => {
    for (let y = minY; y <= maxY; y += 1) {
      if (map.areaIds[y * gridWidth + x] === areaId) return true;
    }
    return false;
  };
  while (minY <= maxY && !rowHasArea(minY)) minY += 1;
  if (minY > maxY) return null;
  while (maxY > minY && !rowHasArea(maxY)) maxY -= 1;
  while (minX <= maxX && !columnHasArea(minX)) minX += 1;
  while (maxX > minX && !columnHasArea(maxX)) maxX -= 1;
  return { minX, minY, maxX, maxY, count: extent.count };
}

function boundsForArea(
  map: MapDocument,
  areaId: number,
  extent: AreaExtent,
  gridWidth: number
): Rect {
  let horizontal = { start: extent.minX, length: extent.maxX - extent.minX + 1 };
  if (map.wrapX && extent.minX === 0 && extent.maxX === gridWidth - 1) {
    const columns = new Set<number>();
    for (let y = extent.minY; y <= extent.maxY; y += 1) {
      for (let x = 0; x < gridWidth; x += 1) {
        if (map.areaIds[y * gridWidth + x] === areaId) columns.add(x);
      }
    }
    horizontal = wrappedColumnSpan(columns, gridWidth);
  }
  return {
    x: horizontal.start * map.gridSize,
    y: extent.minY * map.gridSize,
    width: horizontal.length * map.gridSize,
    height: (extent.maxY - extent.minY + 1) * map.gridSize
  };
}

export function setEdgeBlocked(map: MapDocument, left: number, right: number, blocked: boolean): void {
  if (!map.adjacency[left]?.includes(right)) return;
  const key = edgeKey(left, right);
  const blockedSet = new Set(map.blockedEdges);
  if (blocked) blockedSet.add(key);
  else blockedSet.delete(key);
  map.blockedEdges = Array.from(blockedSet).sort();
}

export function effectiveAdjacency(map: MapDocument): Record<number, number[]> {
  const blocked = new Set(map.blockedEdges);
  const forbidden = new Set((map.oneWayEdges ?? []).map(edge => `${edge.to}:${edge.from}`));
  const result: Record<number, number[]> = {};
  for (const [idText, neighbors] of Object.entries(map.adjacency)) {
    const id = Number(idText);
    result[id] = neighbors.filter((neighbor) => !blocked.has(edgeKey(id, neighbor)) && !forbidden.has(`${id}:${neighbor}`));
  }
  return result;
}

export function selectAreasInRect(map: MapDocument, rect: Rect): number[] {
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  return Object.values(map.areas)
    .filter((area) => {
      const areaRight = area.bounds.x + area.bounds.width;
      const areaBottom = area.bounds.y + area.bounds.height;
      const vertical = area.bounds.y <= bottom && areaBottom >= rect.y;
      const horizontal = area.bounds.x <= right && areaRight >= rect.x;
      const wrappedHorizontal = map.wrapX
        && areaRight > map.width
        && area.bounds.x - map.width <= right
        && areaRight - map.width >= rect.x;
      return vertical && (horizontal || wrappedHorizontal);
    })
    .map((area) => area.id)
    .sort((a, b) => a - b);
}
