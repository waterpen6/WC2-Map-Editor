import {
  MAX_NATIVE_AREA_ID,
  areaAtPoint,
  areaVisualTerrain,
  createVectorTerrainCellHitTest,
  type BrushShape,
  type MapDocument,
  type MapArea,
  type RasterAreaStyle,
  type RasterChange,
  type TerrainType
} from "@wc2/domain";

const MAX_TARGET_SAMPLE_CELLS = 4096;
const FLUSH_TIME_CHECK_INTERVAL = 128;

interface BrushRasterTask {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  nextX: number;
  nextY: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  radius: number;
  targetAreaId: number;
  shape: BrushShape;
}

export interface BrushTarget {
  areaId: number;
  style?: RasterAreaStyle;
  capacityPending?: true;
}

function matchesTerrain(area: MapArea | undefined, terrain: TerrainType): boolean {
  return area?.terrain === terrain && areaVisualTerrain(area) === terrain;
}

export function createBrushTarget(
  map: MapDocument,
  centerX: number,
  centerY: number,
  radius: number,
  shape: BrushShape,
  terrain: TerrainType,
  preferredAreaId: number | null
): BrushTarget | null {
  const existing = resolveBrushTargetArea(map, centerX, centerY, radius, shape, terrain, preferredAreaId);
  if (existing >= 0) return { areaId: existing };
  const usedIds = new Set(Object.keys(map.areas).map(Number));
  let areaId = 0;
  while (usedIds.has(areaId) && areaId <= MAX_NATIVE_AREA_ID) areaId += 1;
  const capacityPending = areaId > MAX_NATIVE_AREA_ID;
  if (capacityPending) areaId = MAX_NATIVE_AREA_ID + 1;
  const sourceAreaId = areaAtPoint(map, { x: centerX, y: centerY });
  return {
    areaId,
    ...(capacityPending ? { capacityPending: true as const } : {}),
    style: {
      areaId,
      terrain,
      color: terrain === "land" ? map.style.landColor : map.style.oceanColor,
      usesGlobalColor: terrain === "land",
      ...(map.areas[sourceAreaId] ? { inheritFromAreaId: sourceAreaId } : {})
    }
  };
}

export function resolveBrushTargetArea(
  map: MapDocument,
  centerX: number,
  centerY: number,
  radius: number,
  shape: BrushShape,
  terrain: TerrainType,
  preferredAreaId: number | null
): number {
  const preferred = preferredAreaId === null ? undefined : map.areas[preferredAreaId];
  const hitId = areaAtPoint(map, { x: centerX, y: centerY });
  if (matchesTerrain(preferred, terrain) && hitId === preferred!.id) return preferred!.id;
  let touched: Map<number, number> | null = null;
  const sampledTouches = (): Map<number, number> => {
    if (touched) return touched;
    touched = new Map<number, number>();
    visitSampledBrushCellIndexes(map, centerX, centerY, radius, shape, (index) => {
      const areaId = map.areaIds[index] ?? -1;
      if (!matchesTerrain(map.areas[areaId], terrain)) return;
      touched!.set(areaId, (touched!.get(areaId) ?? 0) + 1);
    });
    return touched;
  };
  if (matchesTerrain(preferred, terrain) && sampledTouches().has(preferred!.id)) return preferred!.id;
  if (matchesTerrain(map.areas[hitId], terrain)) return hitId;
  touched = sampledTouches();
  return [...touched].sort((left, right) => right[1] - left[1] || left[0] - right[0])[0]?.[0] ?? -1;
}

function visitSampledBrushCellIndexes(
  map: MapDocument,
  centerX: number,
  centerY: number,
  radius: number,
  shape: BrushShape,
  visit: (index: number) => void
): void {
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const centerCellX = Math.floor(centerX / map.gridSize);
  const centerCellY = Math.floor(centerY / map.gridSize);
  const cellRadius = Math.max(0, Math.ceil(radius / map.gridSize));
  const minX = Math.max(0, centerCellX - cellRadius);
  const maxX = Math.min(gridWidth - 1, centerCellX + cellRadius);
  const minY = Math.max(0, centerCellY - cellRadius);
  const maxY = Math.min(gridHeight - 1, centerCellY + cellRadius);
  const boundsCellCount = (maxX - minX + 1) * (maxY - minY + 1);
  const stride = Math.max(1, Math.ceil(Math.sqrt(boundsCellCount / MAX_TARGET_SAMPLE_CELLS)));
  for (let y = minY; y <= maxY; y += stride) {
    for (let x = minX; x <= maxX; x += stride) {
      const dx = x - centerCellX;
      const dy = y - centerCellY;
      if (shape === "circle" && dx * dx + dy * dy > cellRadius * cellRadius) continue;
      if (shape === "diamond" && Math.abs(dx) + Math.abs(dy) > cellRadius) continue;
      visit(y * gridWidth + x);
    }
  }
}

export class BrushStrokeAccumulator {
  private terrain: TerrainType | undefined;
  private touchesVisibleTerrain: ((cell: number) => boolean) | undefined;
  private readonly visited = new Set<number>();
  private readonly changes = new Map<number, RasterChange>();
  private readonly delta: RasterChange[] = [];
  private readonly touchedAreaCounts = new Map<number, number>();
  private readonly pendingTasks: BrushRasterTask[] = [];
  private pendingTaskHead = 0;

  begin(map: MapDocument, terrain?: TerrainType, resolveVectorTerrain = true): void {
    this.terrain = terrain;
    this.touchesVisibleTerrain = terrain && resolveVectorTerrain ? createVectorTerrainCellHitTest(map, terrain) : undefined;
    this.visited.clear();
    this.changes.clear();
    this.delta.length = 0;
    this.touchedAreaCounts.clear();
    this.pendingTasks.length = 0;
    this.pendingTaskHead = 0;
  }

  collect(
    map: MapDocument,
    centerX: number,
    centerY: number,
    radius: number,
    targetAreaId: number,
    shape: BrushShape
  ): void {
    this.queue(map, centerX, centerY, radius, targetAreaId, shape);
    this.flushPending(map);
  }

  queue(
    map: MapDocument,
    centerX: number,
    centerY: number,
    radius: number,
    targetAreaId: number,
    shape: BrushShape
  ): void {
    const centerCellX = Math.floor(centerX / map.gridSize);
    const centerCellY = Math.floor(centerY / map.gridSize);
    const cellRadius = Math.max(0, Math.ceil(radius / map.gridSize));
    this.queueSweptSegment(
      map,
      centerCellX,
      centerCellY,
      centerCellX,
      centerCellY,
      cellRadius,
      targetAreaId,
      shape
    );
  }

  collectLine(
    map: MapDocument,
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    radius: number,
    targetAreaId: number,
    shape: BrushShape
  ): void {
    this.queueLine(map, startX, startY, endX, endY, radius, targetAreaId, shape);
    this.flushPending(map);
  }

  queueLine(
    map: MapDocument,
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    radius: number,
    targetAreaId: number,
    shape: BrushShape
  ): void {
    const startCellX = Math.floor(startX / map.gridSize);
    const startCellY = Math.floor(startY / map.gridSize);
    const endCellX = Math.floor(endX / map.gridSize);
    const endCellY = Math.floor(endY / map.gridSize);
    const cellRadius = Math.max(0, Math.ceil(radius / map.gridSize));
    this.queueSweptSegment(
      map,
      startCellX,
      startCellY,
      endCellX,
      endCellY,
      cellRadius,
      targetAreaId,
      shape
    );
  }

  flushPending(
    map: MapDocument,
    timeBudgetMs = Number.POSITIVE_INFINITY,
    maximumDelta = Number.POSITIVE_INFINITY
  ): boolean {
    if (!this.hasPending()) return false;
    const deadline = Number.isFinite(timeBudgetMs)
      ? performance.now() + Math.max(0, timeBudgetMs)
      : Number.POSITIVE_INFINITY;
    const initialDeltaLength = this.delta.length;
    const gridWidth = map.width / map.gridSize;
    let visitedSinceCheck = 0;
    while (this.pendingTaskHead < this.pendingTasks.length) {
      const task = this.pendingTasks[this.pendingTaskHead]!;
      while (task.nextY <= task.maxY) {
        const x = task.nextX;
        const y = task.nextY;
        task.nextX += 1;
        if (task.nextX > task.maxX) {
          task.nextX = task.minX;
          task.nextY += 1;
        }
        if (sweptBrushContains(
          x,
          y,
          task.startX,
          task.startY,
          task.endX,
          task.endY,
          task.radius,
          task.shape
        )) this.collectIndex(map, y * gridWidth + x, task.targetAreaId);
        visitedSinceCheck += 1;
        if (this.delta.length - initialDeltaLength >= maximumDelta) return true;
        if (visitedSinceCheck >= FLUSH_TIME_CHECK_INTERVAL) {
          visitedSinceCheck = 0;
          if (performance.now() >= deadline) return true;
        }
      }
      this.pendingTaskHead += 1;
    }
    this.pendingTasks.length = 0;
    this.pendingTaskHead = 0;
    return false;
  }

  hasPending(): boolean {
    return this.pendingTaskHead < this.pendingTasks.length;
  }

  private queueSweptSegment(
    map: MapDocument,
    startX: number,
    startY: number,
    endX: number,
    endY: number,
    radius: number,
    targetAreaId: number,
    shape: BrushShape
  ): void {
    const gridWidth = map.width / map.gridSize;
    const gridHeight = map.height / map.gridSize;
    const minX = Math.max(0, Math.floor(Math.min(startX, endX) - radius));
    const maxX = Math.min(gridWidth - 1, Math.ceil(Math.max(startX, endX) + radius));
    const minY = Math.max(0, Math.floor(Math.min(startY, endY) - radius));
    const maxY = Math.min(gridHeight - 1, Math.ceil(Math.max(startY, endY) + radius));
    this.pendingTasks.push({
      minX,
      maxX,
      minY,
      maxY,
      nextX: minX,
      nextY: minY,
      startX,
      startY,
      endX,
      endY,
      radius,
      targetAreaId,
      shape
    });
  }

  *values(): IterableIterator<RasterChange> {
    yield* this.changes.values();
  }

  coveredCells(): Uint32Array {
    return Uint32Array.from(this.visited);
  }

  size(): number {
    return this.changes.size;
  }

  resolveTouchedArea(map: MapDocument, terrain: TerrainType, preferredAreaId: number | null): number {
    if (
      preferredAreaId !== null &&
      this.touchedAreaCounts.has(preferredAreaId) &&
      matchesTerrain(map.areas[preferredAreaId], terrain)
    ) return preferredAreaId;
    let selectedAreaId = -1;
    let selectedCount = 0;
    for (const [areaId, count] of this.touchedAreaCounts) {
      if (!matchesTerrain(map.areas[areaId], terrain)) continue;
      if (count > selectedCount || count === selectedCount && (selectedAreaId < 0 || areaId < selectedAreaId)) {
        selectedAreaId = areaId;
        selectedCount = count;
      }
    }
    return selectedAreaId;
  }

  touchedAreaIds(): number[] {
    return [...this.touchedAreaCounts.keys()];
  }

  consumeDelta(): RasterChange[] {
    return this.delta.splice(0, this.delta.length);
  }

  pendingDeltaCount(): number {
    return this.delta.length;
  }

  reconcile(changes: readonly RasterChange[]): void {
    const retained = new Set(changes.map(change => change.index));
    for (const [index, previous] of this.changes) {
      if (retained.has(index)) continue;
      this.delta.push({ index, before: previous.before, after: previous.before });
      this.changes.delete(index);
    }
    for (const change of changes) {
      const current = this.changes.get(change.index);
      if (!current || current.before !== change.before || current.after !== change.after) this.delta.push(change);
      this.changes.set(change.index, change);
      this.visited.add(change.index);
    }
  }

  retarget(fromAreaId: number, toAreaId: number): void {
    if (fromAreaId === toAreaId) return;
    for (let index = this.pendingTaskHead; index < this.pendingTasks.length; index += 1) {
      const task = this.pendingTasks[index]!;
      if (task.targetAreaId === fromAreaId) task.targetAreaId = toAreaId;
    }
    for (const [index, { before, after }] of this.changes) {
      if (after !== fromAreaId) continue;
      if (before === toAreaId && !this.touchesVisibleTerrain?.(index)) {
        this.changes.delete(index);
        this.delta.push({ index, before, after: before });
        continue;
      }
      const next = { index, before, after: toAreaId };
      this.changes.set(index, next);
      this.delta.push(next);
    }
  }

  clear(): void {
    this.touchesVisibleTerrain = undefined;
    this.visited.clear();
    this.changes.clear();
    this.delta.length = 0;
    this.touchedAreaCounts.clear();
    this.pendingTasks.length = 0;
    this.pendingTaskHead = 0;
  }

  private collectIndex(map: MapDocument, index: number, targetAreaId: number): void {
    if (this.visited.has(index)) return;
    this.visited.add(index);
    const before = map.areaIds[index] ?? -1;
    if (before >= 0) {
      this.touchedAreaCounts.set(before, (this.touchedAreaCounts.get(before) ?? 0) + 1);
    }
    const area = map.areas[before];
    
    const terrainMatches = this.terrain && area?.terrain === this.terrain && areaVisualTerrain(area) === this.terrain;
    const visibleChange = (terrainMatches || before === targetAreaId) && (this.touchesVisibleTerrain?.(index) ?? false);
    if (terrainMatches && !visibleChange) return;
    if (before === targetAreaId && !visibleChange) return;
    const change = { index, before, after: targetAreaId };
    this.changes.set(index, change);
    this.delta.push(change);
  }
}

function sweptBrushContains(
  x: number,
  y: number,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  radius: number,
  shape: BrushShape
): boolean {
  if (shape === "square") return segmentIntersectsAxisAlignedSquare(x, y, startX, startY, endX, endY, radius);
  if (shape === "diamond") return distanceToSegmentL1(x, y, startX, startY, endX, endY) <= radius;
  return distanceToSegmentSquared(x, y, startX, startY, endX, endY) <= radius * radius;
}

function distanceToSegmentSquared(
  x: number,
  y: number,
  startX: number,
  startY: number,
  endX: number,
  endY: number
): number {
  const deltaX = endX - startX;
  const deltaY = endY - startY;
  const lengthSquared = deltaX * deltaX + deltaY * deltaY;
  const ratio = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, ((x - startX) * deltaX + (y - startY) * deltaY) / lengthSquared));
  const offsetX = x - (startX + deltaX * ratio);
  const offsetY = y - (startY + deltaY * ratio);
  return offsetX * offsetX + offsetY * offsetY;
}

function distanceToSegmentL1(
  x: number,
  y: number,
  startX: number,
  startY: number,
  endX: number,
  endY: number
): number {
  const deltaX = endX - startX;
  const deltaY = endY - startY;
  const candidates = [0, 1];
  if (deltaX !== 0) candidates.push(Math.max(0, Math.min(1, (x - startX) / deltaX)));
  if (deltaY !== 0) candidates.push(Math.max(0, Math.min(1, (y - startY) / deltaY)));
  let distance = Infinity;
  for (const ratio of candidates) {
    distance = Math.min(distance, Math.abs(x - startX - deltaX * ratio) + Math.abs(y - startY - deltaY * ratio));
  }
  return distance;
}

function segmentIntersectsAxisAlignedSquare(
  x: number,
  y: number,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  radius: number
): boolean {
  let minimum = 0;
  let maximum = 1;
  const axes: Array<[number, number, number]> = [[startX, endX - startX, x], [startY, endY - startY, y]];
  for (const [start, delta, target] of axes) {
    if (delta === 0) {
      if (Math.abs(target - start) > radius) return false;
      continue;
    }
    const first = (target - radius - start) / delta;
    const second = (target + radius - start) / delta;
    minimum = Math.max(minimum, Math.min(first, second));
    maximum = Math.min(maximum, Math.max(first, second));
    if (minimum > maximum) return false;
  }
  return true;
}
