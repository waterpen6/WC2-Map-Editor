import { createPaddedLandField, type MapDocument, type Rect } from "@wc2/domain";

const MAX_SOURCE_PIXELS = 512 * 1024;
const MAX_SOURCE_EDGE = 2048;

export interface AreaEffectRegion {
  bounds: Rect;
  width: number;
  height: number;
  step: number;
  key: string;
}

 
export function areaEffectRegion(map: MapDocument, visible: Rect, zoom: number, budgetScale = 1): AreaEffectRegion {
  const grid = map.gridSize;
  const left = Math.max(0, Math.min(map.width - grid, Math.floor(visible.x / grid) * grid));
  const top = Math.max(0, Math.min(map.height - grid, Math.floor(visible.y / grid) * grid));
  const right = Math.max(left + grid, Math.min(map.width, Math.ceil((visible.x + visible.width) / grid) * grid));
  const bottom = Math.max(top + grid, Math.min(map.height, Math.ceil((visible.y + visible.height) / grid) * grid));
  let step = grid;
  
  while (true) {
    const width = Math.ceil((right - left) / step) + 18;
    const height = Math.ceil((bottom - top) / step) + 18;
    if (width <= MAX_SOURCE_EDGE && height <= MAX_SOURCE_EDGE && width * height <= MAX_SOURCE_PIXELS * budgetScale
      && step * zoom >= 0.5) break;
    step *= 2;
  }
  const x = Math.max(0, Math.floor(left / step) * step - step * 8);
  const y = Math.max(0, Math.floor(top / step) * step - step * 8);
  const width = Math.max(1, Math.ceil((Math.min(map.width, right + step * 8) - x) / step));
  const height = Math.max(1, Math.ceil((Math.min(map.height, bottom + step * 8) - y) / step));
  const bounds = { x, y, width: width * step, height: height * step };
  return { bounds, width, height, step, key: `${x}:${y}:${width}:${height}:${step}` };
}

export function createAreaEffectSource(map: MapDocument, region: AreaEffectRegion): {
  canvas: HTMLCanvasElement;
  areaIds: Int16Array;
} {
  const { width, height, step, bounds } = region;
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const sampled = new Int16Array(width * height);
  const columns = Int32Array.from({ length: width }, (_, x) =>
    Math.min(gridWidth - 1, Math.floor((bounds.x + (x + 0.5) * step) / map.gridSize)));
  for (let y = 0; y < height; y++) {
    const row = Math.min(gridHeight - 1, Math.floor((bounds.y + (y + 0.5) * step) / map.gridSize)) * gridWidth;
    for (let x = 0; x < width; x++) sampled[y * width + x] = map.areaIds[row + columns[x]!]!;
  }
  const field = createPaddedLandField({ ...map, width, height, gridSize: 1, areaIds: sampled,
    wrapX: map.wrapX && bounds.x === 0 && bounds.width >= map.width });
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Cannot allocate area effect source");
  
  context.fillStyle = map.style.landColor;
  context.fillRect(0, 0, width, height);
  return { canvas, areaIds: field.areaIds };
}
