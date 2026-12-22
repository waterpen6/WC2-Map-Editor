import type { Component } from "./types";
import { SEA_TERRAIN_SOURCE } from "./terrain-mask";

export const MAX_ORGANIC_TRAVERSAL_COST = 192;
const GUIDANCE_BARRIER_THRESHOLD = 72;
const GUIDANCE_COST_SCALE = 148;
const SEA_SEED_CORE_RADIUS = 2;
const MINIMUM_EDGE_CORRIDOR_SPAN = 32;
const SEA_COAST_INFLUENCE_DISTANCE = 7;
const SEA_COAST_COST_STEP = 4;

export function mixOrganicHash(value: number): number {
  let mixed = value >>> 0;
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x7feb352d);
  mixed = Math.imul(mixed ^ (mixed >>> 15), 0x846ca68b);
  return (mixed ^ (mixed >>> 16)) >>> 0;
}

function hashUnit(x: number, y: number, seed: number): number {
  return (mixOrganicHash(
    Math.imul(x, 0x1f123bb5)
    ^ Math.imul(y, 0x5f356495)
    ^ seed
  ) & 0xffffff) / 0xffffff;
}

function smoothstep(value: number): number {
  return value * value * (3 - 2 * value);
}

function valueNoise(x: number, y: number, scale: number, seed: number): number {
  const scaledX = x / scale;
  const scaledY = y / scale;
  const left = Math.floor(scaledX);
  const top = Math.floor(scaledY);
  const offsetX = smoothstep(scaledX - left);
  const offsetY = smoothstep(scaledY - top);
  const topValue = hashUnit(left, top, seed) * (1 - offsetX)
    + hashUnit(left + 1, top, seed) * offsetX;
  const bottomValue = hashUnit(left, top + 1, seed) * (1 - offsetX)
    + hashUnit(left + 1, top + 1, seed) * offsetX;
  return topValue * (1 - offsetY) + bottomValue * offsetY;
}

function noiseSampler(width: number, height: number, scale: number, seed: number, samples: number): (x: number, y: number) => number {
  const columns = Math.ceil(width / scale) + 1;
  const rows = Math.ceil(height / scale) + 1;
  
  if (columns * rows > Math.min(262144, samples / 2) || width > samples) {
    return (x, y) => valueNoise(x, y, scale, seed);
  }
  const lattice = new Float64Array(columns * rows);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) lattice[y * columns + x] = hashUnit(x, y, seed);
  }
  const lefts = new Int32Array(width);
  const offsets = new Float64Array(width);
  for (let x = 0; x < width; x++) {
    lefts[x] = Math.floor(x / scale);
    offsets[x] = smoothstep(x / scale - lefts[x]!);
  }
  return (x, y) => {
    const left = lefts[x]!;
    const top = Math.floor(y / scale);
    const offsetX = offsets[x]!;
    const offsetY = smoothstep(y / scale - top);
    const index = top * columns + left;
    const topValue = lattice[index]! * (1 - offsetX) + lattice[index + 1]! * offsetX;
    const bottomValue = lattice[index + columns]! * (1 - offsetX) + lattice[index + columns + 1]! * offsetX;
    return topValue * (1 - offsetY) + bottomValue * offsetY;
  };
}

interface SeedCandidate {
  cell: number;
  x: number;
  y: number;
  preferred: boolean;
  guidance: number;
  coastDistance: number;
  priority: number;
}

function guidanceBasinSeeds(
  component: Component,
  count: number,
  width: number,
  height: number,
  wrapX: boolean,
  seed: number,
  guidance: Uint8Array,
  membership: Uint8Array,
  visited: Uint8Array,
  queue: Int32Array
): number[] {
  const basins: Array<{ cell: number; size: number; priority: number }> = [];
  for (const start of component.cells) {
    if (visited[start]) continue;
    if ((guidance[start] ?? 0) >= GUIDANCE_BARRIER_THRESHOLD) {
      visited[start] = 1;
      continue;
    }
    let head = 0;
    let tail = 0;
    let sumX = 0;
    let sumY = 0;
    visited[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const cell = queue[head++]!;
      const x = cell % width;
      const y = Math.floor(cell / width);
      sumX += x;
      sumY += y;
      const visit = (candidate: number): void => {
        if (candidate < 0
          || visited[candidate]
          || membership[candidate] === 0
          || (guidance[candidate] ?? 0) >= GUIDANCE_BARRIER_THRESHOLD) return;
        visited[candidate] = 1;
        queue[tail++] = candidate;
      };
      if (x > 0) visit(cell - 1);
      else if (wrapX && width > 1) visit(cell + width - 1);
      if (x + 1 < width) visit(cell + 1);
      else if (wrapX && width > 1) visit(cell - width + 1);
      if (y > 0) visit(cell - width);
      if (y + 1 < height) visit(cell + width);
    }
    const centerX = sumX / tail;
    const centerY = sumY / tail;
    let bestCell = queue[0]!;
    let bestDistance = Number.POSITIVE_INFINITY;
    let bestPriority = Number.POSITIVE_INFINITY;
    for (let index = 0; index < tail; index += 1) {
      const cell = queue[index]!;
      const x = cell % width;
      const y = Math.floor(cell / width);
      const distance = wrapX
        ? mixOrganicHash(cell ^ seed)
        : (x - centerX) ** 2 + (y - centerY) ** 2;
      const priority = mixOrganicHash(cell ^ seed);
      if (distance < bestDistance || (distance === bestDistance && priority < bestPriority)) {
        bestCell = cell;
        bestDistance = distance;
        bestPriority = priority;
      }
    }
    basins.push({ cell: bestCell, size: tail, priority: bestPriority });
  }
  for (const cell of component.cells) visited[cell] = 0;
  const minimumBasinSize = Math.max(6, Math.floor(component.cells.length / count * 0.18));
  const significant = basins
    .filter((basin) => basin.size >= minimumBasinSize)
    .sort((left, right) => right.size - left.size || left.priority - right.priority);
  return significant.length >= 2
    ? significant.slice(0, count).map((basin) => basin.cell)
    : [];
}

function hasPlacementCore(
  cell: number,
  membership: Uint8Array,
  width: number,
  height: number,
  wrapX: boolean,
  radius = 1
): boolean {
  const centerX = cell % width;
  const centerY = Math.floor(cell / width);
  for (let offsetY = -radius; offsetY <= radius; offsetY += 1) {
    const y = centerY + offsetY;
    if (y < 0 || y >= height) return false;
    for (let offsetX = -radius; offsetX <= radius; offsetX += 1) {
      let x = centerX + offsetX;
      if (wrapX) x = (x + width) % width;
      if (x < 0 || x >= width || !membership[y * width + x]) return false;
    }
  }
  return true;
}

function collectSeedCandidates(
  cells: readonly number[] | Int32Array,
  count: number,
  width: number,
  height: number,
  seed: number,
  guidance: Uint8Array | undefined,
  coastDistances: Uint8Array | undefined,
  spacingFactor: number,
  preferredCells?: Uint8Array
): SeedCandidate[] {
  const averageSpacing = Math.sqrt(cells.length / count);
  const candidateSpacing = Math.max(1, averageSpacing * spacingFactor);
  const warpScale = Math.max(5, averageSpacing * 3.2);
  const buckets = new Map<number, SeedCandidate>();
  const warpX = noiseSampler(width, height, warpScale, seed ^ 0x243f6a88, cells.length);
  const warpY = noiseSampler(width, height, warpScale, seed ^ 0x85a308d3, cells.length);
  for (const cell of cells) {
    const x = cell % width;
    const y = Math.floor(cell / width);
    const warpedX = x + (warpX(x, y) - 0.5) * averageSpacing * 0.72;
    const warpedY = y + (warpY(x, y) - 0.5) * averageSpacing * 0.72;
    const column = Math.floor(warpedX / candidateSpacing);
    const row = Math.floor(warpedY / candidateSpacing);
    const key = row * 131071 + column;
    const candidate: SeedCandidate = {
      cell,
      x,
      y,
      preferred: preferredCells?.[cell] === 1,
      guidance: guidance?.[cell] ?? 0,
      coastDistance: coastDistances?.[cell] ?? 0,
      priority: mixOrganicHash(cell ^ seed)
    };
    const current = buckets.get(key);
    if (!current
      || Number(candidate.preferred) > Number(current.preferred)
      || (candidate.preferred === current.preferred && candidate.guidance < current.guidance)
      || (candidate.preferred === current.preferred
        && candidate.guidance === current.guidance
        && candidate.coastDistance > current.coastDistance)
      || (candidate.preferred === current.preferred
        && candidate.guidance === current.guidance
        && candidate.coastDistance === current.coastDistance
        && candidate.priority < current.priority)) {
      buckets.set(key, candidate);
    }
  }
  return [...buckets.values()];
}

export function selectOrganicSeeds(
  component: Component,
  count: number,
  width: number,
  height: number,
  wrapX: boolean,
  seed: number,
  guidance?: Uint8Array,
  membership?: Uint8Array,
  visited?: Uint8Array,
  queue?: Int32Array,
  coastDistances?: Uint8Array,
  isSea = component.source === SEA_TERRAIN_SOURCE
): number[] {
  const placementCells = membership
    ? component.cells.filter((cell) => hasPlacementCore(cell, membership, width, height, wrapX))
    : [];
  const requirePlacementCore = placementCells.length >= count;
  const seaPlacementBuffer = isSea && membership && coastDistances
    ? Int32Array.from(placementCells).filter((cell) => hasPlacementCore(
        cell,
        membership,
        width,
        height,
        wrapX,
        SEA_SEED_CORE_RADIUS
      ))
    : new Int32Array();
  const edgeCells: number[] = [];
  const seaEdgePreferenceMask = isSea && seaPlacementBuffer.length >= count && visited && membership
    ? visited
    : undefined;
  if (seaEdgePreferenceMask && membership) {
    for (const cell of seaPlacementBuffer) seaEdgePreferenceMask[cell] = 1;
    const edgeDepth = SEA_SEED_CORE_RADIUS;
    const inwardDistance = SEA_SEED_CORE_RADIUS * 2;
    const appendLongRuns = (
      length: number,
      cellAt: (offset: number) => number,
      supportAt: (offset: number) => number,
      inwardAt: (offset: number) => number
    ): void => {
      let runStart = -1;
      for (let offset = 0; offset <= length; offset += 1) {
        const matches = offset < length
          && membership[cellAt(offset)] === 1
          && membership[supportAt(offset)] === 1
          && membership[inwardAt(offset)] === 0;
        if (matches && runStart < 0) runStart = offset;
        if (matches || runStart < 0) continue;
        if (offset - runStart >= MINIMUM_EDGE_CORRIDOR_SPAN) {
          for (let member = runStart; member < offset; member += 1) {
            const cell = cellAt(member);
            if (seaEdgePreferenceMask[cell] !== 0) continue;
            seaEdgePreferenceMask[cell] = 2;
            edgeCells.push(cell);
          }
        }
        runStart = -1;
      }
    };
    for (let depth = 0; depth < edgeDepth; depth += 1) {
      const topY = depth;
      const bottomY = height - 1 - depth;
      appendLongRuns(
        width,
        (x) => topY * width + x,
        (x) => Math.min(height - 1, topY + 1) * width + x,
        (x) => Math.min(height - 1, topY + inwardDistance) * width + x
      );
      appendLongRuns(
        width,
        (x) => bottomY * width + x,
        (x) => Math.max(0, bottomY - 1) * width + x,
        (x) => Math.max(0, bottomY - inwardDistance) * width + x
      );
      if (!wrapX) {
        const leftX = depth;
        const rightX = width - 1 - depth;
        appendLongRuns(
          height,
          (y) => y * width + leftX,
          (y) => y * width + Math.min(width - 1, leftX + 1),
          (y) => y * width + Math.min(width - 1, leftX + inwardDistance)
        );
        appendLongRuns(
          height,
          (y) => y * width + rightX,
          (y) => y * width + Math.max(0, rightX - 1),
          (y) => y * width + Math.max(0, rightX - inwardDistance)
        );
      }
    }
  }
  let seaPlacementCells = seaPlacementBuffer;
  if (edgeCells.length) {
    seaPlacementCells = new Int32Array(seaPlacementBuffer.length + edgeCells.length);
    seaPlacementCells.set(seaPlacementBuffer);
    seaPlacementCells.set(edgeCells, seaPlacementBuffer.length);
  }
  const candidateCells = seaEdgePreferenceMask
    ? seaPlacementCells
    : seaPlacementCells.length >= count
      ? seaPlacementCells
    : requirePlacementCore ? placementCells : component.cells;
  let candidates = collectSeedCandidates(
    candidateCells,
    count,
    width,
    height,
    seed,
    guidance,
    coastDistances,
    0.85,
    seaEdgePreferenceMask
  );
  if (candidates.length < count) {
    candidates = collectSeedCandidates(
      candidateCells,
      count,
      width,
      height,
      seed,
      guidance,
      coastDistances,
      0.55,
      seaEdgePreferenceMask
    );
  }
  if (candidates.length < count) {
    candidates = [];
    for (const cell of candidateCells) {
      candidates.push({
        cell,
        x: cell % width,
        y: Math.floor(cell / width),
        preferred: seaEdgePreferenceMask ? seaEdgePreferenceMask[cell] === 1 : true,
        guidance: guidance?.[cell] ?? 0,
        coastDistance: coastDistances?.[cell] ?? 0,
        priority: mixOrganicHash(cell ^ seed)
      });
    }
  }
  if (seaEdgePreferenceMask) {
    for (const cell of component.cells) seaEdgePreferenceMask[cell] = 0;
  }

  const detectedForcedSeeds = guidance && membership && visited && queue
    ? guidanceBasinSeeds(
        component,
        count,
        width,
        height,
        wrapX,
        seed,
        guidance,
        membership,
        visited,
        queue
      )
    : [];
  const forcedSeeds = requirePlacementCore
    ? detectedForcedSeeds.filter((cell) => hasPlacementCore(cell, membership!, width, height, wrapX))
    : detectedForcedSeeds;
  const candidateIndexByCell = new Map(candidates.map((candidate, index) => [candidate.cell, index]));
  for (const cell of forcedSeeds) {
    if (candidateIndexByCell.has(cell)) continue;
    candidateIndexByCell.set(cell, candidates.length);
    candidates.push({
      cell,
      x: cell % width,
      y: Math.floor(cell / width),
      preferred: hasPlacementCore(cell, membership!, width, height, wrapX),
      guidance: guidance?.[cell] ?? 0,
      coastDistance: coastDistances?.[cell] ?? 0,
      priority: mixOrganicHash(cell ^ seed)
    });
  }

  const selected = new Uint8Array(candidates.length);
  const nearestDistance = new Float64Array(candidates.length);
  nearestDistance.fill(Number.POSITIVE_INFINITY);
  const seeds: number[] = [];
  const keepPlacementCoresDisjoint = requirePlacementCore && component.cells.length >= count * 9;
  const blockedPlacementCoreCenters = new Set<number>();
  const overlapsSelectedPlacementCore = (candidate: SeedCandidate): boolean => {
    return keepPlacementCoresDisjoint && blockedPlacementCoreCenters.has(candidate.cell);
  };
  const reservePlacementCore = (cell: number): void => {
    if (!keepPlacementCoresDisjoint) return;
    const centerX = cell % width;
    const centerY = Math.floor(cell / width);
    for (let offsetY = -2; offsetY <= 2; offsetY += 1) {
      const y = centerY + offsetY;
      if (y < 0 || y >= height) continue;
      for (let offsetX = -2; offsetX <= 2; offsetX += 1) {
        let x = centerX + offsetX;
        if (wrapX) x = (x + width) % width;
        if (x >= 0 && x < width) blockedPlacementCoreCenters.add(y * width + x);
      }
    }
  };
  const updateNearestDistance = (chosenIndex: number): void => {
    const chosen = candidates[chosenIndex]!;
    for (let index = 0; index < candidates.length; index += 1) {
      if (selected[index]) continue;
      const candidate = candidates[index]!;
      let distanceX = Math.abs(candidate.x - chosen.x);
      if (wrapX) distanceX = Math.min(distanceX, width - distanceX);
      const distanceY = candidate.y - chosen.y;
      const distance = distanceX * distanceX + distanceY * distanceY;
      if (distance < nearestDistance[index]!) nearestDistance[index] = distance;
    }
  };
  const chooseNext = (): number => {
    let nextIndex = -1;
    let nextScore = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < candidates.length; index += 1) {
      if (selected[index] || overlapsSelectedPlacementCore(candidates[index]!)) continue;
      const candidate = candidates[index]!;
      const variation = 0.88 + (candidate.priority & 0xffff) / 0xffff * 0.24;
      const guidancePenalty = 1 + candidate.guidance / 40;
      const coastPreference = candidate.coastDistance > 0
        ? 1 + Math.min(candidate.coastDistance, SEA_COAST_INFLUENCE_DISTANCE) * 0.035
        : 1.28;
      const score = nearestDistance[index]! * variation * coastPreference / guidancePenalty;
      if (score > nextScore
        || (score === nextScore && candidate.priority < (candidates[nextIndex]?.priority ?? Infinity))) {
        nextScore = score;
        nextIndex = index;
      }
    }
    return nextIndex;
  };
  const updateNearestDistanceAndChooseNext = (chosenIndex: number): number => {
    const chosen = candidates[chosenIndex]!;
    let nextIndex = -1;
    let nextScore = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < candidates.length; index += 1) {
      if (selected[index] || overlapsSelectedPlacementCore(candidates[index]!)) continue;
      const candidate = candidates[index]!;
      let distanceX = Math.abs(candidate.x - chosen.x);
      if (wrapX) distanceX = Math.min(distanceX, width - distanceX);
      const distanceY = candidate.y - chosen.y;
      const distance = distanceX * distanceX + distanceY * distanceY;
      if (distance < nearestDistance[index]!) nearestDistance[index] = distance;
      const variation = 0.88 + (candidate.priority & 0xffff) / 0xffff * 0.24;
      const guidancePenalty = 1 + candidate.guidance / 40;
      const coastPreference = candidate.coastDistance > 0
        ? 1 + Math.min(candidate.coastDistance, SEA_COAST_INFLUENCE_DISTANCE) * 0.035
        : 1.28;
      const score = nearestDistance[index]! * variation * coastPreference / guidancePenalty;
      if (score > nextScore
        || (score === nextScore && candidate.priority < (candidates[nextIndex]?.priority ?? Infinity))) {
        nextScore = score;
        nextIndex = index;
      }
    }
    return nextIndex;
  };

  for (const cell of forcedSeeds) {
    const forcedIndex = candidateIndexByCell.get(cell)!;
    if (selected[forcedIndex]
      || seeds.length === count
      || overlapsSelectedPlacementCore(candidates[forcedIndex]!)) continue;
    selected[forcedIndex] = 1;
    seeds.push(cell);
    reservePlacementCore(cell);
  }
  for (let index = 0; index < candidates.length; index += 1) {
    if (selected[index]) updateNearestDistance(index);
  }

  let candidateIndex = forcedSeeds.length > 0 ? chooseNext() : 0;
  if (forcedSeeds.length === 0) {
    for (let index = 1; index < candidates.length; index += 1) {
      const candidate = candidates[index]!;
      const current = candidates[candidateIndex]!;
      if (Number(candidate.preferred) > Number(current.preferred)
        || (candidate.preferred === current.preferred && candidate.guidance < current.guidance)
        || (candidate.preferred === current.preferred
          && candidate.guidance === current.guidance
          && candidate.coastDistance > current.coastDistance)
        || (candidate.guidance === current.guidance
          && candidate.preferred === current.preferred
          && candidate.coastDistance === current.coastDistance
          && candidate.priority < current.priority)) candidateIndex = index;
    }
  }
  while (seeds.length < count && candidateIndex >= 0) {
    selected[candidateIndex] = 1;
    const cell = candidates[candidateIndex]!.cell;
    seeds.push(cell);
    reservePlacementCore(cell);
    candidateIndex = updateNearestDistanceAndChooseNext(candidateIndex);
  }
  if (keepPlacementCoresDisjoint && seeds.length < count) {
    for (const cell of placementCells) {
      if (seeds.length === count || blockedPlacementCoreCenters.has(cell)) continue;
      seeds.push(cell);
      reservePlacementCore(cell);
    }
  }
  if (seeds.length < count) {
    const chosen = new Set(seeds);
    for (let index = 0; index < candidates.length && seeds.length < count; index += 1) {
      if (chosen.has(candidates[index]!.cell)) continue;
      selected[index] = 1;
      seeds.push(candidates[index]!.cell);
      chosen.add(candidates[index]!.cell);
    }
  }
  return seeds;
}

export function fillOrganicCoastDistances(
  component: Component,
  membership: Uint8Array,
  distances: Uint8Array,
  queue: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  isSea = component.source === SEA_TERRAIN_SOURCE
): Uint8Array | undefined {
  for (const cell of component.cells) distances[cell] = 0;
  if (!isSea) return undefined;

  let head = 0;
  let tail = 0;
  const isLandNeighbor = (cell: number, x: number, y: number): boolean => {
    if (y > 0 && !membership[cell - width]) return true;
    if (y + 1 < height && !membership[cell + width]) return true;
    if (x > 0) {
      if (!membership[cell - 1]) return true;
    } else if (wrapX && width > 1 && !membership[cell + width - 1]) return true;
    if (x + 1 < width) {
      if (!membership[cell + 1]) return true;
    } else if (wrapX && width > 1 && !membership[cell - width + 1]) return true;
    return false;
  };
  for (const cell of component.cells) {
    const x = cell % width;
    const y = Math.floor(cell / width);
    if (!isLandNeighbor(cell, x, y)) continue;
    distances[cell] = 1;
    queue[tail++] = cell;
  }
  if (tail === 0) return undefined;

  const visit = (candidate: number, nextDistance: number): void => {
    if (candidate < 0 || !membership[candidate] || distances[candidate]) return;
    distances[candidate] = nextDistance;
    queue[tail++] = candidate;
  };
  while (head < tail) {
    const cell = queue[head++]!;
    const distance = distances[cell] ?? 0;
    if (distance >= SEA_COAST_INFLUENCE_DISTANCE) continue;
    const nextDistance = distance + 1;
    const x = cell % width;
    const y = Math.floor(cell / width);
    if (x > 0) visit(cell - 1, nextDistance);
    else if (wrapX && width > 1) visit(cell + width - 1, nextDistance);
    if (x + 1 < width) visit(cell + 1, nextDistance);
    else if (wrapX && width > 1) visit(cell - width + 1, nextDistance);
    if (y > 0) visit(cell - width, nextDistance);
    if (y + 1 < height) visit(cell + width, nextDistance);
  }
  return distances;
}

export function fillOrganicTraversalCosts(
  component: Component,
  costs: Uint8Array,
  count: number,
  width: number,
  seed: number,
  guidance?: Uint8Array,
  coastDistances?: Uint8Array
): void {
  const averageSpacing = Math.sqrt(component.cells.length / count);
  const broadScale = Math.max(5, averageSpacing * 2.4);
  const detailScale = Math.max(2, averageSpacing * 0.62);
  const broadNoise = noiseSampler(width, costs.length / width, broadScale, seed ^ 0x13198a2e, component.cells.length);
  const detailNoise = noiseSampler(width, costs.length / width, detailScale, seed ^ 0x03707344, component.cells.length);
  for (const cell of component.cells) {
    const x = cell % width;
    const y = Math.floor(cell / width);
    const broad = broadNoise(x, y);
    const detail = detailNoise(x, y);
    
    
    const organic = 24 + Math.round((broad * 0.35 + detail * 0.65) * 20);
    const guided = Math.round((guidance?.[cell] ?? 0) / 255 * GUIDANCE_COST_SCALE);
    const coastDistance = coastDistances?.[cell] ?? 0;
    const coast = coastDistance > 0
      ? (SEA_COAST_INFLUENCE_DISTANCE - coastDistance + 1) * SEA_COAST_COST_STEP
      : 0;
    costs[cell] = Math.min(MAX_ORGANIC_TRAVERSAL_COST, organic + guided + coast);
  }
}
