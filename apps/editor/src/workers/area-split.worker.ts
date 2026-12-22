import type { MapDocument } from "@wc2/domain";
import { setLocale, t } from "@wc2/i18n";
import type {
  AreaSplitWorkerMessage,
  AreaSplitResponse
} from "./area-split-protocol";
import { createAreaSplitWorkingMap, prepareAreaSplit } from "./area-split-preparation";
import { unpackMapContentLayer, type TransferableMapDocument } from '../services/project-worker-snapshot';
import { MapEditHydration } from './map-edit-transfer';
import { mapLayerDelta } from './map-layer-delta';
import { packTopology, unpackTopology, topologyBuffers } from './topology-transfer';

interface WorkerContext {
  onmessage: ((event: MessageEvent<AreaSplitWorkerMessage>) => void) | null;
  postMessage(message: AreaSplitResponse, transfer?: Transferable[]): void;
}

const context = self as unknown as WorkerContext;
let cached: { map: MapDocument; requestId: number; geometryRevision: number | null } | null = null;
const hydration = new MapEditHydration();

context.onmessage = (event) => {
  const request = event.data;
  if ('type' in request && request.type === 'map-edit-chunk') { hydration.receive(request); return; }
  if ("type" in request) {
    if (cached?.requestId === request.requestId && cached.map.uid === request.mapUid) {
      cached.geometryRevision = request.geometryRevision;
    }
    return;
  }
  try {
    setLocale(request.locale);
    const hydrated = hydration.restore({ areas: request.areas, adjacency: request.adjacency,
      visualLayers: request.packedMapLayer ? [request.packedMapLayer] : [] } as unknown as TransferableMapDocument, request.geometryPoints);
    request.areas = hydrated.areas; request.adjacency = hydrated.adjacency;
    if (hydrated.visualLayers[0]?.kind === 'map') request.packedMapLayer = hydrated.visualLayers[0];
    if (request.packedMapLayer) request.mapLayer = unpackMapContentLayer(request.packedMapLayer);
    if (request.packedTopology) request.geometryCache = unpackTopology(request.packedTopology);
    const reusable = cached?.map.uid === request.mapUid && cached.geometryRevision === request.geometryRevision &&
      cached.map.width === request.width && cached.map.height === request.height &&
      cached.map.gridSize === request.gridSize && cached.map.wrapX === request.wrapX;
    const map = reusable ? cached!.map : createAreaSplitWorkingMap(request);
    cached = null;
    if (reusable) {
      map.areas = request.areas;
      map.adjacency = request.adjacency;
      map.blockedEdges = request.blockedEdges;
      map.oneWayEdges = request.oneWayEdges;
      if (request.mapLayer) map.visualLayers = [request.mapLayer];
    }
    let result = prepareAreaSplit(request, map);
    if (result.ok) {
      cached = { map, requestId: request.requestId, geometryRevision: null };
      
      result = { ...result, state: { ...result.state, areaIds: result.state.areaIds.slice() } };
      if (request.mapLayer) {
        const change = mapLayerDelta(request.mapLayer, result.mapLayer, result.forwardAreaIds);
        result = { ...result, mapLayer: change.layer, mapLayerDelta: change.delta };
      }
    }
    const transfer = result.ok
      ? [result.state.areaIds.buffer, result.forwardAreaIds.buffer, result.undoAreaIds.buffer]
      : [];
    if (result.ok) {
      const topology = packTopology(result.state.geometryCache);
      if (topology) {
        result = { ...result, state: { ...result.state, geometryCache: null }, packedTopology: topology };
        transfer.push(...topologyBuffers(topology));
      }
    }
    context.postMessage({ requestId: request.requestId, ok: true, result }, transfer);
  } catch (error) {
    context.postMessage({
      requestId: request.requestId,
      ok: false,
      message: error instanceof Error ? error.message : t("error.workerAreaSplitThread")
    });
  }
};
