import { cloneMapState, createArea } from "./defaults";
import { projectAreaIncome } from "./area-income-projection";
import { remapMapPassages, mapEntryCosts, applyMapEntryCosts } from "./area-passage";
import { areaVisualTerrain } from "./map-colors";
import { repairDisconnectedMapAreas, placeAreaArmyAnchors, assertConnectedRasterAreas } from "./area-integrity";
import { recomputeAreaGeometry, recomputeAreaGeometryAfterRasterChanges, restoreAreaGeometryCache, snapshotAreaGeometryCache } from "./topology";
import { MIN_SPLIT_AREA_CELLS } from "./area-split-policy";
import { mergeSmallPartitionGroups } from "./partition-cleanup";
import {
  remapMapVectorTopology,
  removeMapVectorTopologyForAreas
} from "./vector-topology";
import {
  MAX_NATIVE_AREA_COUNT,
  MAX_NATIVE_AREA_ID,
  type MapArea,
  type MapDocument,
  type TerrainType
} from "./types";
import { t } from "@wc2/i18n";

export type TopologyPattern = "hex" | "voronoi";

interface Center {
  id: number;
  x: number;
  y: number;
  column: number;
  row: number;
}

export interface RegionTopologyResult {
  map: MapDocument;
  generatedAreaIds: number[];
  vectorEdit: { removedAreaIds: number[]; retainedAreaIds: Map<number, number>; repairedAreaIds: number[] };
}

interface TerrainPartition {
  groups: Int32Array;
  count: number;
}

type PartitionOutput = Int16Array | Int32Array;
type PartitionCells = readonly number[] | Int32Array;

const ORGANIC_EDGE_COST_MAXIMUM = 6;
const ORGANIC_EDGE_BUCKET_COUNT = ORGANIC_EDGE_COST_MAXIMUM + 1;

function randomGenerator(seed: number): () => number {
  let state = (Math.trunc(seed) || 1) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function layout(areaCount: number, gridWidth: number, gridHeight: number): { columns: number; rows: number } {
  const columns = Math.max(1, Math.ceil(Math.sqrt(areaCount * gridWidth / gridHeight)));
  return { columns, rows: Math.ceil(areaCount / columns) };
}

function createCenters(
  pattern: TopologyPattern,
  areaCount: number,
  gridWidth: number,
  gridHeight: number,
  seed: number
): { centers: Center[]; columns: number; rows: number } {
  const { columns, rows } = layout(areaCount, gridWidth, gridHeight);
  const cellWidth = gridWidth / columns;
  const cellHeight = gridHeight / rows;
  const random = randomGenerator(seed);
  const centers: Center[] = [];
  for (let id = 0; id < areaCount; id += 1) {
    const row = Math.floor(id / columns);
    const column = id % columns;
    const jitterX = pattern === "voronoi" ? (random() - 0.5) * cellWidth * 0.62 : (row % 2) * cellWidth * 0.5;
    const jitterY = pattern === "voronoi" ? (random() - 0.5) * cellHeight * 0.62 : 0;
    centers.push({
      id,
      column,
      row,
      x: Math.max(0, Math.min(gridWidth - 1, (column + 0.5) * cellWidth + jitterX)),
      y: Math.max(0, Math.min(gridHeight - 1, (row + 0.5) * cellHeight + jitterY))
    });
  }
  return { centers, columns, rows };
}

function coordinateHash(x: number, y: number, seed: number, salt: number): number {
  let value = (
    Math.imul(x + 1, 0x9e3779b1) ^
    Math.imul(y + 1, 0x85ebca77) ^
    Math.trunc(seed) ^
    salt
  ) >>> 0;
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d) >>> 0;
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b) >>> 0;
  return (value ^ (value >>> 16)) >>> 0;
}

function organicNoiseScale(cellCount: number, areaCount: number): number {
  const averageDiameter = Math.sqrt(cellCount / Math.max(1, areaCount));
  return Math.max(2, Math.min(16, Math.round(averageDiameter * 0.14)));
}

function organicEdgeCost(
  edgeX: number,
  edgeY: number,
  vertical: boolean,
  scale: number,
  seed: number
): number {
  const directionSalt = vertical ? 0x6d2b79f5 : 0x1b873593;
  const coarse = coordinateHash(
    Math.floor(edgeX / scale),
    Math.floor(edgeY / scale),
    seed,
    directionSalt
  );
  const fine = coordinateHash(edgeX, edgeY, seed, directionSalt ^ 0x27d4eb2d);
  return 3 + coarse % 3 + (fine & 1);
}


function growConnectedPartition(
  width: number,
  height: number,
  wrapX: boolean,
  membership: Uint8Array | null,
  targetCellCount: number,
  targetCells: PartitionCells | null,
  seeds: readonly number[],
  owners: readonly number[],
  pattern: TopologyPattern,
  seed: number,
  output: PartitionOutput,
  distanceWorkspace?: Int32Array
): void {
  if (seeds.length !== owners.length || seeds.length === 0) {
    throw new Error(t("error.topologyAreaRange"));
  }
  const belongsToTarget = (cell: number): boolean => membership === null || membership[cell] === 1;
  let recoveryCursor = 0;
  const nextUnseeded = (): { cell: number; owner: number } | undefined => {
    const length = targetCells?.length ?? output.length;
    while (recoveryCursor < length) {
      const cell = targetCells ? targetCells[recoveryCursor++]! : recoveryCursor++;
      if (!belongsToTarget(cell) || output[cell]! >= 0) continue;
      let nearest = 0, nearestDistance = Infinity;
      for (let index = 0; index < seeds.length; index++) {
        const dx = Math.abs(cell % width - seeds[index]! % width);
        const distance = (wrapX ? Math.min(dx, width - dx) : dx)
          + Math.abs(Math.floor(cell / width) - Math.floor(seeds[index]! / width));
        if (distance < nearestDistance) { nearest = index; nearestDistance = distance; }
      }
      return { cell, owner: owners[nearest]! };
    }
    return undefined;
  };

  if (pattern === "hex") {
    const queue = new Int32Array(targetCellCount);
    let head = 0;
    let tail = 0;
    for (let index = 0; index < seeds.length; index += 1) {
      const cell = seeds[index]!;
      output[cell] = owners[index]!;
      queue[tail++] = cell;
    }
    const assign = (candidate: number, owner: number): void => {
      if (!belongsToTarget(candidate) || (output[candidate] ?? -1) >= 0) return;
      output[candidate] = owner;
      queue[tail++] = candidate;
    };
    while (head < tail || tail < targetCellCount) {
      if (head === tail) {
        const orphan = nextUnseeded();
        if (!orphan) break;
        assign(orphan.cell, orphan.owner);
      }
      const current = queue[head++]!;
      const owner = output[current]!;
      const x = current % width;
      const y = Math.floor(current / width);
      if (x > 0) assign(current - 1, owner);
      else if (wrapX && width > 1) assign(current + width - 1, owner);
      if (x + 1 < width) assign(current + 1, owner);
      else if (wrapX && width > 1) assign(current - width + 1, owner);
      if (y > 0) assign(current - width, owner);
      if (y + 1 < height) assign(current + width, owner);
    }
    return;
  }

  const distances = distanceWorkspace ?? new Int32Array(output.length);
  if (targetCells) {
    for (const cell of targetCells) distances[cell] = -1;
  } else {
    distances.fill(-1);
  }
  const buckets = Array.from({ length: ORGANIC_EDGE_BUCKET_COUNT }, () => [] as number[]);
  let pending = 0;
  for (let index = seeds.length - 1; index >= 0; index -= 1) {
    const cell = seeds[index]!;
    distances[cell] = 0;
    output[cell] = owners[index]!;
    buckets[0]!.push(cell);
    pending += 1;
  }

  const scale = organicNoiseScale(targetCellCount, owners.length);
  let currentDistance = 0;
  let settledCount = 0;
  let owner = owners[0]!;
  const relax = (candidate: number, edgeX: number, edgeY: number, vertical: boolean): void => {
    if (!belongsToTarget(candidate)) return;
    const previousDistance = distances[candidate]!;
    
    if (previousDistance >= 0 && previousDistance <= currentDistance + 3) return;
    const nextDistance = currentDistance + organicEdgeCost(edgeX, edgeY, vertical, scale, seed);
    if (previousDistance >= 0 && previousDistance <= nextDistance) return;
    distances[candidate] = nextDistance;
    output[candidate] = owner;
    buckets[nextDistance % ORGANIC_EDGE_BUCKET_COUNT]!.push(candidate);
    pending += 1;
  };
  while (pending > 0 || settledCount < targetCellCount) {
    if (pending === 0) {
      const orphan = nextUnseeded();
      if (!orphan) break;
      distances[orphan.cell] = currentDistance = 0;
      output[orphan.cell] = orphan.owner;
      buckets[0]!.push(orphan.cell);
      pending++;
    }
    const bucket = buckets[currentDistance % ORGANIC_EDGE_BUCKET_COUNT]!;
    if (bucket.length === 0) {
      currentDistance += 1;
      continue;
    }
    const current = bucket.pop()!;
    pending -= 1;
    if (distances[current] !== currentDistance) continue;
    settledCount += 1;
    owner = output[current]!;
    const x = current % width;
    const y = Math.floor(current / width);
    if (x > 0) relax(current - 1, x - 1, y, false);
    else if (wrapX && width > 1) relax(current + width - 1, width - 1, y, false);
    if (x + 1 < width) relax(current + 1, x, y, false);
    else if (wrapX && width > 1) relax(current - width + 1, width - 1, y, false);
    if (y > 0) relax(current - width, x, y - 1, true);
    if (y + 1 < height) relax(current + width, x, y, true);
  }
}


function selectRegionSeeds(
  cells: PartitionCells,
  count: number,
  width: number,
  pattern: TopologyPattern,
  seed: number
): number[] {
  if (count >= cells.length) return [...cells];
  const bucketSize = Math.max(1, Math.sqrt(cells.length / count) * (pattern === "voronoi" ? 0.82 : 1));
  const bucketColumns = Math.ceil(width / bucketSize);
  const random = randomGenerator(seed);
  const buckets = new Map<number, { cell: number; distance: number; centerX: number; centerY: number }>();

  for (const cell of cells) {
    const x = cell % width;
    const y = Math.floor(cell / width);
    const column = Math.floor(x / bucketSize);
    const row = Math.floor(y / bucketSize);
    const key = row * bucketColumns + column;
    const current = buckets.get(key);
    if (!current) {
      const jitterX = pattern === "voronoi" ? (random() - 0.5) * 0.5 : row % 2 ? 0.25 : 0;
      const jitterY = pattern === "voronoi" ? (random() - 0.5) * 0.5 : 0;
      const centerX = (column + 0.5 + jitterX) * bucketSize;
      const centerY = (row + 0.5 + jitterY) * bucketSize;
      buckets.set(key, { cell, distance: (x - centerX) ** 2 + (y - centerY) ** 2, centerX, centerY });
      continue;
    }
    const distance = (x - current.centerX) ** 2 + (y - current.centerY) ** 2;
    if (distance < current.distance) {
      current.cell = cell;
      current.distance = distance;
    }
  }

  const candidates = [...buckets.entries()]
    .sort((left, right) => left[0] - right[0])
    .map((entry) => entry[1].cell);
  const seeds: number[] = [];
  const used = new Set<number>();
  if (candidates.length >= count) {
    
    for (let index = 0; index < count; index += 1) {
      const candidate = candidates[Math.floor((index + 0.5) * candidates.length / count)]!;
      seeds.push(candidate);
      used.add(candidate);
    }
    return seeds;
  }

  for (const candidate of candidates) {
    seeds.push(candidate);
    used.add(candidate);
  }
  const remaining = count - seeds.length;
  const step = cells.length / remaining;
  for (let index = 0; index < remaining; index += 1) {
    const jitter = pattern === "voronoi" ? (random() - 0.5) * 0.4 : 0;
    let cursor = Math.min(cells.length - 1, Math.floor((index + 0.5 + jitter) * step));
    while (used.has(cells[cursor]!)) cursor = (cursor + 1) % cells.length;
    const candidate = cells[cursor]!;
    seeds.push(candidate);
    used.add(candidate);
  }
  return seeds;
}


function terrainCellComponents(map: MapDocument, terrain: TerrainType, selected?: ReadonlySet<number>): Int32Array[] {
  const width = map.width / map.gridSize;
  const height = map.height / map.gridSize;
  const membership = new Uint8Array(map.areaIds.length);
  const targets = new Uint8Array(MAX_NATIVE_AREA_ID + 1);
  const visuals = new Uint8Array(MAX_NATIVE_AREA_ID + 1);
  for (const area of Object.values(map.areas)) {
    if (area.terrain === terrain && (!selected || selected.has(area.id))) targets[area.id] = 1;
    visuals[area.id] = areaVisualTerrain(area) === 'land' ? 1 : 0;
  }
  for (let index = 0; index < map.areaIds.length; index += 1) {
    const id = map.areaIds[index]!;
    if (id >= 0) membership[index] = targets[id]!;
  }

  const components: Int32Array[] = [];
  const queue = new Int32Array(map.areaIds.length);
  let tail = 0;
  let visualTerrain = 0;
  const visit = (candidate: number): void => {
    if (membership[candidate] !== 1 || visuals[map.areaIds[candidate]!] !== visualTerrain) return;
    membership[candidate] = 2;
    queue[tail++] = candidate;
  };
  for (let start = 0; start < membership.length; start += 1) {
    if (membership[start] !== 1) continue;
    const componentStart = tail;
    let head = tail;
    visualTerrain = visuals[map.areaIds[start]!]!;
    membership[start] = 2;
    queue[tail++] = start;
    while (head < tail) {
      const current = queue[head++]!;
      const x = current % width;
      const y = Math.floor(current / width);
      if (x > 0) visit(current - 1);
      else if (map.wrapX && width > 1) visit(current + width - 1);
      if (x + 1 < width) visit(current + 1);
      else if (map.wrapX && width > 1) visit(current - width + 1);
      if (y > 0) visit(current - width);
      if (y + 1 < height) visit(current + width);
    }
    components.push(queue.subarray(componentStart, tail));
  }
  return components;
}

function componentPartitionCapacity(cells: PartitionCells): number {
  return Math.max(1, Math.floor(cells.length / MIN_SPLIT_AREA_CELLS));
}

function allocateComponentCounts(components: readonly PartitionCells[], areaCount: number): number[] {
  const allocation = components.map(() => 1);
  let remaining = areaCount - allocation.length;
  while (remaining > 0) {
    let selected = -1;
    let bestLoad = Number.POSITIVE_INFINITY;
    for (let index = 0; index < components.length; index += 1) {
      const capacity = componentPartitionCapacity(components[index]!);
      const current = allocation[index]!;
      if (current >= capacity) continue;
      const load = current / capacity;
      if (load < bestLoad) {
        bestLoad = load;
        selected = index;
      }
    }
    if (selected < 0) break;
    allocation[selected] = allocation[selected]! + 1;
    remaining -= 1;
  }
  return allocation;
}

function partitionConnectedCells(
  map: MapDocument,
  cells: PartitionCells,
  count: number,
  pattern: TopologyPattern,
  seed: number,
  groupOffset: number,
  groups: Int32Array,
  distanceWorkspace?: Int32Array,
  membershipWorkspace?: Uint8Array
): number {
  const width = map.width / map.gridSize;
  const height = map.height / map.gridSize;
  if (count === 1) {
    for (const cell of cells) groups[cell] = groupOffset;
    return 1;
  }
  const seeds = selectRegionSeeds(cells, count, width, pattern, seed);
  const membership = membershipWorkspace ?? new Uint8Array(map.areaIds.length);
  for (const cell of cells) membership[cell] = 1;
  const owners = Array.from({ length: count }, (_, index) => groupOffset + index);
  growConnectedPartition(
    width,
    height,
    map.wrapX,
    membership,
    cells.length,
    cells,
    seeds,
    owners,
    pattern,
    seed,
    groups,
    distanceWorkspace
  );
  if (membershipWorkspace) {
    for (const cell of cells) membership[cell] = 0;
  }
  return mergeSmallPartitionGroups(map, cells, groups, groupOffset, count);
}

function candidateTerrainPartition(
  source: MapDocument,
  candidate: MapDocument,
  terrain: TerrainType
): TerrainPartition {
  if (
    source.width !== candidate.width ||
    source.height !== candidate.height ||
    source.gridSize !== candidate.gridSize ||
    source.areaIds.length !== candidate.areaIds.length
  ) throw new Error(t("error.topologySourceSizeMismatch"));

  const width = source.width / source.gridSize;
  const height = source.height / source.gridSize;
  const groups = new Int32Array(source.areaIds.length);
  groups.fill(-1);
  const queue = new Int32Array(source.areaIds.length);
  let count = 0;
  for (let start = 0; start < source.areaIds.length; start += 1) {
    if ((groups[start] ?? -1) >= 0 || source.areas[source.areaIds[start] ?? -1]?.terrain !== terrain) continue;
    const candidateId = candidate.areaIds[start] ?? -1;
    let head = 0;
    let tail = 0;
    groups[start] = count;
    queue[tail++] = start;
    while (head < tail) {
      const current = queue[head++]!;
      const x = current % width;
      const y = Math.floor(current / width);
      const visit = (next: number): void => {
        if (
          (groups[next] ?? -1) >= 0 ||
          candidate.areaIds[next] !== candidateId ||
          source.areas[source.areaIds[next] ?? -1]?.terrain !== terrain
        ) return;
        groups[next] = count;
        queue[tail++] = next;
      };
      if (x > 0) visit(current - 1);
      else if (source.wrapX && width > 1) visit(current + width - 1);
      if (x + 1 < width) visit(current + 1);
      else if (source.wrapX && width > 1) visit(current - width + 1);
      if (y > 0) visit(current - width);
      if (y + 1 < height) visit(current + width);
    }
    count += 1;
  }
  return { groups, count };
}

function dominantSourceAreas(
  source: MapDocument,
  partition: TerrainPartition
): Array<{ id: number; overlap: number } | null> {
  const overlaps = Array.from({ length: partition.count }, () => new Map<number, number>());
  for (let index = 0; index < partition.groups.length;) {
    const start = index;
    const group = partition.groups[index]!;
    const sourceId = source.areaIds[index] ?? -1;
    while (++index < partition.groups.length && partition.groups[index] === group && source.areaIds[index] === sourceId) {   }
    if (group < 0) continue;
    const counts = overlaps[group]!;
    counts.set(sourceId, (counts.get(sourceId) ?? 0) + index - start);
  }
  return overlaps.map((counts) => {
    const best = [...counts].sort((left, right) => right[1] - left[1] || left[0] - right[0])[0];
    return best ? { id: best[0], overlap: best[1] } : null;
  });
}

function inheritAreaProperties(target: MapArea, source: MapArea): void {
  const { id: _id, bounds: _bounds, anchors: _anchors, ...properties } = structuredClone(source);
  Object.assign(target, properties);
  if (source.sourceAreaIds) target.sourceAreaIds = [...source.sourceAreaIds];
  else delete target.sourceAreaIds;
  if (source.sourceXmlIds) target.sourceXmlIds = [...source.sourceXmlIds];
  else delete target.sourceXmlIds;
  if (source.visualTerrain === undefined) delete target.visualTerrain;
  else target.visualTerrain = source.visualTerrain;
  if (source.movementCost === undefined) delete target.movementCost;
  else target.movementCost = source.movementCost;
  target.entryCosts = structuredClone(source.entryCosts ?? {});
  delete target.entryCosts[target.id];
  if (source.unitCapacity === undefined) delete target.unitCapacity;
  else target.unitCapacity = source.unitCapacity;
  for (const stat of ["attackBonus", "defenseBonus"] as const) {
    if (source[stat] === undefined) delete target[stat];
    else target[stat] = source[stat];
  }
}

function applyTerrainPartition(
  source: MapDocument,
  terrain: TerrainType | undefined,
  partition: TerrainPartition,
  selected?: ReadonlySet<number>,
  consumeSourceMetadata = false
): RegionTopologyResult {
  const targetAreaIds = selected ?? new Set(Object.values(source.areas)
    .filter((area) => area.terrain === terrain)
    .map((area) => area.id));
  const retainedSourceIds = Object.values(source.areas)
    .filter((area) => !targetAreaIds.has(area.id))
    .map((area) => area.id)
    .sort((left, right) => left - right);
  const total = retainedSourceIds.length + partition.count;
  if (partition.count < 1 || total > MAX_NATIVE_AREA_ID + 1) {
    throw new Error(t("error.topologyAreaCapacity"));
  }

  const used = new Set<number>();
  const retainedAreaIds = new Map<number, number>();
  let nextAvailableId = 0;
  const allocateId = (): number => {
    while (nextAvailableId < total && used.has(nextAvailableId)) nextAvailableId += 1;
    if (nextAvailableId >= total) throw new Error(t("error.topologyAreaCapacity"));
    return nextAvailableId++;
  };
  for (const sourceId of retainedSourceIds) {
    if (sourceId >= total || used.has(sourceId)) continue;
    retainedAreaIds.set(sourceId, sourceId);
    used.add(sourceId);
  }
  for (const sourceId of retainedSourceIds) {
    if (retainedAreaIds.has(sourceId)) continue;
    const targetId = allocateId();
    retainedAreaIds.set(sourceId, targetId);
    used.add(targetId);
  }

  const dominant = dominantSourceAreas(source, partition);
  const generatedAreaIds = new Array<number>(partition.count).fill(-1);
  const candidates = dominant
    .map((entry, group) => ({ entry, group }))
    .filter((candidate): candidate is { entry: { id: number; overlap: number }; group: number } => candidate.entry !== null)
    .sort((left, right) => right.entry.overlap - left.entry.overlap || left.entry.id - right.entry.id);
  for (const { entry, group } of candidates) {
    if (entry.id >= total || used.has(entry.id)) continue;
    generatedAreaIds[group] = entry.id;
    used.add(entry.id);
  }
  for (let group = 0; group < generatedAreaIds.length; group += 1) {
    if (generatedAreaIds[group]! >= 0) continue;
    const id = allocateId();
    generatedAreaIds[group] = id;
    used.add(id);
  }

  const map = cloneMapState({ ...source, areaIds: new Int16Array(0), areas: {},
    visualLayers: source.visualLayers.filter(layer => layer.kind !== "map") });
  map.areaIds = new Int16Array(source.areaIds.length);
  if (source.unmappedAreaIds) map.unmappedAreaIds = source.unmappedAreaIds.flatMap(id => retainedAreaIds.has(id) ? [retainedAreaIds.get(id)!] : []);
  map.areas = {};
  const originsByTarget = new Map<number, Set<number>>();
  const xmlOriginsByTarget = new Map<number, Set<number>>();
  const incomeRelations = new Map<number, Map<number, number>>();
  const sourcePairs = new Set<number>();
  
  
  const areaCopies = consumeSourceMetadata
    ? Object.fromEntries(Object.entries(source.areas).map(([id, area]) => [id, { ...area, anchors: { ...area.anchors } }]))
    : structuredClone(source.areas);
  const retainedLookup = new Int16Array(MAX_NATIVE_AREA_ID + 1).fill(-1);
  for (const [sourceId, targetId] of retainedAreaIds) {
    const area = source.areas[sourceId];
    if (area) map.areas[targetId] = { ...areaCopies[sourceId]!, id: targetId };
    retainedLookup[sourceId] = targetId;
  }
  for (let group = 0; group < generatedAreaIds.length; group += 1) {
    const inherited = dominant[group] ? source.areas[dominant[group]!.id] : undefined;
    const targetId = generatedAreaIds[group]!;
    if (!selected && inherited?.id === targetId) map.areas[targetId] = areaCopies[targetId]!;
  }
  const changes: Array<{ index: number; before: number; after: number }> = [];
  const changeLimit = Math.floor(source.areaIds.length * 0.05);
  let incremental = Boolean(selected && snapshotAreaGeometryCache(source));
  for (let index = 0; index < map.areaIds.length;) {
    const start = index;
    const group = partition.groups[index]!;
    const from = source.areaIds[index]!;
    const target = group >= 0 ? generatedAreaIds[group]! : from < 0 ? -1 : retainedLookup[from]!;
    while (++index < map.areaIds.length && partition.groups[index] === group && source.areaIds[index] === from) {   }
    map.areaIds.fill(target, start, index);
    if (incremental && from !== target) {
      if (changes.length + index - start > changeLimit) { changes.length = 0; incremental = false; }
      else for (let cell = start; cell < index; cell++) changes.push({ index: cell, before: from, after: target });
    }
    if (group < 0) continue;
    if (from >= 0 && target >= 0) {
      const weights = incomeRelations.get(from) ?? new Map<number, number>();
      weights.set(target, (weights.get(target) ?? 0) + index - start);
      incomeRelations.set(from, weights);
    }
    if (from >= 0 && target >= 0 && !sourcePairs.has(from * 32768 + target)) {
      sourcePairs.add(from * 32768 + target);
      const origins = originsByTarget.get(target) ?? new Set<number>();
      for (const origin of source.areas[from]?.sourceAreaIds ?? []) origins.add(origin);
      originsByTarget.set(target, origins);
      const xmlOrigins = xmlOriginsByTarget.get(target) ?? new Set<number>();
      for (const origin of source.areas[from]?.sourceXmlIds ?? []) xmlOrigins.add(origin);
      xmlOriginsByTarget.set(target, xmlOrigins);
    }
  }
  const { adjacency: retainedAdjacency, ...retainedPassages } = remapMapPassages(source, id => retainedAreaIds.get(id));
  map.visualLayers = remapMapVectorTopology(
    removeMapVectorTopologyForAreas(source.visualLayers, targetAreaIds),
    (areaId) => retainedAreaIds.get(areaId) ?? null
  );
  if (incremental) {
    restoreAreaGeometryCache(map, snapshotAreaGeometryCache(source));
    
    
    for (const id of generatedAreaIds) if (!map.areas[id] && source.areas[id]) {
      const bounds = source.areas[id]!.bounds;
      map.areas[id] = { ...createArea(id, { x: (bounds.x + bounds.width / 2) % map.width, y: bounds.y + bounds.height / 2 }), bounds: { ...bounds } };
    }
    recomputeAreaGeometryAfterRasterChanges(map, changes);
    for (const id of generatedAreaIds) {
      const area = map.areas[id];
      if (!area) continue;
      const center = { x: (area.bounds.x + area.bounds.width / 2) % map.width, y: area.bounds.y + area.bounds.height / 2 };
      area.anchors = createArea(id, center).anchors;
    }
  } else recomputeAreaGeometry(map);
  for (const [targetId, retainedNeighbors] of Object.entries(retainedAdjacency)) {
    map.adjacency[Number(targetId)] = [...new Set([
      ...(map.adjacency[Number(targetId)] ?? []), ...retainedNeighbors
    ])].sort((a, b) => a - b);
  }
  Object.assign(map, retainedPassages);
  for (let group = 0; group < generatedAreaIds.length; group += 1) {
    const area = map.areas[generatedAreaIds[group]!];
    const inherited = dominant[group] ? source.areas[dominant[group]!.id] : undefined;
    if (!area) continue;
    if (inherited && (selected || inherited.id !== area.id)) inheritAreaProperties(area, inherited);
    if (terrain !== undefined) area.terrain = terrain;
  }
  for (const [id, origins] of originsByTarget) {
    if (map.areas[id]) map.areas[id]!.sourceAreaIds = [...origins].sort((a, b) => a - b);
  }
  for (const [id, origins] of xmlOriginsByTarget) {
    if (map.areas[id]) map.areas[id]!.sourceXmlIds = [...origins].sort((a, b) => a - b);
  }
  projectAreaIncome(map, new Map(Object.values(source.areas).map(area => [area.id, area])), incomeRelations);
  const generated = new Set(generatedAreaIds);
  applyMapEntryCosts(map, mapEntryCosts(source, id => retainedAreaIds.get(id)));
  
  
  const repaired = repairDisconnectedMapAreas(map, generated, new Set(retainedAreaIds.values()));
  for (const id of repaired.affectedAreaIds) generated.add(id);
  assertConnectedRasterAreas(map, generated);
  placeAreaArmyAnchors(map, generated);
  return { map, generatedAreaIds: [...generated].sort((left, right) => left - right),
    vectorEdit: { removedAreaIds: [...targetAreaIds], retainedAreaIds, repairedAreaIds: [...repaired.affectedAreaIds] } };
}

export interface SelectedTopologyLimits {
  selectedCount: number;
  minimum: number;
  maximum: number;
}

function selectedTopologyComponents(source: MapDocument, areaIds: readonly number[]): {
  selected: Set<number>; components: Int32Array[]; limits: SelectedTopologyLimits;
} {
  const selected = new Set(areaIds);
  if (!selected.size || [...selected].some(id => !source.areas[id])) {
    throw new Error("请先框选需要重新生成的地块。");
  }
  
  const components = [
    ...terrainCellComponents(source, "land", selected),
    ...terrainCellComponents(source, "sea", selected)
  ];
  const capacity = components.reduce((sum, component) => sum + componentPartitionCapacity(component), 0);
  const maximum = Math.min(capacity, MAX_NATIVE_AREA_COUNT - Object.keys(source.areas).length + selected.size);
  return { selected, components, limits: { selectedCount: selected.size, minimum: components.length, maximum } };
}

export function selectedTopologyLimits(source: MapDocument, areaIds: readonly number[]): SelectedTopologyLimits {
  return selectedTopologyComponents(source, areaIds).limits;
}

export function generateSelectedTopology(
  source: MapDocument, areaIds: readonly number[], pattern: TopologyPattern, areaCount: number, seed = 1
): RegionTopologyResult {
  const { selected, components, limits } = selectedTopologyComponents(source, areaIds);
  if (!Number.isInteger(areaCount) || areaCount < 1 || limits.minimum < 1 || limits.minimum > limits.maximum) {
    throw new Error(`当前选区可生成 ${limits.minimum}–${limits.maximum} 个地块；海陆和不连通区域需要分别保留。`);
  }
  areaCount = Math.max(limits.minimum, Math.min(limits.maximum, areaCount));
  const allocation = allocateComponentCounts(components, areaCount);
  const groups = new Int32Array(source.areaIds.length).fill(-1);
  const distance = pattern === "voronoi" ? new Int32Array(source.areaIds.length) : undefined;
  const membership = new Uint8Array(source.areaIds.length);
  let offset = 0;
  for (let index = 0; index < components.length; index += 1) {
    const count = allocation[index]!;
    offset += partitionConnectedCells(source, components[index]!, count, pattern, seed + index * 104729, offset, groups, distance, membership);
  }
  return applyTerrainPartition(source, undefined, { groups, count: offset }, selected);
}

export function generateTopologyAreaIds(
  gridWidth: number,
  gridHeight: number,
  areaCount: number,
  pattern: TopologyPattern,
  seed = 1,
  wrapX = true
): Int16Array {
  const cellCount = gridWidth * gridHeight;
  if (!Number.isInteger(areaCount) || areaCount < 1 || areaCount > MAX_NATIVE_AREA_COUNT || areaCount > cellCount) {
    throw new Error(t("error.topologyAreaRange"));
  }
  const { centers } = createCenters(pattern, areaCount, gridWidth, gridHeight, seed);
  if (pattern === "voronoi") {
    const result = new Int16Array(cellCount);
    result.fill(-1);
    const used = new Set<number>();
    const seeds = centers.map((center) => {
      const startX = Math.round(center.x);
      const startY = Math.round(center.y);
      for (let radius = 0; radius < gridWidth + gridHeight; radius += 1) {
        for (let offsetY = -radius; offsetY <= radius; offsetY += 1) {
          const y = startY + offsetY;
          if (y < 0 || y >= gridHeight) continue;
          const offsetX = radius - Math.abs(offsetY);
          for (const rawX of offsetX === 0 ? [startX] : [startX - offsetX, startX + offsetX]) {
            const x = wrapX ? (rawX + gridWidth) % gridWidth : rawX;
            if (x < 0 || x >= gridWidth) continue;
            const cell = y * gridWidth + x;
            if (used.has(cell)) continue;
            used.add(cell);
            return cell;
          }
        }
      }
      throw new Error(t("error.topologyAreaRange"));
    });
    growConnectedPartition(
      gridWidth,
      gridHeight,
      wrapX,
      null,
      cellCount,
      null,
      seeds,
      centers.map((center) => center.id),
      pattern,
      seed,
      result
    );
    return result;
  }
  return fillNearestCenters(centers, gridWidth, gridHeight, wrapX);
}

function fillNearestCenters(centers: readonly Center[], gridWidth: number, gridHeight: number, wrapX: boolean): Int16Array {
  
  const candidates = centers.flatMap(center => wrapX
    ? [{ ...center, x: center.x - gridWidth }, center, { ...center, x: center.x + gridWidth }]
    : [center]).sort((left, right) => left.x - right.x || left.id - right.id);
  const envelope = new Int32Array(candidates.length);
  const starts = new Float64Array(candidates.length);
  const costs = new Float64Array(candidates.length);
  const cellCount = gridWidth * gridHeight;
  const result = new Int16Array(cellCount);
  for (let y = 0; y < gridHeight; y += 1) {
    let size = 0;
    for (let index = 0; index < candidates.length; index += 1) {
      const candidate = candidates[index]!;
      costs[index] = (y - candidate.y) ** 2;
      let start = -Infinity;
      let dominated = false;
      while (size > 0) {
        const previousIndex = envelope[size - 1]!;
        const previous = candidates[previousIndex]!;
        if (candidate.x === previous.x) {
          if (costs[index]! > costs[previousIndex]! ||
            (costs[index] === costs[previousIndex] && candidate.id >= previous.id)) {
            dominated = true;
            break;
          }
          size -= 1;
          continue;
        }
        start = (candidate.x + previous.x) / 2
          + (costs[index]! - costs[previousIndex]!) / (2 * (candidate.x - previous.x));
        if (start > starts[size - 1]!) break;
        size -= 1;
      }
      if (dominated) continue;
      envelope[size] = index;
      starts[size] = size === 0 ? -Infinity : start;
      size += 1;
    }
    let active = 0;
    for (let x = 0; x < gridWidth; x += 1) {
      while (active + 1 < size && starts[active + 1]! < x) active += 1;
      let best = candidates[envelope[active]!]!;
      if (active + 1 < size && starts[active + 1] === x) {
        const next = candidates[envelope[active + 1]!]!;
        if (next.id < best.id) best = next;
      }
      result[y * gridWidth + x] = best.id;
    }
  }
  for (const center of centers) result[Math.round(center.y) * gridWidth + Math.round(center.x)] = center.id;
  return result;
}

export function generateMapTopology(
  source: MapDocument,
  pattern: TopologyPattern,
  areaCount: number,
  seed = 1
): MapDocument {
  const map = cloneMapState({ ...source, areaIds: new Int16Array(0) });
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  map.areaIds = generateTopologyAreaIds(gridWidth, gridHeight, areaCount, pattern, seed, map.wrapX);
  map.areas = {};
  map.adjacency = {};
  map.blockedEdges = [];
  map.oneWayEdges = [];
  
  map.visualLayers = map.visualLayers.map(layer => layer.kind === 'map'
    ? { ...layer, vectorAreaShapes: [], vectorBoundaries: [] } : layer);
  recomputeAreaGeometry(map);
  repairDisconnectedMapAreas(map);
  assertConnectedRasterAreas(map);
  placeAreaArmyAnchors(map, new Set(Object.keys(map.areas).map(Number)));
  return map;
}

export function generateTerrainTopology(
  source: MapDocument,
  terrain: TerrainType,
  pattern: TopologyPattern,
  areaCount: number,
  seed = 1
): RegionTopologyResult {
  const components = terrainCellComponents(source, terrain);
  const capacity = components.reduce((total, component) => total + componentPartitionCapacity(component), 0);
  const otherAreaCount = Object.values(source.areas).filter((area) => area.terrain !== terrain).length;
  const maximum = Math.min(capacity, MAX_NATIVE_AREA_ID + 1 - otherAreaCount);
  if (
    components.length === 0 ||
    !Number.isInteger(areaCount) ||
    areaCount < 1 ||
    components.length > maximum
  ) {
    throw new Error(t("error.topologyTerrainAreaRange", {
      terrain: t(terrain === "land" ? "area.land" : "area.sea"),
      min: components.length,
      max: maximum
    }));
  }

  areaCount = Math.max(components.length, Math.min(maximum, areaCount));
  const allocation = allocateComponentCounts(components, areaCount);
  const groups = new Int32Array(source.areaIds.length);
  groups.fill(-1);
  const distanceWorkspace = pattern === "voronoi" ? new Int32Array(source.areaIds.length) : undefined;
  const membershipWorkspace = new Uint8Array(source.areaIds.length);
  let groupOffset = 0;
  for (let index = 0; index < components.length; index += 1) {
    const count = allocation[index]!;
    groupOffset += partitionConnectedCells(
      source,
      components[index]!,
      count,
      pattern,
      seed + index * 104729,
      groupOffset,
      groups,
      distanceWorkspace,
      membershipWorkspace
    );
  }
  return applyTerrainPartition(source, terrain, { groups, count: groupOffset });
}

export function rebuildTerrainTopologyFromMap(
  source: MapDocument,
  candidate: MapDocument,
  terrain: TerrainType
): RegionTopologyResult {
  return applyTerrainPartition(source, terrain, candidateTerrainPartition(source, candidate, terrain));
}

export function applyTerrainTopologyPartition(source: MapDocument, terrain: TerrainType, groups: Int32Array, count: number, consumeSourceMetadata = false): RegionTopologyResult {
  if (groups.length !== source.areaIds.length || !Number.isInteger(count) || count < 1 || count > MAX_NATIVE_AREA_COUNT) {
    throw new Error("原生地块分区数据无效，当前地图已保留。");
  }
  const kinds = new Uint8Array(count);
  const targets = new Uint8Array(MAX_NATIVE_AREA_COUNT);
  for (const area of Object.values(source.areas)) if (area.terrain === terrain) targets[area.id] = areaVisualTerrain(area) === 'land' ? 1 : 2;
  for (let cell = 0; cell < groups.length; cell++) {
    const id = source.areaIds[cell]!, kind = id < 0 ? 0 : targets[id]!, group = groups[cell]!;
    if (kind === 0 ? group !== -1 : group < 0 || group >= count || kinds[group] !== 0 && kinds[group] !== kind) {
      throw new Error("原生地块分区越过海陆边界或遗漏像素，当前地图已保留。");
    }
    if (kind) kinds[group] = kind;
  }
  if (kinds.some(kind => kind === 0)) throw new Error("原生地块分区包含空地块，当前地图已保留。");
  return applyTerrainPartition(source, terrain, { groups, count }, undefined, consumeSourceMetadata);
}

export function generateRegionTopology(
  source: MapDocument,
  sourceAreaId: number,
  pattern: TopologyPattern,
  areaCount: number,
  seed = 1
): RegionTopologyResult {
  if (!source.areas[sourceAreaId]) throw new Error(t("error.topologySelectionMissing"));
  return generateSelectedTopology(source, [sourceAreaId], pattern, areaCount, seed);
}
