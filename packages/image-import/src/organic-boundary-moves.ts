import type { Component } from "./types";

export const SOURCE_GUIDANCE_LOCK = 160;

export function neighboringCell(
  x: number,
  y: number,
  width: number,
  height: number,
  wrapX: boolean
): number {
  if (y < 0 || y >= height) return -1;
  let resolvedX = x;
  if (wrapX && (resolvedX < 0 || resolvedX >= width)) resolvedX = (resolvedX + width) % width;
  if (resolvedX < 0 || resolvedX >= width) return -1;
  return y * width + resolvedX;
}

function canRemoveBoundaryCell(
  areaIds: Int16Array,
  cell: number,
  owner: number,
  ownerCounts: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  minimumOwnerCells: number
): boolean {
  if ((ownerCounts[owner] ?? 0) <= minimumOwnerCells) return false;
  const x = cell % width;
  const y = Math.floor(cell / width);
  let ownerMask = 0;
  if (areaIds[neighboringCell(x - 1, y - 1, width, height, wrapX)] === owner) ownerMask |= 1 << 0;
  if (areaIds[neighboringCell(x, y - 1, width, height, wrapX)] === owner) ownerMask |= 1 << 1;
  if (areaIds[neighboringCell(x + 1, y - 1, width, height, wrapX)] === owner) ownerMask |= 1 << 2;
  if (areaIds[neighboringCell(x + 1, y, width, height, wrapX)] === owner) ownerMask |= 1 << 3;
  if (areaIds[neighboringCell(x + 1, y + 1, width, height, wrapX)] === owner) ownerMask |= 1 << 4;
  if (areaIds[neighboringCell(x, y + 1, width, height, wrapX)] === owner) ownerMask |= 1 << 5;
  if (areaIds[neighboringCell(x - 1, y + 1, width, height, wrapX)] === owner) ownerMask |= 1 << 6;
  if (areaIds[neighboringCell(x - 1, y, width, height, wrapX)] === owner) ownerMask |= 1 << 7;

  const directMask = ownerMask & 0xaa;
  if (directMask === 0) return false;
  if ((directMask & (directMask - 1)) === 0) return true;

  let reached = directMask & -directMask;
  while (true) {
    const adjacent = (
      (reached << 1)
      | (reached >>> 1)
      | (reached >>> 7)
      | ((reached & 1) << 7)
    ) & ownerMask & 0xff;
    const expanded = reached | adjacent;
    if (expanded === reached) break;
    reached = expanded;
  }
  return (reached & directMask) === directMask;
}

export function createOwnerCounts(
  component: Component,
  areaIds: Int16Array,
  length: number
): Int32Array {
  const counts = new Int32Array(length);
  for (const cell of component.cells) {
    const owner = areaIds[cell] ?? -1;
    if (owner >= 0) counts[owner] = (counts[owner] ?? 0) + 1;
  }
  return counts;
}

export function moveBoundaryCell(
  areaIds: Int16Array,
  cell: number,
  targetCell: number,
  ownerCounts: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  guidance?: Uint8Array,
  minimumOwnerCells = 1,
  respectGuidance = true
): boolean {
  const owner = areaIds[cell] ?? -1;
  const targetOwner = areaIds[targetCell] ?? -1;
  if (owner < 0 || targetOwner < 0 || owner === targetOwner) return false;
  const x = cell % width, targetX = targetCell % width;
  const dx = Math.abs(x - targetX);
  const dy = Math.abs(Math.floor(cell / width) - Math.floor(targetCell / width));
  if ((wrapX ? Math.min(dx, width - dx) : dx) + dy !== 1) return false;
  if (respectGuidance
    && Math.max(guidance?.[cell] ?? 0, guidance?.[targetCell] ?? 0) >= SOURCE_GUIDANCE_LOCK) return false;
  if (!canRemoveBoundaryCell(
    areaIds,
    cell,
    owner,
    ownerCounts,
    width,
    height,
    wrapX,
    minimumOwnerCells
  )) return false;
  areaIds[cell] = targetOwner;
  ownerCounts[owner] = (ownerCounts[owner] ?? 0) - 1;
  ownerCounts[targetOwner] = (ownerCounts[targetOwner] ?? 0) + 1;
  return true;
}
