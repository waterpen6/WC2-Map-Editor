import {
  MAX_NATIVE_AREA_ID,
  type BrushShape,
  type MapArea,
  type MapDocument,
  type RasterAreaStyle,
  type RasterChange,
  type RasterChangeCollection,
  type RegionResizeDirection
} from "./types";
import {
  gridDimensions,
  areaCellCounts,
  remapAreaGeometryIds,
  recomputeAreaGeometry,
  nonContactAdjacency,
  restoreNonContactPassages,
  recomputeAreaGeometryAfterRasterChanges
} from "./topology";
import { message, t, type MessageDescriptor } from "@wc2/i18n";
import { projectAreaIncome } from "./area-income-projection";
import { placeAreaArmyAnchors } from "./area-integrity";
import { remapMapPassages, mapEntryCosts, applyMapEntryCosts } from "./area-passage";

export type CommandLabel = MessageDescriptor | string;

export interface Command {
  readonly label: CommandLabel;
  readonly memoryCost?: number;
  execute(): void;
  undo(): void;
  mergeWith?(next: Command): boolean;
}

interface HistoryBudgetEntry {
  history: CommandHistory;
  command: Command;
  bytes: number;
  order: number;
}

export class CommandHistoryBudget {
  private readonly entries = new Map<Command, HistoryBudgetEntry>();
  private totalBytes = 0;
  private nextOrder = 0;

  constructor(private readonly maximumBytes: number) {}

  track(history: CommandHistory, command: Command): void {
    this.untrack(command);
    const entry = {
      history,
      command,
      bytes: commandMemoryCost(command),
      order: ++this.nextOrder
    };
    this.entries.set(command, entry);
    this.totalBytes += entry.bytes;
    this.trim(command);
  }

  refresh(command: Command): void {
    const entry = this.entries.get(command);
    if (!entry) return;
    this.totalBytes -= entry.bytes;
    entry.bytes = commandMemoryCost(command);
    entry.order = ++this.nextOrder;
    this.totalBytes += entry.bytes;
    this.trim(command);
  }

  untrack(command: Command): void {
    const entry = this.entries.get(command);
    if (!entry) return;
    this.entries.delete(command);
    this.totalBytes -= entry.bytes;
  }

  private trim(protectedCommand: Command): void {
    const limit = Math.max(0, this.maximumBytes);
    while (this.totalBytes > limit && this.entries.size > 1) {
      const oldest = [...this.entries.values()]
        .filter((entry) => entry.command !== protectedCommand)
        .sort((left, right) => left.order - right.order)[0];
      if (!oldest) return;
      this.entries.delete(oldest.command);
      this.totalBytes -= oldest.bytes;
      oldest.history.evictForBudget(oldest.command);
    }
  }
}

export class CommandHistory {
  private undoStack: Command[] = [];
  private redoStack: Command[] = [];

  constructor(
    private readonly limit = 100,
    private readonly memoryBudget?: CommandHistoryBudget
  ) {}

  execute(command: Command): void {
    command.execute();
    const previous = this.undoStack.at(-1);
    const merged = previous?.mergeWith?.(command) === true;
    this.clearStack(this.redoStack);
    if (!merged) {
      this.undoStack.push(command);
      this.memoryBudget?.track(this, command);
      if (this.undoStack.length > this.limit) {
        const removed = this.undoStack.shift();
        if (removed) this.memoryBudget?.untrack(removed);
      }
    } else if (previous) {
      this.memoryBudget?.refresh(previous);
    }
    this.redoStack = [];
  }

  undo(): boolean {
    const command = this.undoStack.pop();
    if (!command) return false;
    command.undo();
    this.redoStack.push(command);
    return true;
  }

  redo(): boolean {
    const command = this.redoStack.pop();
    if (!command) return false;
    command.execute();
    this.undoStack.push(command);
    return true;
  }

  clear(): void {
    this.clearStack(this.undoStack);
    this.clearStack(this.redoStack);
    this.undoStack = [];
    this.redoStack = [];
  }

  evictForBudget(command: Command): void {
    this.undoStack = this.undoStack.filter((entry) => entry !== command);
    this.redoStack = this.redoStack.filter((entry) => entry !== command);
  }

  private clearStack(stack: readonly Command[]): void {
    for (const command of stack) this.memoryBudget?.untrack(command);
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoLabel(): CommandLabel | undefined {
    return this.undoStack.at(-1)?.label;
  }

  get redoLabel(): CommandLabel | undefined {
    return this.redoStack.at(-1)?.label;
  }

  get undoCommand(): Command | undefined {
    return this.undoStack.at(-1);
  }

  get redoCommand(): Command | undefined {
    return this.redoStack.at(-1);
  }
}

export class ValueChangeCommand<T> implements Command {
  readonly label: CommandLabel;
  private readonly before: T;
  private after: T;
  private changedAt = Date.now();

  constructor(
    label: CommandLabel,
    before: T,
    after: T,
    private readonly applyValue: (value: T) => void,
    private readonly mergeKey?: string,
    private readonly mergeWindow = 800,
    private readonly cloneValue: (value: T) => T = cloneCommandValue,
    private readonly estimateValue: (value: T) => number = estimateValueBytes
  ) {
    this.label = label;
    this.before = this.cloneValue(before);
    this.after = this.cloneValue(after);
  }

  get memoryCost(): number {
    return 128 + this.estimateValue(this.before) + this.estimateValue(this.after);
  }

  execute(): void {
    this.applyValue(this.cloneValue(this.after));
    this.changedAt = Date.now();
  }

  undo(): void {
    this.applyValue(this.cloneValue(this.before));
  }

  mergeWith(next: Command): boolean {
    if (!(next instanceof ValueChangeCommand) || !this.mergeKey || this.mergeKey !== next.mergeKey) return false;
    if (next.changedAt - this.changedAt > this.mergeWindow) return false;
    this.after = this.cloneValue(next.after as T);
    this.changedAt = next.changedAt;
    return true;
  }
}

export class BatchAreaPatchCommand implements Command {
  readonly label: CommandLabel;
  private readonly before = new Map<number, MapArea>();

  constructor(
    private readonly map: MapDocument,
    private readonly ids: number[],
    private readonly values: Partial<Pick<MapArea, "name" | "color" | "usesGlobalColor" | "terrain" | "visualTerrain" | "type" | "tax" | "industry" | "resourceYields" | "movementCost" | "unitCapacity" | "effects">>,
    label: CommandLabel = message("history.batchArea")
  ) {
    this.label = label;
  }

  execute(): void {
    for (const id of this.ids) {
      const area = this.map.areas[id];
      if (!area) continue;
      if (!this.before.has(id)) this.before.set(id, structuredClone(area));
      const economyEdited = [...new Set([...(area.economyEdited ?? []), ...(["tax", "industry", "type"] as const).filter(field => this.values[field] !== undefined)])];
      this.map.areas[id] = {
        ...area,
        ...(this.values.terrain === undefined ? {} : { visualTerrain: area.visualTerrain ?? area.terrain }),
        ...structuredClone(this.values),
        ...(this.values.resourceYields ? { resourceYields: { ...area.resourceYields, ...this.values.resourceYields },
          resourceEdits: [...new Set([...(area.resourceEdits ?? []), ...Object.keys(this.values.resourceYields)])] } : {}),
        ...(economyEdited.length ? { economyEdited } : {})
      };
    }
  }

  undo(): void {
    for (const [id, area] of this.before.entries()) this.map.areas[id] = structuredClone(area);
  }
}

class PackedRasterChanges implements RasterChangeCollection {
  readonly normalized = true;
  private readonly indexes: Uint32Array;
  private readonly beforeValues: Int32Array;
  private readonly afterValues: Int32Array;

  constructor(cellCount: number, changes: readonly RasterChange[]) {
    
    const positions = changes.length > cellCount / 16 ? new Int32Array(cellCount) : new Map<number, number>();
    const indexes = new Uint32Array(changes.length);
    const beforeValues = new Int32Array(changes.length);
    const afterValues = new Int32Array(changes.length);
    let count = 0;
    for (const change of changes) {
      if (!Number.isInteger(change.index) || change.index < 0 || change.index >= cellCount) continue;
      const currentPosition = (positions instanceof Map
        ? positions.get(change.index) ?? 0 : positions[change.index]!) - 1;
      if (currentPosition >= 0) {
        afterValues[currentPosition] = change.after;
        continue;
      }
      if (positions instanceof Map) positions.set(change.index, count + 1);
      else positions[change.index] = count + 1;
      indexes[count] = change.index;
      beforeValues[count] = change.before;
      afterValues[count] = change.after;
      count += 1;
    }

    let retained = 0;
    for (let position = 0; position < count; position += 1) {
      if (beforeValues[position] === afterValues[position]) continue;
      indexes[retained] = indexes[position]!;
      beforeValues[retained] = beforeValues[position]!;
      afterValues[retained] = afterValues[position]!;
      retained += 1;
    }
    this.indexes = retained === indexes.length ? indexes : indexes.slice(0, retained);
    this.beforeValues = retained === beforeValues.length ? beforeValues : beforeValues.slice(0, retained);
    this.afterValues = retained === afterValues.length ? afterValues : afterValues.slice(0, retained);
  }

  get length(): number {
    return this.indexes.length;
  }

  get byteLength(): number {
    return this.indexes.byteLength + this.beforeValues.byteLength + this.afterValues.byteLength;
  }

  apply(raster: Int16Array, reversed = false): void {
    const values = reversed ? this.beforeValues : this.afterValues;
    for (let i = 0; i < this.indexes.length; i++) raster[this.indexes[i]!] = values[i]!;
  }

  affectedAreaIds(): Set<number> {
    const ids = new Set<number>();
    for (let i = 0; i < this.indexes.length; i++) {
      if (this.beforeValues[i]! >= 0) ids.add(this.beforeValues[i]!);
      if (this.afterValues[i]! >= 0) ids.add(this.afterValues[i]!);
    }
    return ids;
  }

  *[Symbol.iterator](): IterableIterator<RasterChange> {
    for (let position = 0; position < this.length; position += 1) {
      yield {
        index: this.indexes[position]!,
        before: this.beforeValues[position]!,
        after: this.afterValues[position]!
      };
    }
  }

  reversed(): RasterChangeCollection {
    const source = this;
    return {
      length: source.length,
      normalized: true,
      *[Symbol.iterator](): IterableIterator<RasterChange> {
        for (let position = 0; position < source.length; position += 1) {
          yield {
            index: source.indexes[position]!,
            before: source.afterValues[position]!,
            after: source.beforeValues[position]!
          };
        }
      }
    };
  }
}

export class RasterPatchCommand implements Command {
  readonly label: CommandLabel;
  private readonly changes: PackedRasterChanges;
  private readonly affectedAreaIds: number[];
  private readonly beforeAreas: Map<number, MapArea>;
  private readonly targetStyles: RasterAreaStyle[];
  private afterAreas: Map<number, MapArea> | null = null;
  private forwardRemap: ReadonlyMap<number, number> | null = null;
  private reverseRemap: ReadonlyMap<number, number> | null = null;
  private readonly beforeAreaIds: ReadonlySet<number>;
  private survivingAreaIds: ReadonlySet<number> | null = null;
  private readonly beforeBlockedEdges: string[];
  private afterBlockedEdges: string[] | null = null;
  private readonly beforeOneWayEdges: NonNullable<MapDocument["oneWayEdges"]>;
  private readonly beforeEntryCosts: Record<number, Record<number, number>>;
  private readonly retainedEntryCosts: Record<number, Record<number, number>>;
  private afterEntryCosts: Record<number, Record<number, number>> | null = null;
  private afterOneWayEdges: NonNullable<MapDocument["oneWayEdges"]> | null = null;
  private readonly beforeAdjacency: MapDocument["adjacency"];
  private readonly retainedPassages: Pick<MapDocument, "adjacency" | "blockedEdges" | "oneWayEdges">;
  private afterAdjacency: MapDocument["adjacency"] | null = null;
  private readonly mergedAreaIds: number[];

  constructor(
    private readonly map: MapDocument,
    changes: RasterChange[],
    label: CommandLabel = message("history.drawBoundary"),
    targetStyle?: RasterAreaStyle | readonly RasterAreaStyle[],
    passageRemap?: ReadonlyMap<number, number>
  ) {
    this.label = label;
    this.changes = new PackedRasterChanges(map.areaIds.length, changes);
    this.targetStyles = targetStyle === undefined
      ? []
      : "areaId" in targetStyle
        ? [targetStyle]
        : [...targetStyle];
    const affectedAreaIds = this.changes.affectedAreaIds();
    for (const style of this.targetStyles) affectedAreaIds.add(style.areaId);
    this.affectedAreaIds = [...affectedAreaIds].filter((id) => id >= 0);
    this.beforeAreaIds = new Set(Object.keys(map.areas).map(Number));
    this.beforeAreas = this.snapshotAreas();
    this.mergedAreaIds = [...new Set([...(passageRemap ?? [])]
      .filter(([from, to]) => from !== to && map.areas[from] && map.areas[to]).map(([, to]) => to))];
    this.beforeBlockedEdges = [...map.blockedEdges];
    this.beforeOneWayEdges = structuredClone(map.oneWayEdges ?? []);
    this.beforeEntryCosts = mapEntryCosts(map);
    this.retainedEntryCosts = mapEntryCosts(map, id => passageRemap?.get(id) ?? id);
    this.beforeAdjacency = structuredClone(map.adjacency);
    this.retainedPassages = passageRemap
      ? remapMapPassages(map, id => passageRemap.get(id) ?? id)
      : { adjacency: nonContactAdjacency(map), blockedEdges: this.beforeBlockedEdges, oneWayEdges: this.beforeOneWayEdges };
  }

  get memoryCost(): number {
    const areaSnapshots = this.beforeAreas.size + (this.afterAreas?.size ?? 0);
    const edgeBytes = [...this.beforeBlockedEdges, ...(this.afterBlockedEdges ?? [])]
      .reduce((bytes, edge) => bytes + edge.length * 2 + 16, 0);
    const directedEdgeBytes = (this.beforeOneWayEdges.length + (this.afterOneWayEdges?.length ?? 0)) * 48;
    return this.changes.byteLength + areaSnapshots * 768 + edgeBytes + directedEdgeBytes
      + estimateValueBytes(this.beforeAdjacency) + estimateValueBytes(this.afterAdjacency)
      + estimateValueBytes(this.retainedPassages) + estimateValueBytes(this.beforeEntryCosts)
      + estimateValueBytes(this.retainedEntryCosts) + estimateValueBytes(this.afterEntryCosts) + 1024;
  }

  execute(): void {
    const inheritedByTargetId = new Map<number, MapArea>();
    const incomeSources = new Map<number, MapArea>();
    const priorOrigins = new Map(Object.values(this.map.areas).map(area => [area.id, area.sourceAreaIds ?? []]));
    const priorXmlOrigins = new Map(Object.values(this.map.areas).map(area => [area.id, area.sourceXmlIds ?? []]));
    for (const style of this.targetStyles) {
      if (style.inheritFromAreaId === undefined) continue;
      const inherited = this.map.areas[style.inheritFromAreaId];
      if (inherited) {
        inheritedByTargetId.set(style.areaId, structuredClone(inherited));
        incomeSources.set(style.inheritFromAreaId, structuredClone(inherited));
      }
    }
    this.changes.apply(this.map.areaIds);
    recomputeAreaGeometryAfterRasterChanges(this.map, this.changes);
    const inheritedPairs = new Set<number>();
    const removedSource = this.affectedAreaIds.some(id => this.beforeAreaIds.has(id) && !this.map.areas[id]);
    for (const change of removedSource ? this.changes : []) {
      if (change.before < 0 || change.after < 0 || this.map.areas[change.before]) continue;
      const pair = change.before * 32768 + change.after;
      if (inheritedPairs.has(pair)) continue;
      inheritedPairs.add(pair);
      const target = this.map.areas[change.after];
      if (target) target.sourceAreaIds = [...new Set([...(target.sourceAreaIds ?? []), ...(priorOrigins.get(change.before) ?? [])])].sort((a, b) => a - b);
      if (target) target.sourceXmlIds = [...new Set([...(target.sourceXmlIds ?? []), ...(priorXmlOrigins.get(change.before) ?? [])])].sort((a, b) => a - b);
    }
    restoreNonContactPassages(this.map, this.retainedPassages.adjacency, this.retainedPassages);
    if (this.afterAreas) {
      if (this.forwardRemap) applyAreaIdRemap(this.map, this.forwardRemap);
      this.restoreAreas(this.afterAreas);
      if (this.afterAdjacency) this.map.adjacency = structuredClone(this.afterAdjacency);
      if (this.afterBlockedEdges) this.map.blockedEdges = [...this.afterBlockedEdges];
      if (this.afterOneWayEdges) this.map.oneWayEdges = structuredClone(this.afterOneWayEdges);
      if (this.afterEntryCosts) applyMapEntryCosts(this.map, this.afterEntryCosts);
      return;
    }
    this.survivingAreaIds = new Set(Object.keys(this.map.areas).map(Number));
    this.forwardRemap = compactAreaIds(this.map);
    if (this.forwardRemap) {
      this.reverseRemap = invertRemap(this.forwardRemap);
    }
    for (const style of this.targetStyles) {
      const targetId = this.forwardRemap?.get(style.areaId) ?? style.areaId;
      const target = this.map.areas[targetId];
      if (!target) continue;
      const inherited = inheritedByTargetId.get(style.areaId);
      if (inherited) {
        const { id: _id, bounds: _bounds, anchors: _anchors, ...properties } = inherited;
        Object.assign(target, properties);
      }
      target.terrain = style.terrain;
      target.visualTerrain = style.terrain;
      target.color = style.color;
      target.usesGlobalColor = style.usesGlobalColor ?? inherited?.usesGlobalColor ?? false;
    }
    if (incomeSources.size) {
      const counts = areaCellCounts(this.map);
      const relations = new Map<number, Map<number, number>>();
      for (const source of incomeSources.keys()) {
        const targets = new Set(this.targetStyles.filter(style => style.inheritFromAreaId === source)
          .map(style => this.forwardRemap?.get(style.areaId) ?? style.areaId));
        const retained = this.resolveAreaId(source);
        if (retained !== null) targets.add(retained);
        relations.set(source, new Map([...targets].filter(id => counts.has(id)).map(id => [id, counts.get(id)!])));
      }
      projectAreaIncome(this.map, incomeSources, relations);
    }
    const survivingCosts = Object.fromEntries(Object.entries(this.retainedEntryCosts)
      .filter(([to]) => this.survivingAreaIds?.has(Number(to)))
      .map(([to, row]) => [to, Object.fromEntries(Object.entries(row).filter(([from]) => this.survivingAreaIds?.has(Number(from))))]));
    const costs = this.forwardRemap ? Object.fromEntries(Object.entries(survivingCosts).map(([to, row]) => [
      this.forwardRemap!.get(Number(to)) ?? Number(to), Object.fromEntries(Object.entries(row).map(([from, cost]) => [this.forwardRemap!.get(Number(from)) ?? Number(from), cost]))
    ])) : survivingCosts;
    applyMapEntryCosts(this.map, costs);
    const reshapedIds = new Set(this.mergedAreaIds);
    for (const style of this.targetStyles) if (style.inheritFromAreaId !== undefined) {
      reshapedIds.add(style.areaId); reshapedIds.add(style.inheritFromAreaId);
    }
    placeAreaArmyAnchors(this.map, new Set([...reshapedIds].filter(id => this.survivingAreaIds?.has(id))
      .map(id => this.forwardRemap?.get(id) ?? id)));
    this.afterEntryCosts = mapEntryCosts(this.map);
    this.afterAreas = this.snapshotAreas(this.affectedAreaIds
      .filter((id) => this.survivingAreaIds?.has(id))
      .map((id) => this.forwardRemap?.get(id) ?? id)
      .filter((id) => this.map.areas[id]));
    this.afterBlockedEdges = [...this.map.blockedEdges];
    this.afterOneWayEdges = structuredClone(this.map.oneWayEdges ?? []);
    this.afterAdjacency = structuredClone(this.map.adjacency);
  }

  undo(): void {
    if (this.reverseRemap) applyAreaIdRemap(this.map, this.reverseRemap);
    const reversedChanges = this.changes.reversed();
    this.changes.apply(this.map.areaIds, true);
    recomputeAreaGeometryAfterRasterChanges(this.map, reversedChanges);
    this.restoreAreas(this.beforeAreas);
    this.map.adjacency = structuredClone(this.beforeAdjacency);
    this.map.blockedEdges = [...this.beforeBlockedEdges];
    this.map.oneWayEdges = structuredClone(this.beforeOneWayEdges);
    applyMapEntryCosts(this.map, this.beforeEntryCosts);
  }

  resolveAreaId(id: number): number | null {
    if (this.survivingAreaIds && !this.survivingAreaIds.has(id)) return null;
    const resolved = this.forwardRemap?.get(id) ?? id;
    return this.map.areas[resolved] ? resolved : null;
  }

  get remapsRasterIds(): boolean {
    return this.forwardRemap !== null;
  }

  resolveAreaIdAfterUndo(id: number): number | null {
    const resolved = this.reverseRemap?.get(id) ?? id;
    return this.beforeAreaIds.has(resolved) && this.map.areas[resolved] ? resolved : null;
  }

  private snapshotAreas(ids: readonly number[] = this.affectedAreaIds): Map<number, MapArea> {
    const snapshot = new Map<number, MapArea>();
    for (const id of ids) {
      const area = this.map.areas[id];
      if (area) snapshot.set(id, structuredClone(area));
    }
    return snapshot;
  }

  private restoreAreas(snapshot: ReadonlyMap<number, MapArea>): void {
    for (const [id, area] of snapshot) {
      if (this.map.areas[id]) this.map.areas[id] = structuredClone(area);
    }
  }
}

function createAreaIdCompaction(areas: Readonly<Record<number, MapArea>>): Map<number, number> | null {
  const sourceIds = Object.keys(areas).map(Number).sort((left, right) => left - right);
  const sourceIdSet = new Set(sourceIds);
  const vacantIds: number[] = [];
  for (let target = 0; target < sourceIds.length; target += 1) {
    if (!sourceIdSet.has(target)) vacantIds.push(target);
  }
  if (vacantIds.length === 0) return null;
  const overflowIds = sourceIds
    .filter((source) => source >= sourceIds.length)
    .sort((left, right) => right - left);
  return new Map(vacantIds.map((target, index) => [overflowIds[index]!, target]));
}

export function compactAreaIds(map: MapDocument): ReadonlyMap<number, number> | null {
  const remap = createAreaIdCompaction(map.areas);
  if (remap) applyAreaIdRemap(map, remap);
  return remap;
}

function invertRemap(remap: ReadonlyMap<number, number>): Map<number, number> {
  return new Map([...remap].map(([source, target]) => [target, source]));
}

function applyAreaIdRemap(map: MapDocument, remap: ReadonlyMap<number, number>): void {
  if (map.unmappedAreaIds) map.unmappedAreaIds = map.unmappedAreaIds.filter(id => Boolean(map.areas[id])).map(id => remap.get(id) ?? id);
  const adjacency = Object.fromEntries(Object.entries(map.adjacency).map(([id, neighbors]) => [
    remap.get(Number(id)) ?? Number(id), neighbors.map(neighbor => remap.get(neighbor) ?? neighbor)
      .sort((left, right) => left - right)
  ]));
  remapRasterAreaIds(map, remap);
  map.oneWayEdges = map.oneWayEdges?.map(edge => ({ from: remap.get(edge.from) ?? edge.from, to: remap.get(edge.to) ?? edge.to }));
  const areas: Record<number, MapArea> = {};
  for (const [sourceText, area] of Object.entries(map.areas)) {
    const id = remap.get(Number(sourceText)) ?? Number(sourceText);
    const entryCosts = Object.fromEntries(Object.entries(area.entryCosts ?? {}).map(([from, cost]) => [remap.get(Number(from)) ?? Number(from), cost]).filter(([from]) => from !== id));
    areas[id] = { ...area, id, entryCosts };
  }
  map.areas = areas;
  map.blockedEdges = map.blockedEdges.map((edge) => {
    const [left, right] = edge.split(":").map(Number);
    const nextLeft = remap.get(left!) ?? left!;
    const nextRight = remap.get(right!) ?? right!;
    return nextLeft < nextRight ? `${nextLeft}:${nextRight}` : `${nextRight}:${nextLeft}`;
  });
  const rules = { blockedEdges: map.blockedEdges, oneWayEdges: map.oneWayEdges };
  if (!remapAreaGeometryIds(map, remap)) recomputeAreaGeometry(map);
  
  map.adjacency = adjacency;
  map.blockedEdges = rules.blockedEdges;
  map.oneWayEdges = rules.oneWayEdges;
}

function remapRasterAreaIds(map: MapDocument, remap: ReadonlyMap<number, number>): void {
  const grid = gridDimensions(map);
  for (const [source, target] of remap) {
    if (source === target) continue;
    const area = map.areas[source];
    if (!area) throw new Error(t("error.commandMissingArea", { id: source }));
    const startY = Math.max(0, Math.floor(area.bounds.y / map.gridSize));
    const endY = Math.min(grid.height, Math.ceil((area.bounds.y + area.bounds.height) / map.gridSize));
    const startX = Math.floor(area.bounds.x / map.gridSize);
    const spanX = Math.min(grid.width, Math.ceil(area.bounds.width / map.gridSize));
    for (let y = startY; y < endY; y += 1) {
      for (let offsetX = 0; offsetX < spanX; offsetX += 1) {
        const rawX = startX + offsetX;
        const x = map.wrapX ? (rawX % grid.width + grid.width) % grid.width : rawX;
        if (x < 0 || x >= grid.width) continue;
        const index = y * grid.width + x;
        if (map.areaIds[index] === source) map.areaIds[index] = target;
      }
    }
  }
}

function cloneCommandValue<T>(value: T): T {
  return structuredClone(value);
}

function commandMemoryCost(command: Command): number {
  const cost = command.memoryCost;
  return typeof cost === "number" && Number.isFinite(cost) && cost > 0 ? Math.ceil(cost) : 1024;
}

function estimateValueBytes(value: unknown, seen = new WeakSet<object>()): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "string") return value.length * 2;
  if (typeof value === "number" || typeof value === "bigint") return 8;
  if (typeof value === "boolean") return 4;
  if (typeof value !== "object") return 0;
  if (seen.has(value)) return 0;
  seen.add(value);
  if (value instanceof Blob) return value.size;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (Array.isArray(value)) {
    return 24 + value.reduce((bytes, entry) => bytes + 8 + estimateValueBytes(entry, seen), 0);
  }
  if (value instanceof Map) {
    let bytes = 48;
    for (const [key, entry] of value) {
      bytes += 32 + estimateValueBytes(key, seen) + estimateValueBytes(entry, seen);
    }
    return bytes;
  }
  if (value instanceof Set) {
    let bytes = 48;
    for (const entry of value) bytes += 24 + estimateValueBytes(entry, seen);
    return bytes;
  }
  let bytes = 32;
  for (const [key, entry] of Object.entries(value)) {
    bytes += key.length * 2 + 16 + estimateValueBytes(entry, seen);
  }
  return bytes;
}

export function createBrushChanges(
  map: MapDocument,
  centerX: number,
  centerY: number,
  radius: number,
  areaId: number,
  shape: BrushShape = "circle"
): RasterChange[] {
  const changes: RasterChange[] = [];
  visitBrushCellIndexes(map, centerX, centerY, radius, shape, (index) => {
    const before = map.areaIds[index] ?? -1;
    if (before !== areaId) changes.push({ index, before, after: areaId });
  });
  return changes;
}

export function brushTouchesArea(
  map: MapDocument,
  centerX: number,
  centerY: number,
  radius: number,
  areaId: number,
  shape: BrushShape = "circle"
): boolean {
  let touches = false;
  visitBrushCellIndexes(map, centerX, centerY, radius, shape, (index) => {
    if (map.areaIds[index] === areaId) touches = true;
  });
  return touches;
}

export function visitBrushCellIndexes(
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
  for (let y = Math.max(0, centerCellY - cellRadius); y <= Math.min(gridHeight - 1, centerCellY + cellRadius); y += 1) {
    for (let x = Math.max(0, centerCellX - cellRadius); x <= Math.min(gridWidth - 1, centerCellX + cellRadius); x += 1) {
      const dx = x - centerCellX;
      const dy = y - centerCellY;
      if (shape === "circle" && dx * dx + dy * dy > cellRadius * cellRadius) continue;
      if (shape === "diamond" && Math.abs(dx) + Math.abs(dy) > cellRadius) continue;
      const index = y * gridWidth + x;
      visit(index);
    }
  }
}

export function preserveAreaSurvival(map: MapDocument, changes: readonly RasterChange[]): RasterChange[] {
  const uniqueChanges = [...new Map(changes.map((change) => [change.index, change])).values()];
  const counts = new Map<number, number>();
  for (const id of map.areaIds) if (id >= 0) counts.set(id, (counts.get(id) ?? 0) + 1);
  const changingBySource = new Map<number, RasterChange[]>();
  for (const change of uniqueChanges) {
    if (change.before < 0 || change.before === change.after) continue;
    const list = changingBySource.get(change.before) ?? [];
    list.push(change);
    changingBySource.set(change.before, list);
  }
  const protectedIndexes = new Set<number>();
  for (const [source, sourceChanges] of changingBySource) {
    if (sourceChanges.length >= (counts.get(source) ?? 0)) {
      protectedIndexes.add(sourceChanges[Math.floor(sourceChanges.length / 2)]!.index);
    }
  }
  return uniqueChanges.filter((change) => !protectedIndexes.has(change.index));
}

export function createRegionResizeChanges(
  map: MapDocument,
  areaIds: readonly number[],
  direction: RegionResizeDirection
): RasterChange[] {
  const selected = new Set(areaIds.filter((id) => Boolean(map.areas[id])));
  if (selected.size === 0) return [];
  const gridWidth = map.width / map.gridSize;
  const gridHeight = map.height / map.gridSize;
  const candidates: RasterChange[] = [];

  const neighborIds = (x: number, y: number): number[] => {
    const values: number[] = [];
    const push = (targetX: number, targetY: number): void => {
      if (targetY < 0 || targetY >= gridHeight) {
        values.push(-1);
        return;
      }
      if (targetX < 0 || targetX >= gridWidth) {
        if (!map.wrapX) {
          values.push(-1);
          return;
        }
        targetX = (targetX + gridWidth) % gridWidth;
      }
      values.push(map.areaIds[targetY * gridWidth + targetX] ?? -1);
    };
    push(x - 1, y);
    push(x + 1, y);
    push(x, y - 1);
    push(x, y + 1);
    return values;
  };

  for (let y = 0; y < gridHeight; y += 1) {
    for (let x = 0; x < gridWidth; x += 1) {
      const index = y * gridWidth + x;
      const before = map.areaIds[index] ?? -1;
      const neighbors = neighborIds(x, y);
      const eligible = direction === "expand"
        ? neighbors.filter((id) => selected.has(id))
        : neighbors.filter((id) => !selected.has(id));
      const applies = direction === "expand" ? !selected.has(before) : selected.has(before);
      if (!applies || eligible.length === 0) continue;
      const frequencies = new Map<number, number>();
      for (const id of eligible) frequencies.set(id, (frequencies.get(id) ?? 0) + 1);
      const after = [...frequencies.entries()].sort((left, right) => right[1] - left[1] || left[0] - right[0])[0]![0];
      if (after !== before) candidates.push({ index, before, after });
    }
  }

  return preserveAreaSurvival(map, candidates);
}
