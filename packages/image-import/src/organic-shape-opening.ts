import { neighboringCell } from "./organic-boundary-moves";
import type { Component } from "./types";

export function createOrganicProtrusionWorkspace(cellCount: number, componentCellCount: number) {
  return {
    distances: new Uint16Array(cellCount),
    coverage: new Uint16Array(cellCount),
    thin: new Uint8Array(cellCount),
    bodyLabels: new Int32Array(cellCount),
    queue: new Int32Array(componentCellCount),
    frontier: new Int32Array(componentCellCount)
  };
}

export type OrganicProtrusionWorkspace = ReturnType<typeof createOrganicProtrusionWorkspace>;

function writeNeighbors(cell: number, width: number, height: number, wrapX: boolean, result: Int32Array): void {
  const x = cell % width, y = Math.floor(cell / width);
  if (x > 0 && x + 1 < width && y > 0 && y + 1 < height) {
    result[0] = cell - 1; result[1] = cell + 1;
    result[2] = cell - width; result[3] = cell + width;
    result[4] = cell - width - 1; result[5] = cell - width + 1;
    result[6] = cell + width - 1; result[7] = cell + width + 1;
    return;
  }
  result[0] = neighboringCell(x - 1, y, width, height, wrapX);
  result[1] = neighboringCell(x + 1, y, width, height, wrapX);
  result[2] = neighboringCell(x, y - 1, width, height, wrapX);
  result[3] = neighboringCell(x, y + 1, width, height, wrapX);
  result[4] = neighboringCell(x - 1, y - 1, width, height, wrapX);
  result[5] = neighboringCell(x + 1, y - 1, width, height, wrapX);
  result[6] = neighboringCell(x - 1, y + 1, width, height, wrapX);
  result[7] = neighboringCell(x + 1, y + 1, width, height, wrapX);
}

 
export function markOrganicThinBranches(
  component: Component, areaIds: Int16Array, membership: Uint8Array,
  areaCount: number, width: number, height: number, wrapX: boolean,
  protectedCells: Uint8Array, workspace: OrganicProtrusionWorkspace
): Uint16Array {
  const { distances, coverage, thin, queue } = workspace;
  const neighbors = new Int32Array(8);
  const coreDepths = new Uint16Array(areaCount);
  for (const cell of component.cells) {
    distances[cell] = 0;
    coverage[cell] = 0;
    thin[cell] = 0;
  }
  let head = 0, tail = 0;
  for (const cell of component.cells) {
    const owner = areaIds[cell]!;
    writeNeighbors(cell, width, height, wrapX, neighbors);
    for (const candidate of neighbors) {
      if (candidate >= 0 && membership[candidate] && areaIds[candidate] === owner) continue;
      distances[cell] = 1;
      queue[tail++] = cell;
      break;
    }
  }
  
  while (head < tail) {
    const cell = queue[head++]!;
    const owner = areaIds[cell]!;
    const depth = distances[cell]!;
    coreDepths[owner] = Math.max(coreDepths[owner]!, depth);
    writeNeighbors(cell, width, height, wrapX, neighbors);
    for (const candidate of neighbors) {
      if (candidate < 0 || !membership[candidate] || distances[candidate] || areaIds[candidate] !== owner) continue;
      distances[candidate] = Math.min(0xffff, depth + 1);
      queue[tail++] = candidate;
    }
  }
  for (let owner = 0; owner < areaCount; owner++) {
    const maximum = coreDepths[owner]!;
    coreDepths[owner] = Math.min(maximum, Math.max(2, Math.ceil(maximum * 0.45)));
  }

  head = tail = 0;
  for (const cell of component.cells) {
    const depth = coreDepths[areaIds[cell]!]!;
    if (distances[cell]! < depth && !protectedCells[cell]) continue;
    coverage[cell] = depth;
    queue[tail++] = cell;
  }
  
  while (head < tail) {
    const cell = queue[head++]!;
    if (coverage[cell]! <= 1) continue;
    const owner = areaIds[cell]!;
    writeNeighbors(cell, width, height, wrapX, neighbors);
    for (const candidate of neighbors) {
      if (candidate < 0 || !membership[candidate] || coverage[candidate] || areaIds[candidate] !== owner) continue;
      coverage[candidate] = coverage[cell]! - 1;
      queue[tail++] = candidate;
    }
  }

  head = tail = 0;
  for (const cell of component.cells) {
    distances[cell] = coverage[cell] ? 1 : 0;
    if (coverage[cell]) queue[tail++] = cell;
    else thin[cell] = 1;
  }
  
  while (head < tail) {
    const cell = queue[head++]!;
    const owner = areaIds[cell]!;
    writeNeighbors(cell, width, height, wrapX, neighbors);
    for (let index = 0; index < 4; index++) {
      const candidate = neighbors[index]!;
      if (candidate < 0 || !membership[candidate] || distances[candidate] || areaIds[candidate] !== owner) continue;
      distances[candidate] = Math.min(0xffff, distances[cell]! + 1);
      queue[tail++] = candidate;
    }
  }
  return coreDepths;
}
