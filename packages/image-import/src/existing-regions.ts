import { MAX_NATIVE_AREA_ID } from "@wc2/domain";
import { buildMaskSourceIds } from "./mask-colors";
import { buildBoundaryLineStrengths } from "./partition-guidance";
import { connectedComponents } from "./regions";
import { SEA_TERRAIN_SOURCE } from "./terrain-mask";
import type { Component, RgbSource } from "./types";

const DOMINANT_COLOR_COVERAGE = 0.96;
const MAX_DOMINANT_COLOR_RATIO = 0.01;
const MAXIMUM_LINE_COMPONENT_FILL_RATIO = 0.72;

export function detectExistingRegionSources(
  colors: RgbSource,
  terrainIds: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  transparentThreshold: number,
  colorTolerance: number,
  targetAreaCount?: number,
  boundaryLineStrengths?: Uint8Array,
  highResolutionSources?: Int32Array
): Int32Array | null {
  const terrainComponents = connectedComponents(terrainIds, colors, width, height, wrapX, -1);
  const hasSubdivisions = (sources: Int32Array): boolean => hasMeaningfulSubdivisions(
    connectedComponents(sources, colors, width, height, wrapX, -1), terrainComponents, colors.length
  );
  
  if (highResolutionSources && hasSubdivisions(highResolutionSources)) return highResolutionSources;
  const boundarySources = detectBoundarySeparatedSources(
    colors,
    terrainIds,
    width,
    height,
    wrapX,
    transparentThreshold,
    colorTolerance,
    boundaryLineStrengths
  );
  if (boundarySources && hasSubdivisions(boundarySources)) return boundarySources;

  if (!hasLimitedPalette(colors, transparentThreshold, colorTolerance, targetAreaCount)) return null;
  const raw = buildMaskSourceIds(
    colors,
    transparentThreshold,
    MAX_NATIVE_AREA_ID + 1,
    colorTolerance
  ).ids;
  const terrainSplit = splitSourcesByTerrain(raw, terrainIds);
  const sources = absorbLineComponents(terrainSplit, terrainIds, colors, width, height, wrapX);
  return hasSubdivisions(sources) ? sources : null;
}

function detectBoundarySeparatedSources(
  colors: RgbSource,
  terrainIds: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  transparentThreshold: number,
  colorTolerance: number,
  providedStrengths?: Uint8Array
): Int32Array | null {
  const detectedBoundaryCells = providedStrengths ?? buildBoundaryLineStrengths(
    colors,
    terrainIds,
    width,
    height,
    wrapX,
    transparentThreshold,
    colorTolerance
  );
  const boundaryCells = detectedBoundaryCells.slice();
  let boundaryCount = 0;
  for (let cell = 0; cell < boundaryCells.length; cell += 1) {
    if (terrainIds[cell] === SEA_TERRAIN_SOURCE) boundaryCells[cell] = 0;
    else if (boundaryCells[cell]! > 0) boundaryCount += 1;
  }
  if (boundaryCount < 5) return null;

  const sources = new Int32Array(colors.length);
  sources.fill(-1);
  const queue = new Int32Array(colors.length);
  let nextRegionId = 0;
  for (let start = 0; start < colors.length; start += 1) {
    const terrain = terrainIds[start] ?? -1;
    if (terrain < 0 || boundaryCells[start] || sources[start]! >= 0) continue;
    let head = 0;
    let tail = 0;
    sources[start] = nextRegionId;
    queue[tail++] = start;
    while (head < tail) {
      const cell = queue[head++]!;
      visitNeighbors(cell, width, height, wrapX, (neighbor) => {
        if (boundaryCells[neighbor] || sources[neighbor]! >= 0 || terrainIds[neighbor] !== terrain) return;
        sources[neighbor] = nextRegionId;
        queue[tail++] = neighbor;
      });
    }
    nextRegionId += 1;
  }
  return absorbMaskedCells(sources, boundaryCells, terrainIds, width, height, wrapX, nextRegionId);
}

function absorbLineComponents(
  sourceIds: Int32Array,
  terrainIds: Int32Array,
  colors: RgbSource,
  width: number,
  height: number,
  wrapX: boolean
): Int32Array {
  const components = connectedComponents(sourceIds, colors, width, height, wrapX, -1);
  const componentByCell = new Int32Array(sourceIds.length);
  componentByCell.fill(-1);
  for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
    for (const cell of components[componentIndex]!.cells) componentByCell[cell] = componentIndex;
  }
  const lineComponents = new Uint8Array(components.length);
  let lineCount = 0;
  for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
    const component = components[componentIndex]!;
    if (component.cells.length < 5) continue;
    const hasInterior = hasInteriorCell(component, componentByCell, componentIndex, width, height, wrapX);
    if (hasInterior || componentFillRatio(component, width) > MAXIMUM_LINE_COMPONENT_FILL_RATIO) continue;
    lineComponents[componentIndex] = 1;
    lineCount += 1;
  }
  if (lineCount === 0) return sourceIds;

  const result = new Int32Array(sourceIds.length);
  result.fill(-1);
  let nextRegionId = 0;
  for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
    if (lineComponents[componentIndex]) continue;
    for (const cell of components[componentIndex]!.cells) result[cell] = nextRegionId;
    nextRegionId += 1;
  }

  const maskedCells = new Uint8Array(sourceIds.length);
  for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
    if (!lineComponents[componentIndex]) continue;
    for (const cell of components[componentIndex]!.cells) maskedCells[cell] = 1;
  }
  return absorbMaskedCells(result, maskedCells, terrainIds, width, height, wrapX, nextRegionId);
}

function absorbMaskedCells(
  result: Int32Array,
  maskedCells: Uint8Array,
  terrainIds: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  nextRegionId: number
): Int32Array {
  const queue = new Int32Array(maskedCells.length);
  let head = 0;
  let tail = 0;
  for (let index = 0; index < maskedCells.length; index += 1) {
    if (!maskedCells[index]) continue;
    const terrain = terrainIds[index] ?? -1;
    let regionId = -1;
    visitNeighbors(index, width, height, wrapX, (neighbor) => {
      if (terrainIds[neighbor] !== terrain) return;
      const candidate = result[neighbor] ?? -1;
      if (candidate >= 0 && (regionId < 0 || candidate < regionId)) regionId = candidate;
    });
    if (regionId < 0) continue;
    queue[tail++] = index;
  }
  
  for (let index = 0; index < tail; index++) {
    const cell = queue[index]!;
    visitNeighbors(cell, width, height, wrapX, neighbor => {
      if (maskedCells[neighbor] || terrainIds[neighbor] !== terrainIds[cell]) return;
      const candidate = result[neighbor]!;
      if (candidate >= 0 && (result[cell]! < 0 || candidate < result[cell]!)) result[cell] = candidate;
    });
  }
  while (head < tail) {
    const index = queue[head++]!;
    const regionId = result[index]!;
    const terrain = terrainIds[index] ?? -1;
    visitNeighbors(index, width, height, wrapX, (neighbor) => {
      if (!maskedCells[neighbor]) return;
      if (result[neighbor]! >= 0 || terrainIds[neighbor] !== terrain) return;
      result[neighbor] = regionId;
      queue[tail++] = neighbor;
    });
  }
  for (let start = 0; start < maskedCells.length; start += 1) {
    const terrain = terrainIds[start] ?? -1;
    if (!maskedCells[start] || result[start]! >= 0 || terrain < 0) continue;
    head = 0;
    tail = 0;
    result[start] = nextRegionId;
    queue[tail++] = start;
    while (head < tail) {
      const cell = queue[head++]!;
      visitNeighbors(cell, width, height, wrapX, (neighbor) => {
        if (!maskedCells[neighbor] || result[neighbor]! >= 0 || terrainIds[neighbor] !== terrain) return;
        result[neighbor] = nextRegionId;
        queue[tail++] = neighbor;
      });
    }
    nextRegionId += 1;
  }
  return result;
}

function hasInteriorCell(
  component: Component,
  componentByCell: Int32Array,
  componentIndex: number,
  width: number,
  height: number,
  wrapX: boolean
): boolean {
  for (const cell of component.cells) {
    let matching = 0;
    visitNeighbors(cell, width, height, wrapX, (neighbor) => {
      if (componentByCell[neighbor] === componentIndex) matching += 1;
    });
    if (matching === 4) return true;
  }
  return false;
}

function visitNeighbors(
  cell: number,
  width: number,
  height: number,
  wrapX: boolean,
  visit: (neighbor: number) => void
): void {
  const x = cell % width;
  const y = Math.floor(cell / width);
  if (x > 0) visit(cell - 1);
  else if (wrapX && width > 1) visit(cell + width - 1);
  if (x + 1 < width) visit(cell + 1);
  else if (wrapX && width > 1) visit(cell - width + 1);
  if (y > 0) visit(cell - width);
  if (y + 1 < height) visit(cell + width);
}

function hasLimitedPalette(
  colors: RgbSource,
  transparentThreshold: number,
  colorTolerance: number,
  targetAreaCount?: number
): boolean {
  const counts = new Map<number, number>();
  const bucketSize = Math.max(8, Math.min(32, Math.round(colorTolerance) || 12));
  let valid = 0;
  for (const color of colors) {
    if (color.a <= transparentThreshold) continue;
    valid += 1;
    const key = Math.floor(color.r / bucketSize) * 1024
      + Math.floor(color.g / bucketSize) * 32
      + Math.floor(color.b / bucketSize);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (valid === 0) return false;
  const coverageTarget = Math.ceil(valid * DOMINANT_COLOR_COVERAGE);
  let covered = 0;
  let dominantColors = 0;
  for (const count of [...counts.values()].sort((left, right) => right - left)) {
    covered += count;
    dominantColors += 1;
    if (covered >= coverageTarget) break;
  }
  const maximumDominantColors = Math.min(
    MAX_NATIVE_AREA_ID + 1,
    Math.max(
      8,
      Math.ceil(valid * MAX_DOMINANT_COLOR_RATIO),
      Math.round((targetAreaCount ?? 0) * 3)
    )
  );
  return dominantColors <= maximumDominantColors;
}

function splitSourcesByTerrain(sourceIds: Int32Array, terrainIds: Int32Array): Int32Array {
  const result = new Int32Array(sourceIds.length);
  result.fill(-1);
  for (let index = 0; index < sourceIds.length; index += 1) {
    const source = sourceIds[index] ?? -1;
    const terrain = terrainIds[index] ?? -1;
    if (source < 0 || terrain < 0) continue;
    result[index] = source * 2 + terrain;
  }
  return result;
}

function hasMeaningfulSubdivisions(
  candidates: readonly Component[],
  terrainComponents: readonly Component[],
  totalCells: number
): boolean {
  if (candidates.length <= terrainComponents.length) return false;
  const terrainByCell = new Int32Array(totalCells);
  terrainByCell.fill(-1);
  for (let terrainIndex = 0; terrainIndex < terrainComponents.length; terrainIndex += 1) {
    for (const cell of terrainComponents[terrainIndex]!.cells) terrainByCell[cell] = terrainIndex;
  }
  const grouped = Array.from({ length: terrainComponents.length }, () => [] as Component[]);
  for (const component of candidates) {
    const terrainIndex = terrainByCell[component.cells[0]!] ?? -1;
    if (terrainIndex >= 0) grouped[terrainIndex]!.push(component);
  }

  let evidenceCells = 0;
  for (const group of grouped) {
    if (group.length < 2) continue;
    const sizes = group.map(component => component.cells.length).filter(size => size >= 2);
    const largest = sizes.reduce((maximum, size) => Math.max(maximum, size), 0);
    evidenceCells += sizes.reduce((sum, size) => sum + size, 0) - largest;
  }
  return evidenceCells >= Math.max(2, totalCells * 0.005);
}

interface ComponentBoxProfile {
  width: number;
  height: number;
  fill: number;
}

function componentBoxProfile(component: Component, width: number): ComponentBoxProfile {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const cell of component.cells) {
    const x = cell % width;
    const y = Math.floor(cell / width);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const boxWidth = maxX - minX + 1;
  const boxHeight = maxY - minY + 1;
  return {
    width: boxWidth,
    height: boxHeight,
    fill: boxWidth > 0 && boxHeight > 0 ? component.cells.length / (boxWidth * boxHeight) : 0
  };
}

function componentFillRatio(component: Component, width: number): number {
  const box = componentBoxProfile(component, width);
  if (box.width < 2 || box.height < 2) return 0;
  return box.fill;
}
