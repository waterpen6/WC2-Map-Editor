import { mapContentLayer, nativePartitionRasterChanges, repairNativePartitionRaster, vectorAreaBodies,
  SOURCE_COAST_COMPATIBILITY_VERSION, type MapDocument } from '@wc2/domain';
import { upgradeLegacyFaceTopology } from './legacy-face-topology';
import { repairDisconnectedVectorAreas } from './disconnected-vector-areas';
import { repairMapContours } from './contour-integrity';



export function finalizeGeneratedAreaTopology(map: MapDocument, generatedIds: readonly number[]): number[] {
  const layer = mapContentLayer(map);
  if (!layer || map.nativeVisuals) return [...generatedIds];
  const next = upgradeLegacyFaceTopology(map, false);
  map.visualLayers = map.visualLayers.map(old => old === layer ? next : old);
  const repaired = repairDisconnectedVectorAreas(map, new Set(generatedIds));
  repairNativePartitionRaster(map, nativePartitionRasterChanges(map, false));
  const contours = repairMapContours(map);
  if (contours) map.visualLayers = map.visualLayers.map(layer => layer.kind === 'map' ? contours : layer);
  const ids = [...new Set([...generatedIds, ...repaired.newAreaIds])].filter(id => Boolean(map.areas[id]));
  for (const id of ids) if (vectorAreaBodies(map, id).length !== 1) {
    throw new Error(`生成的地块 ${id} 存在不相连部分，原地图已保留。`);
  }
  mapContentLayer(map)!.sourceCoastVersion = SOURCE_COAST_COMPATIBILITY_VERSION;
  return ids;
}
