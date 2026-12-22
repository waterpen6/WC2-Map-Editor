import type { LineworkVisualLayer, MapDocument, MapContentVisualLayer } from "@wc2/domain";
import { packMapContentLayer, unpackMapContentLayer } from '../services/project-worker-snapshot';
import { packTopology, unpackTopology, topologyBuffers } from '../workers/topology-transfer';
import { applyMapLayerDelta } from '../workers/map-layer-delta';
import { toolCoastline } from '../render/tool-coastline-cache';
import { lineworkSnapshotLayer } from '@wc2/render-primitives';
import { t } from "@wc2/i18n";
import type {
  LineworkGenerationResponse,
  PreparedLineworkGeneration
} from "../workers/linework-generation-protocol";
import { createLineworkGenerationRequest } from "../workers/linework-generation-request";

interface PendingLineworkGeneration {
  requestId: number;
  layer: MapContentVisualLayer | null;
  resolve: (result: PreparedLineworkGeneration) => void;
  reject: (error: Error) => void;
  onProgress?: (completed: number, total: number) => void;
}

export class LineworkGenerationWorkerClient {
  private nextRequestId = 0;
  private worker: Worker | null = null;
  private pending: PendingLineworkGeneration | null = null;

  request(
    map: MapDocument,
    mapRevision: number,
    geometryRevision: number,
    layer: LineworkVisualLayer,
    onProgress?: (completed: number, total: number) => void
  ): Promise<PreparedLineworkGeneration> {
    this.cancel();
    const requestId = ++this.nextRequestId;
    const request = createLineworkGenerationRequest(
      map,
      mapRevision,
      geometryRevision,
      layer,
      requestId
    );
    const represented = new Set(request.mapLayer?.vectorAreaShapes.map(shape => shape.areaId));
    const coastline = Object.keys(map.areas).some(id => !represented.has(Number(id))) ? toolCoastline(map, geometryRevision) : null;
    if (coastline) request.coastline = coastline;
    return new Promise((resolve, reject) => {
      this.pending = {
        requestId,
        layer: request.mapLayer,
        resolve,
        reject,
        ...(onProgress ? { onProgress } : {})
      };
      request.mapLayer = lineworkSnapshotLayer(map, request.strokes);
      const packed = request.mapLayer ? packMapContentLayer(request.mapLayer) : undefined;
      const topology = packTopology(request.geometryCache);
      this.ensureWorker().postMessage({ ...request, ...(packed ? { mapLayer: null, packedMapLayer: packed.layer } : {}),
        ...(topology ? { geometryCache: null, packedTopology: topology } : {}) },
        [request.areaIds.buffer, ...(packed?.transfer ?? []), ...topologyBuffers(topology)]);
    });
  }

  cancel(): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    this.worker?.terminate();
    this.worker = null;
    pending.reject(abortError());
  }

  dispose(): void {
    this.cancel();
    this.worker?.terminate();
    this.worker = null;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL("../workers/linework-generation.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = this.onMessage;
    worker.onerror = this.onError;
    this.worker = worker;
    return worker;
  }

  private readonly onMessage = (event: MessageEvent<LineworkGenerationResponse>): void => {
    const pending = this.pending;
    const response = event.data;
    if (!pending || response.requestId !== pending.requestId) return;
    if (response.type === "progress") {
      pending.onProgress?.(response.completed, response.total);
      return;
    }
    this.pending = null;
    try {
      if (!response.ok) { pending.reject(new Error(response.message)); return; }
      const result = response.result;
      if (result.ok) {
        if (result.packedMapLayer) { result.mapLayer = unpackMapContentLayer(result.packedMapLayer); delete result.packedMapLayer; }
        if (result.mapLayerDelta) {
          if (!pending.layer) { pending.reject(new Error('Linework geometry base is missing')); return; }
          result.mapLayer = applyMapLayerDelta(pending.layer, result.mapLayer, result.mapLayerDelta);
          delete result.mapLayerDelta;
        }
        if (result.packedTopology) { result.state.geometryCache = unpackTopology(result.packedTopology); delete result.packedTopology; }
      }
      pending.resolve(result);
    } catch (error) { pending.reject(error instanceof Error ? error : new Error(String(error))); }
  };

  private readonly onError = (event: ErrorEvent): void => {
    const pending = this.pending;
    this.pending = null;
    this.worker?.terminate();
    this.worker = null;
    pending?.reject(new Error(event.message || t("error.workerLineworkGenerationThread")));
  };
}

function abortError(): Error {
  const error = new Error(t("error.operationCanceled"));
  error.name = "AbortError";
  return error;
}
