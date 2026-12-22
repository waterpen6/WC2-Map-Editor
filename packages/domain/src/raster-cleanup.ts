import type { MapDocument, RasterAreaStyle, RasterChange, TerrainType } from "./types";
import { areaCellCounts } from "./topology";
import { areaVisualTerrain } from "./map-colors";
import { MIN_SPLIT_AREA_CELLS, minimumSplitAreaCells } from "./area-split-policy";

export const MIN_BRUSH_FRAGMENT_CELLS = MIN_SPLIT_AREA_CELLS;
const MAX_NARROW_FRAGMENT_SCAN_CELLS = 4096;

export function hasSmallNewRasterComponents(map: MapDocument, changes: readonly RasterChange[], areaId: number): boolean {
  const cells = new Set(changes.filter(change => change.after === areaId).map(change => change.index));
  if (cells.size < MIN_BRUSH_FRAGMENT_CELLS) return true;
  const width = map.width / map.gridSize, height = map.height / map.gridSize;
  const valueAt = (index: number): number => cells.has(index) ? areaId : -1;
  const seen = new Set<number>();
  for (const seed of cells) {
    if (seen.has(seed)) continue;
    const queue = [seed]; seen.add(seed);
    let hasCore = false;
    for (let head = 0; head < queue.length; head++) {
      const cell = queue[head]!;
      hasCore ||= cellHasInteriorCore(cell, areaId, width, height, map.wrapX, valueAt);
      visitNeighborIndexes(cell, width, height, map.wrapX, neighbor => {
        if (cells.has(neighbor) && !seen.has(neighbor)) { seen.add(neighbor); queue.push(neighbor); }
      });
    }
    if (queue.length < MIN_BRUSH_FRAGMENT_CELLS || !hasCore) return true;
  }
  return false;
}

export function mergeSmallRasterFragments(
  map: MapDocument,
  changes: readonly RasterChange[],
  minimumCells = MIN_BRUSH_FRAGMENT_CELLS,
  targetStyle?: RasterAreaStyle
): RasterChange[] {
  const threshold = Math.max(1, Math.floor(minimumCells));
  const patch = normalizePatch(map, changes);
  if (patch.size === 0 || threshold <= 1) return rasterChanges(map, patch);
  const affectedAreaIds = new Set<number>();
  for (const [index, after] of patch) {
    const before = map.areaIds[index] ?? -1;
    if (before >= 0) affectedAreaIds.add(before);
    if (after >= 0) affectedAreaIds.add(after);
  }
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const valueAt = (index: number): number => patch.get(index) ?? map.areaIds[index] ?? -1;
  const candidateSeeds = new Set<number>();
  const addSeed = (index: number): void => { if (affectedAreaIds.has(valueAt(index))) candidateSeeds.add(index); };
  for (const index of patch.keys()) {
    addSeed(index);
    visitNeighborIndexes(index, gridWidth, gridHeight, map.wrapX, addSeed);
  }

  const originalSizes = areaCellCounts(map);
  const areaSizes = prospectiveAreaSizes(map, patch);
  const minimumForArea = (id: number): number => Math.max(threshold,
    minimumSplitAreaCells(originalSizes.get(id) ?? areaSizes.get(id) ?? 0));
  const knownStableCells = new Set<number>();
  const pendingSeeds = [...candidateSeeds];
  for (let cursor = 0; cursor < pendingSeeds.length; cursor++) {
    const seed = pendingSeeds[cursor]!;
    if (knownStableCells.has(seed)) continue;
    const areaId = valueAt(seed);
    if (areaId < 0) continue;
    const minimum = minimumForArea(areaId);
    const queue = [seed];
    const localCells = new Set<number>(queue);
    let head = 0;
    let hasInteriorCore = false;
    let isStable = false;
    while (head < queue.length && !isStable) {
      if (hasInteriorCore && queue.length >= minimum) {
        isStable = true;
        break;
      }
      const current = queue[head++]!;
      if (cellHasInteriorCore(current, areaId, gridWidth, gridHeight, map.wrapX, valueAt)) {
        hasInteriorCore = true;
        if (queue.length >= minimum) {
          isStable = true;
          break;
        }
      }
      visitNeighborIndexes(current, gridWidth, gridHeight, map.wrapX, (neighbor) => {
        if (isStable || valueAt(neighbor) !== areaId) return;
        if (knownStableCells.has(neighbor)) {
          isStable = true;
          return;
        }
        if (localCells.has(neighbor)) return;
        localCells.add(neighbor);
        queue.push(neighbor);
        if ((hasInteriorCore && queue.length >= minimum) || queue.length > MAX_NARROW_FRAGMENT_SCAN_CELLS) {
          isStable = true;
        }
      });
    }
    if (isStable) {
      for (const cell of queue) knownStableCells.add(cell);
      continue;
    }
    const contacts = new Map<number, number>();
    for (const cell of queue) {
      visitNeighborIndexes(cell, gridWidth, gridHeight, map.wrapX, (neighbor) => {
        const neighborAreaId = valueAt(neighbor);
        if (neighborAreaId < 0 || neighborAreaId === areaId) return;
        contacts.set(neighborAreaId, (contacts.get(neighborAreaId) ?? 0) + 1);
      });
    }
    const replacement = selectReplacement(map, areaId, contacts, areaSizes, targetStyle);
    if (replacement === null) continue;
    for (const cell of queue) {
      const original = map.areaIds[cell] ?? -1;
      if (replacement === original) patch.delete(cell);
      else patch.set(cell, replacement);
      areaSizes.set(areaId, Math.max(0, (areaSizes.get(areaId) ?? 0) - 1));
      areaSizes.set(replacement, (areaSizes.get(replacement) ?? 0) + 1);
    }
    
    
    pendingSeeds.push(seed);
  }
  return rasterChanges(map, patch);
}

function cellHasInteriorCore(
  index: number,
  areaId: number,
  width: number,
  height: number,
  wrapX: boolean,
  valueAt: (index: number) => number
): boolean {
  let neighborCount = 0;
  let matchingCount = 0;
  visitNeighborIndexes(index, width, height, wrapX, (neighbor) => {
    neighborCount += 1;
    if (valueAt(neighbor) === areaId) matchingCount += 1;
  });
  return neighborCount === 4 && matchingCount === 4;
}

function normalizePatch(map: MapDocument, changes: readonly RasterChange[]): Map<number, number> {
  const patch = new Map<number, number>();
  for (const change of changes) {
    if (change.index < 0 || change.index >= map.areaIds.length) continue;
    const original = map.areaIds[change.index] ?? -1;
    if (change.after === original) patch.delete(change.index);
    else patch.set(change.index, change.after);
  }
  return patch;
}

function rasterChanges(map: MapDocument, patch: ReadonlyMap<number, number>): RasterChange[] {
  return [...patch]
    .sort((left, right) => left[0] - right[0])
    .map(([index, after]) => ({ index, before: map.areaIds[index] ?? -1, after }));
}

function prospectiveAreaSizes(map: MapDocument, patch: ReadonlyMap<number, number>): Map<number, number> {
  const sizes = areaCellCounts(map);
  for (const [index, after] of patch) {
    const before = map.areaIds[index] ?? -1;
    if (before >= 0) sizes.set(before, Math.max(0, (sizes.get(before) ?? 0) - 1));
    if (after >= 0) sizes.set(after, (sizes.get(after) ?? 0) + 1);
  }
  return sizes;
}

function selectReplacement(
  map: MapDocument,
  sourceAreaId: number,
  contacts: ReadonlyMap<number, number>,
  areaSizes: ReadonlyMap<number, number>,
  targetStyle?: RasterAreaStyle
): number | null {
  const terrainAt = (id: number): TerrainType | undefined => targetStyle?.areaId === id
    ? targetStyle.terrain : areaVisualTerrain(map.areas[id]);
  const sourceTerrain = terrainAt(sourceAreaId);
  const candidates = [...contacts.keys()].filter((areaId) => areaId >= 0);
  candidates.sort((left, right) => {
    const leftTerrain = terrainAt(left);
    const rightTerrain = terrainAt(right);
    return terrainPriority(leftTerrain, sourceTerrain) - terrainPriority(rightTerrain, sourceTerrain)
      || (contacts.get(right) ?? 0) - (contacts.get(left) ?? 0)
      || (areaSizes.get(right) ?? 0) - (areaSizes.get(left) ?? 0)
      || left - right;
  });
  return candidates[0] ?? null;
}

function terrainPriority(candidate: TerrainType | undefined, source: TerrainType | undefined): number {
  return candidate === source ? 0 : 1;
}

function visitNeighborIndexes(
  index: number,
  width: number,
  height: number,
  wrapX: boolean,
  visit: (neighbor: number) => void
): void {
  const x = index % width;
  const y = Math.floor(index / width);
  if (x > 0) visit(index - 1);
  else if (wrapX && width > 1) visit(index + width - 1);
  if (x + 1 < width) visit(index + 1);
  else if (wrapX && width > 1) visit(index - width + 1);
  if (y > 0) visit(index - width);
  if (y + 1 < height) visit(index + width);
}
