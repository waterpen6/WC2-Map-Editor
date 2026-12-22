import type { Component } from "./types";
import {
  fillOrganicCoastDistances,
  fillOrganicTraversalCosts,
  MAX_ORGANIC_TRAVERSAL_COST,
  mixOrganicHash,
  selectOrganicSeeds
} from "./organic-field";
import { refineOrganicBoundaries } from "./organic-boundary-refinement";
import { neighboringCell } from "./organic-boundary-moves";

const UNREACHED_DISTANCE = 0x7fffffff;
const OWNER_TRAVERSAL_JITTER_BITS = 1;
const MAX_OWNER_TRAVERSAL_JITTER = (1 << OWNER_TRAVERSAL_JITTER_BITS) - 1;
const RADIAL_GROWTH_COST = 16;

export interface OrganicPartitionWorkspace {
  membership: Uint8Array;
  bestDistance: Int32Array;
  bestOwner: Int16Array;
  traversalCost: Uint8Array;
  coastDistance: Uint8Array;
  seedVisited: Uint8Array;
  seedQueue: Int32Array;
  seedCore: Uint8Array;
  frontierNext: Int32Array;
  frontierPrevious: Int32Array;
  frontierBucket: Int16Array;
}

export function createOrganicPartitionWorkspace(totalCells: number): OrganicPartitionWorkspace {
  
  const queueStorage = new Int32Array(totalCells);
  const coastStorage = new Uint8Array(totalCells);
  return {
    membership: new Uint8Array(totalCells),
    bestDistance: new Int32Array(totalCells),
    bestOwner: new Int16Array(totalCells),
    traversalCost: new Uint8Array(totalCells),
    coastDistance: coastStorage,
    seedVisited: new Uint8Array(totalCells),
    seedQueue: queueStorage,
    seedCore: coastStorage,
    frontierNext: new Int32Array(totalCells),
    frontierPrevious: queueStorage,
    frontierBucket: new Int16Array(totalCells)
  };
}

function organicSeed(component: Component, count: number, componentIndex: number): number {
  return mixOrganicHash(
    (component.cells[0] ?? 0)
    ^ Math.imul(component.source + 1, 0x9e3779b1)
    ^ Math.imul(count + 1, 0x85ebca6b)
    ^ Math.imul(componentIndex + 1, 0xc2b2ae35)
  );
}

function growOrganicComponent(
  component: Component,
  seeds: readonly number[],
  firstAreaId: number,
  areaIds: Int16Array,
  workspace: OrganicPartitionWorkspace,
  width: number,
  height: number,
  wrapX: boolean,
  seed: number,
  protectedCells: Uint8Array
): void {
  const bucketCount = MAX_ORGANIC_TRAVERSAL_COST + MAX_OWNER_TRAVERSAL_JITTER + RADIAL_GROWTH_COST + 1;
  const bucketHeads = new Int32Array(bucketCount);
  const bucketTails = new Int32Array(bucketCount);
  bucketHeads.fill(-1);
  bucketTails.fill(-1);
  let queuedEntries = 0;
  const removeQueued = (cell: number): void => {
    const bucketIndex = workspace.frontierBucket[cell] ?? -1;
    if (bucketIndex < 0) return;
    const previous = workspace.frontierPrevious[cell] ?? -1;
    const next = workspace.frontierNext[cell] ?? -1;
    if (previous >= 0) workspace.frontierNext[previous] = next;
    else bucketHeads[bucketIndex] = next;
    if (next >= 0) workspace.frontierPrevious[next] = previous;
    else bucketTails[bucketIndex] = previous;
    workspace.frontierBucket[cell] = -1;
    workspace.frontierPrevious[cell] = -1;
    workspace.frontierNext[cell] = -1;
    queuedEntries -= 1;
  };
  const enqueue = (cell: number, distance: number): void => {
    if ((workspace.frontierBucket[cell] ?? -1) >= 0) removeQueued(cell);
    const bucketIndex = distance % bucketCount;
    const tail = bucketTails[bucketIndex] ?? -1;
    workspace.frontierPrevious[cell] = tail;
    workspace.frontierNext[cell] = -1;
    workspace.frontierBucket[cell] = bucketIndex;
    if (tail >= 0) workspace.frontierNext[tail] = cell;
    else bucketHeads[bucketIndex] = cell;
    bucketTails[bucketIndex] = cell;
    queuedEntries += 1;
  };
  const initializeCell = (cell: number, owner: number): void => {
    if ((workspace.bestOwner[cell] ?? -1) >= 0) return;
    workspace.bestDistance[cell] = 0;
    workspace.bestOwner[cell] = owner;
    enqueue(cell, 0);
  };
  for (let index = 0; index < seeds.length; index += 1) {
    initializeCell(seeds[index]!, firstAreaId + index);
    protectedCells[seeds[index]!] = 255;
  }
  const coreRadius = Math.max(1, Math.min(4, Math.floor(Math.sqrt(component.cells.length / seeds.length) * 0.22)));
  for (let index = 0; index < seeds.length; index += 1) {
    const cell = seeds[index]!;
    const owner = firstAreaId + index;
    const centerX = cell % width;
    const centerY = Math.floor(cell / width);
    for (let radius = coreRadius; radius >= 1; radius--) {
      const core: number[] = [];
      let complete = true;
      for (let offsetY = -radius; offsetY <= radius && complete; offsetY++) {
        for (let offsetX = -radius; offsetX <= radius; offsetX++) {
          const candidate = neighboringCell(centerX + offsetX, centerY + offsetY, width, height, wrapX);
          const reservedOwner = workspace.bestOwner[candidate] ?? -1;
          if (candidate < 0 || !workspace.membership[candidate] || (reservedOwner >= 0 && reservedOwner !== owner)) {
            complete = false;
            break;
          }
          core.push(candidate);
        }
      }
      if (!complete) continue;
      for (const candidate of core) {
        protectedCells[candidate] = 255;
        initializeCell(candidate, owner);
      }
      break;
    }
  }

  let currentDistance = 0;
  let currentRadius = 0;
  let settled = 0;
  const seedXs = seeds.map(cell => cell % width), seedYs = seeds.map(cell => Math.floor(cell / width));
  const radiusFromSeed = (cell: number, ownerIndex: number): number => {
    let dx = Math.abs(cell % width - seedXs[ownerIndex]!);
    if (wrapX) dx = Math.min(dx, width - dx);
    const dy = Math.floor(cell / width) - seedYs[ownerIndex]!;
    return Math.sqrt(dx * dx + dy * dy);
  };
  const relax = (candidate: number, owner: number, fromCell: number): void => {
    if (workspace.membership[candidate] === 0 || areaIds[candidate] !== -1) return;
    const ownerIndex = owner - firstAreaId;
    const edgeFirst = Math.min(candidate, fromCell);
    const edgeSecond = Math.max(candidate, fromCell);
    
    const nodeJitter = mixOrganicHash(
      candidate
      ^ seed
      ^ Math.imul(ownerIndex + 1, 0x9e3779b1)
    ) >>> (32 - OWNER_TRAVERSAL_JITTER_BITS);
    const edgeJitter = mixOrganicHash(
      Math.imul(edgeFirst + 1, 0x1f123bb5)
      ^ Math.imul(edgeSecond + 1, 0x5f356495)
      ^ seed
      ^ Math.imul(ownerIndex + 1, 0x9e3779b1)
    ) >>> (32 - OWNER_TRAVERSAL_JITTER_BITS);
    const jitter = Math.floor((nodeJitter * 3 + edgeJitter + 2) / 4);
    
    const radial = Math.round(RADIAL_GROWTH_COST * (radiusFromSeed(candidate, ownerIndex) - currentRadius));
    const distance = currentDistance + workspace.traversalCost[candidate]! + jitter + radial;
    const previousDistance = workspace.bestDistance[candidate] ?? UNREACHED_DISTANCE;
    const previousOwner = workspace.bestOwner[candidate] ?? -1;
    if (distance > previousDistance
      || (distance === previousDistance && previousOwner >= 0 && owner >= previousOwner)) return;
    workspace.bestDistance[candidate] = distance;
    workspace.bestOwner[candidate] = owner;
    enqueue(candidate, distance);
  };

  let recoveryCursor = 0;
  while (settled < component.cells.length) {
    if (queuedEntries === 0) {
      while (recoveryCursor < component.cells.length && areaIds[component.cells[recoveryCursor]!] !== -1) recoveryCursor++;
      if (recoveryCursor === component.cells.length) break;
      const orphan = component.cells[recoveryCursor]!;
      let nearest = 0, nearestDistance = Infinity;
      for (let index = 0; index < seeds.length; index++) {
        const dx = Math.abs(orphan % width - seeds[index]! % width);
        const distance = (wrapX ? Math.min(dx, width - dx) : dx)
          + Math.abs(Math.floor(orphan / width) - Math.floor(seeds[index]! / width));
        if (distance < nearestDistance) { nearest = index; nearestDistance = distance; }
      }
      
      workspace.bestOwner[orphan] = firstAreaId + nearest;
      workspace.bestDistance[orphan] = currentDistance = 0;
      enqueue(orphan, 0);
    }
    const bucketIndex = currentDistance % bucketCount;
    const cell = bucketHeads[bucketIndex] ?? -1;
    if (cell < 0) {
      currentDistance += 1;
      continue;
    }
    removeQueued(cell);
    const owner = workspace.bestOwner[cell] ?? -1;
    if (workspace.bestDistance[cell] !== currentDistance
      || workspace.bestOwner[cell] !== owner
      || areaIds[cell] !== -1) continue;
    areaIds[cell] = owner;
    settled += 1;
    const x = cell % width;
    const y = Math.floor(cell / width);
    currentRadius = radiusFromSeed(cell, owner - firstAreaId);
    if (x > 0) relax(cell - 1, owner, cell);
    else if (wrapX && width > 1) relax(cell + width - 1, owner, cell);
    if (x + 1 < width) relax(cell + 1, owner, cell);
    else if (wrapX && width > 1) relax(cell - width + 1, owner, cell);
    if (y > 0) relax(cell - width, owner, cell);
    if (y + 1 < height) relax(cell + width, owner, cell);
  }
}

function relaxSeeds(
  component: Component, seeds: readonly number[], firstAreaId: number,
  areaIds: Int16Array, width: number, height: number, wrapX: boolean
): number[] {
  const sumX = new Float64Array(seeds.length), sumY = new Float64Array(seeds.length);
  const counts = new Uint32Array(seeds.length);
  const offsetX = (cell: number, owner: number): number => {
    const dx = cell % width - seeds[owner]! % width;
    return wrapX ? dx - Math.round(dx / width) * width : dx;
  };
  for (const cell of component.cells) {
    const owner = areaIds[cell]! - firstAreaId;
    sumX[owner] = sumX[owner]! + offsetX(cell, owner);
    sumY[owner] = sumY[owner]! + Math.floor(cell / width);
    counts[owner] = counts[owner]! + 1;
  }
  const next = [...seeds], best = new Float64Array(seeds.length).fill(Infinity);
  for (const cell of component.cells) {
    const id = areaIds[cell]!, owner = id - firstAreaId;
    const x = cell % width, y = Math.floor(cell / width);
    const score = (offsetX(cell, owner) - sumX[owner]! / counts[owner]!) ** 2
      + (y - sumY[owner]! / counts[owner]!) ** 2;
    if (score >= best[owner]!) continue;
    let interior = true;
    for (let dy = -1; dy <= 1 && interior; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (areaIds[neighboringCell(x + dx, y + dy, width, height, wrapX)] !== id) { interior = false; break; }
    }
    if (interior) { next[owner] = cell; best[owner] = score; }
  }
  return next;
}

export function partitionComponentOrganically(
  component: Component,
  count: number,
  componentIndex: number,
  firstAreaId: number,
  areaIds: Int16Array,
  workspace: OrganicPartitionWorkspace,
  width: number,
  height: number,
  wrapX: boolean,
  guidance: Uint8Array | undefined,
  maximumCompactionPasses: number,
  isSea: boolean
): void {
  if (count === 1) {
    for (const cell of component.cells) areaIds[cell] = firstAreaId;
    return;
  }
  if (count >= component.cells.length) {
    for (let index = 0; index < component.cells.length; index += 1) {
      areaIds[component.cells[index]!] = firstAreaId + index;
    }
    return;
  }

  const seed = organicSeed(component, count, componentIndex);
  for (const cell of component.cells) {
    workspace.membership[cell] = 1;
    workspace.bestDistance[cell] = UNREACHED_DISTANCE;
    workspace.bestOwner[cell] = -1;
    workspace.frontierNext[cell] = -1;
    workspace.frontierBucket[cell] = -1;
  }
  try {
    const coastDistances = fillOrganicCoastDistances(
      component,
      workspace.membership,
      workspace.coastDistance,
      workspace.seedQueue,
      width,
      height,
      wrapX,
      isSea
    );
    fillOrganicTraversalCosts(
      component,
      workspace.traversalCost,
      count,
      width,
      seed,
      guidance,
      coastDistances
    );
    let seeds = selectOrganicSeeds(
      component,
      count,
      width,
      height,
      wrapX,
      seed,
      guidance,
      workspace.membership,
      workspace.seedVisited,
      workspace.seedQueue,
      coastDistances,
      isSea
    );
    
    for (const cell of component.cells) workspace.seedCore[cell] = 0;
    growOrganicComponent(
      component,
      seeds,
      firstAreaId,
      areaIds,
      workspace,
      width,
      height,
      wrapX,
      seed,
      workspace.seedCore
    );
    const relaxationPasses = guidance ? 0 : component.cells.length >= 1_000_000 ? 1 : 2;
    for (let pass = 0; pass < relaxationPasses; pass++) {
      const next = relaxSeeds(component, seeds, firstAreaId, areaIds, width, height, wrapX);
      if (next.every((cell, index) => cell === seeds[index])) break;
      seeds = next;
      for (const cell of component.cells) {
        areaIds[cell] = -1;
        workspace.bestDistance[cell] = UNREACHED_DISTANCE;
        workspace.bestOwner[cell] = -1;
        workspace.frontierNext[cell] = -1;
        workspace.frontierBucket[cell] = -1;
        workspace.seedCore[cell] = 0;
      }
      growOrganicComponent(component, seeds, firstAreaId, areaIds, workspace, width, height, wrapX, seed, workspace.seedCore);
    }
    refineOrganicBoundaries(
      component,
      areaIds,
      workspace.membership,
      firstAreaId,
      seeds.length,
      width,
      height,
      wrapX,
      guidance,
      workspace.seedCore,
      maximumCompactionPasses
    );
  } finally {
    for (const cell of component.cells) {
      workspace.membership[cell] = 0;
      workspace.seedCore[cell] = 0;
    }
  }
}
