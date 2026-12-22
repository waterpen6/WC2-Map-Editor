import { createOwnerCounts, moveBoundaryCell, neighboringCell } from "./organic-boundary-moves";
import { maximumOrganicAreaSize, minimumOrganicAreaSize } from "./organic-area-cleanup";
import type { Component } from "./types";

function wrappedOffset(x: number, reference: number, width: number, wrapX: boolean): number {
  const delta = x - reference;
  return wrapX ? delta - Math.round(delta / width) * width : delta;
}

 
export function protectOrganicPlacementCores(
  component: Component, areaIds: Int16Array, membership: Uint8Array,
  areaCount: number, width: number, height: number, wrapX: boolean, protectedCells: Uint8Array
): void {
  const bestSize = new Uint32Array(areaCount), bestCell = new Int32Array(areaCount).fill(-1);
  let minY = height, maxY = -1, minX = width, maxX = -1;
  for (const cell of component.cells) {
    minY = Math.min(minY, Math.floor(cell / width));
    maxY = Math.max(maxY, Math.floor(cell / width));
    minX = Math.min(minX, cell % width);
    maxX = Math.max(maxX, cell % width);
  }
  const crossesSeam = wrapX && minX === 0 && maxX === width - 1;
  const startX = crossesSeam ? 0 : minX, endX = crossesSeam ? width * 2 - 1 : maxX;
  const scanWidth = endX - startX + 1;
  let above = new Uint32Array(scanWidth + 1), current = new Uint32Array(scanWidth + 1);
  for (let y = minY; y <= maxY; y++) {
    let left = -1, upperLeft = -1;
    current[0] = 0;
    for (let x = startX; x <= endX; x++) {
      const cell = y * width + x % width, column = x - startX;
      const id = membership[cell] ? areaIds[cell]! : -1;
      const upper = y > minY && membership[cell - width] ? areaIds[cell - width]! : -1;
      const size = id < 0 ? 0 : left === id && upper === id && upperLeft === id
        ? Math.min(width - 1, current[column]!, above[column]!, above[column + 1]!) + 1 : 1;
      current[column + 1] = size;
      if (id >= 0 && size > bestSize[id]!) { bestSize[id] = size; bestCell[id] = cell; }
      left = id;
      upperLeft = upper;
    }
    [above, current] = [current, above];
  }
  const desiredSide = Math.max(3, Math.min(9, Math.floor(Math.sqrt(component.cells.length / areaCount) * 0.5)));
  for (let id = 0; id < areaCount; id++) {
    const end = bestCell[id]!;
    if (end < 0) continue;
    const side = Math.min(bestSize[id]!, desiredSide);
    const inset = Math.floor((bestSize[id]! - side) / 2);
    const endX = end % width - inset, endY = Math.floor(end / width) - inset;
    for (let dy = 0; dy < side; dy++) for (let dx = 0; dx < side; dx++) {
      const x = (endX - dx + width) % width;
      protectedCells[(endY - dy) * width + x] = 255;
    }
  }
}

export function relaxOrganicAreaShapes(
  component: Component, areaIds: Int16Array, membership: Uint8Array,
  firstAreaId: number, areaCount: number, width: number, height: number,
  wrapX: boolean, guidance?: Uint8Array, protectedCells?: Uint8Array
): void {
  if (areaCount < 2) return;
  const length = firstAreaId + areaCount;
  const counts = createOwnerCounts(component, areaIds, length);
  const referenceX = new Int32Array(length).fill(-1);
  const sumX = new Float64Array(length), sumY = new Float64Array(length);
  const average = component.cells.length / areaCount;
  const minimum = minimumOrganicAreaSize(component, areaCount), maximum = maximumOrganicAreaSize(component, areaCount);
  for (const cell of component.cells) {
    const id = areaIds[cell]!, x = cell % width;
    if (referenceX[id] === -1) referenceX[id] = x;
    sumX[id] = sumX[id]! + wrappedOffset(x, referenceX[id]!, width, wrapX);
    sumY[id] = sumY[id]! + Math.floor(cell / width);
  }
  const neighbors = new Int32Array(4);
  const radialCost = (x: number, y: number, id: number): number => {
    const dx = wrappedOffset(x, referenceX[id]!, width, wrapX) - sumX[id]! / counts[id]!;
    const dy = y - sumY[id]! / counts[id]!;
    return (dx * dx + dy * dy) / average;
  };
  for (let pass = 0; pass < 4; pass++) {
    let moved = 0;
    for (let index = 0; index < component.cells.length; index++) {
      const cell = component.cells[pass % 2 ? component.cells.length - 1 - index : index]!;
      if (protectedCells?.[cell]) continue;
      const owner = areaIds[cell]!;
      if (counts[owner]! <= minimum) continue;
      const x = cell % width, y = Math.floor(cell / width);
      neighbors[0] = neighboringCell(x - 1, y, width, height, wrapX);
      neighbors[1] = neighboringCell(x + 1, y, width, height, wrapX);
      neighbors[2] = neighboringCell(x, y - 1, width, height, wrapX);
      neighbors[3] = neighboringCell(x, y + 1, width, height, wrapX);
      let ownerContacts = 0;
      for (const neighbor of neighbors) if (areaIds[neighbor] === owner) ownerContacts++;
      if (ownerContacts === 4) continue;
      const ownerCost = radialCost(x, y, owner);
      let bestCell = -1, bestChange = -0.04;
      for (const candidate of neighbors) {
        if (candidate < 0 || !membership[candidate]) continue;
        const target = areaIds[candidate]!;
        if (target === owner || counts[target]! >= maximum) continue;
        let contacts = 0;
        for (const neighbor of neighbors) if (areaIds[neighbor] === target) contacts++;
        const change = radialCost(x, y, target) - ownerCost
          + (ownerContacts - contacts) * 0.45
          + (counts[target]! - counts[owner]! + 1) / average;
        if (change < bestChange) { bestChange = change; bestCell = candidate; }
      }
      if (bestCell < 0) continue;
      const target = areaIds[bestCell]!;
      if (!moveBoundaryCell(areaIds, cell, bestCell, counts, width, height, wrapX, guidance, minimum)) continue;
      sumX[owner] = sumX[owner]! - wrappedOffset(x, referenceX[owner]!, width, wrapX);
      sumY[owner] = sumY[owner]! - y;
      sumX[target] = sumX[target]! + wrappedOffset(x, referenceX[target]!, width, wrapX);
      sumY[target] = sumY[target]! + y;
      moved++;
    }
    if (!moved) break;
  }
}
