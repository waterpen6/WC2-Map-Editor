import type { Point } from "./types";

export const MIN_SPLIT_AREA_CELLS = 16;

export function minimumSplitAreaCells(sourceCells: number): number {
  return Math.max(MIN_SPLIT_AREA_CELLS, Math.min(128, Math.ceil(sourceCells * 0.08)));
}

export function shouldAutoCloseSplitStroke(points: readonly Point[], gridSize: number): boolean {
  if (points.length < 3) return false;
  const first = points[0]!;
  const last = points.at(-1)!;
  let length = 0;
  let signedArea = 0;
  let minX = first.x;
  let minY = first.y;
  let maxX = first.x;
  let maxY = first.y;
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]!;
    const next = points[(index + 1) % points.length]!;
    if (index + 1 < points.length) length += Math.hypot(next.x - current.x, next.y - current.y);
    signedArea += current.x * next.y - next.x * current.y;
    minX = Math.min(minX, current.x);
    minY = Math.min(minY, current.y);
    maxX = Math.max(maxX, current.x);
    maxY = Math.max(maxY, current.y);
  }
  const closingDistance = Math.hypot(last.x - first.x, last.y - first.y);
  if (length < gridSize * 3 || closingDistance > Math.max(gridSize * 2, length * 0.5)) return false;
  const area = Math.abs(signedArea) * 0.5;
  const boundsArea = (maxX - minX) * (maxY - minY);
  return area >= gridSize * gridSize * 1.5 && boundsArea > 0 && area / boundsArea >= 0.08;
}
