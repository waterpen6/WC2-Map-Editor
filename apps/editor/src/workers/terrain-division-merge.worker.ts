import { setLocale, t } from "@wc2/i18n";
import type {
  TerrainDivisionMergeRequest,
  TerrainDivisionMergeResponse
} from "./terrain-division-merge-protocol";
import { prepareTerrainDivisionMerge } from "./terrain-division-merge-preparation";
import { packMapContentLayer, unpackMapContentLayer } from '../services/project-worker-snapshot';
import { mapLayerDelta } from './map-layer-delta';
import { packTopology, unpackTopology, topologyBuffers } from './topology-transfer';

interface WorkerContext {
  onmessage: ((event: MessageEvent<TerrainDivisionMergeRequest>) => void) | null;
  postMessage(message: TerrainDivisionMergeResponse, transfer?: Transferable[]): void;
}

const context = self as unknown as WorkerContext;

context.onmessage = (event) => {
  try {
    const request = event.data;
    if (request.packedMapLayer) request.mapLayer = unpackMapContentLayer(request.packedMapLayer);
    if (request.packedTopology) request.geometryCache = unpackTopology(request.packedTopology);
    setLocale(request.locale);
    const result = prepareTerrainDivisionMerge(request, analysis => context.postMessage({ analysis }));
    if (!result) {
      context.postMessage({ ok: true, result: null });
      return;
    }
    if (request.packedMapLayer && request.mapLayer && result.mapLayer) {
      const change = mapLayerDelta(request.mapLayer, result.mapLayer);
      result.mapLayer = change.layer; result.mapLayerDelta = change.delta;
    }
    const topology = request.packedTopology ? packTopology(result.state.geometryCache) : undefined;
    if (topology) { result.state.geometryCache = null; result.packedTopology = topology; }
    const packed = result.mapLayer && request.packedMapLayer ? packMapContentLayer(result.mapLayer) : undefined;
    if (packed) { result.mapLayer = null; result.packedMapLayer = packed.layer; }
    context.postMessage({ ok: true, result }, [result.state.areaIds.buffer, ...topologyBuffers(topology), ...(packed?.transfer ?? [])]);
  } catch (error) {
    context.postMessage({
      ok: false,
      message: error instanceof Error ? error.message : t("error.workerTerrainMergeThread")
    });
  }
};
