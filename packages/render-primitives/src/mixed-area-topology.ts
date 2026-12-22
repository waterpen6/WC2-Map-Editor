import { coalesceMapVectorBoundaries, mapContentLayer, normalizeVectorAreaLoops,
  type MapContentVisualLayer, type MapDocument } from '@wc2/domain';
import { createSmoothedAreaBoundaryTopology } from './area-boundaries';
import { CoastlineProjectionIndex } from './coastline-projection';

 
export function completeMixedAreaTopology(map: MapDocument, requestedAreaIds?: readonly number[], repairLegacySharedSeams = false): MapContentVisualLayer | null {
  const layer = mapContentLayer(map);
  if (map.nativeVisuals || !layer?.vectorAreaShapes.length) return null;
  const requested = requestedAreaIds ? new Set(requestedAreaIds) : null;
  const original = new Map(layer.vectorAreaShapes.map(shape => [shape.areaId, shape]));
  const stale = new Set<number>();
  const oldIndexes = new Map<number, CoastlineProjectionIndex>();
  for (const boundary of layer.vectorBoundaries) {
    if (requested && !requested.has(boundary.areaA) && !requested.has(boundary.areaB)) continue;
    if (!boundary.id.startsWith('raster-outline:') || boundary.id.startsWith('raster-outline:source:')
      || boundary.id.startsWith('raster-outline:shared:') && !repairLegacySharedSeams) continue;
    const matches = [boundary.areaA, boundary.areaB].map(id => {
      const shape = original.get(id);
      if (!shape) return null;
      let index = oldIndexes.get(id);
      if (!index) {
        index = new CoastlineProjectionIndex(shape.loops.map(points => ({ points, closed: true })));
        oldIndexes.set(id, index);
      }
      return boundary.points.every(point => index.project(point, 1e-4));
    });
    
    
    if (matches[0] === true && matches[1] === false && (!requested || requested.has(boundary.areaA))) stale.add(boundary.areaA);
    if (matches[1] === true && matches[0] === false && (!requested || requested.has(boundary.areaB))) stale.add(boundary.areaB);
  }
  const retained = { ...layer, vectorAreaShapes: layer.vectorAreaShapes.filter(shape => !stale.has(shape.areaId)),
    vectorBoundaries: layer.vectorBoundaries.filter(boundary => !stale.has(boundary.areaA) && !stale.has(boundary.areaB)) };
  const present = new Set(retained.vectorAreaShapes.map(shape => shape.areaId));
  const unmapped = new Set(map.unmappedAreaIds ?? []);
  
  
  const missing = Object.values(map.areas).filter(area => (!requested || requested.has(area.id))
    && !present.has(area.id) && !unmapped.has(area.id)).map(area => area.id);
  if (!missing.length) return null;
  const source = { ...map, visualLayers: map.visualLayers.map(previous => previous === layer ? retained : previous) };
  const topology = createSmoothedAreaBoundaryTopology(source, 2, missing);
  for (const id of missing) {
    const loops = topology.loops.get(id);
    if (!loops?.length || loops.some(loop => loop.points.length < 3
      || loop.points.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y)))) {
      throw new Error(`地块 ${id} 的共享轮廓重建不完整，原几何已保留。`);
    }
  }
  const rebuilt = new Set(missing);
  const complete = Object.values(map.areas).every(area => present.has(area.id)
    || rebuilt.has(area.id) || unmapped.has(area.id));
  const result = { ...layer,
    ...(complete && (layer.sourceCoastVersion ?? 0) >= 6 ? { sourceCoastVersion: Math.max(7, layer.sourceCoastVersion ?? 0) } : {}),
    vectorAreaShapes: [...retained.vectorAreaShapes, ...[...topology.loops].map(([areaId, loops]) => ({
      ...original.get(areaId), areaId, loops: normalizeVectorAreaLoops(loops.map(loop => loop.points))
    }))],
    vectorBoundaries: [...layer.vectorBoundaries.filter(boundary => !rebuilt.has(boundary.areaA) && !rebuilt.has(boundary.areaB)),
      ...coalesceMapVectorBoundaries(topology.boundaries.map((boundary, i) => ({
        ...boundary, id: `raster-outline:shared:arc-v1:${boundary.areaA}:${boundary.areaB}:${i}`
      })))]
  };
  const shapes = new Map(result.vectorAreaShapes.map(shape => [shape.areaId, shape]));
  const indexes = new Map<number, CoastlineProjectionIndex>();
  for (const boundary of result.vectorBoundaries) {
    if (!rebuilt.has(boundary.areaA) && !rebuilt.has(boundary.areaB)) continue;
    for (const id of [boundary.areaA, boundary.areaB]) {
      const shape = shapes.get(id);
      if (!shape) continue;
      let index = indexes.get(id);
      if (!index) {
        index = new CoastlineProjectionIndex(shape.loops.map(points => ({ points, closed: true })));
        indexes.set(id, index);
      }
      const count = boundary.closed ? boundary.points.length : boundary.points.length - 1;
      for (let i = 0; i < count; i++) {
        const a = boundary.points[i]!, b = boundary.points[(i + 1) % boundary.points.length]!;
        if ([a, b, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }].some(point => !index.project(point, 1e-4))) {
          throw new Error(`地块 ${id} 的线条与填色轮廓不一致，原几何已保留。`);
        }
      }
    }
  }
  return result;
}
