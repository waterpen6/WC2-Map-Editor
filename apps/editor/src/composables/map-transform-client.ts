import { mapContentLayer, snapshotAreaGeometryCache, restoreAreaGeometryCache, removeMapVectorTopologyForAreas, remapMapVectorTopology, resizeMapVisualResources, cropMapVisualResources, type MapDocument } from "@wc2/domain";
import { packMapContentLayer, unpackMapContentLayer } from '../services/project-worker-snapshot';
import { applyMapLayerDelta } from '../workers/map-layer-delta';
import { packTopology, unpackTopology, topologyBuffers } from '../workers/topology-transfer';
import type { MapTransformOperation, MapTransformResponse, MapTransformResult } from "@/workers/map-transform.worker";

export function transformMapInWorker(map: MapDocument, operation: MapTransformOperation, signal?: AbortSignal): Promise<MapTransformResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../workers/map-transform.worker.ts", import.meta.url), { type: "module" });
    const nativeId = crypto.randomUUID();
    let disposed = false, nativePending = false;
    const cleanup = (): void => {
      disposed = true;
      if (nativePending) void window.wc2Desktop?.cancelMapTopology?.(nativeId);
      worker.terminate(); signal?.removeEventListener("abort", abort);
    };
    const abort = (): void => { cleanup(); reject(new DOMException("已取消地图处理", "AbortError")); };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) { abort(); return; }
    worker.onmessage = (event: MessageEvent<MapTransformResponse>) => {
      if ('kind' in event.data) {
        nativePending = true;
        void window.wc2Desktop!.calculateMapTopology!(nativeId, event.data.data).then(data => {
          nativePending = false;
          if (!disposed) worker.postMessage({ kind: 'native-topology-result', data }, [data]);
        }, error => {
          nativePending = false;
          if (!disposed) worker.postMessage({ kind: 'native-topology-result', error: String(error) });
        });
        return;
      }
      cleanup();
      if (!event.data.ok) { reject(new Error(event.data.message)); return; }
      try {
      const result = event.data.result;
      if (result.kind === "map") {
        const generated = result.map;
        if (result.areaUpdate) {
          generated.areas = { ...map.areas, ...generated.areas };
          for (const id of result.areaUpdate.removedIds) delete generated.areas[id];
          delete result.areaUpdate;
        }
        if (result.vectorEdit) {
          const edit = result.vectorEdit;
          generated.visualLayers = removeMapVectorTopologyForAreas(remapMapVectorTopology(
            removeMapVectorTopologyForAreas(map.visualLayers, edit.removedAreaIds),
            id => edit.retainedAreaIds.get(id) ?? null), edit.repairedAreaIds);
          delete result.packedMapLayer; delete result.mapLayerDelta; delete result.vectorEdit;
        }
        if (result.packedMapLayer) {
          const layer = unpackMapContentLayer(result.packedMapLayer), before = mapContentLayer(map);
          if (result.mapLayerDelta && !before) { reject(new Error('Map geometry base is missing')); return; }
          generated.visualLayers.push(result.mapLayerDelta ? applyMapLayerDelta(before!, layer, result.mapLayerDelta) : layer);
          delete result.packedMapLayer; delete result.mapLayerDelta;
        }
        result.map = { ...map, width: generated.width, height: generated.height,
          areaIds: generated.areaIds, areas: generated.areas, adjacency: generated.adjacency,
          blockedEdges: generated.blockedEdges, oneWayEdges: generated.oneWayEdges,
          labels: generated.labels, annotations: generated.annotations,
          ...(generated.roundtrip ? { roundtrip: generated.roundtrip } : {}),
          visualLayers: map.visualLayers.map(layer => layer.kind === "image" ? layer
            : generated.visualLayers.find(next => next.id === layer.id) ?? layer) };
        if (operation.kind === 'resize') resizeMapVisualResources(map, result.map, false);
        if (operation.kind === 'crop') cropMapVisualResources(map, result.map, operation.bounds, false);
        if (generated.unmappedAreaIds) {
          result.map.unmappedAreaIds = generated.unmappedAreaIds.filter(id => Boolean(generated.areas[id]));
        } else {
          delete result.map.unmappedAreaIds;
        }
        if (result.packedTopology) {
          restoreAreaGeometryCache(result.map, unpackTopology(result.packedTopology));
          delete result.packedTopology;
        }
      }
      resolve(result);
      } catch (error) { reject(error); }
    };
    worker.onerror = event => { cleanup(); reject(new Error(event.message || "地图后台处理线程异常。")); };
    worker.onmessageerror = () => { cleanup(); reject(new Error("无法读取地图后台处理结果。")); };
    try {
      
      const { nativeVisuals: _native, background: _background, sourceMask: _mask,
        sourceColorGrid: _colors, areaTexture: _land, oceanTexture: _sea, textureLibrary: _library,
        annotationAssets: _assets, ...geometry } = map;
      
      
      const layer = operation.kind === "limits" ? undefined : mapContentLayer(map);
      const packed = layer ? packMapContentLayer(layer) : undefined;
      const topology = packTopology(snapshotAreaGeometryCache(map));
      const input = { ...geometry, areaIds: map.areaIds.slice(), annotationAssets: [],
        visualLayers: operation.kind === "limits" ? [] : map.visualLayers.filter(layer => layer.kind !== "image" && layer.kind !== "map") };
      worker.postMessage({ map: input, operation, packedMapLayer: packed?.layer, packedTopology: topology,
        nativeTopology: Boolean(window.wc2Desktop?.calculateMapTopology), nativeArtwork: Boolean(map.nativeVisuals) },
        [input.areaIds.buffer, ...(packed?.transfer ?? []), ...topologyBuffers(topology)]);
    } catch (error) { cleanup(); reject(error); }
  });
}
