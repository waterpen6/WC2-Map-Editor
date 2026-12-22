import { message } from "@wc2/i18n";
import { projectAreaIncome } from "./area-income-projection";
import { placeAreaArmyAnchors } from "./area-integrity";
import { remapMapPassages, mapEntryCosts, applyMapEntryCosts } from "./area-passage";
import type { Command, CommandLabel } from "./commands";
import {
  restoreAreaGeometryCache,
  snapshotAreaGeometryCache,
  remapAreaIdsAndRecomputeGeometry,
  type AreaGeometrySnapshot
} from "./topology";
import type {
  MapArea,
  MapDocument,
  TerrainType
} from "./types";

export interface TerrainDivisionMergePlan {
  remap: ReadonlyMap<number, number>;
  survivorByTarget: ReadonlyMap<number, number>;
}

export interface TerrainDivisionMergeState {
  areaIds: Int16Array;
  geometryCache?: AreaGeometrySnapshot | null;
  areas: Record<number, MapArea>;
  adjacency: Record<number, number[]>;
  blockedEdges: string[];
  oneWayEdges?: MapDocument["oneWayEdges"];
}

export function createAreaMergePlan(
  map: MapDocument,
  survivorId: number,
  removedId: number
): TerrainDivisionMergePlan | null {
  if (survivorId === removedId || !map.areas[survivorId] || !map.areas[removedId]) return null;
  const sourceIds = Object.keys(map.areas)
    .map(Number)
    .filter((id) => Number.isInteger(id) && id >= 0)
    .sort((left, right) => left - right);
  const retained = sourceIds.filter(id => id !== removedId);
  const occupied = new Set(retained);
  const vacant = Array.from({ length: retained.length }, (_, id) => id).filter(id => !occupied.has(id));
  const overflow = retained.filter(id => id >= retained.length).sort((a, b) => b - a);
  const compact = new Map(overflow.map((id, index) => [id, vacant[index]!]));
  const target = (id: number) => compact.get(id) ?? id;
  return { remap: new Map(sourceIds.map(id => [id, target(id === removedId ? survivorId : id)])),
    survivorByTarget: new Map(retained.map(id => [target(id), id])) };
}

export function createTerrainDivisionMergePlan(
  map: MapDocument,
  terrain: TerrainType
): TerrainDivisionMergePlan | null {
  const sourceIds = Object.keys(map.areas)
    .map(Number)
    .filter((id) => Number.isInteger(id) && id >= 0)
    .sort((left, right) => left - right);
  const maximumId = sourceIds.at(-1) ?? -1;
  if (maximumId < 0) return null;

  const parent = new Int32Array(maximumId + 1);
  parent.fill(-1);
  const counts = new Uint32Array(maximumId + 1);
  for (const id of sourceIds) {
    if (map.areas[id]?.terrain === terrain) parent[id] = id;
  }

  let merged = false;
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const geometry = snapshotAreaGeometryCache(map);
  if (geometry) {
    for (const [id, extent] of geometry.extents) counts[id] = extent.count;
    for (const [, edge] of geometry.adjacencyEdges) merged = unionTerrainAreas(parent, edge.left, edge.right) || merged;
  } else for (let y = 0; y < gridHeight; y += 1) {
    for (let x = 0; x < gridWidth; x += 1) {
      const index = y * gridWidth + x;
      const areaId = map.areaIds[index] ?? -1;
      if (areaId >= 0 && areaId < counts.length) counts[areaId] = (counts[areaId] ?? 0) + 1;
      if (x + 1 < gridWidth) {
        merged = unionTerrainAreas(parent, areaId, map.areaIds[index + 1] ?? -1) || merged;
      }
      if (y + 1 < gridHeight) {
        merged = unionTerrainAreas(parent, areaId, map.areaIds[index + gridWidth] ?? -1) || merged;
      }
    }
    if (map.wrapX && gridWidth > 1) {
      merged = unionTerrainAreas(
        parent,
        map.areaIds[y * gridWidth] ?? -1,
        map.areaIds[y * gridWidth + gridWidth - 1] ?? -1
      ) || merged;
    }
  }
  if (!merged) return null;

  const survivorByRoot = new Map<number, number>();
  for (const id of sourceIds) {
    if ((parent[id] ?? -1) < 0 || counts[id] === 0) continue;
    const root = findRoot(parent, id);
    const current = survivorByRoot.get(root);
    if (
      current === undefined ||
      counts[id]! > counts[current]! ||
      (counts[id] === counts[current] && id < current)
    ) {
      survivorByRoot.set(root, id);
    }
  }

  const canonicalBySource = new Map<number, number>();
  for (const id of sourceIds) {
    if (counts[id] === 0) continue;
    const canonical = (parent[id] ?? -1) < 0
      ? id
      : survivorByRoot.get(findRoot(parent, id)) ?? id;
    canonicalBySource.set(id, canonical);
  }
  return createCompactedMergePlan(canonicalBySource);
}

export function createCompactedMergePlan(
  canonicalBySource: ReadonlyMap<number, number>
): TerrainDivisionMergePlan {
  const canonicalIds = [...new Set(canonicalBySource.values())]
    .sort((left, right) => left - right);
  const occupied = new Set(canonicalIds);
  const vacant = Array.from({ length: canonicalIds.length }, (_, id) => id).filter(id => !occupied.has(id));
  const overflow = canonicalIds.filter(id => id >= canonicalIds.length).sort((a, b) => b - a);
  const moved = new Map(overflow.map((id, index) => [id, vacant[index]!]));
  const targetByCanonical = new Map(canonicalIds.map(id => [id, moved.get(id) ?? id]));
  const remap = new Map<number, number>();
  const survivorByTarget = new Map<number, number>();
  for (const [source, canonical] of canonicalBySource) {
    const target = targetByCanonical.get(canonical)!;
    remap.set(source, target);
    survivorByTarget.set(target, canonical);
  }
  return { remap, survivorByTarget };
}

export function applyTerrainDivisionMerge(
  map: MapDocument,
  plan: TerrainDivisionMergePlan,
  options: { deferAnchors?: boolean } = {}
): void {
  const sourceAreas = map.areas;
  const changedTargets = new Set<number>();
  for (const [source, target] of plan.remap) if (source !== target) changedTargets.add(target);
  const incomeRelations = new Map([...plan.remap].filter(([, target]) => changedTargets.has(target))
    .map(([source, target]) => [source, new Map([[target, 1]])]));
  const projected = { ...map, areas: Object.fromEntries([...plan.survivorByTarget].filter(([target]) => changedTargets.has(target))
    .map(([target, source]) => [target, { ...sourceAreas[source]!, id: target }])) };
  projectAreaIncome(projected, new Map(Object.values(sourceAreas).map(area => [area.id, area])), incomeRelations);
  const originsByTarget = new Map<number, Set<number>>();
  const xmlOriginsByTarget = new Map<number, Set<number>>();
  for (const [source, target] of plan.remap) {
    if (!changedTargets.has(target)) continue;
    const origins = originsByTarget.get(target) ?? new Set<number>();
    for (const origin of sourceAreas[source]?.sourceAreaIds ?? []) origins.add(origin);
    originsByTarget.set(target, origins);
    const xmlOrigins = xmlOriginsByTarget.get(target) ?? new Set<number>();
    for (const origin of sourceAreas[source]?.sourceXmlIds ?? []) xmlOrigins.add(origin);
    xmlOriginsByTarget.set(target, xmlOrigins);
  }
  const entryCosts = mapEntryCosts(map, id => plan.remap.get(id));
  const passages = remapMapPassages(map, id => plan.remap.get(id));
  remapAreaIdsAndRecomputeGeometry(map, plan.remap);
  Object.assign(map, passages);
  for (const [target, survivor] of plan.survivorByTarget) {
    const geometry = map.areas[target];
    const source = sourceAreas[survivor];
    if (!geometry || !source) continue;
    if (!changedTargets.has(target)) { map.areas[target] = source; continue; }
    map.areas[target] = {
      ...structuredClone(source),
      id: target,
      sourceAreaIds: [...(originsByTarget.get(target) ?? [])].sort((a, b) => a - b),
      sourceXmlIds: [...(xmlOriginsByTarget.get(target) ?? [])].sort((a, b) => a - b),
      tax: projected.areas[target]!.tax,
      industry: projected.areas[target]!.industry,
      resourceYields: projected.areas[target]!.resourceYields ?? {},
      resourceEdits: projected.areas[target]!.resourceEdits ?? [],
      type: projected.areas[target]!.type,
      ...(projected.areas[target]!.economyEdited ? { economyEdited: projected.areas[target]!.economyEdited } : {}),
      bounds: geometry.bounds
    };
  }
  applyMapEntryCosts(map, entryCosts);
  if (!options.deferAnchors) {
    const seen = new Set<number>(), merged = new Set<number>();
    for (const target of plan.remap.values()) {
      if (seen.has(target)) merged.add(target);
      seen.add(target);
    }
    placeAreaArmyAnchors(map, merged);
  }
}

export class TerrainDivisionMergeCommand implements Command {
  readonly label: CommandLabel;
  private readonly beforeState: TerrainDivisionMergeState;
  private afterState: TerrainDivisionMergeState | null;

  constructor(
    private readonly map: MapDocument,
    private readonly plan: TerrainDivisionMergePlan,
    label: CommandLabel = message("history.removeTerrainDivisions"),
    preparedAfterState?: TerrainDivisionMergeState
  ) {
    this.label = label;
    this.beforeState = snapshotTerrainDivisionMergeState(map);
    this.afterState = preparedAfterState ?? null;
  }

  get memoryCost(): number {
    return estimateTerrainDivisionMergeStateMemory(this.beforeState)
      + (this.afterState ? estimateTerrainDivisionMergeStateMemory(this.afterState) : 0)
      + 1024;
  }

  execute(): void {
    if (this.afterState) {
      applyTerrainDivisionMergeState(this.map, this.afterState);
      return;
    }
    applyTerrainDivisionMerge(this.map, this.plan);
    this.afterState = snapshotTerrainDivisionMergeState(this.map);
  }

  undo(): void {
    applyTerrainDivisionMergeState(this.map, this.beforeState);
  }

  resolveAreaId(id: number): number | null {
    return this.plan.remap.get(id) ?? null;
  }

  resolveAreaIdAfterUndo(id: number): number | null {
    return this.plan.survivorByTarget.get(id) ?? null;
  }
}

function estimateTerrainDivisionMergeStateMemory(state: TerrainDivisionMergeState): number {
  const adjacencyBytes = Object.values(state.adjacency)
    .reduce((bytes, neighbors) => bytes + 32 + neighbors.length * 8, 0);
  const blockedEdgeBytes = state.blockedEdges
    .reduce((bytes, edge) => bytes + edge.length * 2 + 16, 0);
  return state.areaIds.byteLength
    + Object.keys(state.areas).length * 768
    + adjacencyBytes
    + blockedEdgeBytes
    + (state.oneWayEdges?.length ?? 0) * 48;
}

function snapshotTerrainDivisionMergeState(map: MapDocument): TerrainDivisionMergeState {
  return {
    areaIds: map.areaIds.slice(),
    geometryCache: snapshotAreaGeometryCache(map),
    areas: structuredClone(map.areas),
    adjacency: structuredClone(map.adjacency),
    blockedEdges: [...map.blockedEdges],
    oneWayEdges: structuredClone(map.oneWayEdges ?? [])
  };
}

function applyTerrainDivisionMergeState(
  map: MapDocument,
  state: TerrainDivisionMergeState
): void {
  if (map.areaIds.length === state.areaIds.length) map.areaIds.set(state.areaIds);
  else map.areaIds = state.areaIds.slice();
  map.areas = structuredClone(state.areas);
  map.adjacency = structuredClone(state.adjacency);
  map.blockedEdges = [...state.blockedEdges];
  map.oneWayEdges = structuredClone(state.oneWayEdges ?? []);
  restoreAreaGeometryCache(map, state.geometryCache);
}

function unionTerrainAreas(parent: Int32Array, left: number, right: number): boolean {
  if (
    left < 0 ||
    right < 0 ||
    left === right ||
    left >= parent.length ||
    right >= parent.length ||
    (parent[left] ?? -1) < 0 ||
    (parent[right] ?? -1) < 0
  ) return false;
  const leftRoot = findRoot(parent, left);
  const rightRoot = findRoot(parent, right);
  if (leftRoot === rightRoot) return false;
  if (leftRoot < rightRoot) parent[rightRoot] = leftRoot;
  else parent[leftRoot] = rightRoot;
  return true;
}

function findRoot(parent: Int32Array, id: number): number {
  let root = id;
  while (parent[root] !== root) root = parent[root]!;
  let cursor = id;
  while (cursor !== root) {
    const next = parent[cursor]!;
    parent[cursor] = root;
    cursor = next;
  }
  return root;
}
