import { connectedComponents } from "./regions";
import { cloneColorSource, setColorAt } from "./color-analysis";
import { LAND_TERRAIN_SOURCE, SEA_TERRAIN_SOURCE } from "./terrain-mask";
import type { AreaLimitMergePriority, Component, Rgb, RgbSource } from "./types";

interface MergePlan {
  componentIndex: number;
  targetSource: number;
  targetColor: Rgb;
  targetComponentIndexes: number[];
  estimatedReduction: number;
}

interface MergeCandidate {
  contacts: number;
  componentIndexes: Set<number>;
  sameTerrain: boolean;
}

export interface ComponentCapacityResult {
  sourceIds: Int32Array;
  colors: RgbSource;
  components: Component[];
  originalComponentCount: number;
  mergedComponentCount: number;
  changedCellCount: number;
}

function retainedComponents(
  sourceIds: Int32Array,
  colors: RgbSource,
  width: number,
  height: number,
  wrapX: boolean,
  transparentId: number,
  minimumCells: number
): Component[] {
  return connectedComponents(sourceIds, colors, width, height, wrapX, transparentId)
    .filter((component) => component.cells.length >= minimumCells)
    .sort((left, right) => right.cells.length - left.cells.length || left.cells[0]! - right.cells[0]!);
}

function componentIndexGrid(components: Component[], totalCells: number): Int32Array {
  const result = new Int32Array(totalCells);
  result.fill(-1);
  for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
    for (const cell of components[componentIndex]!.cells) result[cell] = componentIndex;
  }
  return result;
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

function mergePlan(
  componentIndex: number,
  components: Component[],
  componentGrid: Int32Array,
  sourceIds: Int32Array,
  width: number,
  height: number,
  wrapX: boolean,
  transparentId: number,
  terrainIds?: Int32Array
): MergePlan | null {
  const component = components[componentIndex]!;
  const terrain = componentTerrain(component, terrainIds);
  const candidates = new Map<number, MergeCandidate>();
  let touchesTransparent = false;
  for (const cell of component.cells) {
    visitNeighbors(cell, width, height, wrapX, (neighbor) => {
      const neighborComponentIndex = componentGrid[neighbor] ?? -1;
      if (neighborComponentIndex < 0) {
        if (sourceIds[neighbor] === transparentId) touchesTransparent = true;
        return;
      }
      if (neighborComponentIndex === componentIndex) return;
      const neighborComponent = components[neighborComponentIndex]!;
      if (neighborComponent.source === component.source) return;
      const candidate = candidates.get(neighborComponent.source) ?? {
        contacts: 0,
        componentIndexes: new Set<number>(),
        sameTerrain: false
      };
      candidate.contacts += 1;
      candidate.componentIndexes.add(neighborComponentIndex);
      candidate.sameTerrain ||= terrain >= 0 && componentTerrain(neighborComponent, terrainIds) === terrain;
      candidates.set(neighborComponent.source, candidate);
    });
  }
  const eligibleCandidates = terrainIds
    ? [...candidates].filter((candidate) => candidate[1].sameTerrain)
    : [...candidates];
  const target = eligibleCandidates
    .sort((left, right) => Number(right[1].sameTerrain) - Number(left[1].sameTerrain)
      || right[1].contacts - left[1].contacts
      || left[0] - right[0])[0];
  if (!target) return !terrainIds && touchesTransparent
    ? {
        componentIndex,
        targetSource: transparentId,
        targetColor: { r: 0, g: 0, b: 0, a: 0 },
        targetComponentIndexes: [],
        estimatedReduction: 1
      }
    : null;
  const targetComponentIndexes = [...target[1].componentIndexes];
  const targetComponent = components[targetComponentIndexes[0]!]!;
  return {
    componentIndex,
    targetSource: target[0],
    targetColor: targetComponent.color,
    targetComponentIndexes,
    estimatedReduction: targetComponentIndexes.length
  };
}

function componentTerrain(component: Component, terrainIds?: Int32Array): number {
  const terrain = terrainIds?.[component.cells[0]!] ?? component.source;
  return terrain === LAND_TERRAIN_SOURCE || terrain === SEA_TERRAIN_SOURCE ? terrain : -1;
}

function terrainAnchors(
  components: Component[],
  priority?: AreaLimitMergePriority,
  terrainIds?: Int32Array
): Set<number> {
  const anchors = new Set<number>();
  if (!priority) return anchors;
  for (const source of [LAND_TERRAIN_SOURCE, SEA_TERRAIN_SOURCE]) {
    const index = components.findIndex((component) => componentTerrain(component, terrainIds) === source);
    if (index >= 0) anchors.add(index);
  }
  return anchors;
}

function terrainRank(terrain: number, priority?: AreaLimitMergePriority): number {
  if (!priority) return 0;
  const preferredSource = priority === "land" ? LAND_TERRAIN_SOURCE : SEA_TERRAIN_SOURCE;
  if (terrain === preferredSource) return 0;
  if (terrain === LAND_TERRAIN_SOURCE || terrain === SEA_TERRAIN_SOURCE) return 1;
  return 2;
}

function selectMergePlans(
  components: Component[],
  plans: MergePlan[],
  requiredReduction: number,
  priority?: AreaLimitMergePriority,
  terrainIds?: Int32Array
): MergePlan[] {
  const anchors = terrainAnchors(components, priority, terrainIds);
  const selectedIndexes = new Set<number>();
  const protectedIndexes = new Set<number>();
  const selected: MergePlan[] = [];
  let estimatedReduction = 0;
  plans.sort((left, right) => {
    const leftComponent = components[left.componentIndex]!;
    const rightComponent = components[right.componentIndex]!;
    return terrainRank(componentTerrain(leftComponent, terrainIds), priority)
      - terrainRank(componentTerrain(rightComponent, terrainIds), priority)
      || leftComponent.cells.length - rightComponent.cells.length
      || leftComponent.cells[0]! - rightComponent.cells[0]!;
  });

  for (const plan of plans) {
    if (estimatedReduction >= requiredReduction) break;
    if (anchors.has(plan.componentIndex) || protectedIndexes.has(plan.componentIndex)) continue;
    if (plan.targetComponentIndexes.some((index) => selectedIndexes.has(index))) continue;
    selected.push(plan);
    selectedIndexes.add(plan.componentIndex);
    for (const index of plan.targetComponentIndexes) protectedIndexes.add(index);
    estimatedReduction += Math.max(1, plan.estimatedReduction);
  }
  return selected;
}

export function fitComponentsToCapacity(
  sourceIds: Int32Array,
  colors: RgbSource,
  width: number,
  height: number,
  wrapX: boolean,
  transparentId: number,
  minimumCells: number,
  maximumComponents: number,
  priority?: AreaLimitMergePriority,
  terrainIds?: Int32Array
): ComponentCapacityResult {
  let components = retainedComponents(
    sourceIds,
    colors,
    width,
    height,
    wrapX,
    transparentId,
    minimumCells
  );
  const originalComponentCount = components.length;
  if (components.length <= maximumComponents) {
    return {
      sourceIds,
      colors,
      components,
      originalComponentCount,
      mergedComponentCount: 0,
      changedCellCount: 0
    };
  }
  const adjustedSourceIds = sourceIds.slice();
  const adjustedColors = cloneColorSource(colors);
  let changedCellCount = 0;

  while (components.length > maximumComponents) {
    const previousCount = components.length;
    const componentGrid = componentIndexGrid(components, sourceIds.length);
    const plans: MergePlan[] = [];
    for (let index = 0; index < components.length; index += 1) {
      const plan = mergePlan(
        index,
        components,
        componentGrid,
        adjustedSourceIds,
        width,
        height,
        wrapX,
        transparentId,
        terrainIds
      );
      if (plan) plans.push(plan);
    }
    const selected = selectMergePlans(components, plans, components.length - maximumComponents, priority, terrainIds);
    if (!selected.length) break;
    for (const plan of selected) {
      const component = components[plan.componentIndex]!;
      for (const cell of component.cells) {
        adjustedSourceIds[cell] = plan.targetSource;
        setColorAt(adjustedColors, cell, plan.targetColor);
      }
      changedCellCount += component.cells.length;
    }
    components = retainedComponents(
      adjustedSourceIds,
      adjustedColors,
      width,
      height,
      wrapX,
      transparentId,
      minimumCells
    );
    if (components.length >= previousCount) break;
  }

  return {
    sourceIds: adjustedSourceIds,
    colors: adjustedColors,
    components,
    originalComponentCount,
    mergedComponentCount: originalComponentCount - components.length,
    changedCellCount
  };
}
