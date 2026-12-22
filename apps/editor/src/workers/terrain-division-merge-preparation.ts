import {
  applyTerrainDivisionMerge,
  assertCompactAreaMerge,
  createTerrainDivisionMergePlan,
  createSmallAreaMergePlan,
  mergeSmallVectorFragments,
  repairDisconnectedMapAreas,
  snapshotAreaGeometryCache,
  restoreAreaGeometryCache,
  type AreaIntegrityRepair,
  type TerrainDivisionMergePlan,
  type SmallAreaMergeAnalysis,
  type MapDocument
} from "@wc2/domain";
import { createTerrainDivisionMergeVisualLayers } from "../stores/terrain-division-merge-visual";
import { placeMergedAreaArmies } from "./merged-area-anchors";
import { completeMixedAreaTopology } from '@wc2/render-primitives';
import type {
  PreparedTerrainDivisionMerge,
  TerrainDivisionMergeRequest
} from "./terrain-division-merge-protocol";

export function prepareTerrainDivisionMerge(
  request: TerrainDivisionMergeRequest,
  onAnalysis?: (analysis: SmallAreaMergeAnalysis) => void
): PreparedTerrainDivisionMerge | null {
  const map = createWorkingMap(request);
  const vectorFragments = request.maxAreaCells === undefined ? 0 : mergeSmallVectorFragments(map, request.maxAreaCells);
  const originalIds = new Set(Object.keys(map.areas).map(Number));
  const preserved = new Set(request.preservedVectorAreaIds
    ?? request.mapLayer?.vectorAreaShapes.map(shape => shape.areaId) ?? []);
  const multipartSource = request.plan ? request.multipartSource : undefined;
  if (request.plan && multipartSource === undefined) assertCompactAreaMerge(map, request.plan);
  if (request.plan && multipartSource !== undefined) {
    const target = request.plan.remap.get(multipartSource);
    const members = [...request.plan.remap].filter(([, id]) => id === target);
    if (target === undefined || members.length !== 2 || request.plan.survivorByTarget.get(target) !== multipartSource
      || members.some(([id]) => map.areas[id]?.terrain !== 'land')) {
      throw new Error('离岛只能并入所选陆地。');
    }
    if (request.mapLayer) {
      const completed = completeMixedAreaTopology(map, members.map(([source]) => source));
      if (completed) map.visualLayers = [completed];
    }
  }
  
  
  let repaired: AreaIntegrityRepair | undefined = request.maxAreaCells !== undefined
    ? repairDisconnectedMapAreas(map, undefined, preserved) : undefined;
  const beforeVisualRepair = [...(repaired?.affectedAreaIds ?? [])];
  let plan = request.plan ?? (request.maxAreaCells !== undefined
    ? createSmallAreaMergePlan(map, request.maxAreaCells, onAnalysis)
    : createTerrainDivisionMergePlan(map, request.terrain!));
  const visualPlan = plan;
  if (plan) {
    map.visualLayers = createTerrainDivisionMergeVisualLayers(map.visualLayers, plan);
    applyTerrainDivisionMerge(map, plan, { deferAnchors: true });
    if (multipartSource !== undefined) map.areas[plan.remap.get(multipartSource)!]!.multipartTerritory = true;
  }
  const anchorIds = new Set<number>();
  if (repaired) {
    for (const id of repaired.affectedAreaIds) anchorIds.add(plan?.remap.get(id) ?? id);
  } else if (plan && multipartSource === undefined) {
    const counts = new Map<number, number>();
    for (const id of plan.remap.values()) counts.set(id, (counts.get(id) ?? 0) + 1);
    const mergedIds = new Set([...counts].filter(([, count]) => count > 1).map(([id]) => id));
    const preservedTargets = new Set(plan.remap.values());
    for (const [source, target] of plan.remap) if (!preserved.has(source)) preservedTargets.delete(target);
    repaired = repairDisconnectedMapAreas(map, mergedIds, preservedTargets);
    for (const id of repaired.affectedAreaIds) anchorIds.add(id);
  }
  const repairedFragments = vectorFragments + (repaired?.reassignedFragments ?? 0) + (repaired?.splitFragments ?? 0);
  if (!plan && !repairedFragments) return null;
  if (!plan) {
    const identity = new Map(Object.keys(map.areas).map(Number).map(id => [id, id]));
    plan = { remap: identity, survivorByTarget: identity };
  }
  if (multipartSource === undefined) placeMergedAreaArmies(map, plan, anchorIds);
  const sourceForSplit = repaired?.sourceAreaBySplitId ?? new Map<number, number>();
  const capacityMerges = repaired?.mergedAreaByRemovedId ?? new Map<number, number>();
  const remap = new Map([...plan.remap].filter(([source]) => originalIds.has(source)));
  if (request.maxAreaCells !== undefined) {
    for (const [removed, survivor] of capacityMerges) remap.set(removed, plan.remap.get(survivor) ?? survivor);
  } else {
    for (const [source, target] of remap) remap.set(source, capacityMerges.get(target) ?? target);
  }
  const resultPlan: TerrainDivisionMergePlan = {
    remap,
    survivorByTarget: new Map(Object.keys(map.areas).map(Number).map(id => {
      const survivor = request.maxAreaCells !== undefined
        ? plan!.survivorByTarget.get(id) ?? id
        : plan!.survivorByTarget.get(sourceForSplit.get(id) ?? id) ?? id;
      return [id, request.maxAreaCells !== undefined ? sourceForSplit.get(survivor) ?? survivor : survivor];
    }))
  };
  const mapLayer = map.visualLayers.find((layer) => layer.kind === "map");
  const changedSources = new Set([...resultPlan.remap].filter(([from, to]) => from !== to).map(([from]) => from));
  const extents = request.geometryCache?.extents.filter(([id]) => changedSources.has(id));
  const rasterBounds = !repairedFragments && extents?.length === changedSources.size && extents.length ? (() => {
    const left = Math.min(...extents.map(([, e]) => e.minX)), top = Math.min(...extents.map(([, e]) => e.minY));
    const right = Math.max(...extents.map(([, e]) => e.maxX)) + 1, bottom = Math.max(...extents.map(([, e]) => e.maxY)) + 1;
    return { x: left * map.gridSize, y: top * map.gridSize, width: (right - left) * map.gridSize, height: (bottom - top) * map.gridSize };
  })() : undefined;
  return {
    mapUid: request.mapUid,
    mapRevision: request.mapRevision,
    geometryRevision: request.geometryRevision,
    plan: resultPlan,
    repairedFragments,
    ...(rasterBounds ? { rasterBounds } : {}),
    affectedAreaIds: [...new Set([
      ...beforeVisualRepair.map(id => resultPlan.remap.get(id) ?? id),
      ...(request.maxAreaCells === undefined ? repaired?.affectedAreaIds ?? [] : [])
    ])].filter(id => Boolean(map.areas[id])),
    ...(request.deferVisuals ? { visualEdit: { before: beforeVisualRepair,
      plan: visualPlan ?? plan, after: request.maxAreaCells === undefined ? [...(repaired?.affectedAreaIds ?? [])] : [] } } : {}),
    state: {
      areaIds: map.areaIds,
      geometryCache: snapshotAreaGeometryCache(map),
      areas: map.areas,
      adjacency: map.adjacency,
      blockedEdges: map.blockedEdges,
      oneWayEdges: map.oneWayEdges
    },
    mapLayer: mapLayer?.kind === "map" ? mapLayer : null
  };
}

function createWorkingMap(request: TerrainDivisionMergeRequest): MapDocument {
  const map = {
    uid: request.mapUid,
    width: request.width,
    height: request.height,
    gridSize: request.gridSize,
    wrapX: request.wrapX,
    areaIds: request.areaIds,
    areas: request.areas,
    adjacency: request.adjacency,
    blockedEdges: request.blockedEdges,
    oneWayEdges: request.oneWayEdges,
    visualLayers: request.mapLayer ? [request.mapLayer] : []
  } as unknown as MapDocument;
  restoreAreaGeometryCache(map, request.geometryCache);
  return map;
}
