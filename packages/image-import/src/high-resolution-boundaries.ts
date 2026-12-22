const MINIMUM_BOUNDARY_CONTRAST = 48;
const MINIMUM_NEIGHBOR_SIMILARITY = 64;
const MAXIMUM_LINE_RADIUS = 3;

export interface HighResolutionBoundaryMask {
  cells: Uint8Array;
  gridXBySourceX: Int32Array;
  gridYBySourceY: Int32Array;
}

function buildAxisMapping(sourceSize: number, gridSize: number): Int32Array {
  return Int32Array.from(
    { length: sourceSize },
    (_, coordinate) => Math.min(gridSize - 1, Math.floor(coordinate * gridSize / sourceSize))
  );
}

function resolveX(x: number, width: number, wrapX: boolean): number {
  if (wrapX) return (x + width) % width;
  return x >= 0 && x < width ? x : -1;
}

function colorDistanceSquared(data: Uint8ClampedArray, first: number, second: number): number {
  const firstOffset = first * 4;
  const secondOffset = second * 4;
  const red = data[firstOffset]! - data[secondOffset]!;
  const green = data[firstOffset + 1]! - data[secondOffset + 1]!;
  const blue = data[firstOffset + 2]! - data[secondOffset + 2]!;
  return red * red + green * green + blue * blue;
}

function bridgeShortLineGaps(
  boundary: Uint8Array,
  terrainIds: Int32Array,
  width: number,
  height: number,
  gridWidth: number,
  wrapX: boolean,
  gridXBySourceX: Int32Array,
  gridYBySourceY: Int32Array,
  maximumGap: number
): Uint8Array {
  const bridged = boundary.slice();
  const directions = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1]
  ] as const;
  const terrainAt = (x: number, y: number): number => {
    const resolvedX = resolveX(x, width, wrapX);
    if (resolvedX < 0 || y < 0 || y >= height) return -1;
    return terrainIds[gridYBySourceY[y]! * gridWidth + gridXBySourceX[resolvedX]!]!;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const cell = y * width + x;
      if (!boundary[cell]) continue;
      const terrain = terrainAt(x, y);
      if (terrain < 0) continue;
      for (const [stepX, stepY] of directions) {
        for (let distance = 2; distance <= maximumGap + 1; distance += 1) {
          const targetX = resolveX(x + stepX * distance, width, wrapX);
          const targetY = y + stepY * distance;
          if (targetX < 0 || targetY < 0 || targetY >= height || terrainAt(targetX, targetY) !== terrain) break;
          const target = targetY * width + targetX;
          if (!boundary[target]) continue;
          let valid = true;
          for (let step = 1; step < distance; step += 1) {
            const bridgeX = resolveX(x + stepX * step, width, wrapX);
            const bridgeY = y + stepY * step;
            if (bridgeX < 0 || terrainAt(bridgeX, bridgeY) !== terrain) {
              valid = false;
              break;
            }
          }
          if (valid) {
            for (let step = 1; step < distance; step += 1) {
              const bridgeX = resolveX(x + stepX * step, width, wrapX);
              const bridgeY = y + stepY * step;
              bridged[bridgeY * width + bridgeX] = 1;
            }
          }
          break;
        }
      }
    }
  }
  return bridged;
}

export function buildHighResolutionBoundaryMask(
  image: ImageData,
  terrainIds: Int32Array,
  gridWidth: number,
  gridHeight: number,
  wrapX: boolean,
  transparentThreshold: number,
  colorTolerance: number
): HighResolutionBoundaryMask | null {
  const detailScale = Math.max(image.width / gridWidth, image.height / gridHeight);
  const width = image.width;
  const height = image.height;
  const gridXBySourceX = buildAxisMapping(width, gridWidth);
  const gridYBySourceY = buildAxisMapping(height, gridHeight);
  const minimumContrastSquared = Math.max(
    MINIMUM_BOUNDARY_CONTRAST,
    colorTolerance * 2
  ) ** 2;
  const maximumSimilaritySquared = Math.max(
    MINIMUM_NEIGHBOR_SIMILARITY,
    colorTolerance * 3
  ) ** 2;
  
  const maximumRadius = MAXIMUM_LINE_RADIUS;
  const boundary = new Uint8Array(width * height);
  const directions = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1]
  ] as const;
  const data = image.data;
  let boundaryCount = 0;

  for (let y = 0; y < height; y += 1) {
    const gridRow = gridYBySourceY[y]! * gridWidth;
    for (let x = 0; x < width; x += 1) {
      const center = y * width + x;
      const terrain = terrainIds[gridRow + gridXBySourceX[x]!]!;
      if (data[center * 4 + 3]! <= transparentThreshold
        || terrain < 0) continue;
      for (let radius = 1; radius <= maximumRadius && !boundary[center]; radius += 1) {
        for (const [stepX, stepY] of directions) {
          const firstX = resolveX(x - stepX * radius, width, wrapX);
          const secondX = resolveX(x + stepX * radius, width, wrapX);
          const firstY = y - stepY * radius;
          const secondY = y + stepY * radius;
          if (firstX < 0 || secondX < 0 || firstY < 0 || secondY < 0
            || firstY >= height || secondY >= height) continue;
          const firstGridCell = gridYBySourceY[firstY]! * gridWidth + gridXBySourceX[firstX]!;
          const secondGridCell = gridYBySourceY[secondY]! * gridWidth + gridXBySourceX[secondX]!;
          if (terrainIds[firstGridCell] !== terrain
            || terrainIds[secondGridCell] !== terrain) continue;
          const first = firstY * width + firstX;
          const second = secondY * width + secondX;
          if (data[first * 4 + 3]! <= transparentThreshold
            || data[second * 4 + 3]! <= transparentThreshold
            || colorDistanceSquared(data, first, second) > maximumSimilaritySquared
            || colorDistanceSquared(data, center, first) < minimumContrastSquared
            || colorDistanceSquared(data, center, second) < minimumContrastSquared) continue;
          boundary[center] = 1;
          boundaryCount += 1;
          break;
        }
      }
    }
  }
  if (boundaryCount < 5) return null;
  const maximumGap = Math.max(1, Math.min(3, Math.ceil(detailScale * 0.75)));
  return {
    cells: bridgeShortLineGaps(
      boundary,
      terrainIds,
      width,
      height,
      gridWidth,
      wrapX,
      gridXBySourceX,
      gridYBySourceY,
      maximumGap
    ),
    gridXBySourceX,
    gridYBySourceY
  };
}
