import { mapContentLayer, physicalAreaAdjacency, snapshotAreaGeometryCache, type MapDocument, type MapProject } from '@wc2/domain';
import { createTransferableProjectSnapshot, unpackMapContentLayerAsync } from '../services/project-worker-snapshot';
import { applyMapLayerDelta } from '../workers/map-layer-delta';
import { packTopology, unpackTopology, topologyBuffers } from '../workers/topology-transfer';
import { rasterEditMap, type RasterEditIntent, type RasterEditResponse, type RasterEditResult } from '../workers/raster-edit-protocol';
import { postMapEditChunks } from '../workers/map-edit-transfer';
import { freezeMapGeometry } from '../services/immutable-map-geometry';
import { lineworkSnapshotLayer, prepareAreaFillPaths } from '@wc2/render-primitives';
import { toolCoastline } from '../render/tool-coastline-cache';
import { packCoastline, coastlineBuffers } from '../workers/coastline-transfer';

let idleWorker: Worker | null = null;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
export function warmRasterEditWorker(): void {
  if (idleWorker) return;
  const worker = new Worker(new URL('../workers/raster-edit.worker.ts', import.meta.url), { type: 'module' });
  releaseWorker(worker);
  worker.onerror = () => {
    if (idleWorker !== worker) return;
    worker.terminate(); idleWorker = null;
    if (idleTimer !== undefined) clearTimeout(idleTimer);
  };
}
function releaseWorker(worker: Worker): void {
  worker.onmessage = worker.onerror = worker.onmessageerror = null;
  if (idleWorker) { worker.terminate(); return; }
  idleWorker = worker;
  idleTimer = setTimeout(() => { idleWorker?.terminate(); idleWorker = null; idleTimer = undefined; }, 60_000);
}

export async function prepareRasterEditInWorker(map: MapDocument, intent: RasterEditIntent,
  revision: number, geometryRevision: number, isCurrent: () => boolean): Promise<RasterEditResult> {
  const startedAt = performance.now();
  const source = rasterEditMap(map);
  let partialGeometry = false;
  if (intent.kind === 'split') {
    const layer = lineworkSnapshotLayer(map, [{ points: intent.points }]);
    if (layer) { source.visualLayers = source.visualLayers.map(previous => previous.kind === 'map' ? layer : previous); partialGeometry = true; }
  }
  if ((intent.kind === 'brush' || intent.kind === 'erase') && intent.cells.length && !map.nativeVisuals) {
    const base = mapContentLayer(map);
    if (base) {
      const columns = map.width/map.gridSize;
      let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;
      const ids=new Set<number>();
      for(const cell of intent.cells){
        const x=cell%columns*map.gridSize,y=Math.floor(cell/columns)*map.gridSize;
        left=Math.min(left,x);top=Math.min(top,y);right=Math.max(right,x+map.gridSize);bottom=Math.max(bottom,y+map.gridSize);
        ids.add(map.areaIds[cell]!);
      }
      if(intent.kind==='brush'&&intent.preferredAreaId!==null)ids.add(intent.preferredAreaId);
      const nearby=lineworkSnapshotLayer(map,[{points:[{x:left,y:top},{x:right,y:top},{x:right,y:bottom},{x:left,y:bottom}]}])!;
      for(const shape of nearby.vectorAreaShapes)if(shape.loops.length)ids.add(shape.areaId);
      const contacts=physicalAreaAdjacency(map);
      for(const id of [...ids])for(const neighbor of contacts[id]??[])ids.add(neighbor);
      const layer={...base,vectorAreaShapes:base.vectorAreaShapes.map(shape=>ids.has(shape.areaId)?shape:{...shape,loops:[]}),
        vectorBoundaries:base.vectorBoundaries.filter(boundary=>ids.has(boundary.areaA)||ids.has(boundary.areaB))};
      source.visualLayers=source.visualLayers.map(previous=>previous.kind==='map'?layer:previous);
      partialGeometry = true;
    }
  }
  const snapshot = await createTransferableProjectSnapshot({ maps: [source] } as MapProject, isCurrent);
  if (!snapshot || !isCurrent()) throw new Error('地图已更新，笔触仍已保留，请重试。');
  const base = mapContentLayer(map);
  const topology = packTopology(snapshotAreaGeometryCache(map));
  const coast = toolCoastline(map, geometryRevision);
  const coastline = coast ? packCoastline(coast) : undefined;
  const snapshotMs = performance.now() - startedAt;
  return new Promise((resolve, reject) => {
    const worker = idleWorker ?? new Worker(new URL('../workers/raster-edit.worker.ts', import.meta.url), { type: 'module' });
    idleWorker = null;
    if (idleTimer !== undefined) { clearTimeout(idleTimer); idleTimer = undefined; }
    const fail = (error: Error) => { worker.terminate(); reject(error); };
    worker.onerror = event => fail(new Error(event.message || '地块处理线程异常，笔触已保留。'));
    worker.onmessageerror = () => fail(new Error('无法读取地块处理结果，笔触已保留。'));
    worker.onmessage = async ({ data }: MessageEvent<RasterEditResponse>) => {
      if (!data.ok) { worker.terminate(); reject(new Error(data.message, { cause: data.details })); return; }
      releaseWorker(worker);
      try {
        const result = data.result;
        const receivedAt = performance.now();
        let changedShapes: typeof result.mapLayer.vectorAreaShapes | undefined;
        if (result.stateDelta) {
          const areas = { ...map.areas, ...result.state.areas };
          const adjacency = { ...map.adjacency, ...result.state.adjacency };
          for (const id of result.stateDelta.removedAreaIds) delete areas[id];
          for (const id of result.stateDelta.removedAdjacencyIds) delete adjacency[id];
          result.state = { ...result.state, areas, adjacency };
          delete result.stateDelta;
        }
        if (result.packedMapLayer) {
          const layer = await unpackMapContentLayerAsync(result.packedMapLayer);
          changedShapes = layer.vectorAreaShapes;
          result.mapLayer = result.mapLayerDelta && base ? applyMapLayerDelta(base, layer, result.mapLayerDelta) : layer;
          delete result.packedMapLayer; delete result.mapLayerDelta;
        }
        if (result.packedTopology) {
          result.state.geometryCache = unpackTopology(result.packedTopology);
          delete result.packedTopology;
        }
        await freezeMapGeometry(result.mapLayer);
        await prepareAreaFillPaths(changedShapes ?? result.mapLayer.vectorAreaShapes);
        result.timings = { ...result.timings, snapshot: snapshotMs, receive: performance.now() - receivedAt,
          total: performance.now() - startedAt };
        resolve(result);
      } catch (error) { reject(error); }
    };
    const send = async () => {
      const hydrated = await postMapEditChunks(worker, snapshot.project.maps[0]!, isCurrent);
      
      const copiedIntent = 'cells' in intent ? { ...intent, cells: intent.cells.slice() } : intent;
      worker.postMessage({ ...hydrated, intent: copiedIntent, revision, geometryRevision,
        nativeArtwork: Boolean(map.nativeVisuals),
        partialGeometry,
        ...(coastline ? { coastline } : {}),
        ...(topology ? { packedTopology: topology } : {}) },
      [...snapshot.transfer, ...topologyBuffers(topology), ...(coastline ? coastlineBuffers(coastline) : []),
        ...('cells' in copiedIntent ? [copiedIntent.cells.buffer] : [])]);
    };
    void send().catch(error => fail(error instanceof Error ? error : new Error(String(error))));
  });
}
