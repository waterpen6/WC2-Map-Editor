import {
  createOwnerCounts,
  moveBoundaryCell,
  neighboringCell,
  SOURCE_GUIDANCE_LOCK
} from "./organic-boundary-moves";
import type { Component } from "./types";

const MINIMUM_BALANCED_AREA_RATIO = 0.68;
const MAXIMUM_BALANCED_AREA_RATIO = 1.5;
const MAXIMUM_BALANCE_PASSES = 48;

function fillDirectNeighbors(
  cell: number,
  membership: Uint8Array,
  width: number,
  height: number,
  wrapX: boolean,
  neighbors: Int32Array
): number {
  const x = cell % width;
  const y = Math.floor(cell / width);
  let count = 0;
  let candidate = neighboringCell(x - 1, y, width, height, wrapX);
  if (candidate >= 0 && membership[candidate]) neighbors[count++] = candidate;
  candidate = neighboringCell(x + 1, y, width, height, wrapX);
  if (candidate >= 0 && membership[candidate]) neighbors[count++] = candidate;
  candidate = neighboringCell(x, y - 1, width, height, wrapX);
  if (candidate >= 0 && membership[candidate]) neighbors[count++] = candidate;
  candidate = neighboringCell(x, y + 1, width, height, wrapX);
  if (candidate >= 0 && membership[candidate]) neighbors[count++] = candidate;
  return count;
}

function directOwnerNeighborCount(
  areaIds: Int16Array,
  cell: number,
  owner: number,
  membership: Uint8Array,
  width: number,
  height: number,
  wrapX: boolean
): number {
  const x = cell % width;
  const y = Math.floor(cell / width);
  let matching = 0;
  let candidate = neighboringCell(x - 1, y, width, height, wrapX);
  if (candidate >= 0 && membership[candidate] && areaIds[candidate] === owner) matching += 1;
  candidate = neighboringCell(x + 1, y, width, height, wrapX);
  if (candidate >= 0 && membership[candidate] && areaIds[candidate] === owner) matching += 1;
  candidate = neighboringCell(x, y - 1, width, height, wrapX);
  if (candidate >= 0 && membership[candidate] && areaIds[candidate] === owner) matching += 1;
  candidate = neighboringCell(x, y + 1, width, height, wrapX);
  if (candidate >= 0 && membership[candidate] && areaIds[candidate] === owner) matching += 1;
  return matching;
}

export function minimumOrganicAreaSize(component: Component, areaCount: number): number {
  const averageAreaSize = component.cells.length / Math.max(1, areaCount);
  if (averageAreaSize < 4) return 1;
  return Math.max(2, Math.floor(averageAreaSize * 0.6));
}

export function maximumOrganicAreaSize(component: Component, areaCount: number): number {
  const averageAreaSize = component.cells.length / Math.max(1, areaCount);
  if (averageAreaSize < 4) return component.cells.length;
  return Math.max(
    minimumOrganicAreaSize(component, areaCount) + 1,
    Math.ceil(averageAreaSize * MAXIMUM_BALANCED_AREA_RATIO)
  );
}

function removeBoundarySpecks(
  component: Component,
  areaIds: Int16Array,
  membership: Uint8Array,
  firstAreaId: number,
  areaCount: number,
  minimumAreaSize: number,
  ownerCounts: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  guidance?: Uint8Array
): void {
  const neighbors = new Int32Array(4);
  for (let pass = 0; pass < 3; pass += 1) {
    let moved = 0;
    for (const cell of component.cells) {
      const owner = areaIds[cell] ?? -1;
      if (owner < 0
        || (ownerCounts[owner] ?? 0) <= minimumAreaSize
        || (guidance?.[cell] ?? 0) >= SOURCE_GUIDANCE_LOCK) continue;
      const neighborCount = fillDirectNeighbors(cell, membership, width, height, wrapX, neighbors);
      let sameOwnerCount = 0;
      let targetCell = -1;
      let targetCount = 0;
      for (let index = 0; index < neighborCount; index += 1) {
        const candidate = neighbors[index]!;
        const candidateOwner = areaIds[candidate] ?? -1;
        if (candidateOwner === owner) {
          sameOwnerCount += 1;
          continue;
        }
        let matching = 0;
        for (let otherIndex = 0; otherIndex < neighborCount; otherIndex += 1) {
          if (areaIds[neighbors[otherIndex]!] === candidateOwner) matching += 1;
        }
        if (matching > targetCount) {
          targetCount = matching;
          targetCell = candidate;
        }
      }
      const x = cell % width;
      const y = Math.floor(cell / width);
      const sameLeft = areaIds[neighboringCell(x - 1, y, width, height, wrapX)] === owner;
      const sameRight = areaIds[neighboringCell(x + 1, y, width, height, wrapX)] === owner;
      const sameTop = areaIds[neighboringCell(x, y - 1, width, height, wrapX)] === owner;
      const sameBottom = areaIds[neighboringCell(x, y + 1, width, height, wrapX)] === owner;
      const convexCorner = sameOwnerCount === 2
        && !(sameLeft && sameRight)
        && !(sameTop && sameBottom);
      if ((sameOwnerCount > 1 && !convexCorner) || targetCount < 2 || targetCell < 0) continue;
      if (moveBoundaryCell(
        areaIds,
        cell,
        targetCell,
        ownerCounts,
        width,
        height,
        wrapX,
        guidance,
        minimumAreaSize
      )) moved += 1;
    }
    if (moved === 0) break;
  }
}

function growUndersizedAreas(
  component: Component,
  areaIds: Int16Array,
  membership: Uint8Array,
  firstAreaId: number,
  areaCount: number,
  minimumAreaSize: number,
  ownerCounts: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  guidance?: Uint8Array,
  protectedCells?: Uint8Array
): void {
  if (minimumAreaSize <= 1) return;
  const cellsByOwner = Array.from({ length: areaCount }, () => [] as number[]);
  for (const cell of component.cells) {
    const ownerIndex = (areaIds[cell] ?? -1) - firstAreaId;
    if (ownerIndex >= 0 && ownerIndex < areaCount) cellsByOwner[ownerIndex]!.push(cell);
  }
  const neighbors = new Int32Array(4);
  for (let ownerIndex = 0; ownerIndex < areaCount; ownerIndex += 1) {
    const owner = firstAreaId + ownerIndex;
    const ownedCells = cellsByOwner[ownerIndex]!;
    while ((ownerCounts[owner] ?? 0) < minimumAreaSize) {
      let bestCandidate = -1;
      let bestTarget = -1;
      let bestScore = Number.NEGATIVE_INFINITY;
      for (const target of ownedCells) {
        if (areaIds[target] !== owner) continue;
        const neighborCount = fillDirectNeighbors(target, membership, width, height, wrapX, neighbors);
        for (let index = 0; index < neighborCount; index += 1) {
          const candidate = neighbors[index]!;
          const donor = areaIds[candidate] ?? -1;
          if (donor < 0
            || donor === owner
            || protectedCells?.[candidate]
            || (ownerCounts[donor] ?? 0) <= minimumAreaSize) continue;
          const contact = directOwnerNeighborCount(
            areaIds,
            candidate,
            owner,
            membership,
            width,
            height,
            wrapX
          );
          
          if (contact < 2) continue;
          const score = contact * 1024 + Math.min(ownerCounts[donor] ?? 0, 1023)
            - (guidance?.[candidate] ?? 0);
          if (score <= bestScore) continue;
          bestCandidate = candidate;
          bestTarget = target;
          bestScore = score;
        }
      }
      if (bestCandidate < 0 || !moveBoundaryCell(
        areaIds,
        bestCandidate,
        bestTarget,
        ownerCounts,
        width,
        height,
        wrapX,
        guidance,
        minimumAreaSize,
        false
      )) break;
      ownedCells.push(bestCandidate);
    }
  }
}

function balanceOrganicAreaSizes(
  component: Component,
  areaIds: Int16Array,
  membership: Uint8Array,
  firstAreaId: number,
  areaCount: number,
  minimumAreaSize: number,
  ownerCounts: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  guidance?: Uint8Array,
  protectedCells?: Uint8Array
): void {
  if (areaCount < 2) return;
  const averageAreaSize = component.cells.length / areaCount;
  if (averageAreaSize < 4) return;
  const balancedMinimum = Math.max(
    minimumAreaSize,
    Math.floor(averageAreaSize * MINIMUM_BALANCED_AREA_RATIO)
  );
  const balancedMaximum = maximumOrganicAreaSize(component, areaCount);
  const neighbors = new Int32Array(4);
  const activeCells: number[] = [];
  const activeMask = new Uint8Array(areaIds.length);
  const addActiveCell = (cell: number): void => {
    if (cell < 0 || !membership[cell] || activeMask[cell]) return;
    activeMask[cell] = 1;
    activeCells.push(cell);
  };
  for (const cell of component.cells) {
    const owner = areaIds[cell] ?? -1;
    const neighborCount = fillDirectNeighbors(cell, membership, width, height, wrapX, neighbors);
    for (let index = 0; index < neighborCount; index += 1) {
      if (areaIds[neighbors[index]!] === owner) continue;
      addActiveCell(cell);
      break;
    }
  }

  for (let pass = 0; pass < MAXIMUM_BALANCE_PASSES; pass += 1) {
    let moved = 0;
    const passLength = activeCells.length;
    for (let step = 0; step < passLength; step += 1) {
      const cell = activeCells[pass % 2 === 0 ? step : passLength - step - 1]!;
      const donor = areaIds[cell] ?? -1;
      if (donor < firstAreaId
        || donor >= firstAreaId + areaCount
        || protectedCells?.[cell]) continue;
      const donorSize = ownerCounts[donor] ?? 0;
      if (donorSize <= minimumAreaSize) continue;
      const neighborCount = fillDirectNeighbors(cell, membership, width, height, wrapX, neighbors);
      let bestTargetCell = -1;
      let bestTargetSize = 0;
      let bestScore = Number.NEGATIVE_INFINITY;
      for (let index = 0; index < neighborCount; index += 1) {
        const targetCell = neighbors[index]!;
        const targetOwner = areaIds[targetCell] ?? -1;
        if (targetOwner < firstAreaId || targetOwner >= firstAreaId + areaCount || targetOwner === donor) continue;
        const targetSize = ownerCounts[targetOwner] ?? 0;
        const deficit = Math.max(0, balancedMinimum - targetSize);
        const excess = Math.max(0, donorSize - balancedMaximum);
        const difference = donorSize - targetSize;
        if (deficit === 0 && excess === 0) continue;
        if (deficit === 0 && targetSize >= balancedMaximum) continue;
        const contact = directOwnerNeighborCount(
          areaIds,
          cell,
          targetOwner,
          membership,
          width,
          height,
          wrapX
        );
        if (contact < 2) continue;
        const score = deficit * 4096
          + excess * 2048
          + difference * 32
          + contact * 16
          - (guidance?.[cell] ?? 0);
        if (score <= bestScore) continue;
        bestTargetCell = targetCell;
        bestTargetSize = targetSize;
        bestScore = score;
      }
      if (bestTargetCell < 0) continue;
      if (!moveBoundaryCell(
        areaIds,
        cell,
        bestTargetCell,
        ownerCounts,
        width,
        height,
        wrapX,
        guidance,
        minimumAreaSize,
        bestTargetSize >= balancedMinimum
      )) continue;
      moved += 1;
      let updatedCount = fillDirectNeighbors(cell, membership, width, height, wrapX, neighbors);
      for (let index = 0; index < updatedCount; index += 1) addActiveCell(neighbors[index]!);
      updatedCount = fillDirectNeighbors(bestTargetCell, membership, width, height, wrapX, neighbors);
      for (let index = 0; index < updatedCount; index += 1) addActiveCell(neighbors[index]!);
    }
    if (moved === 0) break;
  }
}

export function stabilizeOrganicAreas(
  component: Component,
  areaIds: Int16Array,
  membership: Uint8Array,
  firstAreaId: number,
  areaCount: number,
  width: number,
  height: number,
  wrapX: boolean,
  guidance?: Uint8Array,
  protectedCells?: Uint8Array
): void {
  const minimumAreaSize = minimumOrganicAreaSize(component, areaCount);
  const ownerCounts = createOwnerCounts(component, areaIds, firstAreaId + areaCount);
  removeBoundarySpecks(
    component,
    areaIds,
    membership,
    firstAreaId,
    areaCount,
    minimumAreaSize,
    ownerCounts,
    width,
    height,
    wrapX,
    guidance
  );
  growUndersizedAreas(
    component,
    areaIds,
    membership,
    firstAreaId,
    areaCount,
    minimumAreaSize,
    ownerCounts,
    width,
    height,
    wrapX,
    guidance,
    protectedCells
  );
  balanceOrganicAreaSizes(
    component,
    areaIds,
    membership,
    firstAreaId,
    areaCount,
    minimumAreaSize,
    ownerCounts,
    width,
    height,
    wrapX,
    guidance,
    protectedCells
  );
}
