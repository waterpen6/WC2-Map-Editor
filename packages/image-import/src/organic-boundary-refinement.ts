import { createOwnerCounts, moveBoundaryCell, neighboringCell, SOURCE_GUIDANCE_LOCK } from "./organic-boundary-moves";
import { stabilizeOrganicAreas } from "./organic-area-cleanup";
import { compactOrganicAreaShapes } from "./organic-shape-compactness";
import { relaxOrganicAreaShapes } from "./organic-shape-relaxation";
import type { Component } from "./types";

const GUIDANCE_SNAP_RADIUS = 2;

function snapBoundariesToGuidance(
  component: Component, areaIds: Int16Array, membership: Uint8Array,
  firstAreaId: number, areaCount: number, width: number, height: number,
  wrapX: boolean, guidance: Uint8Array, protectedCells?: Uint8Array
): void {
  const ownerCounts = createOwnerCounts(component, areaIds, firstAreaId + areaCount);
  const adjacentCells = (cell: number): number[] => {
    const x = cell % width, y = Math.floor(cell / width);
    return [
      neighboringCell(x - 1, y, width, height, wrapX),
      neighboringCell(x + 1, y, width, height, wrapX),
      neighboringCell(x, y - 1, width, height, wrapX),
      neighboringCell(x, y + 1, width, height, wrapX)
    ].filter(candidate => candidate >= 0 && membership[candidate]);
  };
  for (const guideCell of component.cells) {
    if ((guidance[guideCell] ?? 0) < SOURCE_GUIDANCE_LOCK) continue;
    const owner = areaIds[guideCell] ?? -1;
    if (owner < 0 || adjacentCells(guideCell).some(cell => areaIds[cell] !== owner)) continue;
    const pending = [guideCell], distance = new Map([[guideCell, 0]]), parent = new Map<number, number>();
    let target = -1;
    for (let head = 0; head < pending.length && target < 0; head++) {
      const cell = pending[head]!, depth = distance.get(cell)!;
      if (depth >= GUIDANCE_SNAP_RADIUS) continue;
      for (const neighbor of adjacentCells(cell)) {
        if (distance.has(neighbor)) continue;
        distance.set(neighbor, depth + 1);
        parent.set(neighbor, cell);
        if (areaIds[neighbor] !== owner) { target = neighbor; break; }
        pending.push(neighbor);
      }
    }
    if (target < 0) continue;
    const path = [target];
    while (path[path.length - 1] !== guideCell) {
      const next = parent.get(path[path.length - 1]!);
      if (next === undefined) break;
      path.push(next);
    }
    for (let index = 1; index + 1 < path.length; index++) {
      const cell = path[index]!, targetCell = path[index - 1]!;
      if (protectedCells?.[cell] || protectedCells?.[targetCell]) break;
      if (!moveBoundaryCell(areaIds, cell, targetCell, ownerCounts, width, height, wrapX, guidance)) break;
    }
  }
}

export function refineOrganicBoundaries(
  component: Component, areaIds: Int16Array, membership: Uint8Array,
  firstAreaId: number, areaCount: number, width: number, height: number,
  wrapX: boolean, guidance: Uint8Array | undefined, protectedCells: Uint8Array,
  maximumCompactionPasses: number
): void {
  if (guidance) snapBoundariesToGuidance(component, areaIds, membership, firstAreaId, areaCount, width, height, wrapX, guidance, protectedCells);
  const restoredCells: number[] = [], restoredValues: number[] = [];
  if (guidance) for (const cell of component.cells) {
    if (!protectedCells[cell] || guidance[cell]! >= SOURCE_GUIDANCE_LOCK) continue;
    restoredCells.push(cell);
    restoredValues.push(guidance[cell]!);
    guidance[cell] = SOURCE_GUIDANCE_LOCK;
  }
  const constraints = guidance ?? protectedCells;
  try {
    stabilizeOrganicAreas(component, areaIds, membership, firstAreaId, areaCount, width, height, wrapX, constraints, protectedCells);
    relaxOrganicAreaShapes(component, areaIds, membership, firstAreaId, areaCount, width, height, wrapX, constraints, protectedCells);
    if (maximumCompactionPasses > 0) compactOrganicAreaShapes(
      component, areaIds, membership, firstAreaId, areaCount, width, height, wrapX, constraints, protectedCells,
      { maximumPasses: maximumCompactionPasses, growThinExtensions: false, expandElongatedAreas: false }
    );
  } finally {
    if (guidance) for (let index = 0; index < restoredCells.length; index++) {
      guidance[restoredCells[index]!] = restoredValues[index]!;
    }
  }
}
