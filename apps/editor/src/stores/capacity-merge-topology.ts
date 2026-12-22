import {
  mapContentLayer,
  reconcileMapVectorBoundaries,
  remapMapVectorTopology,
  type AreaCapacityMerge,
  type MapDocument,
  type Rect
} from "@wc2/domain";
import { createSmoothedRasterAreaBoundaryLoops } from "@wc2/render-primitives";
import { rasterChangesBounds } from "./boundary-dirty-region";
import { combineRects, rectsIntersect } from "./rect-geometry";

export function createCapacityMergeWorkingMap(
  map: MapDocument,
  merges: readonly AreaCapacityMerge[]
): MapDocument {
  const areaIds = map.areaIds.slice();
  const areas = { ...map.areas };
  if (merges.length === 0) return { ...map, areaIds, areas };

  const mergeTargets = new Map<number, number>();
  for (const merge of merges) {
    mergeTargets.set(merge.removedAreaId, merge.survivorAreaId);
    for (const change of merge.changes) areaIds[change.index] = change.after;
    const survivor = areas[merge.survivorAreaId];
    const removed = areas[merge.removedAreaId];
    if (survivor && removed) {
      areas[merge.survivorAreaId] = {
        ...survivor,
        bounds: combineRects(survivor.bounds, removed.bounds)
      };
    }
    delete areas[merge.removedAreaId];
  }

  const workingMap: MapDocument = {
    ...map,
    areaIds,
    areas,
    visualLayers: remapMapVectorTopology(
      map.visualLayers,
      (areaId) => mergeTargets.get(areaId) ?? areaId
    )
  };
  const mapLayer = mapContentLayer(workingMap);
  if (!mapLayer) return workingMap;

  const seedAreaIds = collectCapacityMergeTopologySeedAreaIds(map, workingMap, merges, mergeTargets);
  const shapesByAreaId = new Map(mapLayer.vectorAreaShapes.map((shape) => [shape.areaId, shape]));
  for (const areaId of seedAreaIds) shapesByAreaId.delete(areaId);
  for (const removedAreaId of mergeTargets.keys()) shapesByAreaId.delete(removedAreaId);
  const loopsByAreaId = createSmoothedRasterAreaBoundaryLoops(workingMap, 2, seedAreaIds);
  for (const [areaId, loops] of loopsByAreaId) {
    shapesByAreaId.set(areaId, {
      areaId,
      loops: loops.map((loop) => loop.points.map((point) => ({ ...point })))
    });
  }
  mapLayer.vectorAreaShapes = [...shapesByAreaId.values()];
  workingMap.visualLayers = reconcileMapVectorBoundaries(workingMap.visualLayers);
  return workingMap;
}

function collectCapacityMergeTopologySeedAreaIds(
  originalMap: MapDocument,
  workingMap: MapDocument,
  merges: readonly AreaCapacityMerge[],
  mergeTargets: ReadonlyMap<number, number>
): number[] {
  const areaIds = new Set<number>();
  const addArea = (areaId: number): void => {
    const resolved = mergeTargets.get(areaId) ?? areaId;
    if (resolved >= 0 && workingMap.areas[resolved]) areaIds.add(resolved);
  };
  for (const merge of merges) {
    addArea(merge.survivorAreaId);
    for (const areaId of originalMap.adjacency[merge.survivorAreaId] ?? []) addArea(areaId);
    for (const areaId of originalMap.adjacency[merge.removedAreaId] ?? []) addArea(areaId);
  }

  const dirtyBounds = merges
    .map((merge) => rasterChangesBounds(originalMap, merge.changes))
    .filter((bounds): bounds is Rect => bounds !== null);
  const survivorAreaIds = new Set(merges.map((merge) => merge.survivorAreaId));
  for (const boundary of mapContentLayer(workingMap)?.vectorBoundaries ?? []) {
    const touchesSurvivor = survivorAreaIds.has(boundary.areaA) || survivorAreaIds.has(boundary.areaB);
    if (!touchesSurvivor && !dirtyBounds.some((bounds) => rectsIntersect(boundary.bounds, bounds))) continue;
    addArea(boundary.areaA);
    addArea(boundary.areaB);
  }
  return [...areaIds];
}
