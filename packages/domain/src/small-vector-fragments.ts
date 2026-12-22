import { areaVisualTerrain } from './map-colors';
import { areaCellCounts, edgeKey, nonContactAdjacency, recomputeAreaGeometryAfterRasterChanges, restoreNonContactPassages } from './topology';
import { mapContentLayer, vectorAreaAtPoint } from './vector-topology';
import { coalesceMapVectorBoundaries } from './vector-boundary-coalescing';
import { normalizeVectorAreaLoops } from './vector-area-normalization';
import { normalizePolyline, pointsBounds } from './vector-topology-geometry';
import { PackedRTree } from './spatial-index';
import type { MapDocument, Point, RasterChange } from './types';

 
export function mergeSmallVectorFragments(map: MapDocument, maxAreaCells: number): number {
  const layer = mapContentLayer(map);
  if (!layer?.vectorAreaShapes.length || !Number.isSafeInteger(maxAreaCells) || maxAreaCells <= 0) return 0;
  const rings = new Map<string, Array<{ areaId: number; loop: Point[] }>>();
  const allLoops = layer.vectorAreaShapes.flatMap(shape => shape.loops.map(loop => ({
    bounds: pointsBounds(loop), value: loop
  })));
  const loopIndex = new PackedRTree(allLoops);
  for (const shape of layer.vectorAreaShapes) for (const loop of shape.loops) {
    const cells = Math.abs(signedArea(loop)) / (map.gridSize ** 2);
    if (cells <= 1e-8 || cells > maxAreaCells) continue;
    const key = ringKey(loop), group = rings.get(key) ?? [];
    group.push({ areaId: shape.areaId, loop }); rings.set(key, group);
  }
  const constrained = new Set<number>();
  for (const area of Object.values(map.areas)) for (const from of Object.keys(area.entryCosts ?? {})) {
    constrained.add(area.id); constrained.add(Number(from));
  }
  const blocked = new Set(map.blockedEdges);
  const directed = new Set((map.oneWayEdges ?? []).map(edge => edgeKey(edge.from, edge.to)));
  const counts = areaCellCounts(map);
  const removedLoops = new Set<Point[]>();
  const filledLoops = new Map<number, Point[][]>();
  const removedEdges = new Map<string, Set<string>>();
  const changes: RasterChange[] = [];
  const width = map.width / map.gridSize;
  let repaired = 0;
  for (const boundary of coalesceMapVectorBoundaries(layer.vectorBoundaries)) {
    if (!boundary.closed) continue;
    const group = rings.get(ringKey(boundary.points));
    if (!group || group.length > 2 || new Set(group.map(part => part.areaId)).size !== group.length
      || group.some(part => removedLoops.has(part.loop))) continue;
    const pair = edgeKey(boundary.areaA, boundary.areaB);
    if (boundary.areaA < 0 || boundary.areaB < 0 || boundary.areaA === boundary.areaB
      || group.some(part => part.areaId !== boundary.areaA && part.areaId !== boundary.areaB)
      || blocked.has(pair) || directed.has(pair) || constrained.has(boundary.areaA) || constrained.has(boundary.areaB)) continue;
    const loop = group[0]!.loop;
    const bounds = pointsBounds(loop);
    
    if (loopIndex.search(bounds).some(other => !group.some(part => part.loop === other)
      && other.length && pointInside(other[0]!, loop))) continue;
    const sign = Math.sign(signedArea(loop));
    let source: number | null = null, target: number | null = null;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i]!, b = loop[(i + 1) % loop.length]!;
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      if (length < 1e-4) continue;
      const offset = Math.min(1e-3, length / 4) * sign;
      const x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
      source = vectorAreaAtPoint(map, { x: x - (b.y - a.y) / length * offset, y: y + (b.x - a.x) / length * offset });
      target = vectorAreaAtPoint(map, { x: x + (b.y - a.y) / length * offset, y: y - (b.x - a.x) / length * offset });
      if (source !== null && target !== null && source !== target && edgeKey(source, target) === pair) break;
    }
    if (source === null || target === null || source === target || edgeKey(source, target) !== pair) continue;
    if (!group.some(part => part.areaId === source)) continue;
    
    
    
    if (!layer.vectorAreaShapes.some(shape => shape.areaId === target)) continue;
    const a = map.areas[source]!, b = map.areas[target]!;
    if (!a || !b || a.multipartTerritory === true || (a.movementCost ?? 1) !== (b.movementCost ?? 1) || (a.unitCapacity ?? 4) !== (b.unitCapacity ?? 4)
      || a.attackBonus !== b.attackBonus || a.defenseBonus !== b.defenseBonus) continue;
    if (areaVisualTerrain(a) !== areaVisualTerrain(b)
      && (counts.get(target) ?? 0) < Math.abs(signedArea(loop)) / map.gridSize ** 2) continue;
    const local: RasterChange[] = [];
    let unknownOwner = false;
    const left = Math.max(0, Math.floor(bounds.x / map.gridSize)), right = Math.min(width, Math.ceil((bounds.x + bounds.width) / map.gridSize));
    const top = Math.max(0, Math.floor(bounds.y / map.gridSize)), bottom = Math.min(map.height / map.gridSize, Math.ceil((bounds.y + bounds.height) / map.gridSize));
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      if (!pointInside({ x: (x + .5) * map.gridSize, y: (y + .5) * map.gridSize }, loop)) continue;
      const index = y * width + x, before = map.areaIds[index]!;
      if (before === source) local.push({ index, before, after: target });
      else if (before !== target) unknownOwner = true;
    }
    
    if (unknownOwner || (counts.get(source) ?? 0) <= local.length) continue;
    changes.push(...local);
    counts.set(source, counts.get(source)! - local.length);
    counts.set(target, (counts.get(target) ?? 0) + local.length);
    for (const part of group) removedLoops.add(part.loop);
    if (!group.some(part => part.areaId === target)) {
      const filled = filledLoops.get(target) ?? [];
      filled.push(loop); filledLoops.set(target, filled);
    }
    const edges = removedEdges.get(pair) ?? new Set<string>();
    for (let i = 0; i < boundary.points.length; i++) edges.add(segmentKey(boundary.points[i]!, boundary.points[(i + 1) % boundary.points.length]!));
    removedEdges.set(pair, edges);
    repaired++;
  }
  if (!repaired) return 0;
  const retained = nonContactAdjacency(map);
  const passages = { blockedEdges: [...map.blockedEdges], oneWayEdges: structuredClone(map.oneWayEdges ?? []) };
  for (const change of changes) map.areaIds[change.index] = change.after;
  recomputeAreaGeometryAfterRasterChanges(map, changes);
  restoreNonContactPassages(map, retained, passages);
  const next = { ...layer,
    vectorAreaShapes: layer.vectorAreaShapes.map(shape => {
      const filled = filledLoops.get(shape.areaId);
      if (!filled && !shape.loops.some(loop => removedLoops.has(loop))) return shape;
      const retained = shape.loops.filter(loop => !removedLoops.has(loop));
      return { ...shape, loops: filled ? normalizeVectorAreaLoops([...retained, ...filled]) : retained };
    }),
    vectorBoundaries: layer.vectorBoundaries.filter(boundary => {
      const edges = removedEdges.get(edgeKey(boundary.areaA, boundary.areaB));
      if (!edges) return true;
      const count = boundary.closed ? boundary.points.length : boundary.points.length - 1;
      for (let i = 0; i < count; i++) if (!edges.has(segmentKey(boundary.points[i]!, boundary.points[(i + 1) % boundary.points.length]!))) return true;
      return false;
    }) };
  map.visualLayers = map.visualLayers.map(candidate => candidate === layer ? next : candidate);
  return repaired;
}

function pointKey(point: Point): string { return `${Math.round(point.x * 1e4)},${Math.round(point.y * 1e4)}`; }
function segmentKey(a: Point, b: Point): string {
  const left = pointKey(a), right = pointKey(b); return left < right ? `${left}/${right}` : `${right}/${left}`;
}
function ringKey(loop: readonly Point[]): string {
  const points = normalizePolyline(loop, true, 1e-4);
  return points.map((point, i) => segmentKey(point, points[(i + 1) % points.length]!)).sort().join(';');
}
function signedArea(loop: readonly Point[]): number {
  return loop.reduce((sum, p, i) => { const q = loop[(i + 1) % loop.length]!; return sum + p.x * q.y - q.x * p.y; }, 0) / 2;
}
function pointInside(point: Point, loop: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[j]!, b = loop[i]!;
    if ((a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
