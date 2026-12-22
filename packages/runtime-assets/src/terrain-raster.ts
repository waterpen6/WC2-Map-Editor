import { createPaddedLandField, type MapDocument } from "@wc2/domain";
import { applyAreaEffectsToRaster } from "@wc2/render-primitives";
import { createCanvas } from "./canvas";

export function createTerrainCanvas(map: MapDocument): HTMLCanvasElement {
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const terrain = createCanvas(gridWidth, gridHeight);
  const context = terrain.getContext("2d");
  if (!context) return terrain;
  const pixels = context.createImageData(gridWidth, gridHeight);
  const field = createPaddedLandField(map);
  for (let index = 0; index < map.areaIds.length; index += 1) {
    const color = field.colors[index]!;
    const offset = index * 4;
    pixels.data[offset] = (color >> 16) & 255;
    pixels.data[offset + 1] = (color >> 8) & 255;
    pixels.data[offset + 2] = color & 255;
    pixels.data[offset + 3] = 255;
  }
  applyAreaEffectsToRaster(pixels, field.areaIds, map.areas);
  context.putImageData(pixels, 0, 0);
  return terrain;
}
