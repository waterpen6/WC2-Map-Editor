import { areaVisualTerrain, mapContentLayer, mapVectorBoundaries, type MapDocument, type MapVectorBoundary, type MapVectorAreaShape, type Rect } from "@wc2/domain";
import { getLocale, t } from "@wc2/i18n";
import { hasMissingSourceBoundaryContacts, hasSourceContourTopology } from "@wc2/render-primitives";
import { writeDesktopLog } from "../services/desktop-logging";
import { memoryBudget } from "../services/memory-budget";
import { takePublishedImageGeometry } from '../render/image-preview-geometry';
import { rememberToolCoastline } from '../render/tool-coastline-cache';
import { unpackCoastline } from '../workers/coastline-transfer';
import { unpackAreaFills } from '../workers/area-fill-transfer';
import { packMapContentLayerAsync } from '../services/project-worker-snapshot';
import { prepareBoundaryTerrainPath } from '../render/terrain-clip-cache';
import {
  type PreparedBoundaryGeometry
} from "../render/boundary-instance-geometry";
import {
  BOUNDARY_GEOMETRY_DISPATCH_DELAY_MS,
  type BoundaryGeometryRequest,
  type BoundaryGeometryResponse
} from "../workers/boundary-geometry-protocol";

interface PendingRequest {
  map: MapDocument;
  requestId: number;
  mapUid: string;
  revision: number;
  resolve: (value: PreparedBoundaryGeometry | null) => void;
  onRefined?: (value: PreparedBoundaryGeometry) => void;
  onFailure?: (message: string) => void;
  prepared: PreparedBoundaryGeometry | null;
  resolved: boolean;
  terrainRevision: number;
  fullBuild: boolean;
  rasterBounds?: Rect;
}

interface CachedBoundaryGeometry {
  mapUid: string;
  terrainRevision: number;
  terrainCoast: Float32Array | null;
}

interface SentRaster {
  key: string;
  revision: number;
}

export class BoundaryGeometryWorkerClient {
  private nextRequestId = 0;
  private worker: Worker | null = null;
  private pending: PendingRequest | null = null;
  private dispatchTimer: ReturnType<typeof setTimeout> | null = null;
  private responseTimer: ReturnType<typeof setTimeout> | null = null;
  private cachedGeometry: CachedBoundaryGeometry | null = null;
  private generatedGeometry: { map: MapDocument; terrainRevision: number; prepared: PreparedBoundaryGeometry } | null = null;
  private sentRaster: SentRaster | null = null;
  private sentVectors: { map: MapDocument; key: string; revision: number; boundaries: Map<string, MapVectorBoundary>;
    shapes: Map<number, MapVectorAreaShape[]> } | null = null;

  isPending(mapUid: string, revision: number): boolean {
    return this.pending?.mapUid === mapUid && this.pending.revision === revision;
  }

  request(
    map: MapDocument,
    revision: number,
    onRefined?: (value: PreparedBoundaryGeometry) => void,
    dirtyBounds?: Rect,
    terrainRevision = revision,
    onFailure?: (message: string) => void,
    rasterBounds?: Rect
  ): Promise<PreparedBoundaryGeometry | null> {
    this.cancelPending();
    const requestId = ++this.nextRequestId;
    const previousGenerated = this.generatedGeometry;
    if (previousGenerated?.map === map && previousGenerated.prepared.mapUid === map.uid &&
      previousGenerated.prepared.revision === revision && previousGenerated.terrainRevision === terrainRevision) {
      return Promise.resolve(previousGenerated.prepared);
    }
    this.generatedGeometry = null;
    const vectorBoundaries = [...mapVectorBoundaries(map)];
    const generated=takePublishedImageGeometry(map,revision,terrainRevision);
    
    
    if(generated&&!hasMissingSourceBoundaries(map)){
      this.generatedGeometry = { map, terrainRevision, prepared: generated };
      this.cachedGeometry={mapUid:map.uid,terrainRevision,terrainCoast:generated.terrainCoast??null};
      return Promise.resolve(generated);
    }
    return new Promise((resolve) => {
      const pending: PendingRequest = {
        map,
        requestId,
        mapUid: map.uid,
        revision,
        resolve,
        prepared: null,
        resolved: false,
        terrainRevision,
        fullBuild: !dirtyBounds,
        ...(rasterBounds ? { rasterBounds } : {}),
        ...(onRefined ? { onRefined } : {}),
        ...(onFailure ? { onFailure } : {})
      };
      this.pending = pending;
      
      
      this.dispatchTimer = setTimeout(() => {
        this.dispatchTimer = null;
        this.dispatchSafely(pending, () => this.dispatchBuildRequest(pending, map, revision, vectorBoundaries, dirtyBounds));
      }, BOUNDARY_GEOMETRY_DISPATCH_DELAY_MS);
    });
  }

  dispose(): void {
    this.cancelPending();
    this.worker?.terminate();
    this.worker = null;
    this.cachedGeometry = null;
    this.generatedGeometry = null;
    this.sentRaster = null;
    this.sentVectors = null;
  }

  cancel(): void {
    this.cancelPending();
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    this.sentRaster = null;
    this.sentVectors = null;
    const worker = new Worker(new URL("../workers/boundary-geometry.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = this.onMessage;
    worker.onerror = this.onError;
    worker.onmessageerror = () => this.failPending(t("error.workerBoundaryGeometryThread"));
    this.worker = worker;
    return worker;
  }

  private receiveTail: Promise<void> = Promise.resolve();
  private readonly onMessage = (event: MessageEvent<BoundaryGeometryResponse>): void => {
    this.receiveTail = this.receiveTail.then(() => this.receiveMessage(event)).catch(error => {
      this.failPending(error instanceof Error ? error.message : String(error));
    });
  };

  private readonly receiveMessage = async (event: MessageEvent<BoundaryGeometryResponse>): Promise<void> => {
    const pending = this.pending;
    const response = event.data;
    if (!pending || response.requestId !== pending.requestId) return;
    if (!response.ok) {
      this.failPending(response.message);
      return;
    }
    writeDesktopLog("info", "map_display.geometry_stage", "Boundary geometry stage completed", {
      mapUid: pending.mapUid, revision: pending.revision, phase: response.phase
    });
    this.armResponseTimeout(pending);
    if (response.phase === "geometry") {
      if (response.result.packedCoastline) {
        const current = () => this.pending === pending;
        const lines = await unpackCoastline(response.result.packedCoastline, current);
        if (!lines || !current()) return;
        const terrainLines = response.result.packedTerrainCoastline
          ? await unpackCoastline(response.result.packedTerrainCoastline, current) : lines;
        if (!terrainLines || !current()) return;
        response.result.geometry.coastline = lines;
        response.result.terrainCoastline = terrainLines;
      }
      if (response.result.geometry.coastline) rememberToolCoastline(pending.map, pending.revision, response.result.geometry.coastline);
      const areaFillLoops = response.result.packedAreaFills
        ? await unpackAreaFills(response.result.packedAreaFills, () => this.pending === pending) : undefined;
      if (this.pending !== pending) return;
      const prepared: PreparedBoundaryGeometry = {
        mapUid: response.result.mapUid,
        revision: response.result.revision,
        terrainRevision: pending.terrainRevision,
        fullBuild: pending.fullBuild,
        terrainCoastline: response.result.terrainCoastline,
        ...(areaFillLoops ? { areaFillLoops } : {}),
        geometry: response.result.geometry,
        terrainCoast: pending.prepared?.terrainCoast ?? (
          this.cachedGeometry?.mapUid === response.result.mapUid &&
          this.cachedGeometry.terrainRevision === pending.terrainRevision
            ? this.cachedGeometry.terrainCoast ?? response.result.terrainCoast
            : response.result.terrainCoast),
        fields: null
      };
      if (prepared.terrainCoast) await prepareBoundaryTerrainPath(prepared.terrainCoast, () => this.pending === pending);
      if (this.pending !== pending) return;
      pending.prepared = prepared;
      this.cachedGeometry = {
        mapUid: prepared.mapUid,
        terrainRevision: pending.terrainRevision,
        terrainCoast: prepared.terrainCoast ?? null
      };
      if (!pending.resolved) {
        pending.resolved = true;
        pending.resolve(prepared);
      }
      else pending.onRefined?.(prepared);
      return;
    }

    if (response.phase === "terrain") {
      const prepared = pending.prepared;
      if (!prepared) {
        if (!pending.resolved) pending.resolve(null);
        return;
      }
      const refined: PreparedBoundaryGeometry = {
        ...prepared,
        terrainCoast: response.result.terrainCoast
      };
      if (refined.terrainCoast) await prepareBoundaryTerrainPath(refined.terrainCoast, () => this.pending === pending);
      if (this.pending !== pending) return;
      pending.prepared = refined;
      if (this.cachedGeometry?.mapUid === refined.mapUid) {
        this.cachedGeometry.terrainRevision = pending.terrainRevision;
        this.cachedGeometry.terrainCoast = refined.terrainCoast ?? null;
      }
      if (!pending.resolved) {
        pending.resolved = true;
        pending.resolve(refined);
      } else {
        pending.onRefined?.(refined);
      }
      return;
    }

    this.clearResponseTimeout();
    this.pending = null;
    const prepared = pending.prepared;
    if (!prepared) {
      if (!pending.resolved) pending.resolve(null);
      return;
    }
    const refined: PreparedBoundaryGeometry = {
      ...prepared,
      fields: response.result.fields
    };
    if (!pending.resolved) pending.resolve(refined);
    else pending.onRefined?.(refined);
  };

  private readonly onError = (event: ErrorEvent): void => {
    this.failPending(event.message || t("error.workerBoundaryGeometryThread"));
  };

  private dispatchSafely(pending: PendingRequest, dispatch: () => void): void {
    if (this.pending !== pending) return;
    try {
      dispatch();
    } catch (error) {
      this.failPending(error instanceof Error ? error.message : t("error.workerBoundaryGeometryThread"));
    }
  }

  private failPending(message: string): void {
    const pending = this.pending;
    this.clearResponseTimeout();
    this.pending = null;
    if (this.dispatchTimer !== null) clearTimeout(this.dispatchTimer);
    this.dispatchTimer = null;
    this.worker?.terminate();
    this.worker = null;
    this.cachedGeometry = null;
    this.sentRaster = null;
    this.sentVectors = null;
    writeDesktopLog("error", "map_display.geometry_failed", message, {
      mapUid: pending?.mapUid, revision: pending?.revision
    });
    if (pending && !pending.resolved) pending.resolve(null);
    pending?.onFailure?.(message);
  }

  private cancelPending(): void {
    this.clearResponseTimeout();
    if (!this.pending) return;
    const pending = this.pending;
    this.pending = null;
    if (this.dispatchTimer) {
      clearTimeout(this.dispatchTimer);
      this.dispatchTimer = null;
    }
    if (!pending.resolved) pending.resolve(null);
  }

  private clearResponseTimeout(): void {
    if (this.responseTimer !== null) clearTimeout(this.responseTimer);
    this.responseTimer = null;
  }

  private armResponseTimeout(pending: PendingRequest): void {
    this.clearResponseTimeout();
    this.responseTimer = setTimeout(() => {
      if (this.pending === pending) this.failPending(t("error.mapDisplayTimeout"));
    }, 90_000);
  }

  private dispatchBuildRequest(
    pending: PendingRequest,
    map: MapDocument,
    revision: number,
    vectorBoundaries: readonly MapVectorBoundary[],
    dirtyBounds?: Rect
  ): void {
    this.ensureWorker();
    const { areaIds, terrainByAreaId, rasterUpdate } = createRasterPayload(map, revision, this.sentRaster, pending.rasterBounds);
    this.dispatch(pending, {
      mode: "build",
      requestId: pending.requestId,
      locale: getLocale(),
      mapUid: map.uid,
      revision,
      terrainRevision: pending.terrainRevision,
      ...(dirtyBounds ? { dirtyBounds } : {}),
      width: map.width,
      height: map.height,
      gridSize: map.gridSize,
      wrapX: map.wrapX,
      areaIds,
      terrainByAreaId,
      ...(rasterUpdate ? { rasterUpdate } : {}),
      vectorBoundaries: [...vectorBoundaries]
    }, [areaIds.buffer, terrainByAreaId.buffer], map);
  }

  private dispatch(
    pending: PendingRequest,
    request: BoundaryGeometryRequest,
    transfer: Transferable[],
    map: MapDocument
  ): void {
    if (this.pending !== pending) return;
    const worker = this.ensureWorker();
    const boundaries = new Map(mapVectorBoundaries(map).map(boundary => [boundary.id, boundary]));
    const shapes = new Map<number, MapVectorAreaShape[]>();
    for (const shape of mapContentLayer(map)?.vectorAreaShapes ?? []) {
      const group = shapes.get(shape.areaId);
      if (group) group.push(shape); else shapes.set(shape.areaId, [shape]);
    }
    const previous = this.sentVectors;
    const key = rasterKey(request.mapUid, request.width, request.height, request.gridSize, request.wrapX);
    const incremental = previous?.map === map && previous.key === key && previous.revision <= request.revision;
    const vectorUpdate = incremental ? {
      baseRevision: previous.revision,
      removedBoundaryIds: [...previous.boundaries.keys()].filter(id => !boundaries.has(id)),
      removedShapeIds: [...previous.shapes.keys()].filter(id => !shapes.has(id)),
      shapeRemaps: [] as Array<{ from: number; to: number }>,
      boundaryRemaps: [] as Array<{ id: string; areaA: number; areaB: number }>
    } : undefined;
    const priorLoops = new Map(incremental ? [...previous.shapes].map(([id, group]) => [group[0]!.loops, id]) : []);
    const payload = { ...request,
      vectorBoundaries: [...boundaries.values()].filter(boundary => {
        const prior = incremental ? previous.boundaries.get(boundary.id) : undefined;
        if (prior === boundary) return false;
        if (prior && prior.points === boundary.points && prior.closed === boundary.closed) {
          vectorUpdate!.boundaryRemaps.push({ id: boundary.id, areaA: boundary.areaA, areaB: boundary.areaB });
          return false;
        }
        return true;
      }),
      vectorAreaShapes: [...shapes].flatMap(([id, group]) => {
        const prior = incremental ? previous.shapes.get(id) : undefined;
        if (prior?.length === group.length && group.every((shape, i) => shape === prior[i])) return [];
        const from = priorLoops.get(group[0]!.loops);
        const reusable = from === undefined ? undefined : previous!.shapes.get(from);
        if (reusable?.length === group.length && group.every((shape, i) => shape.loops === reusable[i]!.loops)) {
          vectorUpdate!.shapeRemaps.push({ from: from!, to: id });
          return [];
        }
        return group;
      }),
      ...(vectorUpdate ? { vectorUpdate } : {}),
      ...(mapContentLayer(map)?.sourceCoastVersion === undefined ? {} : { sourceCoastVersion: mapContentLayer(map)!.sourceCoastVersion }),
      ...(map.imageImport ? { imageImport: structuredClone(map.imageImport) } : {}),
      fieldPixelBudget: memoryBudget().boundaryFieldPixels };
    void packMapContentLayerAsync({ id: 'boundary-transfer', kind: 'map', name: '', visible: true, opacity: 1,
      vectorBoundaries: payload.vectorBoundaries, vectorAreaShapes: payload.vectorAreaShapes }, () => this.pending === pending).then(packed => {
      if (!packed || this.pending !== pending) return;
      worker.postMessage({ ...payload, vectorBoundaries: [], vectorAreaShapes: [], packedVectorLayer: packed.layer },
        [...transfer, ...packed.transfer]);
      this.sentVectors = { map, key, revision: request.revision, boundaries, shapes };
      this.armResponseTimeout(pending);
      this.sentRaster = { key: rasterKey(request.mapUid, request.width, request.height, request.gridSize, request.wrapX),
        revision: request.revision };
    }).catch(error => {
      if (this.pending === pending) this.failPending(error instanceof Error ? error.message : String(error));
    });
  }

}

function hasMissingSourceBoundaries(map: MapDocument): boolean {
  return hasSourceContourTopology(map) && hasMissingSourceBoundaryContacts(map);
}

function rasterKey(uid: string, width: number, height: number, gridSize: number, wrapX: boolean): string {
  return `${uid}:${width}:${height}:${gridSize}:${wrapX}`;
}

function createRasterPayload(map: MapDocument, revision: number, previous: SentRaster | null, dirtyBounds?: Rect): {
  areaIds: Int16Array;
  terrainByAreaId: Uint8Array;
  rasterUpdate?: BoundaryGeometryRequest["rasterUpdate"];
} {
  const columns = map.width / map.gridSize;
  let rasterUpdate: BoundaryGeometryRequest["rasterUpdate"];
  if (dirtyBounds && previous?.key === rasterKey(map.uid, map.width, map.height, map.gridSize, map.wrapX)
    && previous.revision === revision - 1) {
    const x = Math.max(0, Math.floor(dirtyBounds.x / map.gridSize));
    const y = Math.max(0, Math.floor(dirtyBounds.y / map.gridSize));
    const right = Math.min(columns, Math.ceil((dirtyBounds.x + dirtyBounds.width) / map.gridSize));
    const bottom = Math.min(map.height / map.gridSize, Math.ceil((dirtyBounds.y + dirtyBounds.height) / map.gridSize));
    const width = right - x, height = bottom - y;
    if (width > 0 && height > 0 && width * height < map.areaIds.length * 0.35) {
      rasterUpdate = { x, y, width, height, baseRevision: previous.revision };
    }
  }
  const areaIds = rasterUpdate ? new Int16Array(rasterUpdate.width * rasterUpdate.height) : map.areaIds.slice();
  if (rasterUpdate) for (let row = 0; row < rasterUpdate.height; row++) {
    const start = (rasterUpdate.y + row) * columns + rasterUpdate.x;
    areaIds.set(map.areaIds.subarray(start, start + rasterUpdate.width), row * rasterUpdate.width);
  }
  const maximumAreaId = Math.max(-1, ...Object.keys(map.areas).map(Number));
  const terrainByAreaId = new Uint8Array(maximumAreaId + 1);
  terrainByAreaId.fill(255);
  for (const area of Object.values(map.areas)) terrainByAreaId[area.id] = areaVisualTerrain(area) === "land" ? 1 : 0;
  return { areaIds, terrainByAreaId, ...(rasterUpdate ? { rasterUpdate } : {}) };
}
