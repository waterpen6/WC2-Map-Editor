import { createLineworkStroke, createMapContentLayer, restoreAreaGeometryCache, type MapDocument } from '@wc2/domain';
import type { AreaSplitRequest, PreparedAreaSplit } from './area-split-protocol';
import { prepareLineworkGeneration } from './linework-generation-preparation';

export function prepareAreaSplit(
  request: AreaSplitRequest,
  map: MapDocument = createAreaSplitWorkingMap(request),
  options: { deferTopologyRepair?: boolean; onStage?: (name: string) => void } = {}
): PreparedAreaSplit {
  const identity = { mapUid: request.mapUid, mapRevision: request.mapRevision, geometryRevision: request.geometryRevision };
  const stroke = createLineworkStroke(map, request.points, request.boundaryStrokeId, 0);
  if (!stroke) return { ...identity, ok: false, reason: 'stroke-too-short' };
  const result = prepareLineworkGeneration({ ...request, strokes: [stroke],
    
    lineworkLayerId: request.boundaryStrokeId, landColor: '' }, undefined,
    { workingMap: map, ...(options.onStage ? { onStage: options.onStage } : {}), allowEmptyAreas: false });
  if (!result.ok) return { ...identity, ok: false, reason: result.reason === 'no-linework' ? 'stroke-too-short' : result.reason };
  return { ...identity, ok: true, state: result.state, mapLayer: result.mapLayer,
    forwardAreaIds: result.forwardAreaIds, undoAreaIds: result.undoAreaIds,
    selectedAreaId: result.selectedAreaIds[0]!,
    ...(result.dirtyBounds ? { dirtyBounds: result.dirtyBounds, rasterBounds: result.dirtyBounds } : {}) };
}

export function createAreaSplitWorkingMap(request: AreaSplitRequest): MapDocument {
  const map = { uid: request.mapUid, width: request.width, height: request.height, gridSize: request.gridSize,
    wrapX: request.wrapX, areaIds: request.areaIds, areas: request.areas, adjacency: request.adjacency,
    blockedEdges: request.blockedEdges, oneWayEdges: request.oneWayEdges,
    visualLayers: [request.mapLayer ?? createMapContentLayer(request.mapUid)] } as unknown as MapDocument;
  restoreAreaGeometryCache(map, request.geometryCache);
  return map;
}
