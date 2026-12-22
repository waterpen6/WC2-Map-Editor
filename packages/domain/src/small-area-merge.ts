import { createCompactedMergePlan, type TerrainDivisionMergePlan } from "./terrain-division-merge";
import { areaVisualTerrain } from "./map-colors";
import { areaMergeShapeScore, combineAreaShapes, type AreaShape } from "./area-shape";
import type { MapDocument } from "./types";
import { t } from "@wc2/i18n";
import { rasterAreaExtents } from './topology';

type Graph = Map<number, Set<number>>;
type Contacts = Map<number, Map<number, number>>;
interface Candidate { id: number; cells: number }
export type SmallAreaMergeBlockReason = 'terrain' | 'attributes' | 'passages' | 'shape';

export interface SmallAreaMergeAnalysis {
  candidateCount: number;
  minimumAreaCells: number;
  blockedCounts?: Partial<Record<SmallAreaMergeBlockReason, number>>;
}

function collectShapesAndContacts(map: MapDocument, selected?: ReadonlySet<number>): { shapes: Map<number, AreaShape>; contacts: Contacts } {
  const shapes = new Map<number, AreaShape>();
  const contacts: Contacts = new Map();
  const width = map.width / map.gridSize;
  const height = map.height / map.gridSize;
  let leftBound = 0, rightBound = width, topBound = 0, bottomBound = height;
  const extents = selected ? rasterAreaExtents(map) : undefined;
  if (selected?.size && extents && [...selected].every(id => extents.has(id))) {
    const values = [...selected].map(id => extents.get(id)!);
    leftBound = Math.min(...values.map(extent => extent.minX));
    rightBound = Math.max(...values.map(extent => extent.maxX)) + 1;
    topBound = Math.min(...values.map(extent => extent.minY));
    bottomBound = Math.max(...values.map(extent => extent.maxY)) + 1;
  }
  for (let y = topBound; y < bottomBound; y++) {
    for (let x = leftBound; x < rightBound;) {
      const start = x;
      const index = y * width + start;
      const id = map.areaIds[index]!;
      while (++x < rightBound && map.areaIds[y * width + x] === id) {   }
      if (id < 0 || selected && !selected.has(id)) continue;
      let shape = shapes.get(id);
      const cut = map.wrapX ? Math.ceil(map.areas[id]!.bounds.x / map.gridSize) : 0;
      const first = start < cut ? start + width : start;
      const last = x - 1 < cut ? x - 1 + width : x - 1;
      const minX = start < cut && x > cut ? cut : Math.min(first, last);
      const maxX = start < cut && x > cut ? cut - 1 + width : Math.max(first, last);
      if (!shape) {
        shape = { cells: 0, perimeter: 0, minX, maxX, minY: y, maxY: y };
        shapes.set(id, shape);
      }
      shape.cells += x - start;
      shape.minX = Math.min(shape.minX, minX);
      shape.maxX = Math.max(shape.maxX, maxX);
      shape.maxY = y;
      const left = start > 0 ? map.areaIds[index - 1]! : map.wrapX ? map.areaIds[index + width - 1]! : -1;
      const right = x < width ? map.areaIds[y * width + x]! : map.wrapX ? map.areaIds[y * width]! : -1;
      shape.perimeter += Number(left !== id) + Number(right !== id);
      if (x < width || map.wrapX && width > 1) addContact(contacts, id, right, 1);
      for (const neighborY of [y - 1, y + 1]) {
        if (neighborY < 0 || neighborY >= height) { shape.perimeter += x - start; continue; }
        for (let cellX = start; cellX < x;) {
          const from = cellX, other = map.areaIds[neighborY * width + cellX]!;
          while (++cellX < x && map.areaIds[neighborY * width + cellX] === other) {   }
          if (other !== id) shape.perimeter += cellX - from;
          if (neighborY > y) addContact(contacts, id, other, cellX - from);
        }
      }
    }
  }
  return { shapes, contacts };
}

 
export function assertCompactAreaMerge(map: MapDocument, plan: TerrainDivisionMergePlan): void {
  const sourcesByTarget = new Map<number, number[]>();
  for (const [source, target] of plan.remap) {
    const sources = sourcesByTarget.get(target);
    if (sources) sources.push(source);
    else sourcesByTarget.set(target, [source]);
  }
  const groups = [...sourcesByTarget.values()].filter(sources => sources.length > 1);
  if (!groups.length) return;
  const { shapes, contacts } = collectShapesAndContacts(map, new Set(groups.flat()));
  for (const group of groups) {
    const pending = new Set(group);
    const start = group.reduce((left, right) => shapes.get(left)!.cells >= shapes.get(right)!.cells ? left : right);
    const absorbed = new Set([start]);
    pending.delete(start);
    let shape = shapes.get(start)!;
    while (pending.size) {
      let target: number | undefined, nextShape: AreaShape | undefined, bestScore = -Infinity;
      for (const id of pending) {
        let shared = 0;
        for (const other of absorbed) shared += contacts.get(id)?.get(other) ?? 0;
        const neighbor = shapes.get(id)!;
        const combined = combineAreaShapes(shape, neighbor, shared, map.wrapX ? map.width / map.gridSize : 0);
        const score = areaMergeShapeScore(shape, neighbor, combined, shared);
        if (score === null || score <= bestScore) continue;
        target = id; nextShape = combined; bestScore = score;
      }
      if (target === undefined) throw new Error(t("error.areaMergeShape"));
      shape = nextShape!;
      absorbed.add(target);
      pending.delete(target);
    }
  }
}

export function createSmallAreaMergePlan(
  map: MapDocument, maxAreaCells: number, onAnalysis?: (analysis: SmallAreaMergeAnalysis) => void
): TerrainDivisionMergePlan | null {
  if (!Number.isSafeInteger(maxAreaCells) || maxAreaCells < 0) throw new Error(t("topology.smallAreaInvalid"));
  if (maxAreaCells === 0) return null;
  const { shapes, contacts } = collectShapesAndContacts(map);
  const blocked: Graph = new Map();
  const directed: Graph = new Map();
  const costConstrained = new Set<number>();
  for (const area of Object.values(map.areas)) for (const from of Object.keys(area.entryCosts ?? {})) { costConstrained.add(area.id); costConstrained.add(Number(from)); }
  const adjacency: Graph = new Map(Object.entries(map.adjacency).map(([id, row]) => [Number(id), new Set(row)]));
  const width = map.width / map.gridSize;
  let candidateCount = 0;
  let minimumAreaCells = Infinity;
  for (const shape of shapes.values()) {
    if (shape.cells <= maxAreaCells) candidateCount++;
    minimumAreaCells = Math.min(minimumAreaCells, shape.cells);
  }
  onAnalysis?.({ candidateCount, minimumAreaCells: Number.isFinite(minimumAreaCells) ? minimumAreaCells : 0 });
  for (const edge of map.blockedEdges) {
    const [left, right] = edge.split(":").map(Number);
    connect(blocked, left!, right!);
  }
  
  for (const edge of map.oneWayEdges ?? []) connect(directed, edge.from, edge.to);
  const heap: Candidate[] = [];
  const queued = new Set<number>();
  const deferred = new Set<number>();
  const merged = new Map<number, number>();
  const blockedReasons = new Map<number, SmallAreaMergeBlockReason>();
  const enqueue = (id: number): void => {
    const cells = shapes.get(id)?.cells;
    if (cells === undefined || cells > maxAreaCells || queued.has(id)) return;
    queued.add(id);
    push(heap, { id, cells });
  };
  for (const id of shapes.keys()) enqueue(id);
  while (heap.length) {
    const source = pop(heap);
    queued.delete(source.id);
    const shape = shapes.get(source.id);
    if (!shape || shape.cells !== source.cells) { enqueue(source.id); continue; }
    let target: number | undefined;
    let targetShape: AreaShape | undefined;
    let bestScore = -Infinity;
    let bestTerrainMatch = false;
    let touchingTarget = false, sameAttributes = false, openPassage = false;
    const sourceArea = map.areas[source.id]!;
    for (const [id, shared] of contacts.get(source.id) ?? []) {
      const neighbor = shapes.get(id);
      const area = map.areas[id]!;
      if (!neighbor) continue;
      const terrainMatch = area.terrain === sourceArea.terrain
        && areaVisualTerrain(area) === areaVisualTerrain(sourceArea);
      
      
      if (!terrainMatch && neighbor.cells < shape.cells) continue;
      touchingTarget = true;
      if ((area.movementCost ?? 1) !== (sourceArea.movementCost ?? 1)
        || (area.unitCapacity ?? 4) !== (sourceArea.unitCapacity ?? 4)
        || area.attackBonus !== sourceArea.attackBonus || area.defenseBonus !== sourceArea.defenseBonus) continue;
      sameAttributes = true;
      if (costConstrained.has(source.id) || costConstrained.has(id) || !adjacency.get(source.id)?.has(id)
        || blocked.get(source.id)?.has(id) || directed.get(source.id)?.has(id)) continue;
      openPassage = true;
      const combined = combineAreaShapes(shape, neighbor, shared, map.wrapX ? width : 0);
      const shapeScore = areaMergeShapeScore(shape, neighbor, combined, shared);
      if (shapeScore === null) continue;
      const score = shapeScore - Math.log1p(neighbor.cells / Math.max(1, maxAreaCells)) * 0.2;
      if (target === undefined || (terrainMatch && !bestTerrainMatch)
        || (terrainMatch === bestTerrainMatch && (score > bestScore || (score === bestScore && id < target)))) {
        target = id; targetShape = combined; bestScore = score; bestTerrainMatch = terrainMatch;
      }
    }
    if (target === undefined) {
      deferred.add(source.id);
      blockedReasons.set(source.id, !touchingTarget ? 'terrain' : !sameAttributes ? 'attributes' : !openPassage ? 'passages' : 'shape');
      continue;
    }
    blockedReasons.delete(source.id);
    shapes.delete(source.id);
    shapes.set(target, targetShape!);
    merged.set(source.id, target);
    contractContacts(contacts, source.id, target);
    contract(adjacency, source.id, target);
    contract(blocked, source.id, target);
    contract(directed, source.id, target);
    enqueue(target);
    if (deferred.size) for (const id of contacts.get(target)?.keys() ?? []) {
      if (deferred.delete(id)) enqueue(id);
    }
  }
  const blockedCounts: Partial<Record<SmallAreaMergeBlockReason, number>> = {};
  let remaining = 0, finalMinimum = Infinity;
  for (const [id, shape] of shapes) {
    finalMinimum = Math.min(finalMinimum, shape.cells);
    if (shape.cells > maxAreaCells) continue;
    remaining++;
    const reason = blockedReasons.get(id);
    if (reason) blockedCounts[reason] = (blockedCounts[reason] ?? 0) + 1;
  }
  onAnalysis?.({ candidateCount: remaining, minimumAreaCells: Number.isFinite(finalMinimum) ? finalMinimum : 0, blockedCounts });
  if (!merged.size) return null;
  const canonical = new Map<number, number>();
  for (const id of Object.keys(map.areas).map(Number).sort((a, b) => a - b)) {
    let survivor = id;
    while (merged.has(survivor)) survivor = merged.get(survivor)!;
    canonical.set(id, survivor);
  }
  return createCompactedMergePlan(canonical);
}

function addContact(graph: Contacts, left: number, right: number, weight: number): void {
  if (left < 0 || right < 0 || left === right) return;
  if (!graph.has(left)) graph.set(left, new Map());
  if (!graph.has(right)) graph.set(right, new Map());
  const value = (graph.get(left)!.get(right) ?? 0) + weight;
  graph.get(left)!.set(right, value);
  graph.get(right)!.set(left, value);
}

function contractContacts(graph: Contacts, source: number, target: number): void {
  const neighbors = graph.get(source);
  graph.delete(source);
  for (const [id, weight] of neighbors ?? []) {
    graph.get(id)?.delete(source);
    if (id !== target) addContact(graph, target, id, weight);
  }
}

function connect(graph: Graph, left: number, right: number): void {
  if (left < 0 || right < 0 || left === right) return;
  if (!graph.has(left)) graph.set(left, new Set());
  if (!graph.has(right)) graph.set(right, new Set());
  graph.get(left)!.add(right);
  graph.get(right)!.add(left);
}

function contract(graph: Graph, source: number, target: number): void {
  const neighbors = graph.get(source);
  graph.delete(source);
  if (!graph.has(target)) graph.set(target, new Set());
  for (const id of neighbors ?? []) {
    graph.get(id)?.delete(source);
    if (id !== target) connect(graph, target, id);
  }
  graph.get(target)!.delete(source);
}

function before(a: Candidate, b: Candidate): boolean {
  return a.cells < b.cells || (a.cells === b.cells && a.id < b.id);
}

function push(heap: Candidate[], value: Candidate): void {
  let index = heap.length;
  heap.push(value);
  while (index > 0) {
    const parent = (index - 1) >>> 1;
    if (!before(value, heap[parent]!)) break;
    heap[index] = heap[parent]!;
    index = parent;
  }
  heap[index] = value;
}

function pop(heap: Candidate[]): Candidate {
  const result = heap[0]!;
  const last = heap.pop()!;
  if (!heap.length) return result;
  let index = 0;
  while (index * 2 + 1 < heap.length) {
    let child = index * 2 + 1;
    if (child + 1 < heap.length && before(heap[child + 1]!, heap[child]!)) child++;
    if (!before(heap[child]!, last)) break;
    heap[index] = heap[child]!;
    index = child;
  }
  heap[index] = last;
  return result;
}
