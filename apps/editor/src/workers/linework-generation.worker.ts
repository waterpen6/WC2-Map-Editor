import { setLocale, t } from "@wc2/i18n";
import type {
  LineworkGenerationRequest,
  LineworkGenerationResponse
} from "./linework-generation-protocol";
import { prepareLineworkGeneration } from "./linework-generation-preparation";
import { packMapContentLayer, unpackMapContentLayer } from '../services/project-worker-snapshot';
import { packTopology, unpackTopology, topologyBuffers } from './topology-transfer';
import { mapLayerDelta } from './map-layer-delta';

interface WorkerContext {
  onmessage: ((event: MessageEvent<LineworkGenerationRequest>) => void) | null;
  postMessage(message: LineworkGenerationResponse, transfer?: Transferable[]): void;
}

const context = self as unknown as WorkerContext;

context.onmessage = (event) => {
  const request = event.data;
  try {
    if (request.packedMapLayer) request.mapLayer = unpackMapContentLayer(request.packedMapLayer);
    if (request.packedTopology) request.geometryCache = unpackTopology(request.packedTopology);
    setLocale(request.locale);
    const result = prepareLineworkGeneration(request, (completed, total) => {
      context.postMessage({ requestId: request.requestId, type: "progress", completed, total });
    });
    const transfer = result.ok
      ? [result.state.areaIds.buffer, result.forwardAreaIds.buffer, result.undoAreaIds.buffer]
      : [];
    if (result.ok) {
      if (request.mapLayer && request.packedMapLayer) {
        const change = mapLayerDelta(request.mapLayer, result.mapLayer, result.forwardAreaIds, true);
        result.mapLayer = change.layer; result.mapLayerDelta = change.delta;
      }
      const packed = packMapContentLayer(result.mapLayer);
      result.packedMapLayer = packed.layer;
      result.mapLayer = { ...result.mapLayer, vectorBoundaries: [], vectorAreaShapes: [] };
      transfer.push(...packed.transfer as ArrayBuffer[]);
      const topology = packTopology(result.state.geometryCache);
      if (topology) { result.state.geometryCache = null; result.packedTopology = topology; transfer.push(...topologyBuffers(topology)); }
    }
    context.postMessage({ requestId: request.requestId, type: "result", ok: true, result }, transfer);
  } catch (error) {
    context.postMessage({
      requestId: request.requestId,
      type: "result",
      ok: false,
      message: error instanceof Error ? error.message : t("error.workerLineworkGenerationThread")
    });
  }
};
