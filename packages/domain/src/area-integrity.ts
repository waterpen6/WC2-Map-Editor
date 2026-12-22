import { areaVisualTerrain } from "./map-colors";
import { areaMergeShapeScore, combineAreaShapes, type AreaShape } from "./area-shape";
import { edgeKey, nonContactAdjacency, recomputeAreaGeometry, recomputeAreaGeometryAfterRasterChanges, restoreNonContactPassages } from "./topology";
import { removeMapVectorTopologyForAreas } from "./vector-topology";
import { MAX_NATIVE_AREA_ID, type MapDocument } from "./types";

interface RasterComponent { id: number; seed: number; cells: number }

 
export class ComponentScanner {
  private readonly visited: Uint8Array;
  private spans = new Int32Array(2048);
  private length = 0;
  private cells = 0;

  constructor(private readonly ids: Int16Array, private readonly width: number, private readonly wrapX: boolean) {
    this.visited = new Uint8Array(Math.ceil(ids.length / 8));
  }

  seen(cell: number): boolean { return (this.visited[cell >>> 3]! & (1 << (cell & 7))) !== 0; }
  reset(): void { this.visited.fill(0); }

  scan(seed: number): { cells: number; spans: Int32Array } {
    this.length = this.cells = 0;
    const owner = this.ids[seed]!;
    const append = (cell: number): number => {
      if (cell < 0 || cell >= this.ids.length || this.ids[cell] !== owner || this.seen(cell)) return cell + 1;
      const row = Math.floor(cell / this.width) * this.width;
      let left = cell, right = cell + 1;
      while (left > row && this.ids[left - 1] === owner && !this.seen(left - 1)) left--;
      while (right < row + this.width && this.ids[right] === owner && !this.seen(right)) right++;
      for (let index = left; index < right; index++) this.visited[index >>> 3]! |= 1 << (index & 7);
      if (this.length + 2 > this.spans.length) {
        const larger = new Int32Array(this.spans.length * 2);
        larger.set(this.spans);
        this.spans = larger;
      }
      this.spans[this.length++] = left;
      this.spans[this.length++] = right;
      this.cells += right - left;
      return right;
    };
    append(seed);
    for (let cursor = 0; cursor < this.length; cursor += 2) {
      const left = this.spans[cursor]!, right = this.spans[cursor + 1]!;
      for (const shift of [-this.width, this.width]) {
        if (left + shift < 0 || right + shift > this.ids.length) continue;
        for (let cell = left + shift; cell < right + shift;) cell = append(cell);
      }
      if (this.wrapX && this.width > 1) {
        if (left % this.width === 0) append(left + this.width - 1);
        if (right % this.width === 0) append(right - this.width);
      }
    }
    return { cells: this.cells, spans: this.spans.subarray(0, this.length) };
  }
}

export interface AreaIntegrityRepair {
  reassignedFragments: number;
  splitFragments: number;
  affectedAreaIds: Set<number>;
  sourceAreaBySplitId: Map<number, number>;
  mergedAreaByRemovedId: Map<number, number>;
}



export function assertConnectedRasterAreas(map: MapDocument, requestedIds?: ReadonlySet<number>): void {
  const scanner = new ComponentScanner(map.areaIds, map.width / map.gridSize, map.wrapX);
  const owners = new Set<number>();
  for (let cell = 0; cell < map.areaIds.length; cell++) {
    const id = map.areaIds[cell]!;
    if (id < 0 || requestedIds && !requestedIds.has(id) || scanner.seen(cell)) continue;
    if (owners.has(id)) throw new Error(`生成的地块 ${id} 存在不相连的网格部分，原地图已保留。`);
    owners.add(id);
    scanner.scan(cell);
  }
}

 
export function repairDisconnectedMapAreas(
  map: MapDocument, requestedIds?: ReadonlySet<number>, preservedAreaIds: ReadonlySet<number> = new Set()
): AreaIntegrityRepair {
  const width = map.width / map.gridSize;
  preservedAreaIds = new Set([...preservedAreaIds, ...Object.values(map.areas)
    .filter(area => area.multipartTerritory === true).map(area => area.id)]);
  const scanner = new ComponentScanner(map.areaIds, width, map.wrapX);
  const main = new Map<number, RasterComponent>();
  const fragments: RasterComponent[] = [];
  const inspect = (seed: number): void => {
    const id = map.areaIds[seed]!;
    if (id < 0 || preservedAreaIds.has(id) || requestedIds && !requestedIds.has(id) || scanner.seen(seed)) return;
    const component = { id, seed, cells: scanner.scan(seed).cells };
    const previous = main.get(id);
    if (!previous) main.set(id, component);
    else if (component.cells > previous.cells) { fragments.push(previous); main.set(id, component); }
    else fragments.push(component);
  };
  if (requestedIds) {
    for (const id of requestedIds) {
      const bounds = map.areas[id]?.bounds;
      if (!bounds) continue;
      const left = Math.floor(bounds.x / map.gridSize), right = Math.ceil((bounds.x + bounds.width) / map.gridSize);
      const top = Math.max(0, Math.floor(bounds.y / map.gridSize)), bottom = Math.min(map.height / map.gridSize, Math.ceil((bounds.y + bounds.height) / map.gridSize));
      for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) inspect(y * width + (x % width + width) % width);
    }
  } else {
    for (let seed = 0; seed < map.areaIds.length; seed++) inspect(seed);
  }
  const result: AreaIntegrityRepair = {
    reassignedFragments: 0, splitFragments: 0, affectedAreaIds: new Set(), sourceAreaBySplitId: new Map(),
    mergedAreaByRemovedId: new Map()
  };
  if (!fragments.length) return result;

  const nonContact = nonContactAdjacency(map);
  const rules = { blockedEdges: [...map.blockedEdges], oneWayEdges: map.oneWayEdges?.map(edge => ({ ...edge })) };
  const blocked = new Set(rules.blockedEdges);
  const directed = new Map((rules.oneWayEdges ?? []).map(edge => [edgeKey(edge.from, edge.to), edge]));
  
  
  const constrained = new Set(preservedAreaIds);
  const directionalCosts = new Map(Object.values(map.areas).map(area => [area.id, { ...area.entryCosts }]));
  for (const area of Object.values(map.areas)) for (const from of Object.keys(area.entryCosts ?? {})) { constrained.add(area.id); constrained.add(Number(from)); }
  for (const key of blocked) for (const id of key.split(":").map(Number)) constrained.add(id);
  for (const edge of directed.values()) { constrained.add(edge.from); constrained.add(edge.to); }
  for (const [id, neighbors] of Object.entries(nonContact)) {
    constrained.add(Number(id));
    for (const neighbor of neighbors) constrained.add(neighbor);
  }
  const stable = new Uint8Array(Math.ceil(map.areaIds.length / 8));
  const isStable = (cell: number): boolean => cell >= 0 && cell < map.areaIds.length
    && (stable[cell >>> 3]! & (1 << (cell & 7))) !== 0;
  const mark = (spans: Int32Array): void => {
    for (let offset = 0; offset < spans.length; offset += 2) {
      for (let cell = spans[offset]!; cell < spans[offset + 1]!; cell++) stable[cell >>> 3]! |= 1 << (cell & 7);
    }
  };
  const measure = (component: RasterComponent, spans: Int32Array, mainBody = false): AreaShape => {
    const shape: AreaShape = { cells: component.cells, perimeter: 0, minX: Infinity, maxX: -1, minY: Infinity, maxY: -1 };
    const cut = map.wrapX ? map.areas[component.id]!.bounds.x / map.gridSize : 0;
    const outside = (cell: number): boolean => map.areaIds[cell] !== component.id || !mainBody && isStable(cell);
    for (let offset = 0; offset < spans.length; offset += 2) {
      const left = spans[offset]!, right = spans[offset + 1]!, y = Math.floor(left / width);
      shape.minY = Math.min(shape.minY, y); shape.maxY = Math.max(shape.maxY, y);
      const start = left % width, end = (right - 1) % width;
      shape.minX = Math.min(shape.minX, start < cut ? start + width : start, end < cut ? end + width : end);
      shape.maxX = Math.max(shape.maxX, start < cut ? start + width : start, end < cut ? end + width : end);
      shape.perimeter += Number(outside(start ? left - 1 : map.wrapX ? left + width - 1 : -1))
        + Number(outside(end + 1 < width ? right : map.wrapX ? right - width : -1));
      for (let cell = left; cell < right; cell++) shape.perimeter += Number(outside(cell - width)) + Number(outside(cell + width));
    }
    return shape;
  };
  scanner.reset();
  const shapes = new Map<number, AreaShape>();
  for (const component of main.values()) {
    const { spans } = scanner.scan(component.seed);
    mark(spans);
  }
  const shapeScanner = new ComponentScanner(map.areaIds, width, map.wrapX);
  const shapeFor = (id: number): AreaShape => {
    const cached = shapes.get(id);
    if (cached) return cached;
    shapeScanner.reset();
    const component = main.get(id)!;
    const shape = measure(component, shapeScanner.scan(component.seed).spans, true);
    shapes.set(id, shape);
    return shape;
  };
  const origins = result.sourceAreaBySplitId;
  const changes: Array<{ index: number; before: number; after: number }> = [];
  let incremental = true;
  const assign = (left: number, right: number, id: number): void => {
    for (let index = left; incremental && index < right; index++) {
      const before = map.areaIds[index]!;
      if (before !== id) changes.push({ index, before, after: id });
      if (changes.length > map.areaIds.length * 0.05) { changes.length = 0; incremental = false; }
    }
    map.areaIds.fill(id, left, right);
  };
  const fragmentOwners = new Set(fragments.map(fragment => fragment.id));
  const compatible = (left: number, right: number): boolean => {
    const a = map.areas[left]!, b = map.areas[right]!;
    return !constrained.has(left) && !constrained.has(right)
      && a.terrain === b.terrain && areaVisualTerrain(a) === areaVisualTerrain(b)
      && (a.movementCost ?? 1) === (b.movementCost ?? 1)
      && (a.unitCapacity ?? 4) === (b.unitCapacity ?? 4)
      && a.attackBonus === b.attackBonus && a.defenseBonus === b.defenseBonus;
  };
  
  let capacityPairs: [number, number][] | undefined;
  let capacityScanner: ComponentScanner | undefined;
  const releaseCapacity = (): number | undefined => {
    if (!capacityPairs) {
      const pairs = new Set<string>();
      const inspect = (cell: number, neighbor: number): void => {
        if (!isStable(cell) || !isStable(neighbor)) return;
        const left = map.areaIds[cell]!, right = map.areaIds[neighbor]!;
        if (left !== right) pairs.add(edgeKey(left, right));
      };
      for (let cell = 0; cell < map.areaIds.length; cell++) {
        if ((cell + 1) % width) inspect(cell, cell + 1);
        else if (map.wrapX) inspect(cell, cell + 1 - width);
        inspect(cell, cell + width);
      }
      capacityPairs = [...pairs].map(key => key.split(":").map(Number) as [number, number])
        .filter(([left, right]) => main.has(left) && main.has(right)
          && !fragmentOwners.has(left) && !fragmentOwners.has(right)
          && !origins.has(left) && !origins.has(right) && compatible(left, right))
        .sort(([a, b], [c, d]) => Math.min(main.get(a)!.cells, main.get(b)!.cells)
          - Math.min(main.get(c)!.cells, main.get(d)!.cells) || a - c || b - d);
    }
    while (capacityPairs.length) {
      const [left, right] = capacityPairs.shift()!;
      if (!main.has(left) || !main.has(right)) continue;
      const removed = main.get(left)!.cells <= main.get(right)!.cells ? left : right;
      const survivor = removed === left ? right : left;
      capacityScanner ??= new ComponentScanner(map.areaIds, width, map.wrapX);
      capacityScanner.reset();
      const { spans } = capacityScanner.scan(main.get(removed)!.seed);
      for (let offset = 0; offset < spans.length; offset += 2) assign(spans[offset]!, spans[offset + 1]!, survivor);
      const component = main.get(survivor)!;
      capacityScanner.reset();
      const merged = capacityScanner.scan(component.seed);
      component.cells = merged.cells;
      
      for (let offset = 0; offset < merged.spans.length; offset += 2) {
        for (let cell = merged.spans[offset]!; cell < merged.spans[offset + 1]!; cell++) stable[cell >>> 3]! &= ~(1 << (cell & 7));
      }
      shapes.set(survivor, measure(component, merged.spans));
      mark(merged.spans);
      main.delete(removed);
      shapes.delete(removed);
      delete map.areas[removed];
      result.mergedAreaByRemovedId.set(removed, survivor);
      result.affectedAreaIds.add(removed);
      result.affectedAreaIds.add(survivor);
      
      capacityPairs = capacityPairs.filter(pair => !pair.includes(removed) && !pair.includes(survivor));
      result.reassignedFragments++;
      return removed;
    }
    return undefined;
  };
  let nextId = 0;
  fragments.sort((a, b) => a.cells - b.cells || a.seed - b.seed);
  for (const fragment of fragments) {
    const { spans } = scanner.scan(fragment.seed);
    const shape = measure(fragment, spans);
    const source = map.areas[fragment.id]!;
    const contacts = new Map<number, number>();
    const inspect = (cell: number): void => {
      if (!isStable(cell)) return;
      const id = map.areaIds[cell]!, target = map.areas[id]!;
      if (id !== fragment.id && (constrained.has(fragment.id) || constrained.has(origins.get(id) ?? id))) return;
      if (target.terrain !== source.terrain || areaVisualTerrain(target) !== areaVisualTerrain(source)
        || (target.movementCost ?? 1) !== (source.movementCost ?? 1)
        || (target.unitCapacity ?? 4) !== (source.unitCapacity ?? 4)
        || target.attackBonus !== source.attackBonus || target.defenseBonus !== source.defenseBonus) return;
      contacts.set(id, (contacts.get(id) ?? 0) + 1);
    };
    for (let offset = 0; offset < spans.length; offset += 2) {
      const left = spans[offset]!, right = spans[offset + 1]!;
      inspect(left % width ? left - 1 : map.wrapX ? left + width - 1 : -1);
      inspect(right % width ? right : map.wrapX ? right - width : -1);
      for (let cell = left; cell < right; cell++) { inspect(cell - width); inspect(cell + width); }
    }
    let target: number | undefined;
    let targetShape = shape, bestScore = -Infinity;
    for (const [id, shared] of contacts) {
      const neighbor = shapeFor(id);
      const combined = combineAreaShapes(shape, neighbor, shared, map.wrapX ? width : 0);
      const score = areaMergeShapeScore(shape, neighbor, combined, shared);
      if (score === null || score < bestScore || score === bestScore && id > target!) continue;
      target = id; targetShape = combined; bestScore = score;
    }
    if (target === undefined) {
      while (map.areas[nextId]) nextId++;
      if (nextId > MAX_NATIVE_AREA_ID) {
        
        for (const [id, shared] of [...contacts].sort((a, b) => b[1] - a[1] || a[0] - b[0])) {
          target = id;
          targetShape = combineAreaShapes(shape, shapeFor(id), shared, map.wrapX ? width : 0);
          break;
        }
        if (target === undefined) {
          const freed = releaseCapacity();
          if (freed !== undefined) nextId = freed;
          
          
          else continue;
        }
      }
    }
    if (target === undefined) {
      target = nextId++;
      map.areas[target] = { ...structuredClone(source), id: target };
      origins.set(target, fragment.id);
      result.splitFragments++;
    } else result.reassignedFragments++;
    shapes.set(target, targetShape);
    for (let offset = 0; offset < spans.length; offset += 2) assign(spans[offset]!, spans[offset + 1]!, target);
    mark(spans);
    result.affectedAreaIds.add(fragment.id);
    result.affectedAreaIds.add(target);
  }
  map.visualLayers = removeMapVectorTopologyForAreas(map.visualLayers, result.affectedAreaIds);
  if (incremental) recomputeAreaGeometryAfterRasterChanges(map, changes);
  else recomputeAreaGeometry(map);
  restoreNonContactPassages(map, nonContact, rules);
  
  for (const [id, origin] of origins) {
    for (const neighbor of map.adjacency[id] ?? []) {
      const neighborOrigin = origins.get(neighbor) ?? neighbor;
      const outgoingCost = directionalCosts.get(neighborOrigin)?.[origin];
      const incomingCost = directionalCosts.get(origin)?.[neighborOrigin];
      if (outgoingCost !== undefined) (map.areas[neighbor]!.entryCosts ??= {})[id] = outgoingCost;
      if (incomingCost !== undefined) (map.areas[id]!.entryCosts ??= {})[neighbor] = incomingCost;
      const pair = edgeKey(origin, neighborOrigin), nextPair = edgeKey(id, neighbor);
      if (blocked.has(pair) && !map.blockedEdges.includes(nextPair)) map.blockedEdges.push(nextPair);
      const direction = directed.get(pair);
      if (direction && !(map.oneWayEdges ?? []).some(edge => edgeKey(edge.from, edge.to) === nextPair)) {
        (map.oneWayEdges ??= []).push(direction.from === origin ? { from: id, to: neighbor } : { from: neighbor, to: id });
      }
    }
  }
  return result;
}

 
export function placeAreaArmyAnchors(map: MapDocument, ids: ReadonlySet<number>): void {
  if (!ids.size) return;
  const width = map.width / map.gridSize, height = map.height / map.gridSize;
  const prepared = ids.size > 128 ? placeManyAreaArmyAnchors(map, ids, width, height) : undefined;
  const placed = new Set<number>(prepared ? [...ids].filter(id => prepared[id]) : []);
  for (const id of ids) {
    const area = map.areas[id];
    if (!area || prepared?.[id]) continue;
    const left = Math.floor(area.bounds.x / map.gridSize), top = Math.max(0, Math.floor(area.bounds.y / map.gridSize));
    const span = Math.min(width, Math.ceil((area.bounds.x + area.bounds.width) / map.gridSize) - left);
    const bottom = Math.min(height, Math.ceil((area.bounds.y + area.bounds.height) / map.gridSize));
    const at = (x: number, y: number) => {
      const column = left + x;
      return map.areaIds[y * width + (column >= 0 && column < width ? column : (column % width + width) % width)] === id;
    };
    let sumX = 0, sumY = 0, count = 0;
    for (let y = top; y < bottom; y++) for (let x = 0; x < span; x++) if (at(x, y)) {
      sumX += x + .5; sumY += y + .5; count++;
    }
    if (!count) continue;
    if ((!map.wrapX || span < width) && count === span * (bottom - top)) {
      
      
      const size = Math.min(span, bottom - top);
      const x = left + size / 2 + Math.floor((span - size) / 2);
      area.anchors.army = { x: ((x % width + width) % width) * map.gridSize,
        y: (top + size / 2 + Math.floor((bottom - top - size) / 2)) * map.gridSize };
      placed.add(id);
      continue;
    }
    const centerX = sumX / count, centerY = sumY / count;
    const scanWidth = map.wrapX && span === width ? span * 2 : span;
    let above = new Uint32Array(scanWidth + 1), current = new Uint32Array(scanWidth + 1);
    let best = 0, bestDistance = Infinity, bestX = 0, bestY = 0;
    for (let y = top; y < bottom; y++) {
      for (let x = 0; x < scanWidth; x++) {
        const size = at(x, y) ? Math.min(width - 1, current[x]!, above[x]!, above[x + 1]!) + 1 : 0;
        current[x + 1] = size;
        if (!size || size < best) continue;
        const px = (x + 1 - size / 2) % width, py = y + 1 - size / 2;
        const dx = Math.abs(px - centerX), dy = py - centerY;
        const distance = (scanWidth > span ? Math.min(dx, width - dx) : dx) ** 2 + dy * dy;
        if (size === best && distance >= bestDistance) continue;
        best = size; bestDistance = distance;
        bestX = ((left + px) % width + width) % width * map.gridSize;
        bestY = py * map.gridSize;
      }
      [above, current] = [current, above];
    }
    area.anchors.army = { x: bestX, y: bestY };
    placed.add(id);
  }
  for (const id of placed) {
    const area = map.areas[id];
    if (!area) continue;
    for (const kind of ["construction", "installation"] as const) {
      const point = area.anchors[kind];
      const x = Math.floor(point.x / map.gridSize), y = Math.floor(point.y / map.gridSize);
      if (x < 0 || x >= width || y < 0 || y >= height || map.areaIds[y * width + x] !== id) area.anchors[kind] = { ...area.anchors.army };
    }
  }
}

function placeManyAreaArmyAnchors(map: MapDocument, ids: ReadonlySet<number>, width: number, height: number): Uint8Array {
  const capacity = MAX_NATIVE_AREA_ID + 1;
  const included = new Uint8Array(capacity), left = new Int32Array(capacity), right = new Int32Array(capacity);
  const top = new Int32Array(capacity), bottom = new Int32Array(capacity);
  const count = new Uint32Array(capacity), cx = new Float64Array(capacity), cy = new Float64Array(capacity);
  for (const id of ids) {
    const area = map.areas[id];
    if (!area) continue;
    const x = Math.floor(area.bounds.x / map.gridSize);
    const span = Math.min(width, Math.ceil((area.bounds.x + area.bounds.width) / map.gridSize) - x);
    
    if (x < 0 || x + span > width || map.wrapX && span === width) continue;
    included[id] = 1; left[id] = x; right[id] = x + span;
    top[id] = Math.max(0, Math.floor(area.bounds.y / map.gridSize));
    bottom[id] = Math.min(height, Math.ceil((area.bounds.y + area.bounds.height) / map.gridSize));
  }
  const raster = map.areaIds;
  for (let y = 0, cell = 0; y < height; y++) for (let x = 0; x < width; x++, cell++) {
    const id = raster[cell]!;
    if (id < 0 || !included[id] || x < left[id]! || x >= right[id]! || y < top[id]! || y >= bottom[id]!) continue;
    count[id]!++; cx[id]! += x - left[id]! + .5; cy[id]! += y + .5;
  }
  for (const id of ids) {
    if (!count[id]) { included[id] = 0; continue; }
    cx[id]! /= count[id]!; cy[id]! /= count[id]!;
  }
  const best = new Uint32Array(capacity), distance = new Float64Array(capacity).fill(Infinity);
  const bestX = new Float64Array(capacity), bestY = new Float64Array(capacity);
  let above = new Uint32Array(width + 1), current = new Uint32Array(width + 1);
  for (let y = 0, cell = 0; y < height; y++) {
    for (let x = 0; x < width; x++, cell++) {
      const id = raster[cell]!;
      if (id < 0 || !included[id] || x < left[id]! || x >= right[id]! || y < top[id]! || y >= bottom[id]!) {
        current[x + 1] = 0; continue;
      }
      const size = 1 + Math.min(width - 1,
        x > left[id]! && raster[cell - 1] === id ? current[x]! : 0,
        y > top[id]! && x > left[id]! && raster[cell - width - 1] === id ? above[x]! : 0,
        y > top[id]! && raster[cell - width] === id ? above[x + 1]! : 0);
      current[x + 1] = size;
      if (size < best[id]!) continue;
      const px = x - left[id]! + 1 - size / 2, py = y + 1 - size / 2;
      const dx = Math.abs(px - cx[id]!), dy = py - cy[id]!;
      const d = dx ** 2 + dy * dy;
      if (size === best[id] && d >= distance[id]!) continue;
      best[id] = size; distance[id] = d;
      bestX[id] = (left[id]! + px) * map.gridSize; bestY[id] = py * map.gridSize;
    }
    [above, current] = [current, above];
  }
  for (const id of ids) if (included[id]) map.areas[id]!.anchors.army = { x: bestX[id]!, y: bestY[id]! };
  return included;
}
