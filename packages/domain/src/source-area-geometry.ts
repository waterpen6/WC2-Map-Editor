import type { MapDocument, MapVectorBoundary } from './types';
import { areaVisualTerrain } from './map-colors';
import { mapContentLayer } from './vector-topology';

export const SOURCE_COAST_COMPATIBILITY_VERSION = 11;

export function needsBrushBoundaryUpgrade(boundary: MapVectorBoundary): boolean {
  return /^source-coast:brush:\d+(?::(?:brush|component|split):\d+|::(?:edge|junction|reconciled|part|topology-v1):\d+)*$/.test(boundary.id)
    && boundary.points.length >= 2
    && boundary.points.every((point, i, points) => {
      if (!boundary.closed && i === points.length - 1) return true;
      const next = points[(i + 1) % points.length]!;
      return Math.abs(point.x - next.x) < 1e-7 || Math.abs(point.y - next.y) < 1e-7;
    });
}

export function needsGeneratedBoundaryUpgrade(boundary: MapVectorBoundary): boolean {
  return boundary.id.startsWith('raster-outline:shared:') && !boundary.id.startsWith('raster-outline:shared:arc-v1:');
}

export function hasUpgradeableGeneratedBoundaries(map: MapDocument): boolean {
  const layer = mapContentLayer(map);
  
  
  return !map.nativeVisuals && (!map.imageImport || map.imageImport.reuseExistingAreas === false)
    && Boolean(layer?.vectorBoundaries.some(needsGeneratedBoundaryUpgrade))
    && !layer!.vectorBoundaries.some(boundary => boundary.id.startsWith('raster-outline:source:'));
}

export function needsSourceCoastAlignment(map: MapDocument): boolean {
  return hasDetachedSourceAreaCoasts(map);
}

export function needsSourceCoastUpgrade(map: MapDocument): boolean {
  const layer = mapContentLayer(map);
  return !map.nativeVisuals && Boolean(layer) && (
    (layer!.sourceCoastVersion ?? 0) < SOURCE_COAST_COMPATIBILITY_VERSION
      && Boolean(layer!.vectorAreaShapes.length || layer!.vectorBoundaries.length)
    ||
    map.imageImport?.mode === 'smart' && (layer?.sourceCoastVersion ?? 0) < SOURCE_COAST_COMPATIBILITY_VERSION
    || hasUpgradeableGeneratedBoundaries(map)
    || Boolean(layer?.vectorBoundaries.some(needsBrushBoundaryUpgrade)));
}



export function hasDetachedSourceAreaCoasts(map: MapDocument): boolean {
  const layer = mapContentLayer(map);
  if (map.nativeVisuals || map.imageImport?.mode !== 'smart' || !layer?.vectorAreaShapes.length) return false;
  
  
  if ((layer.sourceCoastVersion ?? 0) >= 7) return false;
  const sourceBoundaries = layer.vectorBoundaries.filter(boundary => boundary.id.startsWith('raster-outline:source:'));
  
  
  const sourceAreas = new Set(layer.vectorAreaShapes.map(shape => shape.areaId));
  return sourceBoundaries.length > 0
    && !layer.vectorBoundaries.some(boundary => boundary.id.startsWith('source-coast:'))
    && sourceBoundaries.every(boundary => sourceAreas.has(boundary.areaA) && sourceAreas.has(boundary.areaB))
    && layer.vectorAreaShapes.some(shape => areaVisualTerrain(map.areas[shape.areaId]) === 'land')
    && Object.values(map.areas).some(area => areaVisualTerrain(area) === 'sea');
}
