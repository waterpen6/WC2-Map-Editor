import { coalesceMapVectorBoundaries, needsBrushBoundaryUpgrade, PackedRTree, reconcileMapVectorBoundaries,
  type MapContentVisualLayer, type Point } from '@wc2/domain';
import { CoastlineProjectionIndex } from './coastline-projection';
import { smoothSharedBoundaryTopology } from './generated-boundary-upgrade';
import { pointsBounds } from './path-geometry';

const EPSILON = 1e-6;
const key = (point: Point) => `${Math.round(point.x / EPSILON)}:${Math.round(point.y / EPSILON)}`;

 
export function upgradeBrushBoundaries(layer: MapContentVisualLayer, gridSize: number,
  selectedIds?: ReadonlySet<string>): MapContentVisualLayer {
  const selected = (boundary: MapContentVisualLayer['vectorBoundaries'][number]) =>
    needsBrushBoundaryUpgrade(boundary) && (!selectedIds || selectedIds.has(boundary.id));
  return smoothSampledSharedBoundaries(layer,gridSize,selected,
    id=>id.replace('source-coast:brush:', 'source-coast:brush:arc-v1:'),!selectedIds);
}

 
export function smoothSampledSharedBoundaries(layer:MapContentVisualLayer,gridSize:number,
  selected:(boundary:MapContentVisualLayer['vectorBoundaries'][number])=>boolean,
  convertedId:(id:string)=>string,reconcile=false,localRecovery=false):MapContentVisualLayer {
  const originalBrush = layer.vectorBoundaries.filter(selected);
  if (!originalBrush.length) return layer;
  
  
  const reconciled = !reconcile ? null
    : reconcileMapVectorBoundaries([{ ...layer, vectorBoundaries: originalBrush }])[0] as MapContentVisualLayer;
  const brush = localRecovery&&!reconcile ? originalBrush : coalesceMapVectorBoundaries(reconciled?.vectorBoundaries ?? originalBrush);
  const brushIds = new Set(brush.map(boundary => boundary.id));
  const isBrush = (boundary: MapContentVisualLayer['vectorBoundaries'][number]) => brushIds.has(boundary.id);
  const boundaries = [...layer.vectorBoundaries.filter(boundary => !selected(boundary)), ...brush];
  const bounds = brush.reduce((box, boundary) => ({ x: Math.min(box.x, boundary.bounds.x),
    y: Math.min(box.y, boundary.bounds.y), right: Math.max(box.right, boundary.bounds.x + boundary.bounds.width),
    bottom: Math.max(box.bottom, boundary.bounds.y + boundary.bounds.height) }),
  { x: Infinity, y: Infinity, right: -Infinity, bottom: -Infinity });
  const beside = (a: Point, b: Point = a) => Math.min(a.x, b.x) <= bounds.right + EPSILON
    && Math.max(a.x, b.x) >= bounds.x - EPSILON && Math.min(a.y, b.y) <= bounds.bottom + EPSILON
    && Math.max(a.y, b.y) >= bounds.y - EPSILON;
  const owners = new Set(brush.flatMap(boundary => [boundary.areaA, boundary.areaB]));
  const vertices = new Map<string, Point>();
  const add = (point: Point) => { if (!vertices.has(key(point))) vertices.set(key(point), point); };
  for (const boundary of brush) {
    const count = boundary.closed ? boundary.points.length : boundary.points.length - 1;
    for (let i = 0; i < count; i++) {
      const a = boundary.points[i]!, b = boundary.points[(i + 1) % boundary.points.length]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / (gridSize / 4)));
      for (let step = 0; step < steps; step++) add({ x: a.x + (b.x - a.x) * step / steps,
        y: a.y + (b.y - a.y) * step / steps });
      add(b);
    }
  }
  const source = new CoastlineProjectionIndex(brush.map(boundary => ({ points: boundary.points, closed: boundary.closed })));
  
  
  for (const shape of layer.vectorAreaShapes) {
    if (!owners.has(shape.areaId)) continue;
    for (const loop of shape.loops) for (const point of loop) {
      if (beside(point) && source.project(point, EPSILON)) add(point);
    }
  }
  const index = new PackedRTree([...vertices.values()].map(point => ({ bounds: { ...point, width: 0, height: 0 }, value: point })));
  const split = (points: Point[], closed: boolean): Point[] => {
    const extent = pointsBounds(points);
    if (extent.x > bounds.right + EPSILON || extent.y > bounds.bottom + EPSILON
      || extent.x + extent.width < bounds.x - EPSILON || extent.y + extent.height < bounds.y - EPSILON) return points;
    const result: Point[] = [];
    const count = closed ? points.length : points.length - 1;
    const append = (point: Point) => {
      if (!result.length || key(result.at(-1)!) !== key(point)) result.push(vertices.get(key(point)) ?? point);
    };
    for (let i = 0; i < count; i++) {
      const a = points[i]!, b = points[(i + 1) % points.length]!;
      append(a);
      if (!beside(a, b)) continue;
      const dx = b.x - a.x, dy = b.y - a.y, length2 = dx * dx + dy * dy;
      if (length2 <= EPSILON * EPSILON) continue;
      const bounds = pointsBounds([a, b]);
      const hits = index.search({ x: bounds.x - EPSILON, y: bounds.y - EPSILON,
        width: bounds.width + EPSILON * 2, height: bounds.height + EPSILON * 2 })
        .map(point => ({ point, ratio: ((point.x - a.x) * dx + (point.y - a.y) * dy) / length2 }))
        .filter(({ point, ratio }) => ratio > 0 && ratio < 1
          && Math.hypot(point.x - a.x - dx * ratio, point.y - a.y - dy * ratio) <= EPSILON)
        .sort((left, right) => left.ratio - right.ratio);
      for (const hit of hits) append(hit.point);
    }
    if (!closed) append(points.at(-1)!);
    return result;
  };
  const noded = { ...layer,
    vectorAreaShapes: layer.vectorAreaShapes.map(shape => owners.has(shape.areaId)
      ? { ...shape, loops: shape.loops.map(loop => split(loop, true)) } : shape),
    vectorBoundaries: boundaries.map(boundary => {
      if (!isBrush(boundary)&&!localRecovery) return boundary;
      const points = split(boundary.points, boundary.closed);
      return { ...boundary, points, bounds: pointsBounds(points) };
    })
  };
  const smoothed = smoothSharedBoundaryTopology(noded, gridSize, isBrush,convertedId,localRecovery);
  
  
  return !reconcile ? smoothed
    : { ...smoothed, vectorBoundaries: coalesceMapVectorBoundaries(smoothed.vectorBoundaries) };
}
