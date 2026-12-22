import { RasterPatchCommand, addMapVectorSplit, areaAtPoint, areaVisualTerrain, createLineworkFillChanges,
  createUid,
  remapMapVectorTopology, removeMapVectorTopologyForAreas, type MapDocument, type RasterAreaStyle } from '@wc2/domain';
import { createLineworkFillVectorTopology, reconcileLineworkStrokes } from '@wc2/render-primitives';
import { paddedAreaBounds, rasterChangesBounds } from '../stores/boundary-dirty-region';
import { rebuildRasterVectorTopology } from './raster-topology-repair';
import type { RasterEditIntent, RasterEditResult } from './raster-edit-protocol';

export function prepareRasterFill(map: MapDocument, intent: Extract<RasterEditIntent, { kind: 'fill' }>,
  coastline?: Parameters<typeof reconcileLineworkStrokes>[2]): {
  command?: RasterPatchCommand; selectedAreaId: number; unchanged: boolean;
  dirtyBounds?: RasterEditResult['dirtyBounds']; rasterBounds?: RasterEditResult['rasterBounds'];
  lineworkConsumption?: RasterEditResult['lineworkConsumption'];
} {
  const layer = map.visualLayers.find(layer => layer.id === intent.lineworkLayerId && layer.kind === 'linework');
  const strokes = layer?.kind === 'linework' && layer.visible && layer.opacity > 0
    ? reconcileLineworkStrokes(map, layer.strokes, coastline) : [];
  if (strokes.length) {
    const fill = createLineworkFillChanges(map, intent.point, strokes);
    if (!fill.ok && fill.reason === 'area-capacity') throw new Error('地块编号容量不足，填充未完成。');
    if (!fill.ok && fill.reason === 'outside-map') throw new Error('请在地图范围内使用油漆桶。');
    if (fill.ok && (!fill.reusesExistingArea || fill.usedStrokeIds.length)) {
      const color = intent.terrain === 'land' ? map.style.landColor : map.style.oceanColor;
      const style: RasterAreaStyle = { areaId: fill.targetAreaId, terrain: intent.terrain,
        color: fill.reusesExistingArea ? map.areas[fill.targetAreaId]?.color ?? color : color,
        usesGlobalColor: intent.terrain === 'land',
        ...(fill.inheritFromAreaId === undefined ? {} : { inheritFromAreaId: fill.inheritFromAreaId }) };
      const topology = createLineworkFillVectorTopology(map, intent.point, fill, strokes, createUid('boundary'), coastline);
      const changed = new Set(fill.changes.flatMap(change => [change.before, change.after]));
      let layers = map.visualLayers;
      if (topology) {
        const retained = new Set(topology.shapes.map(shape => shape.areaId));
        layers = removeMapVectorTopologyForAreas(layers, [...changed].filter(id => !retained.has(id)));
        topology.boundaries.forEach((boundary, index) => {
          layers = addMapVectorSplit(layers, boundary, index === 0 ? topology.shapes : []);
        });
      }
      const command = new RasterPatchCommand(map, fill.changes, undefined, style);
      command.execute();
      map.visualLayers = remapMapVectorTopology(layers, id => command.resolveAreaId(id));
      const selectedAreaId = command.resolveAreaId(fill.targetAreaId)!;
      let dirtyBounds = rasterChangesBounds(map, fill.changes) ?? undefined;
      if (!topology) {
        const repair = rebuildRasterVectorTopology(map, [...changed].flatMap(id => {
          const mapped = command.resolveAreaId(id); return mapped === null ? [] : [mapped];
        }));
        map.visualLayers = map.visualLayers.map(layer => layer.kind === 'map' ? repair.layer : layer);
        dirtyBounds = repair.dirtyBounds ?? undefined;
      }
      
      const areaBounds = paddedAreaBounds(map, selectedAreaId);
      if (areaBounds && dirtyBounds) {
        const x = Math.min(areaBounds.x, dirtyBounds.x), y = Math.min(areaBounds.y, dirtyBounds.y);
        dirtyBounds = { x, y, width: Math.max(areaBounds.x + areaBounds.width, dirtyBounds.x + dirtyBounds.width) - x,
          height: Math.max(areaBounds.y + areaBounds.height, dirtyBounds.y + dirtyBounds.height) - y };
      }
      return { command, selectedAreaId, unchanged: false, dirtyBounds,
        rasterBounds: command.remapsRasterIds ? undefined : rasterChangesBounds(map, fill.changes) ?? undefined,
        ...(layer ? { lineworkConsumption: { layerId: layer.id, strokeIds: fill.usedStrokeIds } } : {}) };
    }
  }
  const selectedAreaId = areaAtPoint(map, intent.point), area = map.areas[selectedAreaId];
  if (!area) throw new Error('请在地块内使用油漆桶。');
  const unchanged = area.terrain === intent.terrain && areaVisualTerrain(area) === intent.terrain;
  if (!unchanged) map.areas[selectedAreaId] = { ...area, terrain: intent.terrain,
    visualTerrain: intent.terrain, usesGlobalColor: intent.terrain === 'land' };
  return { selectedAreaId, unchanged, dirtyBounds: paddedAreaBounds(map, selectedAreaId) };
}
