import { moveBoundaryCell, neighboringCell } from "./organic-boundary-moves";
import type { Component } from "./types";

function writeDirectNeighbors(
  cell: number,
  width: number,
  height: number,
  wrapX: boolean,
  neighbors: Int32Array
): void {
  const x = cell % width;
  const y = Math.floor(cell / width);
  neighbors[0] = neighboringCell(x - 1, y, width, height, wrapX);
  neighbors[1] = neighboringCell(x + 1, y, width, height, wrapX);
  neighbors[2] = neighboringCell(x, y - 1, width, height, wrapX);
  neighbors[3] = neighboringCell(x, y + 1, width, height, wrapX);
}

export function growThinExtensionOwners(
  component: Component,
  thinExtensionCells: readonly number[],
  areaIds: Int16Array,
  membership: Uint8Array,
  ownerCounts: Int32Array,
  firstAreaId: number,
  areaCount: number,
  minimumOwnerCells: number,
  maximumOwnerCells: number,
  width: number,
  height: number,
  wrapX: boolean,
  guidance?: Uint8Array,
  protectedCells?: Uint8Array
): number {
  const budgets = new Int32Array(areaCount);
  const thinOwners = new Uint16Array(areaIds.length);
  for (const cell of thinExtensionCells) {
    const ownerIndex = (areaIds[cell] ?? -1) - firstAreaId;
    if (ownerIndex >= 0 && ownerIndex < areaCount) {
      budgets[ownerIndex] = (budgets[ownerIndex] ?? 0) + 1;
      thinOwners[cell] = ownerIndex + 1;
    }
  }
  for (let ownerIndex = 0; ownerIndex < areaCount; ownerIndex += 1) {
    const owner = firstAreaId + ownerIndex;
    budgets[ownerIndex] = Math.min(
      (budgets[ownerIndex] ?? 0) * 2,
      Math.max(0, maximumOwnerCells - (ownerCounts[owner] ?? 0))
    );
  }

  let moved = 0;
  const neighbors = new Int32Array(4);
  const targetOwners = new Int32Array(4);
  const targetCells = new Int32Array(4);
  const targetContacts = new Uint8Array(4);
  for (const cell of component.cells) {
    const donor = areaIds[cell] ?? -1;
    if (donor < firstAreaId
      || donor >= firstAreaId + areaCount
      || protectedCells?.[cell]
      || (ownerCounts[donor] ?? 0) <= minimumOwnerCells) continue;
    let targetCount = 0;
    writeDirectNeighbors(cell, width, height, wrapX, neighbors);
    for (const neighbor of neighbors) {
      if (neighbor < 0 || !membership[neighbor]) continue;
      const targetOwner = areaIds[neighbor] ?? -1;
      const targetIndex = targetOwner - firstAreaId;
      if (targetOwner === donor
        || targetIndex < 0
        || targetIndex >= areaCount
        || thinOwners[neighbor] !== targetIndex + 1
        || (budgets[targetIndex] ?? 0) <= 0
        || (ownerCounts[targetOwner] ?? 0) >= maximumOwnerCells) continue;
      let listIndex = -1;
      for (let index = 0; index < targetCount; index += 1) {
        if (targetOwners[index] === targetOwner) {
          listIndex = index;
          break;
        }
      }
      if (listIndex < 0) {
        listIndex = targetCount++;
        targetOwners[listIndex] = targetOwner;
        targetCells[listIndex] = neighbor;
        targetContacts[listIndex] = 0;
      }
      targetContacts[listIndex] = (targetContacts[listIndex] ?? 0) + 1;
    }

    let bestTargetCell = -1;
    let bestTargetIndex = -1;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < targetCount; index += 1) {
      const targetOwner = targetOwners[index] ?? -1;
      const targetIndex = targetOwner - firstAreaId;
      const score = (targetContacts[index] ?? 0) * 4096
        + (budgets[targetIndex] ?? 0) * 16
        - (ownerCounts[targetOwner] ?? 0);
      if (score <= bestScore) continue;
      bestTargetCell = targetCells[index] ?? -1;
      bestTargetIndex = targetIndex;
      bestScore = score;
    }
    if (bestTargetCell < 0 || bestTargetIndex < 0) continue;
    if (!moveBoundaryCell(
      areaIds,
      cell,
      bestTargetCell,
      ownerCounts,
      width,
      height,
      wrapX,
      guidance,
      minimumOwnerCells
    )) continue;
    budgets[bestTargetIndex] = (budgets[bestTargetIndex] ?? 0) - 1;
    moved += 1;
  }
  return moved;
}
