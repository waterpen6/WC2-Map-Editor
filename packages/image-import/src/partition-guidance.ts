import { colorAt } from "./color-analysis";
import type { Rgb, RgbSource } from "./types";
import { LAND_TERRAIN_SOURCE } from "./terrain-mask";

const MINIMUM_BOUNDARY_CONTRAST = 48;
const MINIMUM_NEIGHBOR_SIMILARITY = 64;
const STRONG_BOUNDARY_BASE = 176;
const MAXIMUM_SOFT_EDGE_STRENGTH = 112;
const STRONG_BOUNDARY_THRESHOLD = 160;
const LINE_LINK_RADIUS = 3;
const MINIMUM_LINE_COMPONENT_CELLS = 5;
const MINIMUM_LINE_COMPONENT_SPAN = 4;

function colorDistance(left: Rgb, right: Rgb): number {
  return Math.sqrt(
    (left.r - right.r) ** 2
    + (left.g - right.g) ** 2
    + (left.b - right.b) ** 2
  );
}

function resolveCell(
  x: number,
  y: number,
  width: number,
  height: number,
  wrapX: boolean
): number {
  if (y < 0 || y >= height) return -1;
  let resolvedX = x;
  if (wrapX) resolvedX = (resolvedX + width) % width;
  if (resolvedX < 0 || resolvedX >= width) return -1;
  return y * width + resolvedX;
}

function contrastingLineStrength(
  colors: RgbSource,
  terrainIds: Int32Array,
  center: number,
  first: number,
  second: number,
  minimumContrast: number,
  maximumSimilarity: number
): number {
  if (first < 0 || second < 0) return 0;
  const terrain = terrainIds[first] ?? -1;
  if (terrain < 0 || terrainIds[second] !== terrain) return 0;
  const centerColor = colorAt(colors, center);
  const firstColor = colorAt(colors, first);
  const secondColor = colorAt(colors, second);
  const neighborDistance = colorDistance(firstColor, secondColor);
  if (neighborDistance > maximumSimilarity) return 0;
  const contrast = Math.min(
    colorDistance(centerColor, firstColor),
    colorDistance(centerColor, secondColor)
  );
  if (contrast < minimumContrast) return 0;
  return Math.min(255, Math.round(
    STRONG_BOUNDARY_BASE
    + (contrast - minimumContrast) * 1.8
    + (maximumSimilarity - neighborDistance) * 0.25
  ));
}

function bridgeShortLineGaps(
  strengths: Uint8Array,
  terrainIds: Int32Array,
  width: number,
  height: number,
  wrapX: boolean
): Uint8Array {
  const bridged = strengths.slice();
  const directions = [
    [1, 0],
    [0, 1]
  ] as const;
  for (let cell = 0; cell < strengths.length; cell += 1) {
    const strength = strengths[cell] ?? 0;
    if (strength < STRONG_BOUNDARY_THRESHOLD) continue;
    const x = cell % width;
    const y = Math.floor(cell / width);
    for (const [stepX, stepY] of directions) {
      for (let distance = 2; distance <= LINE_LINK_RADIUS; distance += 1) {
        const target = resolveCell(
          x + stepX * distance,
          y + stepY * distance,
          width,
          height,
          wrapX
        );
        if (target < 0
          || terrainIds[target] !== terrainIds[cell]
          || (strengths[target] ?? 0) < STRONG_BOUNDARY_THRESHOLD) continue;
        const bridgeStrength = Math.min(strength, strengths[target] ?? 0);
        for (let step = 1; step < distance; step += 1) {
          const bridge = resolveCell(x + stepX * step, y + stepY * step, width, height, wrapX);
          if (bridge < 0 || terrainIds[bridge] !== terrainIds[cell]) break;
          bridged[bridge] = Math.max(bridged[bridge] ?? 0, bridgeStrength);
        }
        break;
      }
    }
  }
  return bridged;
}

function keepCoherentBoundaryLines(
  strengths: Uint8Array,
  terrainIds: Int32Array,
  width: number,
  height: number,
  wrapX: boolean
): Uint8Array {
  const coherent = new Uint8Array(strengths.length);
  const visited = new Uint8Array(strengths.length);
  const queue = new Int32Array(strengths.length);
  for (let start = 0; start < strengths.length; start += 1) {
    if (visited[start] || (strengths[start] ?? 0) < STRONG_BOUNDARY_THRESHOLD) continue;
    let head = 0;
    let tail = 0;
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    visited[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const cell = queue[head++]!;
      const x = cell % width;
      const y = Math.floor(cell / width);
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      for (let offsetY = -LINE_LINK_RADIUS; offsetY <= LINE_LINK_RADIUS; offsetY += 1) {
        for (let offsetX = -LINE_LINK_RADIUS; offsetX <= LINE_LINK_RADIUS; offsetX += 1) {
          if (offsetX === 0 && offsetY === 0) continue;
          if (offsetX * offsetX + offsetY * offsetY > LINE_LINK_RADIUS * LINE_LINK_RADIUS) continue;
          const candidate = resolveCell(x + offsetX, y + offsetY, width, height, wrapX);
          if (candidate < 0
            || visited[candidate]
            || terrainIds[candidate] !== terrainIds[cell]
            || (strengths[candidate] ?? 0) < STRONG_BOUNDARY_THRESHOLD) continue;
          visited[candidate] = 1;
          queue[tail++] = candidate;
        }
      }
    }
    const span = Math.max(maxX - minX, maxY - minY);
    if (tail < MINIMUM_LINE_COMPONENT_CELLS || span < MINIMUM_LINE_COMPONENT_SPAN) continue;
    for (let index = 0; index < tail; index += 1) {
      const cell = queue[index]!;
      coherent[cell] = strengths[cell] ?? 0;
    }
  }
  return bridgeShortLineGaps(coherent, terrainIds, width, height, wrapX);
}

export function buildBoundaryLineStrengths(
  colors: RgbSource,
  terrainIds: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  transparentThreshold: number,
  colorTolerance: number,
  includeDiagonals = false
): Uint8Array {
  const strengths = new Uint8Array(colors.length);
  const minimumContrast = Math.max(MINIMUM_BOUNDARY_CONTRAST, colorTolerance * 2);
  const maximumSimilarity = Math.max(MINIMUM_NEIGHBOR_SIMILARITY, colorTolerance * 3);
  const cardinalDirections = [
    [-1, 0, 1, 0],
    [0, -1, 0, 1]
  ] as const;
  const diagonalDirections = [
    [-1, -1, 1, 1],
    [1, -1, -1, 1]
  ] as const;
  const directions = includeDiagonals
    ? [...cardinalDirections, ...diagonalDirections]
    : cardinalDirections;

  for (let cell = 0; cell < colors.length; cell += 1) {
    if (colorAt(colors, cell).a <= transparentThreshold) continue;
    const x = cell % width;
    const y = Math.floor(cell / width);
    let strength = 0;
    for (const [firstX, firstY, secondX, secondY] of directions) {
      strength = Math.max(strength, contrastingLineStrength(
        colors,
        terrainIds,
        cell,
        resolveCell(x + firstX, y + firstY, width, height, wrapX),
        resolveCell(x + secondX, y + secondY, width, height, wrapX),
        minimumContrast,
        maximumSimilarity
      ));
    }
    strengths[cell] = strength;
  }
  return keepCoherentBoundaryLines(strengths, terrainIds, width, height, wrapX);
}

export function buildPartitionGuidance(
  colors: RgbSource,
  featureColors: RgbSource,
  terrainIds: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  transparentThreshold: number,
  colorTolerance: number,
  lineStrengths?: Uint8Array
): Uint8Array {
  const raw = buildBoundaryLineStrengths(
    featureColors,
    terrainIds,
    width,
    height,
    wrapX,
    transparentThreshold,
    colorTolerance,
    true
  );
  if (lineStrengths) {
    for (let cell = 0; cell < raw.length; cell += 1) {
      raw[cell] = Math.max(raw[cell] ?? 0, lineStrengths[cell] ?? 0);
    }
  }
  for (let cell = 0; cell < raw.length; cell += 1) {
    if (terrainIds[cell] !== LAND_TERRAIN_SOURCE) raw[cell] = 0;
  }
  const minimumGradient = Math.max(20, colorTolerance * 1.4);
  const addGradient = (first: number, second: number): void => {
    if (second < 0
      || terrainIds[first] !== LAND_TERRAIN_SOURCE
      || terrainIds[second] !== LAND_TERRAIN_SOURCE) return;
    const distance = colorDistance(colorAt(colors, first), colorAt(colors, second));
    if (distance <= minimumGradient) return;
    const strength = Math.min(
      MAXIMUM_SOFT_EDGE_STRENGTH,
      Math.round((distance - minimumGradient) * 2.4)
    );
    raw[first] = Math.max(raw[first] ?? 0, strength);
    raw[second] = Math.max(raw[second] ?? 0, strength);
  };

  for (let cell = 0; cell < colors.length; cell += 1) {
    const x = cell % width;
    const y = Math.floor(cell / width);
    addGradient(cell, resolveCell(x + 1, y, width, height, wrapX));
    addGradient(cell, resolveCell(x, y + 1, width, height, wrapX));
  }

  const guidance = raw.slice();
  for (let cell = 0; cell < raw.length; cell += 1) {
    const strength = raw[cell] ?? 0;
    if (strength === 0) continue;
    const x = cell % width;
    const y = Math.floor(cell / width);
    for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
      for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
        if (offsetX === 0 && offsetY === 0) continue;
        const neighbor = resolveCell(x + offsetX, y + offsetY, width, height, wrapX);
        if (neighbor < 0 || terrainIds[neighbor] !== terrainIds[cell]) continue;
        const diagonal = offsetX !== 0 && offsetY !== 0;
        const propagated = Math.round(strength * (diagonal ? 0.32 : 0.52));
        guidance[neighbor] = Math.max(guidance[neighbor] ?? 0, propagated);
      }
    }
  }
  return guidance;
}
