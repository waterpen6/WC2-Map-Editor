import {
  maximumOrganicAreaSize,
  minimumOrganicAreaSize
} from "./organic-area-cleanup";
import {
  createOwnerCounts,
  moveBoundaryCell,
  neighboringCell
} from "./organic-boundary-moves";
import { expandElongatedAreaSides } from "./organic-aspect-expansion";
import { growThinExtensionOwners } from "./organic-protrusion-growth";
import { createThinExtensionWorkspace, findThinExtensionCandidates } from "./organic-thin-extensions";
import type { Component } from "./types";

const DEFAULT_MAXIMUM_COMPACTION_PASSES = 3;
const MAXIMUM_AREA_ASPECT = 3.6;
const MAXIMUM_ASPECT_TRIM_PASSES = 12;

export interface OrganicShapeCompactionOptions {
  maximumPasses?: number;
  minimumOwnerCells?: number | undefined;
  growThinExtensions?: boolean;
  expandElongatedAreas?: boolean;
  ownerCounts?: Int32Array;
  maximumAspectTrimPasses?: number;
  maximumCompactness?: number;
  thinWorkspace?: ReturnType<typeof createThinExtensionWorkspace>;
}

interface NeighborTargetScratch {
  neighbors: Int32Array;
  owners: Int32Array;
  cells: Int32Array;
  contacts: Uint8Array;
}

function createNeighborTargetScratch(): NeighborTargetScratch {
  return {
    neighbors: new Int32Array(4),
    owners: new Int32Array(4),
    cells: new Int32Array(4),
    contacts: new Uint8Array(4)
  };
}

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

function bestAbsorbingNeighbor(
  cell: number,
  owner: number,
  areaIds: Int16Array,
  membership: Uint8Array,
  ownerCounts: Int32Array,
  firstAreaId: number,
  areaCount: number,
  maximumOwnerCells: number,
  width: number,
  height: number,
  wrapX: boolean,
  guidance: Uint8Array | undefined,
  scratch: NeighborTargetScratch
): number {
  const { neighbors, owners: targetOwners, cells: targetCells, contacts: targetContacts } = scratch;
  let targetCount = 0;
  writeDirectNeighbors(cell, width, height, wrapX, neighbors);
  for (const neighbor of neighbors) {
    if (neighbor < 0 || !membership[neighbor]) continue;
    const targetOwner = areaIds[neighbor] ?? -1;
    if (targetOwner === owner
      || targetOwner < firstAreaId
      || targetOwner >= firstAreaId + areaCount
      || (ownerCounts[targetOwner] ?? 0) >= maximumOwnerCells) continue;
    let targetIndex = -1;
    for (let index = 0; index < targetCount; index += 1) {
      if (targetOwners[index] === targetOwner) {
        targetIndex = index;
        break;
      }
    }
    if (targetIndex < 0) {
      targetIndex = targetCount++;
      targetOwners[targetIndex] = targetOwner;
      targetCells[targetIndex] = neighbor;
      targetContacts[targetIndex] = 0;
    }
    targetContacts[targetIndex] = (targetContacts[targetIndex] ?? 0) + 1;
  }

  let bestTargetCell = -1;
  let bestScore = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < targetCount; index += 1) {
    const targetOwner = targetOwners[index] ?? -1;
    const targetCell = targetCells[index] ?? -1;
    const score = (targetContacts[index] ?? 0) * 4096
      - (ownerCounts[targetOwner] ?? 0) * 16
      - (guidance?.[targetCell] ?? 0);
    if (score <= bestScore) continue;
    bestTargetCell = targetCell;
    bestScore = score;
  }
  return bestTargetCell;
}

function trimElongatedAreaEnds(
  component: Component,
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
  protectedCells?: Uint8Array,
  maximumPasses = MAXIMUM_ASPECT_TRIM_PASSES
): void {
  const neighborScratch = createNeighborTargetScratch();
  for (let pass = 0; pass < maximumPasses; pass += 1) {
    const minX = new Int32Array(areaCount).fill(width);
    const minY = new Int32Array(areaCount).fill(height);
    const maxX = new Int32Array(areaCount).fill(-1);
    const maxY = new Int32Array(areaCount).fill(-1);
    for (const cell of component.cells) {
      const ownerIndex = (areaIds[cell] ?? -1) - firstAreaId;
      if (ownerIndex < 0 || ownerIndex >= areaCount) continue;
      const x = cell % width;
      const y = Math.floor(cell / width);
      minX[ownerIndex] = Math.min(minX[ownerIndex] ?? width, x);
      minY[ownerIndex] = Math.min(minY[ownerIndex] ?? height, y);
      maxX[ownerIndex] = Math.max(maxX[ownerIndex] ?? -1, x);
      maxY[ownerIndex] = Math.max(maxY[ownerIndex] ?? -1, y);
    }
    const orientations = new Uint8Array(areaCount);
    for (let ownerIndex = 0; ownerIndex < areaCount; ownerIndex += 1) {
      const boxWidth = (maxX[ownerIndex] ?? -1) - (minX[ownerIndex] ?? width) + 1;
      const boxHeight = (maxY[ownerIndex] ?? -1) - (minY[ownerIndex] ?? height) + 1;
      if (boxWidth <= 0 || boxHeight <= 0) continue;
      const crossesHorizontalSeam = wrapX
        && minX[ownerIndex] === 0
        && maxX[ownerIndex] === width - 1;
      if (boxHeight / boxWidth > MAXIMUM_AREA_ASPECT) orientations[ownerIndex] = 1;
      else if (!crossesHorizontalSeam && boxWidth / boxHeight > MAXIMUM_AREA_ASPECT) {
        orientations[ownerIndex] = 2;
      }
    }
    if (!orientations.some((orientation) => orientation !== 0)) break;

    const candidates = component.cells.filter((cell) => {
      if (protectedCells?.[cell]) return false;
      const ownerIndex = (areaIds[cell] ?? -1) - firstAreaId;
      const orientation = orientations[ownerIndex] ?? 0;
      if (ownerIndex < 0 || ownerIndex >= areaCount || orientation === 0) return false;
      const x = cell % width;
      const y = Math.floor(cell / width);
      return orientation === 1
        ? y === minY[ownerIndex] || y === maxY[ownerIndex]
        : x === minX[ownerIndex] || x === maxX[ownerIndex];
    });
    let moved = 0;
    for (const cell of candidates) {
      const owner = areaIds[cell] ?? -1;
      if (owner < firstAreaId
        || owner >= firstAreaId + areaCount
        || (ownerCounts[owner] ?? 0) <= minimumOwnerCells) continue;
      const targetCell = bestAbsorbingNeighbor(
        cell,
        owner,
        areaIds,
        membership,
        ownerCounts,
        firstAreaId,
        areaCount,
        maximumOwnerCells,
        width,
        height,
        wrapX,
        guidance,
        neighborScratch
      );
      if (targetCell < 0) continue;
      if (moveBoundaryCell(
        areaIds,
        cell,
        targetCell,
        ownerCounts,
        width,
        height,
        wrapX,
        guidance,
        minimumOwnerCells
      )) moved += 1;
    }
    if (moved === 0) break;
  }
}

function growHighCompactnessAreas(
  component: Component,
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
  maximumCompactness: number,
  guidance?: Uint8Array,
  protectedCells?: Uint8Array
): void {
  const neighbors = new Int32Array(4);
  const targetOwners = new Int32Array(4);
  const targetCells = new Int32Array(4);
  const targetContacts = new Uint8Array(4);
  for (let pass = 0; pass < 6; pass += 1) {
    const perimeters = new Int32Array(areaCount);
    for (const cell of component.cells) {
      const owner = areaIds[cell] ?? -1;
      const ownerIndex = owner - firstAreaId;
      if (ownerIndex < 0 || ownerIndex >= areaCount) continue;
      writeDirectNeighbors(cell, width, height, wrapX, neighbors);
      for (const neighbor of neighbors) {
        if (neighbor < 0 || areaIds[neighbor] !== owner) {
          perimeters[ownerIndex] = (perimeters[ownerIndex] ?? 0) + 1;
        }
      }
    }
    const targets = new Uint8Array(areaCount);
    for (let ownerIndex = 0; ownerIndex < areaCount; ownerIndex += 1) {
      const owner = firstAreaId + ownerIndex;
      const size = ownerCounts[owner] ?? 0;
      const perimeter = perimeters[ownerIndex] ?? 0;
      if (size > 0
        && size < maximumOwnerCells
        && perimeter * perimeter / (16 * size) > maximumCompactness) {
        targets[ownerIndex] = 1;
      }
    }
    if (!targets.some((target) => target !== 0)) break;

    let moved = 0;
    const start = pass % 2 === 0 ? 0 : component.cells.length - 1;
    const end = pass % 2 === 0 ? component.cells.length : -1;
    const step = pass % 2 === 0 ? 1 : -1;
    for (let index = start; index !== end; index += step) {
      const cell = component.cells[index]!;
      const donor = areaIds[cell] ?? -1;
      if (donor < firstAreaId
        || donor >= firstAreaId + areaCount
        || protectedCells?.[cell]
        || (ownerCounts[donor] ?? 0) <= minimumOwnerCells) continue;
      writeDirectNeighbors(cell, width, height, wrapX, neighbors);
      let targetCount = 0;
      for (const neighbor of neighbors) {
        if (neighbor < 0 || !membership[neighbor]) continue;
        const targetOwner = areaIds[neighbor] ?? -1;
        const targetIndex = targetOwner - firstAreaId;
        if (targetOwner === donor
          || targetIndex < 0
          || targetIndex >= areaCount
          || !targets[targetIndex]
          || (ownerCounts[targetOwner] ?? 0) >= maximumOwnerCells) continue;
        let listIndex = -1;
        for (let candidate = 0; candidate < targetCount; candidate += 1) {
          if (targetOwners[candidate] === targetOwner) {
            listIndex = candidate;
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
      let bestTarget = -1;
      let bestContacts = 1;
      for (let candidate = 0; candidate < targetCount; candidate += 1) {
        const contacts = targetContacts[candidate] ?? 0;
        if (contacts <= bestContacts) continue;
        bestContacts = contacts;
        bestTarget = targetCells[candidate] ?? -1;
      }
      if (bestTarget < 0 || !moveBoundaryCell(
        areaIds,
        cell,
        bestTarget,
        ownerCounts,
        width,
        height,
        wrapX,
        guidance,
        minimumOwnerCells
      )) continue;
      moved += 1;
    }
    if (moved === 0) break;
  }
}

function shrinkHighCompactnessAreas(
  component: Component,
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
  maximumCompactness: number,
  guidance?: Uint8Array,
  protectedCells?: Uint8Array
): void {
  const neighbors = new Int32Array(4);
  const targetOwners = new Int32Array(4);
  const targetCells = new Int32Array(4);
  const targetContacts = new Uint8Array(4);
  for (let pass = 0; pass < 12; pass += 1) {
    const perimeters = new Int32Array(areaCount);
    for (const cell of component.cells) {
      const owner = areaIds[cell] ?? -1;
      const ownerIndex = owner - firstAreaId;
      if (ownerIndex < 0 || ownerIndex >= areaCount) continue;
      writeDirectNeighbors(cell, width, height, wrapX, neighbors);
      for (const neighbor of neighbors) {
        if (neighbor < 0 || areaIds[neighbor] !== owner) {
          perimeters[ownerIndex] = (perimeters[ownerIndex] ?? 0) + 1;
        }
      }
    }

    let moved = 0;
    const start = pass % 2 === 0 ? 0 : component.cells.length - 1;
    const end = pass % 2 === 0 ? component.cells.length : -1;
    const step = pass % 2 === 0 ? 1 : -1;
    for (let index = start; index !== end; index += step) {
      const cell = component.cells[index]!;
      const owner = areaIds[cell] ?? -1;
      const ownerIndex = owner - firstAreaId;
      const ownerSize = ownerCounts[owner] ?? 0;
      const ownerPerimeter = perimeters[ownerIndex] ?? 0;
      const ownerCompactness = ownerPerimeter * ownerPerimeter / Math.max(1, 16 * ownerSize);
      if (ownerIndex < 0
        || ownerIndex >= areaCount
        || ownerCompactness <= maximumCompactness
        || ownerSize <= minimumOwnerCells
        || protectedCells?.[cell]) continue;

      writeDirectNeighbors(cell, width, height, wrapX, neighbors);
      let sameOwnerContacts = 0;
      let targetCount = 0;
      for (const neighbor of neighbors) {
        if (neighbor < 0 || !membership[neighbor]) continue;
        const targetOwner = areaIds[neighbor] ?? -1;
        if (targetOwner === owner) {
          sameOwnerContacts += 1;
          continue;
        }
        const targetIndex = targetOwner - firstAreaId;
        if (targetIndex < 0
          || targetIndex >= areaCount
          || (ownerCounts[targetOwner] ?? 0) >= maximumOwnerCells) continue;
        let listIndex = -1;
        for (let candidate = 0; candidate < targetCount; candidate += 1) {
          if (targetOwners[candidate] === targetOwner) {
            listIndex = candidate;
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

      const nextOwnerPerimeter = ownerPerimeter + sameOwnerContacts * 2 - 4;
      const nextOwnerCompactness = nextOwnerPerimeter * nextOwnerPerimeter
        / Math.max(1, 16 * (ownerSize - 1));
      if (sameOwnerContacts === 0 || nextOwnerCompactness >= ownerCompactness) continue;

      let bestTargetCell = -1;
      let bestTargetCompactness = Number.POSITIVE_INFINITY;
      for (let candidate = 0; candidate < targetCount; candidate += 1) {
        const targetOwner = targetOwners[candidate] ?? -1;
        const targetIndex = targetOwner - firstAreaId;
        const targetSize = ownerCounts[targetOwner] ?? 0;
        const targetPerimeter = perimeters[targetIndex] ?? 0;
        const targetCompactness = targetPerimeter * targetPerimeter / Math.max(1, 16 * targetSize);
        const nextTargetPerimeter = targetPerimeter + 4 - (targetContacts[candidate] ?? 0) * 2;
        const nextTargetCompactness = nextTargetPerimeter * nextTargetPerimeter
          / Math.max(1, 16 * (targetSize + 1));
        if (nextTargetCompactness > Math.max(maximumCompactness, targetCompactness)
          || nextTargetCompactness >= bestTargetCompactness) continue;
        bestTargetCell = targetCells[candidate] ?? -1;
        bestTargetCompactness = nextTargetCompactness;
      }
      if (bestTargetCell < 0) continue;
      const targetOwner = areaIds[bestTargetCell] ?? -1;
      const targetIndex = targetOwner - firstAreaId;
      const targetPerimeter = perimeters[targetIndex] ?? 0;
      const targetContactCount = targetOwners
        .subarray(0, targetCount)
        .findIndex((candidate) => candidate === targetOwner);
      const targetContactsForMove = targetContactCount >= 0
        ? targetContacts[targetContactCount] ?? 0
        : 0;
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
      perimeters[ownerIndex] = nextOwnerPerimeter;
      perimeters[targetIndex] = targetPerimeter + 4 - targetContactsForMove * 2;
      moved += 1;
    }
    if (moved === 0) break;
  }
}

export function compactOrganicAreaShapes(
  component: Component,
  areaIds: Int16Array,
  membership: Uint8Array,
  firstAreaId: number,
  areaCount: number,
  width: number,
  height: number,
  wrapX: boolean,
  guidance?: Uint8Array,
  protectedCells?: Uint8Array,
  options: OrganicShapeCompactionOptions = {}
): void {
  if (areaCount < 2) return;
  const {
    maximumPasses = DEFAULT_MAXIMUM_COMPACTION_PASSES,
    minimumOwnerCells: minimumOwnerCellsOverride,
    growThinExtensions = true,
    expandElongatedAreas = true,
    ownerCounts: suppliedOwnerCounts,
    maximumAspectTrimPasses = MAXIMUM_ASPECT_TRIM_PASSES,
    maximumCompactness
  } = options;
  const balancedMinimumOwnerCells = minimumOrganicAreaSize(component, areaCount);
  const minimumOwnerCells = Math.max(
    1,
    Math.min(
      balancedMinimumOwnerCells,
      Math.round(minimumOwnerCellsOverride ?? balancedMinimumOwnerCells)
    )
  );
  const maximumOwnerCells = maximumOrganicAreaSize(component, areaCount);
  const ownerCounts = suppliedOwnerCounts
    ?? createOwnerCounts(component, areaIds, firstAreaId + areaCount);
  const neighborScratch = createNeighborTargetScratch();
  const convergenceMoveFloor = component.cells.length >= 400_000
    ? Math.max(4, Math.floor(component.cells.length / 20_000))
    : 0;

  const compactionPasses = Math.max(0, Math.round(maximumPasses));
  const thinWorkspace = compactionPasses > 0
    ? options.thinWorkspace ?? createThinExtensionWorkspace(areaIds.length, component.cells.length) : undefined;
  for (let pass = 0; pass < compactionPasses; pass += 1) {
    const analysis = findThinExtensionCandidates(
      component,
      areaIds,
      membership,
      firstAreaId,
      areaCount,
      width,
      height,
      wrapX,
      protectedCells,
      thinWorkspace
    );
    let moved = 0;
    for (const cell of analysis.pruneCells) {
      const owner = areaIds[cell] ?? -1;
      if (owner < firstAreaId
        || owner >= firstAreaId + areaCount
        || protectedCells?.[cell]
        || (ownerCounts[owner] ?? 0) <= minimumOwnerCells) continue;
      const targetCell = bestAbsorbingNeighbor(
        cell,
        owner,
        areaIds,
        membership,
        ownerCounts,
        firstAreaId,
        areaCount,
        maximumOwnerCells,
        width,
        height,
        wrapX,
        guidance,
        neighborScratch
      );
      if (targetCell < 0) continue;
      if (moveBoundaryCell(
        areaIds,
        cell,
        targetCell,
        ownerCounts,
        width,
        height,
        wrapX,
        guidance,
        minimumOwnerCells
      )) moved += 1;
    }
    if (growThinExtensions) {
      const remaining = moved === 0 ? analysis : findThinExtensionCandidates(
        component,
        areaIds,
        membership,
        firstAreaId,
        areaCount,
        width,
        height,
        wrapX,
        protectedCells,
        thinWorkspace
      );
      moved += growThinExtensionOwners(
        component,
        remaining.thinCells,
        areaIds,
        membership,
        ownerCounts,
        firstAreaId,
        areaCount,
        minimumOwnerCells,
        maximumOwnerCells,
        width,
        height,
        wrapX,
        guidance,
        protectedCells
      );
    }
    if (moved === 0 || (convergenceMoveFloor > 0 && pass >= 1 && moved < convergenceMoveFloor)) break;
  }
  if (maximumCompactness !== undefined) {
    growHighCompactnessAreas(
      component,
      areaIds,
      membership,
      ownerCounts,
      firstAreaId,
      areaCount,
      minimumOwnerCells,
      maximumOwnerCells,
      width,
      height,
      wrapX,
      maximumCompactness,
      guidance,
      protectedCells
    );
    shrinkHighCompactnessAreas(
      component,
      areaIds,
      membership,
      ownerCounts,
      firstAreaId,
      areaCount,
      minimumOwnerCells,
      maximumOwnerCells,
      width,
      height,
      wrapX,
      maximumCompactness,
      guidance,
      protectedCells
    );
  }
  if (expandElongatedAreas) {
    expandElongatedAreaSides(
      component,
      areaIds,
      membership,
      ownerCounts,
      firstAreaId,
      areaCount,
      minimumOwnerCells,
      maximumOwnerCells,
      width,
      height,
      wrapX,
      guidance,
      protectedCells
    );
  }
  trimElongatedAreaEnds(
    component,
    areaIds,
    membership,
    ownerCounts,
    firstAreaId,
    areaCount,
    minimumOwnerCells,
    maximumOwnerCells,
    width,
    height,
    wrapX,
    guidance,
    protectedCells,
    Math.max(0, Math.round(maximumAspectTrimPasses))
  );
}
