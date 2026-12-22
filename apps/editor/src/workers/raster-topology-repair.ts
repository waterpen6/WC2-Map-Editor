import {
  coalesceMapVectorBoundaries,
  createMapContentLayer,
  removeMapVectorTopologyForAreas,
  mapContentLayer,
  type MapContentVisualLayer,
  type MapDocument,
  type Rect
} from "@wc2/domain";
import { createSmoothedAreaBoundaryTopology, RASTER_BOUNDARY_ID_PREFIX } from "@wc2/render-primitives";

export function rebuildRasterVectorTopology(
  map: MapDocument,
  areaIds: Iterable<number>,
  coastline?: Parameters<typeof createSmoothedAreaBoundaryTopology>[3]
): { layer: MapContentVisualLayer; dirtyBounds: Rect | null } {
  const before = mapContentLayer(map) ?? createMapContentLayer(map.uid);
  const affected = new Set(areaIds);
  
  
  const legacy = { ...before, vectorBoundaries: before.vectorBoundaries.filter((boundary) =>
    !boundary.id.startsWith(RASTER_BOUNDARY_ID_PREFIX)) };
  const invalidated = removeMapVectorTopologyForAreas([legacy], affected)[0] as MapContentVisualLayer;
  const retainedShapes = new Set(invalidated.vectorAreaShapes.map((shape) => shape.areaId));
  const retainedBoundaries = new Set(invalidated.vectorBoundaries);
  for (const shape of before.vectorAreaShapes) {
    if (!retainedShapes.has(shape.areaId)) affected.add(shape.areaId);
  }
  for (const boundary of legacy.vectorBoundaries) {
    if (retainedBoundaries.has(boundary)) continue;
    affected.add(boundary.areaA);
    affected.add(boundary.areaB);
  }
  const layer: MapContentVisualLayer = {
    ...before,
    vectorAreaShapes: before.vectorAreaShapes.filter((shape) => !affected.has(shape.areaId)),
    vectorBoundaries: before.vectorBoundaries.filter((boundary) =>
      !affected.has(boundary.areaA) && !affected.has(boundary.areaB))
  };
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const include = (bounds: Rect): void => {
    const crossesSeam = map.wrapX && (bounds.x < 0 || bounds.x + bounds.width > map.width);
    minX = Math.min(minX, crossesSeam ? 0 : bounds.x);
    maxX = Math.max(maxX, crossesSeam ? map.width : bounds.x + bounds.width);
    minY = Math.min(minY, bounds.y);
    maxY = Math.max(maxY, bounds.y + bounds.height);
  };
  for (const boundary of before.vectorBoundaries) {
    if (affected.has(boundary.areaA) || affected.has(boundary.areaB)) include(boundary.bounds);
  }
  for (const shape of before.vectorAreaShapes) {
    if (!affected.has(shape.areaId)) continue;
    for (const loop of shape.loops) {
      for (const point of loop) include({ ...point, width: 0, height: 0 });
    }
  }
  const requested = [...affected].filter((id) => id >= 0 && map.areas[id]);
  for (const id of requested) include(map.areas[id]!.bounds);
  const topology = createSmoothedAreaBoundaryTopology({ ...map, visualLayers: [layer] }, 2, requested, coastline);
  layer.vectorAreaShapes.push(...[...topology.loops].map(([areaId, loops]) => ({
    areaId,
    loops: loops.map((loop) => loop.points)
  })));
  
  layer.vectorBoundaries.push(...coalesceMapVectorBoundaries(
    topology.boundaries.map((boundary, index) => ({
      ...boundary, id: `${RASTER_BOUNDARY_ID_PREFIX}shared:arc-v1:${boundary.areaA}:${boundary.areaB}:${index}`
    }))
  ));
  const padding = map.gridSize * 5;
  const x = Math.max(0, minX - padding);
  const y = Math.max(0, minY - padding);
  const dirtyBounds = Number.isFinite(minX) ? {
    x, y,
    width: Math.min(map.width, maxX + padding) - x,
    height: Math.min(map.height, maxY + padding) - y
  } : null;
  return { layer, dirtyBounds };
}
