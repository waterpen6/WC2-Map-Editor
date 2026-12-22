import { neighboringCell } from "./organic-boundary-moves";
import type { Component } from "./types";

const MAXIMUM_THIN_COMPONENT_SPAN = 5;

export interface OrganicThinExtensionCandidates {
  pruneCells: number[];
  thinCells: number[];
}

interface ThinExtensionAnalysisOptions {
  coreRadius?: number;
  thinComponentsOnly?: boolean;
}

export function createThinExtensionWorkspace(cellCount: number, componentCellCount: number) {
  return {
    coverage: new Uint16Array(cellCount),
    distances: new Uint16Array(cellCount),
    thinCellMask: new Uint8Array(cellCount),
    thinVisited: new Uint8Array(cellCount),
    queue: new Int32Array(componentCellCount)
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

function isPlacementCore(
  cell: number,
  owner: number,
  areaIds: Int16Array,
  membership: Uint8Array,
  width: number,
  height: number,
  wrapX: boolean,
  radius: number
): boolean {
  const centerX = cell % width;
  const centerY = Math.floor(cell / width);
  if (centerY < radius || centerY + radius >= height) return false;
  if (radius === 1 && centerX > 0 && centerX + 1 < width) {
    for (let row = cell - width; row <= cell + width; row += width) {
      if (areaIds[row - 1] !== owner || areaIds[row] !== owner || areaIds[row + 1] !== owner
        || !membership[row - 1] || !membership[row] || !membership[row + 1]) return false;
    }
    return true;
  }
  for (let offsetY = -radius; offsetY <= radius; offsetY += 1) {
    for (let offsetX = -radius; offsetX <= radius; offsetX += 1) {
      const candidate = neighboringCell(
        centerX + offsetX,
        centerY + offsetY,
        width,
        height,
        wrapX
      );
      if (candidate < 0 || !membership[candidate] || areaIds[candidate] !== owner) return false;
    }
  }
  return true;
}

export function findThinExtensionCandidates(
  component: Component,
  areaIds: Int16Array,
  membership: Uint8Array,
  firstAreaId: number,
  areaCount: number,
  width: number,
  height: number,
  wrapX: boolean,
  protectedCells?: Uint8Array,
  workspace = createThinExtensionWorkspace(areaIds.length, component.cells.length),
  options: ThinExtensionAnalysisOptions = {}
): OrganicThinExtensionCandidates {
  const { coreRadius = 1, thinComponentsOnly = false } = options;
  const { coverage, distances, thinCellMask, thinVisited, queue } = workspace;
  
  for (const cell of component.cells) {
    coverage[cell] = 0;
    distances[cell] = 0;
    thinCellMask[cell] = 0;
    thinVisited[cell] = 0;
  }
  const hasCore = new Uint8Array(areaCount);
  const shapeCounts = new Int32Array(areaCount);
  const sumX = new Float64Array(areaCount);
  const sumY = new Float64Array(areaCount);
  for (const cell of component.cells) {
    const owner = areaIds[cell] ?? -1;
    const ownerIndex = owner - firstAreaId;
    if (ownerIndex < 0 || ownerIndex >= areaCount) continue;
    const x = cell % width;
    const y = Math.floor(cell / width);
    shapeCounts[ownerIndex] = (shapeCounts[ownerIndex] ?? 0) + 1;
    sumX[ownerIndex] = (sumX[ownerIndex] ?? 0) + x;
    sumY[ownerIndex] = (sumY[ownerIndex] ?? 0) + y;
    if (!isPlacementCore(cell, owner, areaIds, membership, width, height, wrapX, coreRadius)) continue;
    hasCore[ownerIndex] = 1;
    for (let offsetY = -coreRadius; offsetY <= coreRadius; offsetY += 1) {
      for (let offsetX = -coreRadius; offsetX <= coreRadius; offsetX += 1) {
        const candidate = neighboringCell(x + offsetX, y + offsetY, width, height, wrapX);
        if (candidate >= 0) coverage[candidate] = ownerIndex + 1;
      }
    }
  }

  const neighbors = new Int32Array(4);
  let head = 0;
  let tail = 0;
  for (const cell of thinComponentsOnly ? [] : component.cells) {
    const ownerIndex = (areaIds[cell] ?? -1) - firstAreaId;
    if (ownerIndex < 0
      || ownerIndex >= areaCount
      || coverage[cell] !== ownerIndex + 1
      || !hasCore[ownerIndex]) continue;
    distances[cell] = 1;
    queue[tail++] = cell;
  }
  while (head < tail) {
    const cell = queue[head++]!;
    const owner = areaIds[cell] ?? -1;
    const nextDistance = Math.min(0xffff, (distances[cell] ?? 0) + 1);
    writeDirectNeighbors(cell, width, height, wrapX, neighbors);
    for (const candidate of neighbors) {
      if (candidate < 0
        || distances[candidate]
        || !membership[candidate]
        || areaIds[candidate] !== owner) continue;
      distances[candidate] = nextDistance;
      queue[tail++] = candidate;
    }
  }

  const thinCells: number[] = [];
  const longOwners = new Uint8Array(areaCount);
  const thinQueue = queue;
  for (const start of component.cells) {
    const owner = areaIds[start] ?? -1;
    const ownerIndex = owner - firstAreaId;
    if (ownerIndex < 0
      || ownerIndex >= areaCount
      || !hasCore[ownerIndex]
      || coverage[start] === ownerIndex + 1
      || thinVisited[start]) continue;
    let thinHead = 0;
    let thinTail = 0;
    const referenceX = start % width;
    let minX = Infinity;
    let minY = height;
    let maxX = -Infinity;
    let maxY = -1;
    thinVisited[start] = 1;
    thinQueue[thinTail++] = start;
    while (thinHead < thinTail) {
      const cell = thinQueue[thinHead++]!;
      const rawX = cell % width;
      const deltaX = rawX - referenceX;
      const x = wrapX ? deltaX - Math.round(deltaX / width) * width : rawX;
      const y = Math.floor(cell / width);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      writeDirectNeighbors(cell, width, height, wrapX, neighbors);
      for (const candidate of neighbors) {
        if (candidate < 0
          || thinVisited[candidate]
          || !membership[candidate]
          || areaIds[candidate] !== owner
          || coverage[candidate] === ownerIndex + 1) continue;
        thinVisited[candidate] = 1;
        thinQueue[thinTail++] = candidate;
      }
    }
    const span = Math.max(maxX - minX + 1, maxY - minY + 1);
    if (span <= MAXIMUM_THIN_COMPONENT_SPAN) continue;
    longOwners[ownerIndex] = 1;
    for (let index = 0; index < thinTail; index += 1) {
      const cell = thinQueue[index]!;
      if (protectedCells?.[cell]) continue;
      thinCellMask[cell] = 1;
      thinCells.push(cell);
    }
  }

  if (thinComponentsOnly) return { pruneCells: thinCells, thinCells };
  const pruneCells = thinCells.slice();
  const pruneCellMask = thinCellMask;
  for (const cell of component.cells) {
    const owner = areaIds[cell] ?? -1;
    const ownerIndex = owner - firstAreaId;
    if (ownerIndex < 0
      || ownerIndex >= areaCount
      || !longOwners[ownerIndex]
      || protectedCells?.[cell]
      || pruneCellMask[cell]) continue;
    writeDirectNeighbors(cell, width, height, wrapX, neighbors);
    let touchesOtherOwner = false;
    for (const candidate of neighbors) {
      if (candidate >= 0 && membership[candidate] && areaIds[candidate] !== owner) {
        touchesOtherOwner = true;
        break;
      }
    }
    if (!touchesOtherOwner) continue;
    pruneCellMask[cell] = 1;
    pruneCells.push(cell);
  }

  const radialPriorities = pruneCells.length > areaIds.length / 32
    ? new Float64Array(areaIds.length) : new Map<number, number>();
  for (const cell of pruneCells) {
    const ownerIndex = (areaIds[cell] ?? -1) - firstAreaId;
    const count = Math.max(1, shapeCounts[ownerIndex] ?? 0);
    const x = cell % width;
    const y = Math.floor(cell / width);
    const deltaX = wrapX ? 0 : x - (sumX[ownerIndex] ?? 0) / count;
    const deltaY = y - (sumY[ownerIndex] ?? 0) / count;
    const priority = deltaX * deltaX + deltaY * deltaY;
    if (radialPriorities instanceof Map) radialPriorities.set(cell, priority);
    else radialPriorities[cell] = priority;
  }
  const comparePriority = (left: number, right: number): number => {
    const distanceDifference = (distances[right] ?? 0) - (distances[left] ?? 0);
    if (distanceDifference !== 0) return distanceDifference;
    const radialDifference = radialPriorities instanceof Map
      ? (radialPriorities.get(right) ?? 0) - (radialPriorities.get(left) ?? 0)
      : (radialPriorities[right] ?? 0) - (radialPriorities[left] ?? 0);
    return radialDifference || right - left;
  };
  thinCells.sort(comparePriority);
  pruneCells.sort(comparePriority);
  return { pruneCells, thinCells };
}
