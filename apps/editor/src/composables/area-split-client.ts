import type { MapContentVisualLayer, MapDocument, Point } from "@wc2/domain";
import { packMapContentLayer, type TransferableMapDocument } from '../services/project-worker-snapshot';
import { postMapEditChunks } from '../workers/map-edit-transfer';
import { freezeMapGeometry } from '../services/immutable-map-geometry';
import { prepareAreaFillPaths } from '@wc2/render-primitives';
import { applyMapLayerDelta } from '../workers/map-layer-delta';
import { packTopology, unpackTopology, topologyBuffers } from '../workers/topology-transfer';
import { t } from "@wc2/i18n";
import type {
  AreaSplitAppliedMessage,
  AreaSplitResponse,
  PreparedAreaSplit
} from "../workers/area-split-protocol";
import { createAreaSplitRequest } from "../workers/area-split-request";

interface PendingAreaSplit {
  requestId: number;
  layer: MapContentVisualLayer | null;
  resolve: (result: PreparedAreaSplit) => void;
  reject: (error: Error) => void;
}

export class AreaSplitWorkerClient {
  private nextRequestId = 0;
  private worker: Worker | null = null;
  private pending: PendingAreaSplit | null = null;
  private completed: { requestId: number; result: PreparedAreaSplit } | null = null;

  request(
    map: MapDocument,
    mapRevision: number,
    geometryRevision: number,
    points: readonly Point[],
    simplificationTolerance = map.gridSize * 0.25
  ): Promise<PreparedAreaSplit> {
    this.cancel();
    const requestId = ++this.nextRequestId;
    const request = createAreaSplitRequest(
      map,
      mapRevision,
      geometryRevision,
      points,
      requestId,
      simplificationTolerance
    );
    return new Promise((resolve, reject) => {
      this.pending = { requestId, resolve, reject, layer: request.mapLayer };
      const packed = request.mapLayer ? packMapContentLayer(request.mapLayer) : undefined;
      const topology = packTopology(request.geometryCache);
      const worker = this.ensureWorker();
      void postMapEditChunks(worker, { ...map, visualLayers: packed ? [packed.layer] : [] } as TransferableMapDocument,
        () => this.pending?.requestId === requestId).then(hydrated => {
        const layer = hydrated.map.visualLayers[0];
        worker.postMessage({ ...request, areas: {}, adjacency: {},
          ...(layer?.kind === 'map' ? { mapLayer: null, packedMapLayer: layer } : {}),
          ...(hydrated.geometryPoints ? { geometryPoints: hydrated.geometryPoints } : {}),
          ...(topology ? { geometryCache: null, packedTopology: topology } : {}) },
          [request.areaIds.buffer, ...(packed?.transfer ?? []), ...topologyBuffers(topology)]);
      }).catch(error => {
        if (this.pending?.requestId !== requestId) return;
        this.pending = null; worker.terminate(); this.worker = null; reject(error);
      });
    });
  }

  cancel(): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    this.completed = null;
    this.worker?.terminate();
    this.worker = null;
    pending.reject(abortError());
  }

  dispose(): void {
    this.cancel();
    this.worker?.terminate();
    this.worker = null;
    this.completed = null;
  }

  confirmApplied(result: PreparedAreaSplit, geometryRevision: number): void {
    const completed = this.completed;
    if (!result.ok || completed?.result !== result || !this.worker) return;
    const message: AreaSplitAppliedMessage = {
      type: "applied", requestId: completed.requestId, mapUid: result.mapUid, geometryRevision
    };
    this.worker.postMessage(message);
    this.completed = null;
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL("../workers/area-split.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = this.onMessage;
    worker.onerror = this.onError;
    this.worker = worker;
    return worker;
  }

  private readonly onMessage = async (event: MessageEvent<AreaSplitResponse>): Promise<void> => {
    const pending = this.pending;
    const response = event.data;
    if (!pending || response.requestId !== pending.requestId) return;
    this.pending = null;
    try {
      if (response.ok) {
        if (response.result.ok && response.result.packedTopology) {
          response.result.state.geometryCache = unpackTopology(response.result.packedTopology);
          delete response.result.packedTopology;
        }
        if (response.result.ok && response.result.mapLayerDelta) {
          if (!pending.layer) throw new Error('Split geometry base is missing');
          response.result.mapLayer = applyMapLayerDelta(pending.layer, response.result.mapLayer, response.result.mapLayerDelta);
          delete response.result.mapLayerDelta;
        }
        if (response.result.ok) {
          await freezeMapGeometry(response.result.mapLayer);
          await prepareAreaFillPaths(response.result.mapLayer.vectorAreaShapes);
        }
        if (this.nextRequestId !== response.requestId || !this.worker) throw abortError();
        this.completed = { requestId: response.requestId, result: response.result };
        pending.resolve(response.result);
      }
      else pending.reject(new Error(response.message));
    } catch (error) { pending.reject(error instanceof Error ? error : new Error(String(error))); }
  };

  private readonly onError = (event: ErrorEvent): void => {
    const pending = this.pending;
    this.pending = null;
    this.completed = null;
    this.worker?.terminate();
    this.worker = null;
    pending?.reject(new Error(event.message || t("error.workerAreaSplitThread")));
  };
}

function abortError(): Error {
  const error = new Error(t("error.operationCanceled"));
  error.name = "AbortError";
  return error;
}
