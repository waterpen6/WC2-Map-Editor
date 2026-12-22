import { compactOrganicAreaShapes } from "./organic-shape-compactness";
import { protectOrganicPlacementCores, relaxOrganicAreaShapes } from "./organic-shape-relaxation";
import { pruneOrganicProtrusions } from "./organic-protrusion-pruning";
import { createOrganicProtrusionWorkspace, type OrganicProtrusionWorkspace } from "./organic-shape-opening";
import { createThinExtensionWorkspace } from './organic-thin-extensions';
import { LAND_TERRAIN_SOURCE, SEA_TERRAIN_SOURCE } from "./terrain-mask";
import type { Component, RegionPartition, Rgb } from "./types";

const TERRAIN_COLOR: Rgb = { r: 0, g: 0, b: 0, a: 255 };

interface CompactionWorkspace {
  areaIds: Int16Array;
  membership: Uint8Array;
  protectedCells: Uint8Array;
  protrusions: OrganicProtrusionWorkspace;
  thin: ReturnType<typeof createThinExtensionWorkspace>;
}

function compactTerrainAreas(
  partition: RegionPartition, terrainIds: Int32Array, terrain: number,
  width: number, height: number, wrapX: boolean,
  getWorkspace: () => CompactionWorkspace, guidance?: Uint8Array,
  preservedCells?: readonly number[] | Int32Array
): void {
  const originalToLocal = new Int16Array(partition.sources.length).fill(-1);
  const localToOriginal: number[] = [];
  const cells = new Int32Array(preservedCells?.length ?? partition.areaIds.length);
  let cellCount = 0;
  const appendCell = (cell: number): void => {
    if (terrainIds[cell] !== terrain) return;
    const original = partition.areaIds[cell]!;
    if (original < 0) return;
    if (originalToLocal[original] === -1) {
      originalToLocal[original] = localToOriginal.length;
      localToOriginal.push(original);
    }
    cells[cellCount++] = cell;
  };
  if (preservedCells) for (const cell of preservedCells) appendCell(cell);
  else for (let cell = 0; cell < partition.areaIds.length; cell++) appendCell(cell);
  if (localToOriginal.length < 2) return;

  const { areaIds, membership, protectedCells, protrusions, thin } = getWorkspace();
  const activeCells = cells.subarray(0, cellCount);
  for (const cell of activeCells) {
    areaIds[cell] = originalToLocal[partition.areaIds[cell]!]!;
    membership[cell] = 1;
  }
  const component: Component = { source: terrain, cells: activeCells, color: TERRAIN_COLOR };
  const shapeGuidance = terrain === SEA_TERRAIN_SOURCE ? undefined : guidance;
  const count = localToOriginal.length;
  protectOrganicPlacementCores(component, areaIds, membership, count, width, height, wrapX, protectedCells);
  relaxOrganicAreaShapes(component, areaIds, membership, 0, count, width, height, wrapX, shapeGuidance, protectedCells);
  compactOrganicAreaShapes(component, areaIds, membership, 0, count, width, height, wrapX, shapeGuidance, protectedCells, {
    maximumPasses: cellCount >= 1_000_000 ? 5 : 8,
    maximumAspectTrimPasses: cellCount >= 1_000_000 ? 4 : 8,
    growThinExtensions: false,
    expandElongatedAreas: false,
    thinWorkspace: thin
  });
  pruneOrganicProtrusions(component, areaIds, membership, count, width, height, wrapX, protectedCells, protrusions);
  for (const cell of activeCells) {
    partition.areaIds[cell] = localToOriginal[areaIds[cell]!]!;
    areaIds[cell] = -1;
    membership[cell] = 0;
    protectedCells[cell] = 0;
  }
}

export function compactTerrainPartitionShapes(
  partition: RegionPartition, terrainIds: Int32Array,
  width: number, height: number, wrapX: boolean, guidance?: Uint8Array,
  preservedComponents?: readonly Component[], onProgress?: (completed: number, total: number) => void
): void {
  let workspace: CompactionWorkspace | undefined;
  const maximumComponentCells = preservedComponents
    ? preservedComponents.reduce((maximum, component) => Math.max(maximum, component.cells.length), 0)
    : partition.areaIds.length;
  const getWorkspace = (): CompactionWorkspace => workspace ??= {
    areaIds: new Int16Array(partition.areaIds.length).fill(-1),
    membership: new Uint8Array(partition.areaIds.length),
    protectedCells: new Uint8Array(partition.areaIds.length),
    protrusions: createOrganicProtrusionWorkspace(partition.areaIds.length, maximumComponentCells),
    thin: createThinExtensionWorkspace(partition.areaIds.length, maximumComponentCells)
  };
  const total = preservedComponents?.length ?? 2;
  let completed = 0;
  onProgress?.(completed, total);
  if (preservedComponents) {
    for (const component of preservedComponents) {
      const terrain = terrainIds[component.cells[0]!] ?? -1;
      if (terrain === LAND_TERRAIN_SOURCE || terrain === SEA_TERRAIN_SOURCE) {
        compactTerrainAreas(partition, terrainIds, terrain, width, height, wrapX, getWorkspace, guidance, component.cells);
      }
      onProgress?.(++completed, total);
    }
    return;
  }
  for (const terrain of [LAND_TERRAIN_SOURCE, SEA_TERRAIN_SOURCE]) {
    compactTerrainAreas(partition, terrainIds, terrain, width, height, wrapX, getWorkspace, guidance);
    onProgress?.(++completed, total);
  }
}
