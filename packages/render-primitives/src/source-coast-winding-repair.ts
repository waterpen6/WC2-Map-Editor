import { normalizeVectorAreaLoops, type MapContentVisualLayer, type MapDocument, type Point } from '@wc2/domain';
import { CoastlineProjectionIndex } from './coastline-projection';
import type { BoundaryPolyline } from './smoothed-boundaries';

 
export function repairSourceCoastWinding(map: MapDocument, layer: MapContentVisualLayer,
  coastline: readonly BoundaryPolyline[]): MapContentVisualLayer {
  const tolerance = Math.max(2, map.gridSize * 2.5);
  let index: CoastlineProjectionIndex | undefined;
  const coastVertices = new Map<number, Set<string>>();
  const pointKey = (point: Point) => `${Math.round(point.x * 1e4)}:${Math.round(point.y * 1e4)}`;
  let changed = false;
  const vectorAreaShapes = layer.vectorAreaShapes.map(shape => {
    const bounds = map.areas[shape.areaId]?.bounds;
    if (!bounds) return shape;
    const local = (point: Point) => point.x >= bounds.x - tolerance && point.x <= bounds.x + bounds.width + tolerance
      && point.y >= bounds.y - tolerance && point.y <= bounds.y + bounds.height + tolerance;
    const outside = shape.loops.flat().find(point => !local(point));
    if (!outside) return shape;
    index ??= new CoastlineProjectionIndex(coastline.map(line => ({ points: line.points, closed: line.closed })));
    const hit = index.project(outside, 1e-4);
    if (!hit) return shape;
    const coast = coastline[hit.pathId]!;
    if (!coast.closed) return shape;
    let vertices = coastVertices.get(hit.pathId);
    if (!vertices) { vertices = new Set(coast.points.map(pointKey)); coastVertices.set(hit.pathId, vertices); }
    const shared = new Set(shape.loops.flat().map(pointKey).filter(key => vertices!.has(key)));
    if (shared.size <= vertices.size / 2) return shape;
    
    
    const candidates = normalizeVectorAreaLoops([...shape.loops, coast.points]);
    const loops = candidates.filter(loop => loop.every(local));
    
    
    
    if (!loops.length || candidates.some(loop => loop.some(local) && !loop.every(local))) return shape;
    changed = true;
    return { ...shape, loops };
  });
  return changed ? { ...layer, vectorAreaShapes } : layer;
}
