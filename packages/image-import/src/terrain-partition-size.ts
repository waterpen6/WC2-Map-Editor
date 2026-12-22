import { MAX_NATIVE_AREA_ID } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { mergeSmallRegionComponents } from "./denoise";
import { connectedComponents, MINIMUM_GENERATED_AREA_CELLS, splitOversizedTerrainAreas } from "./regions";
import type { Component, RegionPartition } from "./types";

 
export function finalizeTerrainPartitionSizes(
  partition: RegionPartition, terrainIds: Int32Array,
  width: number, height: number, wrapX: boolean, preservedComponents?: readonly Component[]
): { constrainedSmallAreas: number } {
  const summary = consolidateTerrainPartition(partition, terrainIds, width, height, wrapX, preservedComponents);
  
  const missingQuota = partition.terrainAreaCounts && [...partition.terrainAreaCounts]
    .some(([terrain, target]) => summary.terrainAreaCounts[terrain]! < target);
  if (missingQuota && splitOversizedTerrainAreas(partition, terrainIds, width, height, wrapX)) {
    return consolidateTerrainPartition(partition, terrainIds, width, height, wrapX, preservedComponents);
  }
  return summary;
}

function consolidateTerrainPartition(
  partition: RegionPartition, terrainIds: Int32Array,
  width: number, height: number, wrapX: boolean, preservedComponents?: readonly Component[]
): { constrainedSmallAreas: number; terrainAreaCounts: Uint32Array } {
  const cells = new Float64Array(2), counts = new Uint32Array(2);
  const seen = new Uint8Array(partition.sources.length);
  for (let cell = 0; cell < partition.areaIds.length; cell++) {
    const id = partition.areaIds[cell]!;
    if (id < 0) continue;
    const terrain = terrainIds[cell]!;
    cells[terrain] = cells[terrain]! + 1;
    if (!seen[id]) {
      seen[id] = 1;
      counts[terrain] = counts[terrain]! + 1;
    }
  }
  const minima = Array.from(cells, (size, terrain) =>
    partition.terrainAreaCounts ? MINIMUM_GENERATED_AREA_CELLS
      : Math.max(MINIMUM_GENERATED_AREA_CELLS, Math.floor(size / Math.max(1, counts[terrain]!) * 0.55)));
  const maxima = Array.from(cells, (size, terrain) =>
    Math.max(minima[terrain]! * 2,
      Math.ceil(size / Math.max(1, partition.terrainAreaCounts?.get(terrain) ?? counts[terrain]!) * 1.8)));
  const groups = preservedComponents ? new Int32Array(terrainIds.length).fill(-1) : terrainIds;
  const minimumCellsByGroup = new Map<number, number>();
  const maximumCellsByGroup = new Map<number, number>();
  if (preservedComponents) {
    for (let id = 0; id < preservedComponents.length; id++) {
      const component = preservedComponents[id]!;
      const terrain = terrainIds[component.cells[0]!]!;
      minimumCellsByGroup.set(id, minima[terrain]!);
      maximumCellsByGroup.set(id, maxima[terrain]!);
      for (const cell of component.cells) groups[cell] = id;
    }
  } else {
    for (let terrain = 0; terrain < 2; terrain++) {
      minimumCellsByGroup.set(terrain, minima[terrain]!);
      maximumCellsByGroup.set(terrain, maxima[terrain]!);
    }
  }
  const merged = mergeSmallRegionComponents(
    Int32Array.from(partition.areaIds), width, height, wrapX, MINIMUM_GENERATED_AREA_CELLS,
    groups, undefined, undefined, {
      minimumCellsByGroup, maximumCellsByGroup,
      ...(partition.terrainAreaCounts ? { countTargets: { groupIds: terrainIds, counts: partition.terrainAreaCounts } } : {})
    }
  );
  const parts = connectedComponents(merged, [], width, height, wrapX, -1);
  if (parts.length > MAX_NATIVE_AREA_ID + 1) {
    throw new Error(t(preservedComponents ? "error.imageShapeCapacity" : "error.areaCapacity"));
  }
  const sources = parts.map(part => partition.sources[part.source]!);
  const colors = parts.map(part => partition.colors[part.source]!);
  let constrainedSmallAreas = 0;
  counts.fill(0);
  for (let id = 0; id < parts.length; id++) {
    const part = parts[id]!;
    const terrain = terrainIds[part.cells[0]!]!;
    counts[terrain] = counts[terrain]! + 1;
    if (part.cells.length < minima[terrain]!) constrainedSmallAreas++;
    for (const cell of part.cells) partition.areaIds[cell] = id;
  }
  partition.sources = sources;
  partition.colors = colors;
  return { constrainedSmallAreas, terrainAreaCounts: counts };
}
