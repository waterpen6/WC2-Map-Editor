import type { TerrainColorMode } from "@wc2/domain";
import { inferSeaSources } from "./terrain-classification";
import { repairTerrainInk } from "./terrain-line-repair";
import type { Rgb } from "./types";

export const LAND_TERRAIN_SOURCE = 0;
export const SEA_TERRAIN_SOURCE = 1;
const MINIMUM_EDGE_BAND_RUN = 12;

export interface TerrainCoverage {
  land: number;
  sea: number;
  valid: number;
}

function neighborIndex(x: number, y: number, width: number, height: number, wrapX: boolean): number {
  if (y < 0 || y >= height) return -1;
  if (x < 0 || x >= width) {
    if (!wrapX) return -1;
    x = (x + width) % width;
  }
  return y * width + x;
}

function removeIsolatedNoise(source: Int32Array, width: number, height: number, wrapX: boolean): Int32Array {
  const result = source.slice();
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const current = source[index] ?? -1;
      if (current < 0) continue;
      let same = 0;
      let opposite = 0;
      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          if (offsetX === 0 && offsetY === 0) continue;
          const candidateIndex = neighborIndex(x + offsetX, y + offsetY, width, height, wrapX);
          if (candidateIndex < 0) continue;
          const candidate = source[candidateIndex] ?? -1;
          if (candidate === current) same += 1;
          else if (candidate >= 0) opposite += 1;
        }
      }
      if (opposite >= 6 && same <= 2) result[index] = current === LAND_TERRAIN_SOURCE
        ? SEA_TERRAIN_SOURCE
        : LAND_TERRAIN_SOURCE;
    }
  }
  return result;
}

function collapseThinEdgeBands(
  source: Int32Array,
  width: number,
  height: number,
  wrapX: boolean
): Int32Array {
  const result = source.slice();
  const collapseLine = (
    length: number,
    edgeAt: (position: number) => number,
    inwardAt: (position: number) => number
  ): void => {
    let start = 0;
    while (start < length) {
      const edgeTerrain = source[edgeAt(start)] ?? -1;
      const inwardTerrain = source[inwardAt(start)] ?? -1;
      if (edgeTerrain < 0 || inwardTerrain < 0 || edgeTerrain === inwardTerrain) {
        start += 1;
        continue;
      }
      let end = start + 1;
      while (end < length
        && source[edgeAt(end)] === edgeTerrain
        && source[inwardAt(end)] === inwardTerrain) end += 1;
      if (end - start >= MINIMUM_EDGE_BAND_RUN) {
        for (let position = start; position < end; position += 1) {
          result[edgeAt(position)] = inwardTerrain;
        }
      }
      start = end;
    }
  };

  if (height > 1) {
    collapseLine(width, (x) => x, (x) => width + x);
    const bottomRow = (height - 1) * width;
    const inwardRow = (height - 2) * width;
    collapseLine(width, (x) => bottomRow + x, (x) => inwardRow + x);
  }
  if (!wrapX && width > 1 && height > 2) {
    collapseLine(height - 2, (row) => (row + 1) * width, (row) => (row + 1) * width + 1);
    collapseLine(
      height - 2,
      (row) => (row + 2) * width - 1,
      (row) => (row + 2) * width - 2
    );
  }
  return result;
}

export function buildTerrainMask(
  sourceIds: Int32Array,
  palette: Rgb[],
  width: number,
  height: number,
  wrapX: boolean,
  colorMode: TerrainColorMode = "auto"
): Int32Array {
  const seaSources = inferSeaSources(sourceIds, palette, width, height, colorMode, wrapX);
  const terrain = new Int32Array(sourceIds.length);
  for (let index = 0; index < sourceIds.length; index += 1) {
    const source = sourceIds[index] ?? -1;
    terrain[index] = source < 0
      ? -1
      : seaSources.has(source) ? SEA_TERRAIN_SOURCE : LAND_TERRAIN_SOURCE;
  }
  return collapseThinEdgeBands(
    removeIsolatedNoise(repairTerrainInk(
      sourceIds, palette, terrain, width, height, wrapX, LAND_TERRAIN_SOURCE, SEA_TERRAIN_SOURCE
    ), width, height, wrapX),
    width,
    height,
    wrapX
  );
}

export function terrainCoverage(terrain: Int32Array): TerrainCoverage {
  let land = 0;
  let sea = 0;
  for (const source of terrain) {
    if (source === LAND_TERRAIN_SOURCE) land += 1;
    else if (source === SEA_TERRAIN_SOURCE) sea += 1;
  }
  return { land, sea, valid: land + sea };
}
