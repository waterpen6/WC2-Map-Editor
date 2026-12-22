import { buildHighResolutionBoundaryMask } from "./high-resolution-boundaries";


export const MINIMUM_SOURCE_REGION_PIXELS = 16;

export interface HighResolutionRegions {
  labels: Int32Array;
  sizes: number[];
  terrains: number[];
}

export function labelTerrainRegions(
  boundary: Uint8Array,
  terrainIds: Int32Array,
  width: number,
  height: number,
  gridWidth: number,
  wrapX: boolean,
  gridXBySourceX: Int32Array,
  gridYBySourceY: Int32Array
): HighResolutionRegions {
  const labels = new Int32Array(boundary.length);
  labels.fill(-1);
  const queue = new Int32Array(boundary.length);
  const sizes: number[] = [];
  const terrains: number[] = [];
  let nextRegion = 0;

  for (let start = 0; start < boundary.length; start += 1) {
    if (boundary[start] || labels[start]! >= 0) continue;
    const startX = start % width;
    const startY = Math.floor(start / width);
    const terrain = terrainIds[gridYBySourceY[startY]! * gridWidth + gridXBySourceX[startX]!]!;
    if (terrain < 0) continue;
    let head = 0;
    let tail = 0;
    labels[start] = nextRegion;
    queue[tail++] = start;
    while (head < tail) {
      const cell = queue[head++]!;
      const x = cell % width;
      const y = Math.floor(cell / width);
      const visit = (candidate: number): void => {
        if (boundary[candidate] || labels[candidate]! >= 0) return;
        const candidateX = candidate % width;
        const candidateY = Math.floor(candidate / width);
        if (terrainIds[gridYBySourceY[candidateY]! * gridWidth + gridXBySourceX[candidateX]!]
          !== terrain) return;
        labels[candidate] = nextRegion;
        queue[tail++] = candidate;
      };
      if (x > 0) visit(cell - 1);
      else if (wrapX && width > 1) visit(cell + width - 1);
      if (x + 1 < width) visit(cell + 1);
      else if (wrapX && width > 1) visit(cell - width + 1);
      if (y > 0) visit(cell - width);
      if (y + 1 < height) visit(cell + width);
    }
    sizes.push(tail);
    terrains.push(terrain);
    nextRegion += 1;
  }
  return { labels, sizes, terrains };
}

function dominantRegionInBlock(
  labels: Int32Array,
  sizes: readonly number[],
  terrains: readonly number[],
  terrain: number,
  sourceWidth: number,
  startX: number,
  endX: number,
  startY: number,
  endY: number,
  candidates: Int32Array,
  counts: Uint32Array
): number {
  let candidateCount = 0;
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const label = labels[y * sourceWidth + x] ?? -1;
      if (label < 0 || terrains[label] !== terrain || (sizes[label] ?? 0) < MINIMUM_SOURCE_REGION_PIXELS) continue;
      let candidateIndex = 0;
      while (candidateIndex < candidateCount && candidates[candidateIndex] !== label) candidateIndex += 1;
      if (candidateIndex === candidateCount) {
        candidates[candidateCount] = label;
        counts[candidateCount] = 1;
        candidateCount += 1;
      } else counts[candidateIndex] = (counts[candidateIndex] ?? 0) + 1;
    }
  }
  let selected = -1;
  let selectedCount = 0;
  for (let index = 0; index < candidateCount; index += 1) {
    const count = counts[index] ?? 0;
    const candidate = candidates[index] ?? -1;
    if (count > selectedCount || (count === selectedCount && candidate < selected)) {
      selected = candidate;
      selectedCount = count;
    }
    counts[index] = 0;
  }
  return selected;
}

function fillUnassignedSources(
  sources: Int32Array,
  terrainIds: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  nextSource: number
): void {
  const queue = new Int32Array(sources.length);
  let head = 0;
  let tail = 0;
  for (let cell = 0; cell < sources.length; cell += 1) {
    if (sources[cell]! > 0 && terrainIds[cell]! >= 0) queue[tail++] = cell;
  }
  const visit = (candidate: number, source: number, terrain: number): void => {
    if (sources[candidate]! >= 0 || terrainIds[candidate] !== terrain) return;
    sources[candidate] = source;
    queue[tail++] = candidate;
  };
  while (head < tail) {
    const cell = queue[head++]!;
    const x = cell % width;
    const y = Math.floor(cell / width);
    const source = sources[cell]!;
    const terrain = terrainIds[cell]!;
    if (x > 0) visit(cell - 1, source, terrain);
    else if (wrapX && width > 1) visit(cell + width - 1, source, terrain);
    if (x + 1 < width) visit(cell + 1, source, terrain);
    else if (wrapX && width > 1) visit(cell - width + 1, source, terrain);
    if (y > 0) visit(cell - width, source, terrain);
    if (y + 1 < height) visit(cell + width, source, terrain);
  }

  for (let start = 0; start < sources.length; start += 1) {
    const terrain = terrainIds[start]!;
    if (sources[start]! >= 0 || terrain < 0) continue;
    head = 0;
    tail = 0;
    sources[start] = nextSource;
    queue[tail++] = start;
    while (head < tail) {
      const cell = queue[head++]!;
      const x = cell % width;
      const y = Math.floor(cell / width);
      if (x > 0) visit(cell - 1, nextSource, terrain);
      else if (wrapX && width > 1) visit(cell + width - 1, nextSource, terrain);
      if (x + 1 < width) visit(cell + 1, nextSource, terrain);
      else if (wrapX && width > 1) visit(cell - width + 1, nextSource, terrain);
      if (y > 0) visit(cell - width, nextSource, terrain);
      if (y + 1 < height) visit(cell + width, nextSource, terrain);
    }
    nextSource += 1;
  }
}

export function detectHighResolutionRegionSources(
  image: ImageData,
  terrainIds: Int32Array,
  gridWidth: number,
  gridHeight: number,
  wrapX: boolean,
  transparentThreshold: number,
  colorTolerance: number
): Int32Array | null {
  const boundary = buildHighResolutionBoundaryMask(
    image,
    terrainIds,
    gridWidth,
    gridHeight,
    wrapX,
    transparentThreshold,
    colorTolerance
  );
  if (!boundary) return null;
  const regions = labelTerrainRegions(
    boundary.cells,
    terrainIds,
    image.width,
    image.height,
    gridWidth,
    wrapX,
    boundary.gridXBySourceX,
    boundary.gridYBySourceY
  );
  if (regions.sizes.filter((size) => size >= MINIMUM_SOURCE_REGION_PIXELS).length < 2) return null;

  return projectRegionSources(regions, image.width, image.height, terrainIds, gridWidth, gridHeight, wrapX);
}

export function projectRegionSources(
  regions: HighResolutionRegions,
  sourceWidth: number,
  sourceHeight: number,
  terrainIds: Int32Array,
  gridWidth: number,
  gridHeight: number,
  wrapX: boolean
): Int32Array {
  const maximumBlockCells = Math.max(
    1,
    (Math.ceil(sourceWidth / gridWidth) + 1) * (Math.ceil(sourceHeight / gridHeight) + 1)
  );
  const candidates = new Int32Array(maximumBlockCells);
  const counts = new Uint32Array(maximumBlockCells);
  const sources = new Int32Array(gridWidth * gridHeight);
  sources.fill(-1);
  for (let gridY = 0; gridY < gridHeight; gridY += 1) {
    const startY = Math.floor(gridY * sourceHeight / gridHeight);
    const endY = Math.max(startY + 1, Math.floor((gridY + 1) * sourceHeight / gridHeight));
    for (let gridX = 0; gridX < gridWidth; gridX += 1) {
      const gridCell = gridY * gridWidth + gridX;
      if (terrainIds[gridCell]! < 0) continue;
      const startX = Math.floor(gridX * sourceWidth / gridWidth);
      const endX = Math.max(startX + 1, Math.floor((gridX + 1) * sourceWidth / gridWidth));
      const region = dominantRegionInBlock(
        regions.labels,
        regions.sizes,
        regions.terrains,
        terrainIds[gridCell]!,
        sourceWidth,
        startX,
        endX,
        startY,
        endY,
        candidates,
        counts
      );
      if (region >= 0) sources[gridCell] = region + 1;
    }
  }
  fillUnassignedSources(
    sources,
    terrainIds,
    gridWidth,
    gridHeight,
    wrapX,
    regions.sizes.length + 1
  );
  return sources;
}
