import { areaVisualTerrain, type MapDocument, type Point, type Rect } from "@wc2/domain";
import type { BoundaryVisitor } from "./map-boundaries";

const ISO_LEVEL = 128;

interface CoastField {
  values: Uint8Array;
  width: number;
  startX: number;
  startY: number;
}

interface CoastEdges {
  top: Point;
  right: Point;
  bottom: Point;
  left: Point;
}

export function visitMarchingSquaresCoastline(
  map: MapDocument,
  visitor: BoundaryVisitor,
  startCellX: number,
  startCellY: number,
  endCellX: number,
  endCellY: number
): void {
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  if (gridWidth < 2 || gridHeight < 2) return;
  const squareStartX = Math.max(0, Math.floor(startCellX) - 1);
  const squareStartY = Math.max(0, Math.floor(startCellY) - 1);
  const squareEndX = Math.min(gridWidth - 1, Math.ceil(endCellX));
  const squareEndY = Math.min(gridHeight - 1, Math.ceil(endCellY));
  if (squareStartX >= squareEndX || squareStartY >= squareEndY) return;

  visitCoastField(map, visitor, squareStartX, squareStartY, squareEndX, squareEndY, false);
}

export function visitClosedMarchingSquaresCoastline(map: MapDocument, visitor: BoundaryVisitor, cellBounds?: Rect): void {
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  if (gridWidth < 1 || gridHeight < 1) return;
  visitCoastField(map, visitor,
    Math.max(-1, Math.floor(cellBounds?.x ?? -1)),
    Math.max(-1, Math.floor(cellBounds?.y ?? -1)),
    Math.min(gridWidth, Math.ceil(cellBounds ? cellBounds.x + cellBounds.width : gridWidth)),
    Math.min(gridHeight, Math.ceil(cellBounds ? cellBounds.y + cellBounds.height : gridHeight)),
    true);
}

function visitCoastField(
  map: MapDocument,
  visitor: BoundaryVisitor,
  squareStartX: number,
  squareStartY: number,
  squareEndX: number,
  squareEndY: number,
  outsideIsSea: boolean
): void {
  const field = createCoastField(map, squareStartX, squareStartY, squareEndX, squareEndY, outsideIsSea);
  for (let y = squareStartY; y < squareEndY; y += 1) {
    for (let x = squareStartX; x < squareEndX; x += 1) {
      visitSquare(map.gridSize, field, x, y, visitor);
    }
  }
}

function createCoastField(
  map: MapDocument,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  outsideIsSea: boolean
): CoastField {
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const width = endX - startX + 1;
  const height = endY - startY + 1;
  const horizontal = new Uint8Array(width * (height + 2));
  let maximumAreaId = -1;
  for (const area of Object.values(map.areas)) maximumAreaId = Math.max(maximumAreaId, area.id);
  const terrain = new Uint8Array(maximumAreaId + 1);
  for (const area of Object.values(map.areas)) terrain[area.id] = areaVisualTerrain(area) === "land" ? 1 : 0;
  const landAt = (x: number, y: number): number => {
    if (outsideIsSea && (x < 0 || x >= gridWidth || y < 0 || y >= gridHeight)) return 0;
    const sourceX = Math.max(0, Math.min(gridWidth - 1, x));
    const sourceY = Math.max(0, Math.min(gridHeight - 1, y));
    const areaId = map.areaIds[sourceY * gridWidth + sourceX] ?? -1;
    return areaId >= 0 ? terrain[areaId] ?? 0 : 0;
  };

  for (let localY = 0; localY < height + 2; localY += 1) {
    const y = startY + localY - 1;
    for (let localX = 0; localX < width; localX += 1) {
      const x = startX + localX;
      horizontal[localY * width + localX] = landAt(x - 1, y) + 6 * landAt(x, y) + landAt(x + 1, y);
    }
  }

  const values = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const sum = horizontal[y * width + x]! + 6 * horizontal[(y + 1) * width + x]! + horizontal[(y + 2) * width + x]!;
      values[y * width + x] = Math.round(sum * 255 / 64);
    }
  }
  return { values, width, startX, startY };
}

function visitSquare(
  gridSize: number,
  field: CoastField,
  x: number,
  y: number,
  visitor: BoundaryVisitor
): void {
  const localX = x - field.startX;
  const localY = y - field.startY;
  const topLeft = field.values[localY * field.width + localX]!;
  const topRight = field.values[localY * field.width + localX + 1]!;
  const bottomLeft = field.values[(localY + 1) * field.width + localX]!;
  const bottomRight = field.values[(localY + 1) * field.width + localX + 1]!;
  const state = (topLeft >= ISO_LEVEL ? 1 : 0) |
    (topRight >= ISO_LEVEL ? 2 : 0) |
    (bottomRight >= ISO_LEVEL ? 4 : 0) |
    (bottomLeft >= ISO_LEVEL ? 8 : 0);
  if (state === 0 || state === 15) return;
  const edges = createEdges(gridSize, x, y, topLeft, topRight, bottomRight, bottomLeft);
  const centerIsLand = (topLeft + topRight + bottomRight + bottomLeft) * 0.25 >= ISO_LEVEL;
  const segment = (start: Point, end: Point): void => visitor(start.x, start.y, end.x, end.y, "coast");

  switch (state) {
    case 1: segment(edges.left, edges.top); break;
    case 2: segment(edges.top, edges.right); break;
    case 3: segment(edges.left, edges.right); break;
    case 4: segment(edges.right, edges.bottom); break;
    case 5:
      if (centerIsLand) {
        segment(edges.top, edges.right);
        segment(edges.bottom, edges.left);
      } else {
        segment(edges.left, edges.top);
        segment(edges.right, edges.bottom);
      }
      break;
    case 6: segment(edges.top, edges.bottom); break;
    case 7: segment(edges.left, edges.bottom); break;
    case 8: segment(edges.bottom, edges.left); break;
    case 9: segment(edges.bottom, edges.top); break;
    case 10:
      if (centerIsLand) {
        segment(edges.left, edges.top);
        segment(edges.right, edges.bottom);
      } else {
        segment(edges.top, edges.right);
        segment(edges.bottom, edges.left);
      }
      break;
    case 11: segment(edges.bottom, edges.right); break;
    case 12: segment(edges.right, edges.left); break;
    case 13: segment(edges.right, edges.top); break;
    case 14: segment(edges.top, edges.left); break;
  }
}

function createEdges(
  gridSize: number,
  x: number,
  y: number,
  topLeft: number,
  topRight: number,
  bottomRight: number,
  bottomLeft: number
): CoastEdges {
  const originX = (x + 0.5) * gridSize;
  const originY = (y + 0.5) * gridSize;
  return {
    top: { x: originX + interpolate(topLeft, topRight) * gridSize, y: originY },
    right: { x: originX + gridSize, y: originY + interpolate(topRight, bottomRight) * gridSize },
    bottom: { x: originX + interpolate(bottomLeft, bottomRight) * gridSize, y: originY + gridSize },
    left: { x: originX, y: originY + interpolate(topLeft, bottomLeft) * gridSize }
  };
}

function interpolate(start: number, end: number): number {
  if (start === end) return 0.5;
  return Math.max(0, Math.min(1, (ISO_LEVEL - start) / (end - start)));
}
