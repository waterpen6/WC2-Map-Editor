import {
  createAreaMergePlan,
  mapContentLayer,
  snapshotAreaGeometryCache,
  removeMapVectorTopologyForAreas,
  type MapDocument,
  type MapContentVisualLayer,
  type SmallAreaMergeAnalysis,
  type TerrainDivisionMergePlan,
  type TerrainType
} from "@wc2/domain";
import { getLocale, t } from "@wc2/i18n";
import { packMapContentLayer, packMapContentLayerAsync, unpackMapContentLayer } from '../services/project-worker-snapshot';
import { applyMapLayerDelta } from '../workers/map-layer-delta';
import { createTerrainDivisionMergeVisualLayers } from '../stores/terrain-division-merge-visual';
import { packTopology, unpackTopology, topologyBuffers } from '../workers/topology-transfer';
import type {
  PreparedTerrainDivisionMerge,
  TerrainDivisionMergeRequest,
  TerrainDivisionMergeResponse
} from "../workers/terrain-division-merge-protocol";

export function prepareTerrainDivisionMergeInWorker(
  map: MapDocument,
  terrain: TerrainType,
  mapRevision: number,
  geometryRevision: number,
  signal?: AbortSignal
): Promise<PreparedTerrainDivisionMerge | null> {
  return prepareMergeInWorker(map, { terrain }, mapRevision, geometryRevision, signal);
}

export function prepareSmallAreaMergeInWorker(
  map: MapDocument, maxAreaCells: number, mapRevision: number,
  geometryRevision: number, signal?: AbortSignal, onAnalysis?: (analysis: SmallAreaMergeAnalysis) => void
): Promise<PreparedTerrainDivisionMerge | null> {
  return prepareMergeInWorker(map, { maxAreaCells }, mapRevision, geometryRevision, signal, onAnalysis);
}

function prepareMergeInWorker(
  map: MapDocument,
  target: { terrain: TerrainType } | { maxAreaCells: number },
  mapRevision: number, geometryRevision: number, signal?: AbortSignal,
  onAnalysis?: (analysis: SmallAreaMergeAnalysis) => void
): Promise<PreparedTerrainDivisionMerge | null> {
  return new Promise((resolve, reject) => {
    const layer = mapContentLayer(map) ?? null;
    const worker = new Worker(new URL("../workers/terrain-division-merge.worker.ts", import.meta.url), { type: "module" });
    let settled = false;
    const finish = (action: () => void): void => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      worker.terminate();
      action();
    };
    const abort = (): void => finish(() => reject(abortError()));
    worker.onmessage = (event: MessageEvent<TerrainDivisionMergeResponse>) => {
      const response = event.data;
      if ("analysis" in response) { onAnalysis?.(response.analysis); return; }
      finish(() => {
        if (!response.ok) { reject(new Error(response.message)); return; }
        try { resolve(restoreMergeResult(response.result, layer)); }
        catch (error) { reject(error); }
      });
    };
    worker.onerror = (event) => {
      finish(() => reject(new Error(event.message || t("error.workerTerrainMergeThread"))));
    };
    worker.onmessageerror = () => finish(() => reject(new Error(t("error.workerTerrainMergeThread"))));
    if (signal?.aborted) {
      abort();
      return;
    }
    signal?.addEventListener("abort", abort, { once: true });
    try {
      const request = createRequest(map, mapRevision, geometryRevision, target);
      const topology = packTopology(request.geometryCache);
      
      
      const packed = 'maxAreaCells' in target && layer ? packMapContentLayer(layer) : undefined;
      worker.postMessage({ ...request, mapLayer: null, deferVisuals: !packed,
        ...(packed ? { packedMapLayer: packed.layer } : {}),
        ...(topology ? { geometryCache: null, packedTopology: topology } : {}) },
        [request.areaIds.buffer, ...(packed?.transfer ?? []), ...topologyBuffers(topology)]);
    } catch (error) {
      finish(() => reject(error instanceof Error ? error : new Error(String(error))));
    }
  });
}

interface PendingAreaMerge {
  layer: MapContentVisualLayer | null;
  resolve: (result: PreparedTerrainDivisionMerge | null) => void;
  reject: (error: Error) => void;
}

export class AreaMergeWorkerClient {
  private worker: Worker | null = null;
  private pending: PendingAreaMerge | null = null;

  request(
    map: MapDocument,
    survivorId: number,
    removedId: number,
    mapRevision: number,
    geometryRevision: number,
    multipart = false
  ): Promise<PreparedTerrainDivisionMerge | null> {
    this.cancel();
    const plan = createAreaMergePlan(map, survivorId, removedId);
    if (!plan) return Promise.resolve(null);
    const request = createRequest(map, mapRevision, geometryRevision, { plan });
    return new Promise((resolve, reject) => {
      const pending = this.pending = { resolve, reject, layer: request.mapLayer };
      const topology = packTopology(request.geometryCache);
      
      
      
      const shaped = request.preservedVectorAreaIds ?? [];
      const mixed = multipart && shaped.includes(survivorId) !== shaped.includes(removedId);
      const send = async () => {
        const packed = mixed && request.mapLayer
          ? await packMapContentLayerAsync(request.mapLayer, () => this.pending === pending) : null;
        if (this.pending !== pending) return;
        this.ensureWorker().postMessage({ ...request, mapLayer: null, deferVisuals: !packed,
          ...(packed ? { packedMapLayer: packed.layer } : {}),
          ...(multipart ? { multipartSource: survivorId } : {}),
          ...(topology ? { geometryCache: null, packedTopology: topology } : {}) },
          [request.areaIds.buffer, ...topologyBuffers(topology), ...(packed?.transfer ?? [])]);
      };
      void send().catch(error => {
        if (this.pending === pending) { this.pending = null; reject(error); }
      });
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
    const worker = new Worker(new URL("../workers/terrain-division-merge.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = this.onMessage;
    worker.onerror = this.onError;
    this.worker = worker;
    return worker;
  }

  private readonly onMessage = (event: MessageEvent<TerrainDivisionMergeResponse>): void => {
    if ("analysis" in event.data) return;
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    if (event.data.ok) {
      try { pending.resolve(restoreMergeResult(event.data.result, pending.layer)); }
      catch (error) { pending.reject(error instanceof Error ? error : new Error(String(error))); }
    }
    else pending.reject(new Error(event.data.message));
  };

  private readonly onError = (event: ErrorEvent): void => {
    const pending = this.pending;
    this.pending = null;
    this.worker?.terminate();
    this.worker = null;
    pending?.reject(new Error(event.message || t("error.workerTerrainMergeThread")));
  };
}

function restoreMergeResult(result: PreparedTerrainDivisionMerge | null, layer: MapContentVisualLayer | null): PreparedTerrainDivisionMerge | null {
  if (result?.visualEdit) {
    const edit = result.visualEdit;
    const before = removeMapVectorTopologyForAreas(layer ? [layer] : [], edit.before);
    const merged = createTerrainDivisionMergeVisualLayers(before, edit.plan);
    result.mapLayer = removeMapVectorTopologyForAreas(merged, edit.after).find(layer => layer.kind === 'map') ?? null;
    delete result.visualEdit;
  }
  if (result?.packedMapLayer) {
    result.mapLayer = unpackMapContentLayer(result.packedMapLayer);
    delete result.packedMapLayer;
  }
  if (result?.packedTopology) {
    result.state.geometryCache = unpackTopology(result.packedTopology);
    delete result.packedTopology;
  }
  if (result?.mapLayerDelta && result.mapLayer) {
    if (!layer) throw new Error('Merge geometry base is missing');
    result.mapLayer = applyMapLayerDelta(layer, result.mapLayer, result.mapLayerDelta);
    delete result.mapLayerDelta;
  }
  return result;
}

function createRequest(
  map: MapDocument,
  mapRevision: number,
  geometryRevision: number,
  target: { terrain: TerrainType } | { plan: TerrainDivisionMergePlan } | { maxAreaCells: number }
): TerrainDivisionMergeRequest {
  return {
    mapUid: map.uid,
    mapRevision,
    geometryRevision,
    width: map.width,
    height: map.height,
    gridSize: map.gridSize,
    wrapX: map.wrapX,
    locale: getLocale(),
    areaIds: map.areaIds.slice(),
    geometryCache: snapshotAreaGeometryCache(map),
    areas: map.areas,
    adjacency: map.adjacency,
    blockedEdges: map.blockedEdges,
    oneWayEdges: map.oneWayEdges,
    mapLayer: mapContentLayer(map) ?? null,
    preservedVectorAreaIds: mapContentLayer(map)?.vectorAreaShapes.map(shape => shape.areaId) ?? [],
    ...target
  };
}

function abortError(): Error {
  const error = new Error(t("error.operationCanceled"));
  error.name = "AbortError";
  return error;
}
