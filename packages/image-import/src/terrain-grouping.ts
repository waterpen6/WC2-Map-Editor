import { SEA_TERRAIN_SOURCE } from "./terrain-mask";
import { MAX_NATIVE_AREA_COUNT } from "@wc2/domain";
import type { AreaLimitMergePriority, Component, RegionPartition, Rgb } from "./types";

export function groupTerrainComponents(
  components: readonly Component[],
  totalCells: number,
  width: number,
  height: number,
  wrapX: boolean,
  requestedAreaCount: number,
  terrainIds: Int32Array,
  priority: AreaLimitMergePriority,
  landAreaCountRatio?: number
): RegionPartition {
  const land = components.filter((component) => terrainIds[component.cells[0]!] !== SEA_TERRAIN_SOURCE);
  const sea = components.filter((component) => terrainIds[component.cells[0]!] === SEA_TERRAIN_SOURCE);
  const target = Math.max(land.length && sea.length ? 2 : 1, Math.min(MAX_NATIVE_AREA_COUNT, components.length, requestedAreaCount));
  const counts = terrainGroupCounts(land.length, sea.length, target, priority, landAreaCountRatio);
  const areaIds = new Int16Array(totalCells);
  areaIds.fill(-1);
  const sources: number[] = [];
  const colors: Rgb[] = [];
  appendTerrainGroups(land, counts.land, areaIds, sources, colors, width, height, wrapX, MAX_NATIVE_AREA_COUNT - counts.sea);
  appendTerrainGroups(sea, counts.sea, areaIds, sources, colors, width, height, wrapX, MAX_NATIVE_AREA_COUNT - sources.length);
  return { areaIds, sources, colors };
}

function terrainGroupCounts(
  landCount: number,
  seaCount: number,
  target: number,
  priority: AreaLimitMergePriority,
  landAreaCountRatio?: number
): { land: number; sea: number } {
  if (landCount === 0) return { land: 0, sea: Math.min(seaCount, target) };
  if (seaCount === 0) return { land: Math.min(landCount, target), sea: 0 };
  if (landAreaCountRatio !== undefined) {
    const desiredLand = Math.round(target * Math.max(1, Math.min(99, landAreaCountRatio)) / 100);
    const minimumLand = Math.max(1, target - seaCount);
    const maximumLand = Math.min(landCount, target - 1);
    const land = Math.max(minimumLand, Math.min(maximumLand, desiredLand));
    return { land, sea: target - land };
  }
  if (priority === "sea") {
    const land = Math.min(landCount, Math.max(1, target - 1));
    return { land, sea: Math.min(seaCount, target - land) };
  }
  const sea = Math.min(seaCount, Math.max(1, target - 1));
  return { land: Math.min(landCount, target - sea), sea };
}

function appendTerrainGroups(
  components: readonly Component[],
  groupCount: number,
  areaIds: Int16Array,
  sources: number[],
  colors: Rgb[],
  width: number,
  height: number,
  wrapX: boolean,
  maximumGroups: number
): void {
  if (groupCount <= 0) return;
  const ordered = [...components].sort((left, right) =>
    right.cells.length - left.cells.length || left.cells[0]! - right.cells[0]!
  );
  const offset = sources.length;
  const { groups, seeds } = adjacentComponentGroups(ordered, groupCount, areaIds.length, width, height, wrapX, maximumGroups);
  for (const seed of seeds) {
    const component = ordered[seed]!;
    sources.push(component.source);
    colors.push(component.color);
  }
  for (let index = 0; index < ordered.length; index += 1) {
    const areaId = offset + groups[index]!;
    for (const cell of ordered[index]!.cells) areaIds[cell] = areaId;
  }
}

function adjacentComponentGroups(
  components: readonly Component[],
  groupCount: number,
  totalCells: number,
  width: number,
  height: number,
  wrapX: boolean,
  maximumGroups: number
): { groups: Int32Array; seeds: number[] } {
  const componentByCell = new Int32Array(totalCells);
  componentByCell.fill(-1);
  for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
    for (const cell of components[componentIndex]!.cells) componentByCell[cell] = componentIndex;
  }
  const adjacency = Array.from({ length: components.length }, () => new Set<number>());
  const connect = (left: number, right: number): void => {
    const leftComponent = componentByCell[left] ?? -1;
    const rightComponent = componentByCell[right] ?? -1;
    if (leftComponent < 0 || rightComponent < 0 || leftComponent === rightComponent) return;
    adjacency[leftComponent]!.add(rightComponent);
    adjacency[rightComponent]!.add(leftComponent);
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      if (x + 1 < width) connect(index, index + 1);
      else if (wrapX && width > 1) connect(index, index - width + 1);
      if (y + 1 < height) connect(index, index + width);
    }
  }

  const groups = new Int32Array(components.length);
  groups.fill(-1);
  const queue = new Int32Array(components.length);
  let head = 0;
  let tail = 0;
  const visited = new Uint8Array(components.length);
  const seedSet = new Set<number>();
  
  for (let start = 0; start < components.length; start++) {
    if (visited[start]) continue;
    if (seedSet.size < maximumGroups) seedSet.add(start);
    head = 0; tail = 1; queue[0] = start; visited[start] = 1;
    while (head < tail) {
      for (const neighbor of adjacency[queue[head++]!]!) {
        if (visited[neighbor]) continue;
        visited[neighbor] = 1;
        queue[tail++] = neighbor;
      }
    }
  }
  for (let index = 0; seedSet.size < Math.min(groupCount, maximumGroups) && index < components.length; index++) seedSet.add(index);
  const seeds = [...seedSet];
  head = tail = 0;
  for (let group = 0; group < seeds.length; group++) {
    groups[seeds[group]!] = group;
    queue[tail++] = seeds[group]!;
  }
  const groupBySource = new Map<number, number>();
  for (let group = 0; group < seeds.length; group++) {
    const source = components[seeds[group]!]!.source;
    if (!groupBySource.has(source)) groupBySource.set(source, group);
  }
  let orphanCursor = 0;
  while (head < tail || orphanCursor < components.length) {
    if (head === tail) {
      while (orphanCursor < components.length && groups[orphanCursor]! >= 0) orphanCursor++;
      if (orphanCursor === components.length) break;
      
      
      groups[orphanCursor] = groupBySource.get(components[orphanCursor]!.source) ?? 0;
      queue[tail++] = orphanCursor;
    }
    const componentIndex = queue[head++]!;
    for (const neighbor of adjacency[componentIndex]!) {
      if (groups[neighbor]! >= 0) continue;
      groups[neighbor] = groups[componentIndex]!;
      queue[tail++] = neighbor;
    }
  }
  return { groups, seeds };
}
