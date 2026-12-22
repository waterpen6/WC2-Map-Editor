import { NATIVE_GRID_SIZE, mapContentLayer, type MapDocument, type MapArea } from '@wc2/domain';
import { t } from '@wc2/i18n';
import { imagePreviewGeometry } from '../render/image-preview-geometry';

const fullSourcePreviews = new WeakSet<MapDocument>();
export function markFullSourceImagePreview(map: MapDocument): void { fullSourcePreviews.add(map); }

 
export async function materializeImagePreview(map: MapDocument): Promise<void> {
  if (!map.imageImport?.strictSourceRegions && map.gridSize === NATIVE_GRID_SIZE && !imagePreviewGeometry.has(map)) return;
  await new Promise<void>((resolve, reject) => {
    const worker = new Worker(new URL('../workers/image-preview-materialize.worker.ts', import.meta.url), { type: 'module' });
    const fail = (message: string) => { worker.terminate(); reject(new Error(message)); };
    worker.onerror = event => fail(event.message || t('error.workerImageThread'));
    worker.onmessageerror = () => fail(t('error.workerImageThread'));
    worker.onmessage = (event: MessageEvent<{ok:true; raster:Int16Array; anchors:[number,MapArea['anchors']][];
      topology?: Pick<MapDocument, 'areas' | 'adjacency' | 'blockedEdges' | 'oneWayEdges'>} | {ok:false;message:string}>) => {
      const response=event.data;
      if (!response.ok) { fail(response.message); return; }
      map.areaIds = response.raster;
      map.gridSize = NATIVE_GRID_SIZE;
      if (response.topology) Object.assign(map, response.topology);
      for (const [id, anchors] of response.anchors) map.areas[id]!.anchors = anchors;
      worker.terminate(); resolve();
    };
    try {
      const areaIds=map.areaIds.slice();
      const sourceShapes = fullSourcePreviews.has(map) && map.gridSize > NATIVE_GRID_SIZE
        ? mapContentLayer(map)!.vectorAreaShapes.map(shape => ({ areaId: shape.areaId,
          loops: shape.loops.map(loop => Float64Array.from(loop.flatMap(point => [point.x, point.y]))) })) : undefined;
      const transfers = [areaIds.buffer, ...(sourceShapes?.flatMap(shape => shape.loops.map(loop => loop.buffer)) ?? [])];
      worker.postMessage({width:map.width,height:map.height,gridSize:map.gridSize,wrapX:map.wrapX,
        areaIds,areas:map.areas,adjacency:map.adjacency,blockedEdges:map.blockedEdges,oneWayEdges:map.oneWayEdges,sourceShapes}, transfers);
    } catch (error) { fail(error instanceof Error ? error.message : t('error.workerImageThread')); }
  });
}
