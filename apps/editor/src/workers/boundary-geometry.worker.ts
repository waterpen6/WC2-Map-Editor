import type { MapDocument, MapVectorBoundary, MapVectorAreaShape } from "@wc2/domain";
import { setLocale, t } from "@wc2/i18n";
import { RASTER_BOUNDARY_ID_PREFIX, type BoundaryPolyline } from "@wc2/render-primitives";
import { createBoundaryDistanceFields } from "../render/boundary-distance-field";
import { indexBoundaryGeometry } from "../render/boundary-geometry-batches";
import {
  createBoundaryInstanceGeometry,
  type BoundaryInstanceGeometry
} from "../render/boundary-instance-geometry";
import {
  BOUNDARY_GEOMETRY_IDLE_DELAY_MS,
  type BoundaryGeometryBuildRequest,
  type BoundaryGeometryRequest,
  type BoundaryGeometryResponse
} from "./boundary-geometry-protocol";
import { BoundaryCoastlineCache } from "./boundary-coastline-cache";
import { BoundaryInternalCache } from './boundary-internal-cache';
import { packCoastline, coastlineBuffers } from './coastline-transfer';
import { unpackMapContentLayer } from '../services/project-worker-snapshot';
import { RasterAreaFillCache, areaFillBuffers, type PackedAreaFills } from './area-fill-transfer';

interface WorkerContext {
  onmessage: ((event: MessageEvent<BoundaryGeometryRequest>) => void) | null;
  postMessage(message: BoundaryGeometryResponse, transfer?: Transferable[]): void;
}

const context = self as unknown as WorkerContext;
const coastlineCache = new BoundaryCoastlineCache();
const internalCache = new BoundaryInternalCache();
const areaFillCache = new RasterAreaFillCache();
let latestRequestId = -1;
let raster: { key: string; revision: number; areaIds: Int16Array } | null = null;
let vectors: { key: string; revision: number; boundaries: Map<string, MapVectorBoundary>;
  shapes: Map<number, MapVectorAreaShape[]> } | null = null;
let cached: {
  mapKey: string;
  revision: number;
  canonicalVectors: boolean;
} | null = null;

context.onmessage = async (event) => {
  let request = event.data;
  latestRequestId = request.requestId;
  setLocale(request.locale);
  try {
    
    request = receiveRaster(request);
    request = receiveVectors(request);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (latestRequestId !== request.requestId) return;
    const map = createWorkerMap(request);
    const mapKey = `${map.uid}:${map.width}:${map.height}:${map.gridSize}:${map.wrapX}`;
    let geometry: BoundaryInstanceGeometry;
    let terrainCoast: Float32Array | undefined;
    if (request.mode === "build") {
      const coast = coastlineCache.prepare(map, request.revision, request.terrainRevision, request.dirtyBounds);
      terrainCoast = coast.terrainCoast;
      const bounds = request.dirtyBounds;
      const canonicalVectors = request.vectorBoundaries.every((boundary) =>
        boundary.id.startsWith(RASTER_BOUNDARY_ID_PREFIX) && !boundary.id.startsWith('raster-outline:source:'));
      const internal = internalCache.prepare(map, request.revision, bounds);
      geometry = createBoundaryInstanceGeometry(map, coast.coastline, internal,
        coast.terrainCoastline === coast.coastline ? terrainCoast : undefined);
      cached = { mapKey, revision: request.revision, canonicalVectors };
      publishGeometry(request, geometry, terrainCoast, coast.terrainCoastline,
        areaFillCache.prepare(map, coast.terrainCoastline, request.revision, request.rasterUpdate));
      await new Promise<void>((resolve) => setTimeout(resolve, BOUNDARY_GEOMETRY_IDLE_DELAY_MS));
      if (latestRequestId !== request.requestId) return;
    } else if (request.mode === "terrain-fields") {
      geometry = request.geometry;
      terrainCoast = coastlineCache.prepare(map, request.revision, request.terrainRevision).terrainCoast;
      const canonicalVectors = request.canonicalVectors ?? Boolean(cached?.mapKey === mapKey && cached.revision === request.revision && cached.canonicalVectors);
      cached = { mapKey, revision: request.revision, canonicalVectors };
      const transferredTerrainCoast = terrainCoast.slice();
      context.postMessage({
        ok: true,
        phase: "terrain",
        requestId: request.requestId,
        result: {
          mapUid: request.mapUid,
          revision: request.revision,
          terrainCoast: transferredTerrainCoast
        }
      }, [transferredTerrainCoast.buffer]);
      await new Promise<void>((resolve) => setTimeout(resolve, BOUNDARY_GEOMETRY_IDLE_DELAY_MS));
      if (latestRequestId !== request.requestId) return;
    } else {
      geometry = request.geometry;
      terrainCoast = request.terrainCoast;
      coastlineCache.prepare(map, request.revision, request.terrainRevision, request.dirtyBounds);
      internalCache.prepare(map, request.revision, request.dirtyBounds);
      const canonicalVectors = request.canonicalVectors ?? Boolean(cached?.mapKey === mapKey && cached.revision === request.revision && cached.canonicalVectors);
      cached = { mapKey, revision: request.revision, canonicalVectors };
    }
    const fields = createBoundaryDistanceFields(map, geometry, terrainCoast, request.fieldPixelBudget);
    context.postMessage({
      ok: true,
      phase: "fields",
      requestId: request.requestId,
      result: {
        mapUid: request.mapUid,
        revision: request.revision,
        fields
      }
    }, [
      fields.coast.data.buffer,
      fields.land.data.buffer,
      fields.sea.data.buffer
    ]);
  } catch (error) {
    context.postMessage({
      ok: false,
      requestId: request.requestId,
      message: error instanceof Error ? error.message : t("error.workerBoundaryGeometryThread")
    });
  }
};

function receiveRaster(request: BoundaryGeometryRequest): BoundaryGeometryRequest {
  const key = `${request.mapUid}:${request.width}:${request.height}:${request.gridSize}:${request.wrapX}`;
  const update = request.rasterUpdate;
  if (update) {
    const columns = request.width / request.gridSize;
    const rows = request.height / request.gridSize;
    if (!raster || raster.key !== key || raster.revision !== update.baseRevision
      || ![update.x, update.y, update.width, update.height].every(Number.isSafeInteger)
      || update.x < 0 || update.y < 0 || update.width <= 0 || update.height <= 0
      || update.x + update.width > columns || update.y + update.height > rows
      || request.areaIds.length !== update.width * update.height) {
      throw new Error("Boundary raster update does not match its base revision");
    }
    for (let row = 0; row < update.height; row++) {
      raster.areaIds.set(request.areaIds.subarray(row * update.width, (row + 1) * update.width),
        (update.y + row) * columns + update.x);
    }
    raster.revision = request.revision;
    return { ...request, areaIds: raster.areaIds };
  }
  if (request.areaIds.length !== request.width / request.gridSize * (request.height / request.gridSize)) {
    throw new Error("Boundary raster dimensions do not match the map");
  }
  raster = { key, revision: request.revision, areaIds: request.areaIds };
  return request;
}

function receiveVectors(request: BoundaryGeometryRequest): BoundaryGeometryRequest {
  if (request.packedVectorLayer) {
    const layer = unpackMapContentLayer(request.packedVectorLayer);
    request = { ...request, vectorBoundaries: layer.vectorBoundaries, vectorAreaShapes: layer.vectorAreaShapes };
  }
  const key = `${request.mapUid}:${request.width}:${request.height}:${request.gridSize}:${request.wrapX}`;
  const update = request.vectorUpdate;
  if (update) {
    if (!vectors || vectors.key !== key || vectors.revision !== update.baseRevision) {
      throw new Error("Boundary vector update does not match its base revision");
    }
    const movedShapes = (update.shapeRemaps ?? []).map(({ from, to }) => {
      const source = vectors!.shapes.get(from);
      if (!source) throw new Error('Boundary shape remap source is missing');
      return { to, shapes: source.map(shape => ({ ...shape, areaId: to })) };
    });
    for (const id of update.removedBoundaryIds) vectors.boundaries.delete(id);
    for (const id of update.removedShapeIds) vectors.shapes.delete(id);
    for (const { to, shapes } of movedShapes) vectors.shapes.set(to, shapes);
    for (const remap of update.boundaryRemaps ?? []) {
      const source = vectors.boundaries.get(remap.id);
      if (!source) throw new Error('Boundary remap source is missing');
      vectors.boundaries.set(remap.id, { ...source, areaA: remap.areaA, areaB: remap.areaB });
    }
    for (const boundary of request.vectorBoundaries ?? []) vectors.boundaries.set(boundary.id, boundary);
    for (const shape of request.vectorAreaShapes ?? []) vectors.shapes.delete(shape.areaId);
    for (const shape of request.vectorAreaShapes ?? []) {
      const group = vectors.shapes.get(shape.areaId);
      if (group) group.push(shape); else vectors.shapes.set(shape.areaId, [shape]);
    }
    vectors.revision = request.revision;
  } else {
    vectors = { key, revision: request.revision,
      boundaries: new Map((request.vectorBoundaries ?? []).map(boundary => [boundary.id, boundary])),
      shapes: new Map() };
    for (const shape of request.vectorAreaShapes ?? []) {
      const group = vectors.shapes.get(shape.areaId);
      if (group) group.push(shape); else vectors.shapes.set(shape.areaId, [shape]);
    }
  }
  return { ...request, vectorBoundaries: [...vectors.boundaries.values()], vectorAreaShapes: [...vectors.shapes.values()].flat() };
}

function publishGeometry(request: BoundaryGeometryRequest, geometry: BoundaryInstanceGeometry, terrainCoast: Float32Array,
  terrainCoastline: readonly BoundaryPolyline[], packedAreaFills?: PackedAreaFills): void {
  const copy = {
    coast: geometry.coast.slice(), land: geometry.land.slice(), sea: geometry.sea.slice(),
    spatial: {
      coast: indexBoundaryGeometry(geometry.coast, request.width, request.height),
      land: indexBoundaryGeometry(geometry.land, request.width, request.height),
      sea: indexBoundaryGeometry(geometry.sea, request.width, request.height)
    }
  };
  const coast = terrainCoast.slice();
  const lines = geometry.coastline ?? [];
  const packedCoastline = packCoastline(lines);
  const packedTerrainCoastline = lines.length === terrainCoastline.length
    && lines.every((line, i) => line === terrainCoastline[i]) ? undefined : packCoastline(terrainCoastline);
  context.postMessage({
    ok: true, phase: "geometry", requestId: request.requestId,
    result: { mapUid: request.mapUid, revision: request.revision, geometry: copy, terrainCoast: coast, terrainCoastline: [],
      packedCoastline, ...(packedTerrainCoastline ? { packedTerrainCoastline } : {}), ...(packedAreaFills ? { packedAreaFills } : {}) }
  }, [copy.coast.buffer, copy.land.buffer, copy.sea.buffer, coast.buffer,
    copy.spatial.coast.order.buffer, copy.spatial.land.order.buffer, copy.spatial.sea.order.buffer,
    ...coastlineBuffers(packedCoastline), ...(packedTerrainCoastline ? coastlineBuffers(packedTerrainCoastline) : []),
    ...(packedAreaFills ? areaFillBuffers(packedAreaFills) : [])]);
}

function createWorkerMap(
  request: Pick<BoundaryGeometryBuildRequest, "mapUid" | "width" | "height" | "gridSize" | "wrapX" | "areaIds" | "terrainByAreaId"> &
    Partial<Pick<BoundaryGeometryBuildRequest, "vectorBoundaries" | "vectorAreaShapes" | "imageImport" | "sourceCoastVersion">>
): MapDocument {
  const areas: Record<number, { id: number; terrain: "land" | "sea" }> = {};
  for (let id = 0; id < request.terrainByAreaId.length; id += 1) {
    const terrain = request.terrainByAreaId[id];
    if (terrain === undefined || terrain > 1) continue;
    areas[id] = { id, terrain: terrain === 1 ? "land" : "sea" };
  }
  return {
    uid: request.mapUid,
    width: request.width,
    height: request.height,
    gridSize: request.gridSize,
    wrapX: request.wrapX,
    areaIds: request.areaIds,
    areas,
    ...(request.imageImport ? { imageImport: request.imageImport } : {}),
    visualLayers: [{
      id: `${request.mapUid}-content`,
      kind: "map",
      ...(request.sourceCoastVersion === undefined ? {} : { sourceCoastVersion: request.sourceCoastVersion }),
      name: "map",
      visible: true,
      opacity: 1,
      vectorBoundaries: request.vectorBoundaries ?? [],
      vectorAreaShapes: request.vectorAreaShapes ?? []
    }]
  } as unknown as MapDocument;
}
