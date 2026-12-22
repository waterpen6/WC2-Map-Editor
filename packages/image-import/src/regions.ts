import { colorAt } from "./color-analysis";
import { MAX_NATIVE_AREA_ID } from "@wc2/domain";
import type { Component, RegionPartition, RgbSource } from "./types";
import { LAND_TERRAIN_SOURCE, SEA_TERRAIN_SOURCE } from "./terrain-mask";
import { createOrganicPartitionWorkspace, partitionComponentOrganically, type OrganicPartitionWorkspace } from "./organic-partition";

const DEFAULT_MAXIMUM_COMPACTION_PASSES = 3;
const SEA_MAXIMUM_COMPACTION_PASSES = 8;
export const MINIMUM_GENERATED_AREA_CELLS = 9;

export function connectedComponents(
  sourceIds: Int32Array,
  colors: RgbSource,
  width: number,
  height: number,
  wrapX: boolean,
  transparentId: number
): Component[] {
  const visited = new Uint8Array(sourceIds.length);
  const cellBuffer = new Int32Array(sourceIds.length);
  const components: Component[] = [];
  let tail = 0;

  for (let start = 0; start < sourceIds.length; start += 1) {
    if (visited[start] || sourceIds[start] === transparentId) continue;
    const source = sourceIds[start]!;
    const componentStart = tail;
    let head = tail;
    cellBuffer[tail++] = start;
    visited[start] = 1;
    const addCandidate = (candidate: number): void => {
      if (visited[candidate] || sourceIds[candidate] !== source) return;
      visited[candidate] = 1;
      cellBuffer[tail++] = candidate;
    };

    while (head < tail) {
      const current = cellBuffer[head++]!;
      const x = current % width;
      const y = Math.floor(current / width);
      if (x > 0) addCandidate(current - 1);
      else if (wrapX && width > 1) addCandidate(current + width - 1);
      if (x + 1 < width) addCandidate(current + 1);
      else if (wrapX && width > 1) addCandidate(current - width + 1);
      if (y > 0) addCandidate(current - width);
      if (y + 1 < height) addCandidate(current + width);
    }
    components.push({
      source,
      cells: cellBuffer.subarray(componentStart, tail),
      color: start < colors.length ? colorAt(colors, start) : { r: 0, g: 0, b: 0, a: 255 }
    });
  }
  return components;
}

function allocateRegionCounts(components: Component[], target: number, minimumCells: number): number[] {
  const counts = components.map(() => 1);
  const capacities = components.map(component => Math.max(1, Math.floor(component.cells.length / minimumCells)));
  let remaining = target - components.length;
  if (remaining <= 0) return counts;
  const heap: number[] = [];
  const higherPriority = (left: number, right: number): boolean => {
    const leftSize = components[left]!.cells.length;
    const rightSize = components[right]!.cells.length;
    const leftAverageAfterSplit = leftSize / ((counts[left] ?? 0) + 1);
    const rightAverageAfterSplit = rightSize / ((counts[right] ?? 0) + 1);
    return leftAverageAfterSplit > rightAverageAfterSplit
      || (leftAverageAfterSplit === rightAverageAfterSplit
        && (leftSize > rightSize || (leftSize === rightSize && left < right)));
  };
  const push = (componentIndex: number): void => {
    heap.push(componentIndex);
    let index = heap.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (!higherPriority(heap[index]!, heap[parent]!)) break;
      [heap[index], heap[parent]] = [heap[parent]!, heap[index]!];
      index = parent;
    }
  };
  const pop = (): number | undefined => {
    const first = heap[0];
    const last = heap.pop();
    if (first === undefined || last === undefined) return first;
    if (heap.length === 0) return first;
    heap[0] = last;
    let index = 0;
    while (true) {
      const left = index * 2 + 1;
      const right = left + 1;
      let best = index;
      if (left < heap.length && higherPriority(heap[left]!, heap[best]!)) best = left;
      if (right < heap.length && higherPriority(heap[right]!, heap[best]!)) best = right;
      if (best === index) break;
      [heap[index], heap[best]] = [heap[best]!, heap[index]!];
      index = best;
    }
    return first;
  };
  for (let index = 0; index < components.length; index += 1) {
    if (capacities[index]! > 1) push(index);
  }
  while (remaining > 0) {
    const componentIndex = pop();
    if (componentIndex === undefined) break;
    counts[componentIndex] = (counts[componentIndex] ?? 0) + 1;
    remaining -= 1;
    if (counts[componentIndex]! < capacities[componentIndex]!) push(componentIndex);
  }
  return counts;
}

export function partitionComponents(
  source: Component[],
  totalCells: number,
  width: number,
  height: number,
  wrapX: boolean,
  requestedAreaCount: number,
  guidance?: Uint8Array,
  maximumCompactionPasses = DEFAULT_MAXIMUM_COMPACTION_PASSES,
  terrainIds?: Int32Array,
  terrainOverride?: number
): RegionPartition {
  const state = createPartitionState(totalCells);
  partitionComponentsInto(state, source, width, height, wrapX, requestedAreaCount,
    guidance, maximumCompactionPasses, terrainIds, terrainOverride);
  return state.partition;
}

interface PartitionState {
  partition: RegionPartition;
  workspace?: OrganicPartitionWorkspace;
}

function createPartitionState(totalCells: number): PartitionState {
  return { partition: { areaIds: new Int16Array(totalCells).fill(-1), sources: [], colors: [] } };
}

function partitionComponentsInto(
  state: PartitionState,
  source: Component[],
  width: number,
  height: number,
  wrapX: boolean,
  requestedAreaCount: number,
  guidance: Uint8Array | undefined,
  maximumCompactionPasses: number,
  terrainIds?: Int32Array,
  terrainOverride?: number
): void {
  const requested = Math.max(0, Math.round(requestedAreaCount));
  const components = source.slice(0, Math.min(source.length, requested));
  const eligibleCells = components.reduce((sum, component) => sum + component.cells.length, 0);
  const target = Math.min(Math.max(requested, components.length), eligibleCells);
  const counts = allocateRegionCounts(components, target, terrainIds ? MINIMUM_GENERATED_AREA_CELLS : 1);
  const { areaIds, sources, colors } = state.partition;
  let nextAreaId = sources.length;

  for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
    const component = components[componentIndex]!;
    const count = counts[componentIndex]!;
    const terrain = terrainOverride ?? terrainIds?.[component.cells[0]!] ?? component.source;
    for (let index = 0; index < count; index += 1) {
      sources[nextAreaId + index] = component.source;
      colors[nextAreaId + index] = component.color;
    }
    if (count === 1) {
      for (const cell of component.cells) areaIds[cell] = nextAreaId;
    } else if (count >= component.cells.length) {
      for (let index = 0; index < component.cells.length; index += 1) {
        areaIds[component.cells[index]!] = nextAreaId + index;
      }
    } else {
      state.workspace ??= createOrganicPartitionWorkspace(areaIds.length);
      partitionComponentOrganically(
        component,
        count,
        componentIndex,
        nextAreaId,
        areaIds,
        state.workspace,
        width,
        height,
        wrapX,
        guidance,
        maximumCompactionPasses,
        terrain === SEA_TERRAIN_SOURCE
      );
    }
    nextAreaId += count;
  }

}

function componentCapacity(components: Component[]): number {
  return components.reduce((sum, component) => sum + Math.max(1, Math.floor(component.cells.length / MINIMUM_GENERATED_AREA_CELLS)), 0);
}

export function splitOversizedTerrainAreas(
  partition: RegionPartition, terrainIds: Int32Array, width: number, height: number, wrapX: boolean
): boolean {
  const parts = connectedComponents(Int32Array.from(partition.areaIds), [], width, height, wrapX, -1);
  const cells = new Float64Array(2), counts = new Uint32Array(2);
  for (const part of parts) {
    const terrain = terrainIds[part.cells[0]!]!;
    cells[terrain] = cells[terrain]! + part.cells.length;
    counts[terrain] = counts[terrain]! + 1;
  }
  let available = MAX_NATIVE_AREA_ID + 1 - parts.length;
  if (available <= 0) return false;
  const deficits = partition.terrainAreaCounts
    ? Array.from(counts, (count, terrain) => Math.max(0, (partition.terrainAreaCounts!.get(terrain) ?? count) - count))
    : undefined;
  if (deficits?.every(count => count === 0)) return false;
  const ordered = parts.slice().sort((left, right) => right.cells.length - left.cells.length);
  const splitCounts = new Map<Component, number>();
  for (const part of ordered) {
    const terrain = terrainIds[part.cells[0]!]!;
    const remaining = Math.min(available, deficits?.[terrain] ?? available);
    if (remaining <= 0) continue;
    const average = cells[terrain]! / (partition.terrainAreaCounts?.get(terrain) ?? counts[terrain]!);
    if (!deficits && part.cells.length <= average * 1.8) continue;
    const count = Math.min(remaining + 1, Math.floor(part.cells.length / MINIMUM_GENERATED_AREA_CELLS),
      Math.max(2, Math.round(part.cells.length / average)));
    if (count < 2) continue;
    splitCounts.set(part, count);
    available -= count - 1;
    if (deficits) deficits[terrain] = deficits[terrain]! - count + 1;
  }
  if (!splitCounts.size) return false;
  const state = createPartitionState(partition.areaIds.length);
  for (const part of parts) {
    const component: Component = {
      cells: part.cells, source: partition.sources[part.source]!, color: partition.colors[part.source]!
    };
    partitionComponentsInto(state, [component], width, height, wrapX, splitCounts.get(part) ?? 1,
      undefined, 0, terrainIds);
  }
  partition.areaIds = state.partition.areaIds;
  partition.sources = state.partition.sources;
  partition.colors = state.partition.colors;
  return true;
}

export function partitionTerrainComponents(
  components: Component[],
  totalCells: number,
  width: number,
  height: number,
  wrapX: boolean,
  requestedAreaCount: number,
  landAreaCountRatio: number,
  terrainIds?: Int32Array,
  guidance?: Uint8Array,
  deferShapeCompaction = false,
  preserveSourceShapes = false
): RegionPartition {
  const componentTerrain = (component: Component): number => terrainIds?.[component.cells[0]!] ?? component.source;
  const landComponents = components.filter((component) => componentTerrain(component) === LAND_TERRAIN_SOURCE);
  const seaComponents = terrainIds && !preserveSourceShapes
    ? connectedComponents(terrainIds, [], width, height, wrapX, -1)
      .filter((component) => component.source === SEA_TERRAIN_SOURCE)
    : components.filter((component) => componentTerrain(component) === SEA_TERRAIN_SOURCE);
  const landCapacity = componentCapacity(landComponents);
  const seaCapacity = componentCapacity(seaComponents);
  const minimumAreaCount = landComponents.length + seaComponents.length;
  const targetAreaCount = Math.min(
    landCapacity + seaCapacity,
    Math.max(minimumAreaCount, Math.round(requestedAreaCount))
  );
  const ratio = Math.max(1, Math.min(99, Number.isFinite(landAreaCountRatio) ? landAreaCountRatio : 50));
  const desiredLandCount = Math.round(targetAreaCount * ratio / 100);
  const minimumLandCount = Math.max(landComponents.length, targetAreaCount - seaCapacity);
  const maximumLandCount = Math.min(landCapacity, targetAreaCount - seaComponents.length);
  
  const landAreaCount = Math.max(minimumLandCount, Math.min(maximumLandCount, desiredLandCount));
  const seaAreaCount = targetAreaCount - landAreaCount;

  const state = createPartitionState(totalCells);
  state.partition.terrainAreaCounts = new Map([
    [LAND_TERRAIN_SOURCE, landAreaCount],
    [SEA_TERRAIN_SOURCE, seaAreaCount]
  ]);
  partitionComponentsInto(
      state,
      landComponents,
      width,
      height,
      wrapX,
      landAreaCount,
      guidance,
      deferShapeCompaction ? 0 : DEFAULT_MAXIMUM_COMPACTION_PASSES,
      terrainIds,
      LAND_TERRAIN_SOURCE
    );
  partitionComponentsInto(
      state,
      seaComponents,
      width,
      height,
      wrapX,
      seaAreaCount,
      undefined,
      deferShapeCompaction ? 0 : SEA_MAXIMUM_COMPACTION_PASSES,
      terrainIds,
      SEA_TERRAIN_SOURCE
    );
  return state.partition;
}
