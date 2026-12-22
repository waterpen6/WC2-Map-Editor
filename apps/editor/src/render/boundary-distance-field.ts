import type { MapDocument } from "@wc2/domain";
import { BOUNDARY_INSTANCE_STRIDE, BOUNDARY_ENDPOINT_START, BOUNDARY_ENDPOINT_END,
  BOUNDARY_PATH_START, BOUNDARY_PATH_END, type BoundaryInstanceGeometry } from "./boundary-instance-geometry";

export const BOUNDARY_FIELD_SCALE = 0.125;
export const MAX_BOUNDARY_FIELD_PIXELS = 512 * 1024;

export interface BoundaryDistanceField {
  width: number;
  height: number;
  data: Float32Array;
}

export interface BoundaryDistanceFields {
  coast: BoundaryDistanceField;
  land: BoundaryDistanceField;
  sea: BoundaryDistanceField;
}

export function createBoundaryDistanceFields(
  map: Pick<MapDocument, "width" | "height" | "gridSize" | "areaIds" | "areas">,
  geometry: BoundaryInstanceGeometry,
  terrainCoast: Float32Array = geometry.coast,
  maximumPixels = MAX_BOUNDARY_FIELD_PIXELS
): BoundaryDistanceFields {
  const dimensions = boundaryFieldDimensions(map, maximumPixels);
  return {
    coast: createDistanceField(map, terrainCoast, dimensions, true),
    land: createDistanceField(map, geometry.land, dimensions),
    sea: createDistanceField(map, geometry.sea, dimensions)
  };
}

export function boundaryFieldDimensions(
  map: Pick<MapDocument, "width" | "height">,
  maximumPixels = MAX_BOUNDARY_FIELD_PIXELS
): { width: number; height: number } {
  if (!Number.isSafeInteger(maximumPixels) || maximumPixels < 1 || maximumPixels > MAX_BOUNDARY_FIELD_PIXELS) {
    throw new Error("Invalid boundary field pixel budget");
  }
  const requestedWidth = Math.max(1, Math.ceil(map.width * BOUNDARY_FIELD_SCALE));
  const requestedHeight = Math.max(1, Math.ceil(map.height * BOUNDARY_FIELD_SCALE));
  if (requestedWidth * requestedHeight <= maximumPixels) {
    return { width: requestedWidth, height: requestedHeight };
  }
  const aspect = map.width / Math.max(1, map.height);
  let width = Math.max(1, Math.floor(Math.sqrt(maximumPixels * aspect)));
  let height = Math.max(1, Math.floor(maximumPixels / width));
  if (height / width > map.height / map.width) height = Math.max(1, Math.round(width / aspect));
  while (width * height > maximumPixels) {
    if (width >= height) width -= 1;
    else height -= 1;
  }
  return { width, height };
}

function createDistanceField(
  map: Pick<MapDocument, "width" | "height" | "gridSize" | "areaIds" | "areas">,
  instances: Float32Array,
  dimensions: { width: number; height: number },
  signedByTerrainClip = false
): BoundaryDistanceField {
  const { width, height } = dimensions;
  const scaleX = width / map.width;
  const scaleY = height / map.height;
  const size = width * height;
  const nearestX = new Int32Array(size);
  const nearestY = new Int32Array(size);
  const seedAlong = new Float32Array(size);
  const seedMapX = new Float32Array(size);
  const seedMapY = new Float32Array(size);
  const seedScore = new Float32Array(size);
  const seedTerminal = new Uint8Array(size);
  nearestX.fill(-1);
  nearestY.fill(-1);
  seedScore.fill(Number.POSITIVE_INFINITY);
  rasterizeSeeds(
    instances,
    width,
    height,
    scaleX,
    scaleY,
    nearestX,
    nearestY,
    seedAlong,
    seedMapX,
    seedMapY,
    seedScore,
    seedTerminal
  );
  propagateNearest(width, height, nearestX, nearestY);
  const terrainSides = signedByTerrainClip
    ? rasterizeTerrainSides(instances, width, height, scaleX, scaleY)
    : null;
  const data = new Float32Array(size * 2);
  for (let index = 0; index < size; index += 1) {
    const seedX = nearestX[index]!;
    const seedY = nearestY[index]!;
    if (seedX < 0 || seedY < 0) {
      data[index * 2] = signedByTerrainClip && terrainSides?.[index] !== 1 ? -1_000_000 : 1_000_000;
      continue;
    }
    const x = index % width;
    const y = Math.floor(index / width);
    const seedIndex = seedY * width + seedX;
    if (terrainSides) {
      const deltaX = (x + 0.5) / scaleX - seedMapX[seedIndex]!;
      const deltaY = (y + 0.5) / scaleY - seedMapY[seedIndex]!;
      const distance = Math.hypot(deltaX, deltaY);
      data[index * 2] = terrainSides[index] === 1 ? distance : -distance;
    } else {
      data[index * 2] = Math.hypot((x - seedX) / scaleX, (y - seedY) / scaleY);
    }
    data[index * 2 + 1] = seedAlong[seedIndex] ?? 0;
  }
  return { width, height, data };
}

function rasterizeSeeds(
  instances: Float32Array,
  width: number,
  height: number,
  scaleX: number,
  scaleY: number,
  nearestX: Int32Array,
  nearestY: Int32Array,
  seedAlong: Float32Array,
  seedMapX: Float32Array,
  seedMapY: Float32Array,
  seedScore: Float32Array,
  seedTerminal: Uint8Array
): void {
  for (let offset = 0; offset < instances.length; offset += BOUNDARY_INSTANCE_STRIDE) {
    const startX = instances[offset]!;
    const startY = instances[offset + 1]!;
    const endX = instances[offset + 2]!;
    const endY = instances[offset + 3]!;
    const along = instances[offset + 4]!;
    const endpointFlags = instances[offset + 5] ?? 0;
    const pathLength = instances[offset + 6]!;
    const dx = endX - startX;
    const dy = endY - startY;
    const mapLength = Math.hypot(dx, dy);
    if (mapLength <= 1e-6) continue;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx) * scaleX, Math.abs(dy) * scaleY) * 1.5));
    for (let step = 0; step <= steps; step += 1) {
      const ratio = step / steps;
      const mapX = startX + dx * ratio;
      const mapY = startY + dy * ratio;
      const fieldX = mapX * scaleX;
      const fieldY = mapY * scaleY;
      const x = clamp(Math.floor(fieldX), 0, width - 1);
      const y = clamp(Math.floor(fieldY), 0, height - 1);
      const index = y * width + x;
      const score = (fieldX - x - 0.5) ** 2 + (fieldY - y - 0.5) ** 2;
      const alongPath = along + mapLength * ratio;
      const terminalExtent = Math.max(1 / scaleX, 1 / scaleY);
      const terminal = Boolean(endpointFlags & BOUNDARY_ENDPOINT_START) && step === 0
        || Boolean(endpointFlags & BOUNDARY_ENDPOINT_END) && step === steps
        || pathLength >= 0 && (Boolean(endpointFlags & BOUNDARY_PATH_START) && alongPath <= terminalExtent
          || Boolean(endpointFlags & BOUNDARY_PATH_END) && pathLength - alongPath <= terminalExtent);
      const terminalPriority = terminal ? 1 : 0;
      if (
        terminalPriority < seedTerminal[index]! ||
        terminalPriority === seedTerminal[index] && score >= seedScore[index]!
      ) continue;
      nearestX[index] = x;
      nearestY[index] = y;
      seedAlong[index] = terminal ? -1 : along + mapLength * ratio;
      seedMapX[index] = mapX;
      seedMapY[index] = mapY;
      seedScore[index] = score;
      seedTerminal[index] = terminalPriority;
    }
  }
}

function rasterizeTerrainSides(
  instances: Float32Array,
  width: number,
  height: number,
  scaleX: number,
  scaleY: number
): Uint8Array {
  const intersections = Array.from({ length: height }, () => [] as number[]);
  let subpathStartX = Number.NaN;
  let subpathStartY = Number.NaN;
  let previousEndX = Number.NaN;
  let previousEndY = Number.NaN;
  for (let offset = 0; offset < instances.length; offset += BOUNDARY_INSTANCE_STRIDE) {
    const startX = instances[offset]!;
    const startY = instances[offset + 1]!;
    const endX = instances[offset + 2]!;
    const endY = instances[offset + 3]!;
    if (instances[offset + 4] === 0) {
      appendImplicitClosure(
        intersections,
        subpathStartX,
        subpathStartY,
        previousEndX,
        previousEndY,
        width,
        height,
        scaleX,
        scaleY
      );
      subpathStartX = startX;
      subpathStartY = startY;
    }
    appendScanlineIntersections(intersections, startX, startY, endX, endY, width, height, scaleX, scaleY);
    previousEndX = endX;
    previousEndY = endY;
  }
  appendImplicitClosure(
    intersections,
    subpathStartX,
    subpathStartY,
    previousEndX,
    previousEndY,
    width,
    height,
    scaleX,
    scaleY
  );

  const terrainSides = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const row = intersections[y]!;
    row.sort((left, right) => left - right);
    let crossing = 0;
    let inside = false;
    for (let x = 0; x < width; x += 1) {
      const centerX = x + 0.5;
      while (crossing < row.length && row[crossing]! <= centerX) {
        inside = !inside;
        crossing += 1;
      }
      if (inside) terrainSides[y * width + x] = 1;
    }
  }
  return terrainSides;
}

function appendImplicitClosure(
  intersections: number[][],
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  width: number,
  height: number,
  scaleX: number,
  scaleY: number
): void {
  if (![startX, startY, endX, endY].every(Number.isFinite)) return;
  if (Math.hypot(endX - startX, endY - startY) <= 1e-6) return;
  appendScanlineIntersections(intersections, endX, endY, startX, startY, width, height, scaleX, scaleY);
}

function appendScanlineIntersections(
  intersections: number[][],
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  width: number,
  height: number,
  scaleX: number,
  scaleY: number
): void {
  if (Math.abs(endY - startY) <= 1e-9) return;
  const minimumY = Math.min(startY, endY);
  const maximumY = Math.max(startY, endY);
  const firstRow = clamp(Math.ceil(minimumY * scaleY - 0.5), 0, height);
  const endRow = clamp(Math.ceil(maximumY * scaleY - 0.5), 0, height);
  for (let row = firstRow; row < endRow; row += 1) {
    const mapY = (row + 0.5) / scaleY;
    if ((startY > mapY) === (endY > mapY)) continue;
    const ratio = (mapY - startY) / (endY - startY);
    const fieldX = (startX + (endX - startX) * ratio) * scaleX;
    if (fieldX >= -0.5 && fieldX <= width + 0.5) intersections[row]!.push(fieldX);
  }
}

function propagateNearest(width: number, height: number, nearestX: Int32Array, nearestY: Int32Array): void {
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      updateNearest(x, y, x - 1, y, width, height, nearestX, nearestY);
      updateNearest(x, y, x, y - 1, width, height, nearestX, nearestY);
      updateNearest(x, y, x - 1, y - 1, width, height, nearestX, nearestY);
      updateNearest(x, y, x + 1, y - 1, width, height, nearestX, nearestY);
    }
  }
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = width - 1; x >= 0; x -= 1) {
      updateNearest(x, y, x + 1, y, width, height, nearestX, nearestY);
      updateNearest(x, y, x, y + 1, width, height, nearestX, nearestY);
      updateNearest(x, y, x + 1, y + 1, width, height, nearestX, nearestY);
      updateNearest(x, y, x - 1, y + 1, width, height, nearestX, nearestY);
    }
  }
}

function updateNearest(
  x: number,
  y: number,
  sourceX: number,
  sourceY: number,
  width: number,
  height: number,
  nearestX: Int32Array,
  nearestY: Int32Array
): void {
  if (sourceX < 0 || sourceY < 0 || sourceX >= width || sourceY >= height) return;
  const sourceIndex = sourceY * width + sourceX;
  const candidateX = nearestX[sourceIndex]!;
  const candidateY = nearestY[sourceIndex]!;
  if (candidateX < 0 || candidateY < 0) return;
  const index = y * width + x;
  const currentX = nearestX[index]!;
  const currentY = nearestY[index]!;
  const candidateDistance = squaredDistance(x, y, candidateX, candidateY);
  const currentDistance = currentX < 0 ? Number.POSITIVE_INFINITY : squaredDistance(x, y, currentX, currentY);
  if (candidateDistance >= currentDistance) return;
  nearestX[index] = candidateX;
  nearestY[index] = candidateY;
}

function squaredDistance(x1: number, y1: number, x2: number, y2: number): number {
  const dx = x1 - x2;
  const dy = y1 - y2;
  return dx * dx + dy * dy;
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(maximum, value));
}
