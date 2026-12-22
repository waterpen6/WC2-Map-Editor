import { moveBoundaryCell, neighboringCell } from "./organic-boundary-moves";
import type { Component } from "./types";

const MAXIMUM_AREA_ASPECT = 3.6;
const MAXIMUM_EXPANSION_PASSES = 4;
const CENTRAL_SPAN_MARGIN_RATIO = 0.18;

interface OwnerShapes {
  minX: Int32Array;
  minY: Int32Array;
  maxX: Int32Array;
  maxY: Int32Array;
  orientations: Uint8Array;
}

function measureOwnerShapes(
  component: Component,
  areaIds: Int16Array,
  firstAreaId: number,
  areaCount: number,
  width: number,
  height: number,
  wrapX: boolean
): OwnerShapes {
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
  return { minX, minY, maxX, maxY, orientations };
}

function directNeighbors(
  cell: number,
  width: number,
  height: number,
  wrapX: boolean
): readonly number[] {
  const x = cell % width;
  const y = Math.floor(cell / width);
  return [
    neighboringCell(x - 1, y, width, height, wrapX),
    neighboringCell(x + 1, y, width, height, wrapX),
    neighboringCell(x, y - 1, width, height, wrapX),
    neighboringCell(x, y + 1, width, height, wrapX)
  ];
}

function expansionBudgets(
  shapes: OwnerShapes,
  ownerCounts: Int32Array,
  firstAreaId: number,
  maximumOwnerCells: number
): Int32Array {
  const budgets = new Int32Array(shapes.orientations.length);
  for (let ownerIndex = 0; ownerIndex < shapes.orientations.length; ownerIndex += 1) {
    const orientation = shapes.orientations[ownerIndex] ?? 0;
    if (orientation === 0) continue;
    const boxWidth = (shapes.maxX[ownerIndex] ?? -1) - (shapes.minX[ownerIndex] ?? 0) + 1;
    const boxHeight = (shapes.maxY[ownerIndex] ?? -1) - (shapes.minY[ownerIndex] ?? 0) + 1;
    const major = orientation === 1 ? boxHeight : boxWidth;
    const minor = orientation === 1 ? boxWidth : boxHeight;
    const missingLayers = Math.max(1, Math.ceil(major / MAXIMUM_AREA_ASPECT) - minor);
    const margin = Math.floor(major * CENTRAL_SPAN_MARGIN_RATIO);
    const centralSpan = Math.max(3, major - margin * 2);
    const owner = firstAreaId + ownerIndex;
    budgets[ownerIndex] = Math.min(
      Math.max(0, maximumOwnerCells - (ownerCounts[owner] ?? 0)),
      missingLayers * centralSpan
    );
  }
  return budgets;
}

function isMinorSideCandidate(
  x: number,
  y: number,
  targetCell: number,
  width: number,
  ownerIndex: number,
  shapes: OwnerShapes
): boolean {
  const orientation = shapes.orientations[ownerIndex] ?? 0;
  if (orientation === 0) return false;
  const targetX = targetCell % width;
  const targetY = Math.floor(targetCell / width);
  if (orientation === 1) {
    const major = (shapes.maxY[ownerIndex] ?? -1) - (shapes.minY[ownerIndex] ?? 0) + 1;
    const margin = Math.floor(major * CENTRAL_SPAN_MARGIN_RATIO);
    return y >= (shapes.minY[ownerIndex] ?? 0) + margin
      && y <= (shapes.maxY[ownerIndex] ?? -1) - margin
      && targetY === y;
  }
  const major = (shapes.maxX[ownerIndex] ?? -1) - (shapes.minX[ownerIndex] ?? 0) + 1;
  const margin = Math.floor(major * CENTRAL_SPAN_MARGIN_RATIO);
  return x >= (shapes.minX[ownerIndex] ?? 0) + margin
    && x <= (shapes.maxX[ownerIndex] ?? -1) - margin
    && targetX === x;
}

export function expandElongatedAreaSides(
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
  protectedCells?: Uint8Array
): void {
  for (let pass = 0; pass < MAXIMUM_EXPANSION_PASSES; pass += 1) {
    const shapes = measureOwnerShapes(
      component,
      areaIds,
      firstAreaId,
      areaCount,
      width,
      height,
      wrapX
    );
    const budgets = expansionBudgets(shapes, ownerCounts, firstAreaId, maximumOwnerCells);
    if (!budgets.some((budget) => budget > 0)) break;
    let moved = 0;
    for (const cell of component.cells) {
      const donor = areaIds[cell] ?? -1;
      if (donor < firstAreaId
        || donor >= firstAreaId + areaCount
        || protectedCells?.[cell]
        || (ownerCounts[donor] ?? 0) <= minimumOwnerCells) continue;
      const x = cell % width;
      const y = Math.floor(cell / width);
      for (const targetCell of directNeighbors(cell, width, height, wrapX)) {
        if (targetCell < 0 || !membership[targetCell]) continue;
        const targetOwner = areaIds[targetCell] ?? -1;
        const targetIndex = targetOwner - firstAreaId;
        if (targetOwner === donor
          || targetIndex < 0
          || targetIndex >= areaCount
          || (budgets[targetIndex] ?? 0) <= 0
          || !isMinorSideCandidate(x, y, targetCell, width, targetIndex, shapes)) continue;
        if (!moveBoundaryCell(
          areaIds,
          cell,
          targetCell,
          ownerCounts,
          width,
          height,
          wrapX,
          guidance,
          minimumOwnerCells
        )) continue;
        budgets[targetIndex] = (budgets[targetIndex] ?? 0) - 1;
        moved += 1;
        break;
      }
    }
    if (moved === 0) break;
  }
}
