import {
  MAX_NATIVE_AREA_ID, RasterPatchCommand, areaVisualTerrain, coalesceMapVectorBoundaries,
  createMapContentLayer, remapMapVectorTopology, restoreAreaGeometryCache, snapshotAreaGeometryCache,
  nativePartitionRasterChanges, repairNativePartitionRaster,
  type MapDocument, type RasterAreaStyle
} from '@wc2/domain';
import { createExactLineworkTopology } from '@wc2/render-primitives';
import { message } from '@wc2/i18n';
import type { LineworkGenerationRequest, PreparedLineworkGeneration } from './linework-generation-protocol';
import { rasterChangesBounds } from '../stores/boundary-dirty-region';

export function prepareLineworkGeneration(
  request: LineworkGenerationRequest,
  onProgress: (completed: number, total: number) => void = () => undefined,
  options: { workingMap?: MapDocument; onStage?: (name: string) => void; allowEmptyAreas?: boolean } = {}
): PreparedLineworkGeneration {
  const identity = { mapUid: request.mapUid, mapRevision: request.mapRevision,
    geometryRevision: request.geometryRevision, lineworkLayerId: request.lineworkLayerId };
  if (!request.strokes.length) return { ...identity, ok: false, reason: 'no-linework' };
  const layer = request.mapLayer ?? createMapContentLayer(request.mapUid);
  const map = options.workingMap ?? {
    uid: request.mapUid, width: request.width, height: request.height, gridSize: request.gridSize,
    wrapX: request.wrapX, areaIds: request.areaIds, areas: request.areas,
    adjacency: request.adjacency, blockedEdges: request.blockedEdges, oneWayEdges: request.oneWayEdges,
    visualLayers: [layer]
  } as unknown as MapDocument;
  restoreAreaGeometryCache(map, request.geometryCache);
  onProgress(0, 3);
  const exact = createExactLineworkTopology(map, request.strokes,
    `linework-exact:${request.lineworkLayerId}:${request.mapRevision}`, request.coastline, options.allowEmptyAreas, options.onStage);
  options.onStage?.('split-plan');
  if (!exact) return { ...identity, ok: false, reason: 'line-does-not-split' };
  onProgress(1, 3);
  const beforeIds = new Set(Object.keys(map.areas).map(Number));
  const styles: RasterAreaStyle[] = [...exact.sources].map(([areaId, sourceId]) => {
    const source = map.areas[sourceId];
    return source ? { areaId, terrain: source.terrain, color: source.color,
      usesGlobalColor: source.usesGlobalColor, inheritFromAreaId: sourceId }
      : { areaId, terrain: 'land', color: request.landColor, usesGlobalColor: true };
  });
  const originalVisualTerrain = new Map([...exact.sources].map(([id, source]) => [id, areaVisualTerrain(map.areas[source])]));
  const command = new RasterPatchCommand(map, exact.changes, message('history.generateFromLinework'), styles);
  let dirtyBounds = rasterChangesBounds(map, exact.changes);
  command.execute();
  options.onStage?.('split-raster');
  const changedIds = new Set(exact.shapes.map(shape => shape.areaId));
  const rawLayer = { ...layer,
    vectorAreaShapes: [...layer.vectorAreaShapes.filter(shape => !changedIds.has(shape.areaId)), ...exact.shapes],
    vectorBoundaries: [...layer.vectorBoundaries.filter(boundary => !changedIds.has(boundary.areaA) && !changedIds.has(boundary.areaB)),
      ...exact.retainedBoundaries, ...coalesceMapVectorBoundaries(exact.boundaries, 1e-7)]
  };
  const mapLayer = remapMapVectorTopology([rawLayer], id => command.resolveAreaId(id))[0];
  if (!mapLayer || mapLayer.kind !== 'map') throw new Error('线稿生成的地图图层无效，原地图和线稿已保留。');
  map.visualLayers = map.visualLayers.map(current => current.kind === 'map' ? mapLayer : current);
  options.onStage?.('split-vectors');
  
  for (const [id, source] of exact.sources) {
    const resolved = command.resolveAreaId(id);
    if (source >= 0 && resolved !== null && map.areas[resolved]) map.areas[resolved]!.visualTerrain = originalVisualTerrain.get(id)!;
  }
  const repaired = repairNativePartitionRaster(map, nativePartitionRasterChanges(map, request.nativeArtwork));
  if (repaired.length) dirtyBounds = rasterChangesBounds(map, [...exact.changes, ...repaired]);
  
  
  const forwardAreaIds = new Int16Array(MAX_NATIVE_AREA_ID + 1).fill(-1);
  const undoAreaIds = new Int16Array(MAX_NATIVE_AREA_ID + 1).fill(-1);
  for (let id = 0; id <= MAX_NATIVE_AREA_ID; id++) {
    const resolved = command.resolveAreaId(id);
    if (resolved !== null) { forwardAreaIds[id] = resolved; if (beforeIds.has(id)) undoAreaIds[resolved] = id; }
  }
  onProgress(3, 3);
  return { ...identity, ok: true,
    state: { areaIds: map.areaIds, geometryCache: snapshotAreaGeometryCache(map), areas: map.areas,
      adjacency: map.adjacency, blockedEdges: map.blockedEdges, oneWayEdges: map.oneWayEdges },
    mapLayer, forwardAreaIds, undoAreaIds,
    selectedAreaIds: [...exact.sources.keys()].flatMap(id => { const resolved = command.resolveAreaId(id); return resolved === null ? [] : [resolved]; }),
    consumedStrokeIds: exact.consumedStrokeIds, pathCount: exact.sources.size,
    autoClosedCount: exact.completedStrokeCount, terrainChanged: [...exact.sources.values()].some(id => id < 0),
    ...(dirtyBounds && !command.remapsRasterIds ? { dirtyBounds } : {})
  };
}
