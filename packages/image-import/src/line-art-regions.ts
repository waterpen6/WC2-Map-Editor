import { labelTerrainRegions, projectRegionSources, MINIMUM_SOURCE_REGION_PIXELS } from "./high-resolution-regions";
import { LAND_TERRAIN_SOURCE, SEA_TERRAIN_SOURCE } from "./terrain-mask";
import { MAX_IMAGE_COLOR_TOLERANCE } from '@wc2/domain';

export interface LineArtRegions {
  sources: Int32Array;
  terrainIds: Int32Array;
  unrepresentedRegions: number;
}

 
export function detectLineArtRegions(
  image: ImageData, validSources: Int32Array | undefined, gridWidth: number, gridHeight: number,
  wrapX: boolean, transparentThreshold: number, colorTolerance: number
): LineArtRegions | null {
  const { width, height, data } = image;
  const brightness = new Uint8Array(width * height);
  const histogram = new Uint32Array(256);
  let opaque = 0;
  let neutral = 0;
  for (let cell = 0; cell < brightness.length; cell++) {
    const offset = cell * 4;
    if (data[offset + 3]! <= transparentThreshold) continue;
    const r = data[offset]!;
    const g = data[offset + 1]!;
    const b = data[offset + 2]!;
    const value = Math.round((r + g + b) / 3);
    brightness[cell] = value;
    histogram[value] = histogram[value]! + 1;
    opaque++;
    if (Math.max(r, g, b) - Math.min(r, g, b) <= 16) neutral++;
  }
  if (!opaque || neutral < opaque * 0.98) return null;
  let background = 224;
  for (let value = 225; value < 256; value++) {
    if (histogram[value]! > histogram[background]!) background = value;
  }
  const inkThreshold = background - Math.max(12, Math.min(MAX_IMAGE_COLOR_TOLERANCE, colorTolerance));
  let paper = 0;
  for (let value = Math.ceil(inkThreshold); value < 256; value++) paper += histogram[value]!;
  if (paper < opaque * 0.8) return null;

  const boundary = new Uint8Array(brightness.length);
  let ink = 0;
  let thickInk = 0;
  for (let cell = 0; cell < boundary.length; cell++) {
    if (data[cell * 4 + 3]! <= transparentThreshold) boundary[cell] = 1;
    else if (brightness[cell]! < inkThreshold) {
      boundary[cell] = 1;
      ink++;
    }
  }
  if (ink < Math.max(8, opaque * 0.001)) return null;
  
  for (let y = 3; y + 3 < height; y++) {
    for (let x = 3; x + 3 < width; x++) {
      const cell = y * width + x;
      if (data[cell * 4 + 3]! > transparentThreshold && boundary[cell] && boundary[cell - 3] && boundary[cell + 3]
        && boundary[cell - width * 3] && boundary[cell + width * 3]) thickInk++;
    }
  }
  if (thickInk > ink * 0.12) return null;

  const terrainIds = validSources
    ? Int32Array.from(validSources, source => source < 0 ? -1 : LAND_TERRAIN_SOURCE)
    : new Int32Array(gridWidth * gridHeight);
  if (!validSources) {
    for (let y = 0; y < gridHeight; y++) {
      const sy = Math.max(0, Math.min(height - 1, Math.round((y + .5) * height / gridHeight - .5)));
      for (let x = 0; x < gridWidth; x++) {
        const sx = Math.max(0, Math.min(width - 1, Math.round((x + .5) * width / gridWidth - .5)));
        terrainIds[y * gridWidth + x] = data[(sy * width + sx) * 4 + 3]! <= transparentThreshold ? -1 : LAND_TERRAIN_SOURCE;
      }
    }
  }
  const gridX = Int32Array.from({ length: width }, (_, x) => Math.min(gridWidth - 1, Math.floor(x * gridWidth / width)));
  const gridY = Int32Array.from({ length: height }, (_, y) => Math.min(gridHeight - 1, Math.floor(y * gridHeight / height)));
  
  const regions = labelTerrainRegions(boundary, terrainIds, width, height, gridWidth, false, gridX, gridY);
  const edgeRegions = new Set<number>();
  for (let x = 0; x < width; x++) {
    edgeRegions.add(regions.labels[x]!);
    edgeRegions.add(regions.labels[(height - 1) * width + x]!);
  }
  for (let y = 0; y < height; y++) {
    edgeRegions.add(regions.labels[y * width]!);
    edgeRegions.add(regions.labels[y * width + width - 1]!);
  }
  let exterior = -1;
  for (const label of edgeRegions) {
    if (label >= 0 && (exterior < 0 || regions.sizes[label]! > regions.sizes[exterior]!)) exterior = label;
  }
  if (exterior < 0 || regions.sizes[exterior]! < opaque * 0.1) return null;
  const minimumRegionPixels = Math.max(MINIMUM_SOURCE_REGION_PIXELS, width * height / (gridWidth * gridHeight));
  let enclosedCount = 0;
  let enclosedPixels = 0;
  for (let label = 0; label < regions.sizes.length; label++) {
    if (edgeRegions.has(label) || regions.sizes[label]! < minimumRegionPixels) continue;
    enclosedCount++;
    enclosedPixels += regions.sizes[label]!;
  }
  if (enclosedCount < 2 || enclosedPixels < opaque * 0.01) return null;

  const sources = projectRegionSources(regions, width, height, terrainIds, gridWidth, gridHeight, wrapX);
  const represented = new Uint8Array(regions.sizes.length);
  for (let cell = 0; cell < sources.length; cell++) {
    const label = sources[cell]! - 1;
    if (label < 0) continue;
    if (label < represented.length) represented[label] = 1;
    terrainIds[cell] = label === exterior ? SEA_TERRAIN_SOURCE : LAND_TERRAIN_SOURCE;
  }
  let unrepresentedRegions = 0;
  for (let label = 0; label < regions.sizes.length; label++) {
    if (!represented[label] && regions.sizes[label]! >= MINIMUM_SOURCE_REGION_PIXELS) unrepresentedRegions++;
  }
  return { sources, terrainIds, unrepresentedRegions };
}
