import { remapMapVectorTopology, type MapContentVisualLayer, type Point } from '@wc2/domain';

export interface MapLayerDelta { removedBoundaryIds: string[]; replacedShapeIds: number[]; areaIdRemap?: Int16Array;
  completeBoundaries?: boolean;
  retainedLoops?: Array<{ areaId: number; shape: number; loop: number; sourceShape: number; sourceLoop: number }> }

const samePoints = (a: readonly Point[], b: readonly Point[]) => a === b || a.length === b.length && a.every((p, i) => p.x === b[i]!.x && p.y === b[i]!.y);
function sameMetadata(a: object, b: object, geometry: string): boolean {
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter(key => key !== geometry);
  return keys.length === Object.keys(right).filter(key => key !== geometry).length
    && keys.every(key => left[key] === right[key] || JSON.stringify(left[key]) === JSON.stringify(right[key]));
}



export function mapLayerDelta(before: MapContentVisualLayer, after: MapContentVisualLayer, forward?: Int16Array,
  keepEmptyReferences = false): { layer: MapContentVisualLayer; delta: MapLayerDelta } {
  const remapped = forward?.some((id, source) => id >= 0 && id !== source);
  if (remapped) before = remapLayer(before, forward!);
  const original = new Map(before.vectorBoundaries.map(boundary => [boundary.id, boundary]));
  const ids = new Set(after.vectorBoundaries.map(boundary => boundary.id));
  const completeBoundaries = original.size !== before.vectorBoundaries.length || ids.size !== after.vectorBoundaries.length;
  const shapes = new Map<number, typeof before.vectorAreaShapes>();
  for (const shape of before.vectorAreaShapes) {
    const group = shapes.get(shape.areaId); if (group) group.push(shape); else shapes.set(shape.areaId, [shape]);
  }
  const nextShapes = new Map<number, typeof after.vectorAreaShapes>();
  for (const shape of after.vectorAreaShapes) {
    const group = nextShapes.get(shape.areaId); if (group) group.push(shape); else nextShapes.set(shape.areaId, [shape]);
  }
  const survivingAreaIds = keepEmptyReferences && forward ? new Set(forward) : undefined;
  const replacedShapeIds = [...new Set([...shapes.keys(), ...nextShapes.keys()])].filter(id => {
    const a = shapes.get(id), b = nextShapes.get(id);
    
    
    if (keepEmptyReferences && !b && a?.every(shape => shape.loops.length === 0)
      && (!survivingAreaIds || survivingAreaIds.has(id))) return false;
    return !a || !b || a.length !== b.length || b.some((shape, i) => {
      const previous = a[i]!;
      return !sameMetadata(previous, shape, 'loops') || previous.loops.length !== shape.loops.length
        || shape.loops.some((loop, j) => !samePoints(previous.loops[j]!, loop));
    });
  });
  const replaced = new Set(replacedShapeIds);
  const retainedLoops: NonNullable<MapLayerDelta['retainedLoops']> = [];
  const loopKey = (loop: Point[]) => `${loop.length}:${loop[0]?.x}:${loop[0]?.y}:${loop.at(-1)?.x}:${loop.at(-1)?.y}`;
  const changedShapes: typeof after.vectorAreaShapes = [];
  for (const [id, group] of nextShapes) {
    if (!replaced.has(id)) continue;
    const candidates = new Map<string, Array<{ points: Point[]; shape: number; loop: number }>>();
    (shapes.get(id) ?? []).forEach((shape, i) => shape.loops.forEach((points, j) => {
      const key = loopKey(points), bucket = candidates.get(key);
      const entry = { points, shape: i, loop: j };
      if (bucket) bucket.push(entry); else candidates.set(key, [entry]);
    }));
    group.forEach((shape, i) => changedShapes.push({ ...shape, loops: shape.loops.map((loop, j) => {
      const prior = candidates.get(loopKey(loop))?.find(candidate => samePoints(candidate.points, loop));
      if (!prior) return loop;
      retainedLoops.push({ areaId: id, shape: i, loop: j, sourceShape: prior.shape, sourceLoop: prior.loop });
      return [];
    }) }));
  }
  return { layer: { ...after,
    vectorBoundaries: after.vectorBoundaries.filter(boundary => {
      if (completeBoundaries) return true;
      const previous = original.get(boundary.id);
      return !previous || !sameMetadata(previous, boundary, 'points')
        || !samePoints(previous.points, boundary.points);
    }), vectorAreaShapes: changedShapes },
    delta: { removedBoundaryIds: [...original.keys()].filter(id => !ids.has(id)), replacedShapeIds,
      ...(completeBoundaries ? { completeBoundaries: true } : {}),
      ...(remapped ? { areaIdRemap: forward! } : {}), ...(retainedLoops.length ? { retainedLoops } : {}) } };
}

export function applyMapLayerDelta(before: MapContentVisualLayer, incoming: MapContentVisualLayer, delta: MapLayerDelta): MapContentVisualLayer {
  if (delta.areaIdRemap) before = remapLayer(before, delta.areaIdRemap);
  const removed = new Set(delta.removedBoundaryIds), replaced = new Set(delta.replacedShapeIds);
  const updates = new Map(incoming.vectorBoundaries.map(boundary => [boundary.id, boundary]));
  const vectorBoundaries = before.vectorBoundaries.filter(boundary => !removed.has(boundary.id)).map(boundary => {
    const next = updates.get(boundary.id); updates.delete(boundary.id); return next ?? boundary;
  });
  vectorBoundaries.push(...updates.values());
  const shapes = new Map<number, typeof incoming.vectorAreaShapes>();
  for (const shape of incoming.vectorAreaShapes) {
    const group = shapes.get(shape.areaId); if (group) group.push(shape); else shapes.set(shape.areaId, [shape]);
  }
  if (delta.retainedLoops?.length) {
    const original = new Map<number, typeof before.vectorAreaShapes>();
    for (const shape of before.vectorAreaShapes) {
      const group = original.get(shape.areaId); if (group) group.push(shape); else original.set(shape.areaId, [shape]);
    }
    for (const reuse of delta.retainedLoops) {
      const source = original.get(reuse.areaId)?.[reuse.sourceShape]?.loops[reuse.sourceLoop];
      const target = shapes.get(reuse.areaId)?.[reuse.shape];
      if (!source || !target || target.loops[reuse.loop]?.length !== 0) throw new Error('Shared contour base does not match its update');
      target.loops[reuse.loop] = source;
    }
  }
  const vectorAreaShapes = before.vectorAreaShapes.flatMap(shape => {
    if (!replaced.has(shape.areaId)) return [shape];
    const group = shapes.get(shape.areaId) ?? []; shapes.delete(shape.areaId); return group;
  });
  for (const group of shapes.values()) vectorAreaShapes.push(...group);
  return { ...incoming, vectorBoundaries: delta.completeBoundaries ? incoming.vectorBoundaries : vectorBoundaries,
    vectorAreaShapes };
}

function remapLayer(layer: MapContentVisualLayer, ids: Int16Array): MapContentVisualLayer {
  return remapMapVectorTopology([layer], id => ids[id] === undefined || ids[id]! < 0 ? null : ids[id]!)[0] as MapContentVisualLayer;
}
