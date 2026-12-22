import { cropMap, generateSelectedTopology, generateTerrainTopology, resizeMap, selectedTopologyLimits, mapContentLayer, snapshotAreaGeometryCache, restoreAreaGeometryCache, type MapDocument, type Rect, type SelectedTopologyLimits, type TerrainType, type TopologyPattern } from "@wc2/domain";
import { packMapContentLayer, unpackMapContentLayer, type TransferableMapContentVisualLayer } from '../services/project-worker-snapshot';
import { mapLayerDelta, type MapLayerDelta } from './map-layer-delta';
import { packTopology, unpackTopology, topologyBuffers, type PackedTopology } from './topology-transfer';
import type { RegionTopologyResult } from '@wc2/domain';
import { applyTerrainTopologyPartition } from '@wc2/domain';
import { encodeNativeTopology, decodeNativeTopology } from './native-topology';
import { finalizeGeneratedAreaTopology } from '@wc2/render-primitives';

export type MapTransformOperation =
  | { kind: "limits"; areaIds: number[] }
  | { kind: "region"; areaIds: number[]; count: number; seed: number }
  | { kind: "topology"; terrain: TerrainType; sourceAreaId?: number; pattern: TopologyPattern; count: number; seed: number }
  | { kind: "crop"; bounds: Rect }
  | { kind: "resize"; width: number; height: number };
export type MapTransformResult =
  | { kind: "limits"; limits: SelectedTopologyLimits }
  | { kind: "map"; map: MapDocument; selected: number[]; areaUpdate?: { removedIds: number[] }; vectorEdit?: RegionTopologyResult['vectorEdit']; packedMapLayer?: TransferableMapContentVisualLayer; mapLayerDelta?: MapLayerDelta; packedTopology?: PackedTopology };
export interface MapTransformRequest { map: MapDocument; operation: MapTransformOperation; packedMapLayer?: TransferableMapContentVisualLayer; packedTopology?: PackedTopology; nativeTopology?: boolean; nativeArtwork?: boolean }
export type MapTransformNativeResult = { kind: 'native-topology-result'; data?: ArrayBuffer; error?: string };
export type MapTransformResponse = { kind: 'native-topology'; data: ArrayBuffer } | { ok: true; result: MapTransformResult } | { ok: false; message: string };

const context = self as unknown as {
  onmessage: ((event: MessageEvent<MapTransformRequest | MapTransformNativeResult>) => void) | null;
  postMessage(message: MapTransformResponse, transfer?: Transferable[]): void;
};
let nativeResult: ((value: MapTransformNativeResult) => void) | undefined;
context.onmessage = async (event) => {
  if ('kind' in event.data) { nativeResult?.(event.data); return; }
  try {
    const { map, operation } = event.data;
    if (event.data.packedMapLayer) map.visualLayers.push(unpackMapContentLayer(event.data.packedMapLayer));
    if (event.data.packedTopology) restoreAreaGeometryCache(map, unpackTopology(event.data.packedTopology));
    let result: MapTransformResult;
    if (operation.kind === "limits") result = { kind: "limits", limits: selectedTopologyLimits(map, operation.areaIds) };
    else if (operation.kind === "resize") result = { kind: "map", map: resizeMap(map, operation.width, operation.height), selected: [] };
    else if (operation.kind === "crop") result = { kind: "map", map: cropMap(map, operation.bounds), selected: [] };
    else if (operation.kind === "topology") {
      let generated: RegionTopologyResult;
      if (operation.sourceAreaId === undefined && event.data.nativeTopology) {
        const data = encodeNativeTopology(map, operation.terrain, operation.pattern, operation.count, operation.seed);
        const response = await new Promise<MapTransformNativeResult>(resolve => {
          nativeResult = resolve; context.postMessage({ kind: 'native-topology', data }, [data]);
        });
        nativeResult = undefined;
        if (!response.data) throw new Error(response.error || '原生地块分区未完成。');
        const partition = decodeNativeTopology(response.data, map.areaIds.length);
        generated = applyTerrainTopologyPartition(map, operation.terrain, partition.groups, partition.count, true);
      } else generated = operation.sourceAreaId === undefined
          ? generateTerrainTopology(map, operation.terrain, operation.pattern, operation.count, operation.seed)
          : generateSelectedTopology(map, [operation.sourceAreaId], operation.pattern, operation.count, operation.seed);
      result = { kind: "map", map: generated.map, selected: generated.generatedAreaIds, vectorEdit: generated.vectorEdit };
    }
    else {
      const generated = generateSelectedTopology(map, operation.areaIds, "voronoi", operation.count, operation.seed);
      result = { kind: "map", map: generated.map, selected: generated.generatedAreaIds, vectorEdit: generated.vectorEdit };
    }
    const transfer: Transferable[] = [];
    if (result.kind === "map") {
      if ((operation.kind === 'region' || operation.kind === 'topology') && !event.data.nativeArtwork) {
        result.selected = finalizeGeneratedAreaTopology(result.map, result.selected);
        delete result.vectorEdit;
      }
      transfer.push(result.map.areaIds.buffer);
      const topology = packTopology(snapshotAreaGeometryCache(result.map));
      if (topology) result.packedTopology = topology;
      transfer.push(...topologyBuffers(result.packedTopology));
      const beforeLayer = mapContentLayer(map), afterLayer = mapContentLayer(result.map);
      if (afterLayer) {
        const change = beforeLayer ? mapLayerDelta(beforeLayer, afterLayer) : undefined;
        const packed = packMapContentLayer(change?.layer ?? afterLayer);
        result.packedMapLayer = packed.layer;
        if (change) result.mapLayerDelta = change.delta;
        result.map.visualLayers = result.map.visualLayers.filter(layer => layer !== afterLayer);
        transfer.push(...packed.transfer);
      }
      if (operation.kind === 'region' || operation.kind === 'topology') {
        const generated = result.map;
        result.areaUpdate = { removedIds: Object.keys(map.areas).map(Number).filter(id => !generated.areas[id]) };
        generated.areas = Object.fromEntries(Object.entries(generated.areas).filter(([id, area]) =>
          JSON.stringify(area) !== JSON.stringify(map.areas[Number(id)])));
      }
    }
    context.postMessage({ ok: true, result }, transfer);
  } catch (error) {
    context.postMessage({ ok: false, message: error instanceof Error ? error.message : "地图处理失败，请保留当前工程后重试。" });
  }
};
