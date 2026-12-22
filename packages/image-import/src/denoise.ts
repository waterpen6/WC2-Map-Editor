import { MAX_IMAGE_COLOR_TOLERANCE } from '@wc2/domain';
const TARGET_RELATIVE_MINIMUM_COMPONENT_RATIO = 0.04;
export const DENSE_TARGET_AREA_COUNT = 512;

export function isDenseAreaTarget(targetAreaCount: number | undefined): boolean {
  return Math.round(targetAreaCount ?? 0) >= DENSE_TARGET_AREA_COUNT;
}

export function targetRelativeMinimumComponentCells(
  totalCells: number,
  targetAreaCount: number | undefined,
  minimumCells: number,
  ratio = TARGET_RELATIVE_MINIMUM_COMPONENT_RATIO
): number {
  const expectedCount = Math.max(2, Math.round(targetAreaCount ?? 256));
  return Math.max(
    minimumCells,
    Math.floor(totalCells / expectedCount * ratio)
  );
}

export function denoiseRegionIds(
  source: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  tolerance: number
): Int32Array {
  const normalized = Math.max(0, Math.min(MAX_IMAGE_COLOR_TOLERANCE, tolerance));
  if (normalized <= 0) return source;
  let result: Int32Array = source.slice();
  const passes = Math.max(1, Math.ceil(normalized / 28));
  const majority = Math.max(4, 7 - Math.floor(normalized / 24));
  for (let pass = 0; pass < passes; pass += 1) result = majorityPass(result, width, height, wrapX, majority);
  const minimumCells = 1 + Math.round((normalized / 100) ** 2 * 72);
  return mergeSmallRegionComponents(result, width, height, wrapX, minimumCells);
}

function majorityPass(source: Int32Array, width: number, height: number, wrapX: boolean, threshold: number): Int32Array {
  const result = source.slice();
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const current = source[index] ?? -1;
      if (current < 0) continue;
      const counts = new Map<number, number>();
      for (let offsetY = -1; offsetY <= 1; offsetY += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          if (offsetX === 0 && offsetY === 0) continue;
          const neighbor = indexAt(x + offsetX, y + offsetY, width, height, wrapX);
          const id = neighbor < 0 ? -1 : source[neighbor] ?? -1;
          if (id >= 0) counts.set(id, (counts.get(id) ?? 0) + 1);
        }
      }
      const winner = [...counts].sort((left, right) => right[1] - left[1] || left[0] - right[0])[0];
      if (winner && winner[0] !== current && winner[1] >= threshold) result[index] = winner[0];
    }
  }
  return result;
}

export interface RegionComponentProfile {
  source: number;
  group: number;
  size: number;
  width: number;
  height: number;
  fill: number;
  aspect: number;
  hasPlacementCore: boolean;
  crossesHorizontalSeam: boolean;
}

export interface RegionComponentMergeOptions {
  minimumCellsByGroup: ReadonlyMap<number, number>;
  maximumCellsByGroup: ReadonlyMap<number, number>;
  countTargets?: { groupIds: Int32Array; counts: ReadonlyMap<number, number> };
}

export function mergeSmallRegionComponents(
  source: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  minimumCells: number,
  groupIds?: Int32Array,
  preservedSources?: ReadonlySet<number>,
  forceMergeComponent?: (profile: RegionComponentProfile) => boolean,
  sizeLimits?: RegionComponentMergeOptions
): Int32Array {
  if (minimumCells <= 1 && !forceMergeComponent && !sizeLimits) return source;
  const componentIds = new Int32Array(source.length);
  componentIds.fill(-1);
  const queue = new Int32Array(source.length);
  const components: Array<{
    source: number;
    group: number;
    countGroup: number;
    size: number;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    neighbors: Map<number, number>;
  }> = [];
  for (let start = 0; start < source.length; start += 1) {
    if (componentIds[start]! >= 0 || source[start]! < 0) continue;
    const id = source[start]!;
    const group = groupIds?.[start] ?? 0;
    const countGroup = sizeLimits?.countTargets?.groupIds[start] ?? group;
    const componentId = components.length;
    let head = 0;
    let tail = 1;
    let size = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    queue[0] = start;
    componentIds[start] = componentId;
    while (head < tail) {
      const current = queue[head++]!;
      size += 1;
      const x = current % width;
      const y = Math.floor(current / width);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      const candidates = [
        indexAt(x - 1, y, width, height, wrapX),
        indexAt(x + 1, y, width, height, wrapX),
        indexAt(x, y - 1, width, height, wrapX),
        indexAt(x, y + 1, width, height, wrapX)
      ];
      for (const candidate of candidates) {
        if (candidate < 0
          || componentIds[candidate]! >= 0
          || source[candidate] !== id
          || (groupIds?.[candidate] ?? 0) !== group
          || (sizeLimits?.countTargets?.groupIds[candidate] ?? group) !== countGroup) continue;
        componentIds[candidate] = componentId;
        queue[tail++] = candidate;
      }
    }
    components.push({ source: id, group, countGroup, size, minX, minY, maxX, maxY, neighbors: new Map<number, number>() });
  }
  if (components.length < 2) return source;

  const placementCores = new Uint8Array(components.length);
  if (forceMergeComponent) {
    for (let cell = 0; cell < componentIds.length; cell += 1) {
      const componentId = componentIds[cell] ?? -1;
      if (componentId < 0 || placementCores[componentId]) continue;
      const x = cell % width;
      const y = Math.floor(cell / width);
      let complete = true;
      for (let offsetY = -1; offsetY <= 1 && complete; offsetY += 1) {
        for (let offsetX = -1; offsetX <= 1; offsetX += 1) {
          const candidate = indexAt(x + offsetX, y + offsetY, width, height, wrapX);
          if (candidate < 0 || componentIds[candidate] !== componentId) {
            complete = false;
            break;
          }
        }
      }
      if (complete) placementCores[componentId] = 1;
    }
  }

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      const right = indexAt(x + 1, y, width, height, wrapX);
      const below = indexAt(x, y + 1, width, height, wrapX);
      if (right >= 0) connectComponents(componentIds[index]!, componentIds[right]!, components);
      if (below >= 0) connectComponents(componentIds[index]!, componentIds[below]!, components);
    }
  }

  const parent = Int32Array.from({ length: components.length }, (_, index) => index);
  const groupSizes = Int32Array.from(components, (component) => component.size);
  const remainingCounts = new Map<number, number>();
  if (sizeLimits?.countTargets) {
    for (const component of components) {
      remainingCounts.set(component.countGroup, (remainingCounts.get(component.countGroup) ?? 0) + 1);
    }
  }
  const forcedRoots = new Uint8Array(components.length);
  if (forceMergeComponent) {
    for (let componentId = 0; componentId < components.length; componentId += 1) {
      const component = components[componentId]!;
      const boxWidth = component.maxX - component.minX + 1;
      const boxHeight = component.maxY - component.minY + 1;
      const crossesHorizontalSeam = wrapX && component.minX === 0 && component.maxX === width - 1;
      const profile: RegionComponentProfile = {
        source: component.source,
        group: component.group,
        size: component.size,
        width: boxWidth,
        height: boxHeight,
        fill: component.size / Math.max(1, boxWidth * boxHeight),
        aspect: Math.max(boxWidth, boxHeight) / Math.max(1, Math.min(boxWidth, boxHeight)),
        hasPlacementCore: placementCores[componentId] === 1,
        crossesHorizontalSeam
      };
      if (forceMergeComponent(profile)) forcedRoots[componentId] = 1;
    }
  }
  const order = Array.from({ length: components.length }, (_, index) => index);
  if (sizeLimits) order.sort((left, right) => components[left]!.size - components[right]!.size || left - right);
  for (let pass = 0; pass < 2; pass += 1) {
    let merged = false;
    for (const componentId of order) {
      const root = findRoot(parent, componentId);
      const group = components[root]!.group;
      const minimum = sizeLimits?.minimumCellsByGroup.get(group) ?? minimumCells;
      const forced = forcedRoots[root] === 1;
      const countGroup = components[root]!.countGroup;
      const countTarget = sizeLimits?.countTargets?.counts.get(countGroup);
      const aboveTarget = countTarget !== undefined && remainingCounts.get(countGroup)! > countTarget;
      if (!forced && (preservedSources?.has(components[root]!.source)
        || (countTarget === undefined ? groupSizes[root]! >= minimum
          : !aboveTarget && groupSizes[root]! >= minimumCells))) continue;
      const candidates = new Map<number, number>();
      for (const [neighborId, contacts] of components[componentId]!.neighbors) {
        const neighborRoot = findRoot(parent, neighborId);
        if (neighborRoot === root || components[neighborRoot]!.countGroup !== countGroup) continue;
        const maximum = sizeLimits?.maximumCellsByGroup.get(group);
        if (!aboveTarget && maximum !== undefined && groupSizes[root]! + groupSizes[neighborRoot]! > maximum) continue;
        candidates.set(neighborRoot, (candidates.get(neighborRoot) ?? 0) + contacts);
      }
      const target = [...candidates]
        .sort((left, right) => sizeLimits
          ? right[1] ** 2 / (groupSizes[root]! + groupSizes[right[0]]!)
            - left[1] ** 2 / (groupSizes[root]! + groupSizes[left[0]]!) || left[0] - right[0]
          : Number(groupSizes[right[0]]! >= minimumCells)
          - Number(groupSizes[left[0]]! >= minimumCells)
          || groupSizes[right[0]]! - groupSizes[left[0]]!
          || right[1] - left[1]
          || left[0] - right[0])[0]?.[0];
      if (target === undefined) continue;
      parent[root] = target;
      groupSizes[target] = groupSizes[target]! + groupSizes[root]!;
      groupSizes[root] = 0;
      forcedRoots[root] = 0;
      if (countTarget !== undefined) remainingCounts.set(countGroup, remainingCounts.get(countGroup)! - 1);
      merged = true;
    }
    if (!merged) break;
  }

  const result = source.slice();
  for (let index = 0; index < result.length; index += 1) {
    const componentId = componentIds[index] ?? -1;
    if (componentId < 0) continue;
    const root = findRoot(parent, componentId);
    result[index] = components[root]!.source;
  }
  return result;
}

function connectComponents(
  left: number,
  right: number,
  components: Array<{ group: number; neighbors: Map<number, number> }>
): void {
  if (left < 0 || right < 0 || left === right) return;
  if (components[left]!.group !== components[right]!.group) return;
  const leftNeighbors = components[left]!.neighbors;
  const rightNeighbors = components[right]!.neighbors;
  leftNeighbors.set(right, (leftNeighbors.get(right) ?? 0) + 1);
  rightNeighbors.set(left, (rightNeighbors.get(left) ?? 0) + 1);
}

function findRoot(parent: Int32Array, value: number): number {
  let root = value;
  while (parent[root] !== root) root = parent[root]!;
  while (parent[value] !== value) {
    const next = parent[value]!;
    parent[value] = root;
    value = next;
  }
  return root;
}

function indexAt(x: number, y: number, width: number, height: number, wrapX: boolean): number {
  if (y < 0 || y >= height) return -1;
  if (x < 0 || x >= width) {
    if (!wrapX) return -1;
    x = (x + width) % width;
  }
  return y * width + x;
}
