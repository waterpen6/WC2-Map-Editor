import { mapContentLayer, hasDetachedSourceAreaCoasts, hasUpgradeableGeneratedBoundaries, needsSourceCoastUpgrade, SOURCE_COAST_COMPATIBILITY_VERSION, normalizeVectorAreaLoops, coalesceMapVectorBoundaries,
  type MapContentVisualLayer, type MapDocument } from '@wc2/domain';
import { createSourceAreaCoastlineResolver } from './source-area-coastline';
import { createTerrainCoastlinePolylines } from './coastline-geometry';
import { pointsBounds } from './path-geometry';
import { repairSourceCoastWinding } from './source-coast-winding-repair';
import { repairRepeatedSourceCoastRuns } from './source-coast-repeat-repair';
import { completeMixedAreaTopology } from './mixed-area-topology';
import { upgradeGeneratedBoundaries } from './generated-boundary-upgrade';
import { upgradeBrushBoundaries } from './brush-boundary-upgrade';
import { upgradeSharedContours } from './shared-contour-upgrade';
import { upgradeLegacyFaceTopology } from './legacy-face-topology';
import { smoothSourceCoastTopology } from './source-coast-smoothing';
import { repairMissingSharedBoundaries } from './missing-shared-boundaries';
import { repairMapContours } from './contour-integrity';

export class SourceCoastUpgradeError extends Error {
  override name = 'SourceCoastUpgradeError';
}

interface SourceAreaGeometry { layer: MapContentVisualLayer; unresolved: number; preservedContours: number }
const resolvedGeometry = new WeakMap<MapDocument, {
  layers: MapDocument['visualLayers']; areas: MapDocument['areas']; ids: Int16Array;
  native: MapDocument['nativeVisuals']; recipe: MapDocument['imageImport'];
  value: SourceAreaGeometry | null;
}>();

 
export function upgradedSourceAreaLayer(map: MapDocument, progress: (stage: string) => void = () => {}): MapContentVisualLayer | null {
  if (!needsSourceCoastUpgrade(map)) return null;
  const layer = mapContentLayer(map)!;
  const resolved = resolveSourceAreaGeometry(map);
  if (resolved?.unresolved) {
    throw new SourceCoastUpgradeError(`地图 ${map.mapId} 的部分旧海岸无法可靠转换，已保留原轮廓和转换前备份，可继续编辑原工程。`);
  }
  const coastLayer = resolved?.layer ?? layer;
  const finish=(value:MapContentVisualLayer)=>{
    if((layer.sourceCoastVersion??0)<10&&map.imageImport?.mode==='smart'&&!map.nativeVisuals)value=smoothSourceCoastTopology(value,map);
    if((layer.sourceCoastVersion??0)<11)value=repairMissingSharedBoundaries(value);
    return {...value,sourceCoastVersion:SOURCE_COAST_COMPATIBILITY_VERSION};
  };
  const aligned = { ...map, visualLayers: map.visualLayers.map(previous => previous.kind === 'map' ? coastLayer : previous) };
  if ((layer.sourceCoastVersion ?? 0) < 9 && !map.nativeVisuals && coastLayer.vectorAreaShapes.length) {
    return finish(upgradeLegacyFaceTopology(aligned, true, false, progress));
  }
  
  
  
  const repaired = !map.nativeVisuals ? repairMapContours(aligned, undefined, progress) : null;
  const prepared = repaired ? { ...aligned, visualLayers: [repaired] } : aligned;
  const filled = completeMixedAreaTopology(prepared, undefined, (layer.sourceCoastVersion ?? 0) < 8) ?? repaired ?? coastLayer;
  const shared = (layer.sourceCoastVersion ?? 0) < 8 ? upgradeSharedContours(filled) : filled;
  const completed = upgradeBrushBoundaries(shared, map.gridSize);
  return finish(hasUpgradeableGeneratedBoundaries(map) ? upgradeGeneratedBoundaries(completed, map.gridSize) : completed);
}

 
export function resolveSourceAreaGeometry(map: MapDocument): SourceAreaGeometry | null {
  const previous = resolvedGeometry.get(map);
  if (previous?.layers === map.visualLayers && previous.areas === map.areas && previous.ids === map.areaIds
    && previous.native === map.nativeVisuals && previous.recipe === map.imageImport) return previous.value;
  if (!hasDetachedSourceAreaCoasts(map)) {
    resolvedGeometry.set(map, { layers: map.visualLayers, areas: map.areas, ids: map.areaIds,
      native: map.nativeVisuals, recipe: map.imageImport, value: null });
    return null;
  }
  let unresolved = 0;
  let preservedContours = 0;
  const coast = createTerrainCoastlinePolylines(map);
  const layer = repairRepeatedSourceCoastRuns(map,
    repairSourceCoastWinding(map, mapContentLayer(map)!, coast), coast, () => { unresolved++; });
  if ((layer.sourceCoastVersion ?? 0) >= 4) {
    const value = { layer: { ...layer, sourceCoastVersion: SOURCE_COAST_COMPATIBILITY_VERSION }, unresolved, preservedContours };
    resolvedGeometry.set(map, { layers: map.visualLayers, areas: map.areas, ids: map.areaIds,
      native: map.nativeVisuals, recipe: map.imageImport, value });
    return value;
  }
  const source = layer === mapContentLayer(map) ? map
    : { ...map, visualLayers: map.visualLayers.map(previous => previous.kind === 'map' ? layer : previous) };
  const resolve = createSourceAreaCoastlineResolver(source, () => coast, () => { unresolved++; }, () => { preservedContours++; });
  const resolvedShapes = layer.vectorAreaShapes.map(shape => ({ ...shape, loops: resolve(shape.loops) }));
  
  
  const vectorAreaShapes = resolvedShapes.map(shape => ({ ...shape,
    loops: normalizeVectorAreaLoops(shape.loops.map(loop => loop.map(resolve.junction))) }));
  const vectorBoundaries = coalesceMapVectorBoundaries(layer.vectorBoundaries.map(boundary => {
    const points = boundary.points.map(resolve.junction);
    return { ...boundary, points, bounds: pointsBounds(points) };
  }));
  for (const shape of vectorAreaShapes) for (const loop of shape.loops) {
    if (loop.length < 3 || loop.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y))) {
      throw new Error(`地块 ${shape.areaId} 的海岸转换结果无效，原工程已保留。`);
    }
  }
  const repaired = repairRepeatedSourceCoastRuns(map, { ...layer, vectorAreaShapes, vectorBoundaries }, coast, () => { unresolved++; });
  const value = { layer: { ...repaired,
    ...(unresolved === 0 ? { sourceCoastVersion: SOURCE_COAST_COMPATIBILITY_VERSION } : {}) }, unresolved, preservedContours };
  resolvedGeometry.set(map, { layers: map.visualLayers, areas: map.areas, ids: map.areaIds,
    native: map.nativeVisuals, recipe: map.imageImport, value });
  return value;
}
