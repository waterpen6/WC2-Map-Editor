import {
  BatchAreaPatchCommand,
  compactAreaIds,
  RasterPatchCommand,
  TerrainDivisionMergeCommand,
  ValueChangeCommand,
  cloneMapState,
  invalidateAreaGeometryCache,
  mapContentLayer,
  remapMapVectorTopology,
  restoreAreaGeometryCache,
  snapshotAreaGeometryCache,
  setEdgeBlocked,
  applyAreaLinkState,
  type AreaLinkState,
  recomputeAreaGeometry,
  remapAreaIdsAndRecomputeGeometry,
  nonContactAdjacency,
  restoreNonContactPassages,
  buildAdjacency,
  type Command,
  type CommandLabel,
  type MapAnnotation,
  type MapArea,
  type MapContentVisualLayer,
  type MapDocument,
  type MapLabel,
  type ImageVisualLayer,
  type LineworkStroke,
  type LineworkVisualLayer,
  type MapStyle,
  type MapVisualLayer,
  type PaintStroke,
  type PaintVisualLayer,
  type RasterAreaStyle,
  type RasterChange,
  type SourceAsset,
  type TerrainDivisionMergePlan,
  type TerrainDivisionMergeState
} from "@wc2/domain";
import { message } from "@wc2/i18n";
import { completeMixedAreaTopology } from '@wc2/render-primitives';
import { cloneImagePreviewMapState, cloneImagePreviewMapStateAsync } from '../render/image-preview-geometry';
import type {
  PreparedAreaSplitState,
  PreparedAreaSplitSuccess
} from "../workers/area-split-protocol";
import type { PreparedLineworkGenerationSuccess } from "../workers/linework-generation-protocol";
import { createTerrainDivisionMergeVisualLayers } from "./terrain-division-merge-visual";

export type MapLookup = (mapId: number) => MapDocument | undefined;

export function createMapReplacementCommand(
  lookup: MapLookup,
  mapId: number,
  before: MapDocument,
  after: MapDocument,
  mergeKey?: string,
  clone: (value: MapDocument) => MapDocument = cloneImagePreviewMapState
): Command {
  return new ValueChangeCommand(message("history.replaceMap"), before, after, (value) => {
    const target = lookup(mapId);
    if (!target) return;
    const replacement = value;
    const targetRecord = target as unknown as Record<string, unknown>;
    const replacementRecord = replacement as unknown as Record<string, unknown>;
    for (const key of Object.keys(targetRecord)) {
      if (!(key in replacementRecord)) delete targetRecord[key];
    }
    Object.assign(target, replacement, { mapId });
    restoreAreaGeometryCache(target, snapshotAreaGeometryCache(replacement));
  }, mergeKey, 1500, clone, estimateMapStateMemory);
}

export function snapshotMapTransformState(map: MapDocument): MapDocument {
  const copy = cloneMapState({ ...map, areas: {}, visualLayers: map.visualLayers.map(layer => layer.kind === "map"
    ? { ...layer, vectorBoundaries: [], vectorAreaShapes: [] } : layer) });
  copy.areas = structuredClone(map.areas);
  copy.visualLayers = snapshotVisualLayers(map.visualLayers);
  restoreAreaGeometryCache(copy, snapshotAreaGeometryCache(map));
  return copy;
}



export function createTopologyReplacementCommand(
  map: MapDocument, next: MapDocument, label: CommandLabel, generatedAreaIds?: readonly number[]
): Command {
  const geometry = snapshotAreaGeometryCache(next);
  next = { ...next, visualLayers: completeVisualTopology(next, next.visualLayers, generatedAreaIds) };
  restoreAreaGeometryCache(next, geometry);
  const ids = new Set([...Object.keys(map.areas), ...Object.keys(next.areas)].map(Number));
  const changed = [...ids].filter(id => map.areas[id] !== next.areas[id] && JSON.stringify(map.areas[id]) !== JSON.stringify(next.areas[id]));
  const snapshot = (value: MapDocument) => ({
    areaIds: value.areaIds.slice(), geometryCache: snapshotAreaGeometryCache(value),
    areas: structuredClone(Object.fromEntries(changed.filter(id => value.areas[id]).map(id => [id, value.areas[id]!]))),
    adjacency: structuredClone(value.adjacency), blockedEdges: [...value.blockedEdges],
    oneWayEdges: structuredClone(value.oneWayEdges), unmappedAreaIds: value.unmappedAreaIds?.slice(),
    layer: mapContentLayer(value) ? snapshotMapContentLayer(mapContentLayer(value)!) : null
  });
  const before = snapshot(map), after = snapshot(next);
  let initial: MapDocument | null = next;
  const apply = (state: typeof before, prepared?: MapDocument): void => {
    map.areaIds = prepared?.areaIds ?? state.areaIds.slice();
    map.areas = { ...map.areas };
    const areas = prepared?.areas ?? structuredClone(state.areas);
    for (const id of changed) { if (areas[id]) map.areas[id] = areas[id]!; else delete map.areas[id]; }
    map.adjacency = prepared?.adjacency ?? structuredClone(state.adjacency);
    map.blockedEdges = [...state.blockedEdges]; map.oneWayEdges = structuredClone(state.oneWayEdges);
    if (state.unmappedAreaIds) map.unmappedAreaIds = [...state.unmappedAreaIds]; else delete map.unmappedAreaIds;
    applyMapContentLayer(map, state.layer);
    restoreAreaGeometryCache(map, state.geometryCache);
  };
  return { label, execute: () => { const prepared = initial; initial = null; apply(after, prepared ?? undefined); }, undo: () => apply(before),
    memoryCost: estimatePreparedAreaStateMemory(before) + estimatePreparedAreaStateMemory(after)
      + estimateVisualLayersMemory([...(before.layer ? [before.layer] : []), ...(after.layer ? [after.layer] : [])]) };
}

export async function prepareMapReplacementCommand(
  lookup: MapLookup, mapId: number, before: MapDocument, after: MapDocument,
  mergeKey?: string, signal?: AbortSignal
): Promise<Command> {
  const beforeSnapshot = await cloneImagePreviewMapStateAsync(before, signal);
  const afterSnapshot = await cloneImagePreviewMapStateAsync(after, signal);
  const initialValue = await cloneImagePreviewMapStateAsync(afterSnapshot, signal);
  
  
  const prepared = new WeakMap<MapDocument, MapDocument>([
    [before, beforeSnapshot], [after, afterSnapshot], [afterSnapshot, initialValue]
  ]);
  return createMapReplacementCommand(lookup, mapId, before, after, mergeKey, value => {
    const snapshot = prepared.get(value);
    if (!snapshot) return cloneImagePreviewMapState(value);
    prepared.delete(value);
    return snapshot;
  });
}

export function createAreaLinkCommand(
  lookup: MapLookup, mapId: number, from: number, to: number,
  before: AreaLinkState, after: AreaLinkState
): Command {
  const source = lookup(mapId);
  if (!source?.areas[from] || !source.areas[to]) throw new Error("地块链接对应的地块已不存在。");
  const costs = { outgoing: source.areas[to].entryCosts?.[from], incoming: source.areas[from].entryCosts?.[to] };
  return new ValueChangeCommand("编辑地块链接", { link: before, ...costs },
    { link: after, ...(before.connected && after.connected ? costs : { outgoing: undefined, incoming: undefined }) }, value => {
    const map = lookup(mapId);
    if (!map) throw new Error("地块链接对应的地图已不存在。");
    applyAreaLinkState(map, from, to, value.link);
    applyAreaEntryCost(map, from, to, value.outgoing);
    applyAreaEntryCost(map, to, from, value.incoming);
  });
}

export function createAreaEntryCostCommand(
  lookup: MapLookup, mapId: number, from: number, to: number,
  before: number | undefined, after: number | undefined
): Command {
  return new ValueChangeCommand("编辑方向行动力消耗", before, after, value => {
    const map = lookup(mapId);
    if (!map) throw new Error("行动力设置对应的地图已不存在。");
    applyAreaEntryCost(map, from, to, value);
  }, `entry-cost:${mapId}:${from}:${to}`);
}

function applyAreaEntryCost(map: MapDocument, from: number, to: number, value: number | undefined): void {
  const target = map.areas[to];
  if (!map.areas[from] || !target) throw new Error("行动力设置对应的地块已不存在。");
  if (value === undefined) delete target.entryCosts?.[from];
  else (target.entryCosts ??= {})[from] = value;
}

export function createBlockedEdgeCommand(
  lookup: MapLookup,
  mapId: number,
  left: number,
  right: number,
  before: boolean,
  after: boolean
): Command {
  return new ValueChangeCommand(message(after ? "history.blockEdge" : "history.unblockEdge"), before, after, (value) => {
    const map = lookup(mapId);
    if (map) setEdgeBlocked(map, left, right, value);
  });
}

export function createBlockedEdgesCommand(
  lookup: MapLookup,
  mapId: number,
  before: string[],
  after: string[]
): Command {
  return new ValueChangeCommand(message("history.batchEdges"), before, after, (value) => {
    const map = lookup(mapId);
    if (map) map.blockedEdges = [...value];
  });
}

export function createLayerCommand(
  lookup: MapLookup,
  mapId: number,
  layer: keyof MapDocument["layers"],
  before: boolean,
  after: boolean
): Command {
  return new ValueChangeCommand(message("history.toggleLayer"), before, after, (value) => {
    const map = lookup(mapId);
    if (map) map.layers[layer] = value;
  });
}

function applyVisualLayers(map: MapDocument, layers: readonly MapVisualLayer[]): void {
  map.visualLayers = snapshotVisualLayers(layers);
  const primaryImage = map.visualLayers.find((layer) => layer.kind === "image");
  if (primaryImage?.kind === "image") map.background = { ...primaryImage.asset };
  else delete map.background;
}

function applyMapContentLayer(map: MapDocument, layer: MapContentVisualLayer | null): void {
  const nextLayers = [...map.visualLayers];
  const index = nextLayers.findIndex((candidate) => candidate.kind === "map");
  if (layer) {
    const snapshot = snapshotMapContentLayer(layer);
    if (index >= 0) nextLayers[index] = snapshot;
    else nextLayers.push(snapshot);
  } else if (index >= 0) {
    nextLayers.splice(index, 1);
  }
  map.visualLayers = nextLayers;
}

export function snapshotVisualLayers(layers: readonly MapVisualLayer[]): MapVisualLayer[] {
  return layers.map((layer) => {
    if (layer.kind === "map") return snapshotMapContentLayer(layer);
    if (layer.kind === "linework") return { ...layer, strokes: structuredClone(layer.strokes) };
    if (layer.kind === "paint") return { ...layer, strokes: structuredClone(layer.strokes) };
    return { ...layer, asset: { ...layer.asset } };
  });
}

function snapshotMapContentLayer(layer: MapContentVisualLayer): MapContentVisualLayer {
  
  
  for (const boundary of layer.vectorBoundaries) if (!Object.isFrozen(boundary)) {
    if (!Object.isFrozen(boundary.points)) {
      for (const point of boundary.points) Object.freeze(point);
      Object.freeze(boundary.points);
    }
    Object.freeze(boundary.bounds);
    Object.freeze(boundary);
  }
  for (const shape of layer.vectorAreaShapes) if (!Object.isFrozen(shape)) {
    for (const loop of shape.loops) {
      if (Object.isFrozen(loop)) continue;
      for (const point of loop) Object.freeze(point);
      Object.freeze(loop);
    }
    Object.freeze(shape.loops);
    Object.freeze(shape);
  }
  return {
    ...layer,
    vectorBoundaries: [...layer.vectorBoundaries],
    vectorAreaShapes: [...layer.vectorAreaShapes]
  };
}

export function createVisualLayersCommand(
  lookup: MapLookup,
  mapId: number,
  before: readonly MapVisualLayer[],
  after: readonly MapVisualLayer[],
  label: CommandLabel,
  mergeKey?: string
): Command {
  return new ValueChangeCommand(label, before, after, (value) => {
    const map = lookup(mapId);
    if (map) applyVisualLayers(map, value);
  }, mergeKey, 1200, snapshotVisualLayers, estimateVisualLayersMemory);
}

export function createImageLayerPresenceCommand(
  lookup: MapLookup,
  mapId: number,
  layer: ImageVisualLayer,
  layerIndex: number,
  before: boolean,
  after: boolean,
  label: CommandLabel
): Command {
  const snapshot = structuredClone(layer);
  
  
  return new ValueChangeCommand(label, before, after, present => {
    const map = lookup(mapId);
    if (!map) return;
    const index = map.visualLayers.findIndex(item => item.id === snapshot.id);
    if (present && index < 0) map.visualLayers.splice(Math.min(layerIndex, map.visualLayers.length), 0, structuredClone(snapshot));
    if (!present && index >= 0) map.visualLayers.splice(index, 1);
    const primary = map.visualLayers.find(item => item.kind === "image");
    if (primary?.kind === "image") map.background = { ...primary.asset };
    else delete map.background;
  }, undefined, 0, value => value, () => 1024 + estimateOptionalSourceAssetMemory(snapshot.asset));
}

export class VisualLayerRasterPatchCommand extends RasterPatchCommand {
  private readonly changedAreaIds: number[];
  private resolvedAfterLayers: readonly MapVisualLayer[] | null = null;
  private readonly beforeLayers: readonly MapVisualLayer[];
  private readonly afterLayers: readonly MapVisualLayer[];

  constructor(
    private readonly targetMap: MapDocument,
    changes: RasterChange[],
    label: CommandLabel,
    beforeLayers: readonly MapVisualLayer[],
    afterLayers: readonly MapVisualLayer[],
    targetStyle?: RasterAreaStyle | readonly RasterAreaStyle[],
    passageRemap?: ReadonlyMap<number, number>
  ) {
    super(targetMap, changes, label, targetStyle, passageRemap);
    this.changedAreaIds = [...new Set(changes.flatMap(change => [change.before, change.after]))];
    this.beforeLayers = snapshotVisualLayers(beforeLayers);
    this.afterLayers = snapshotVisualLayers(afterLayers);
  }

  override get memoryCost(): number {
    return super.memoryCost
      + estimateVisualLayersMemory(this.beforeLayers)
      + estimateVisualLayersMemory(this.afterLayers)
      + (this.resolvedAfterLayers ? estimateVisualLayersMemory(this.resolvedAfterLayers) : 0);
  }

  override execute(): void {
    super.execute();
    if (!this.resolvedAfterLayers) {
      try {
        this.resolvedAfterLayers = completeVisualTopology(this.targetMap, remapMapVectorTopology(
          this.afterLayers, (areaId) => this.resolveAreaId(areaId)),
          this.changedAreaIds.flatMap(id => { const next = this.resolveAreaId(id); return next === null ? [] : [next]; }));
      } catch (error) {
        super.undo();
        applyVisualLayers(this.targetMap, this.beforeLayers);
        throw error;
      }
    }
    applyVisualLayers(this.targetMap, this.resolvedAfterLayers);
  }

  override undo(): void {
    super.undo();
    applyVisualLayers(this.targetMap, this.beforeLayers);
  }
}

interface AreaRemovalSnapshot {
  areaIds: Int16Array;
  geometryCache: ReturnType<typeof snapshotAreaGeometryCache>;
  unmappedAreaIds?: number[];
  areas: Record<number, MapArea>;
  adjacency: Record<number, number[]>;
  blockedEdges: string[];
  oneWayEdges?: MapDocument["oneWayEdges"];
  visualLayers: MapVisualLayer[];
}

function snapshotAreaRemovalState(map: MapDocument): AreaRemovalSnapshot {
  return {
    areaIds: map.areaIds.slice(),
    geometryCache: snapshotAreaGeometryCache(map),
    ...(map.unmappedAreaIds ? { unmappedAreaIds: [...map.unmappedAreaIds] } : {}),
    areas: structuredClone(map.areas),
    adjacency: structuredClone(map.adjacency),
    blockedEdges: [...map.blockedEdges],
    oneWayEdges: structuredClone(map.oneWayEdges ?? []),
    visualLayers: snapshotVisualLayers(map.visualLayers)
  };
}

function applyAreaRemovalState(map: MapDocument, state: AreaRemovalSnapshot): void {
  map.areaIds.set(state.areaIds);
  map.areas = structuredClone(state.areas);
  map.adjacency = structuredClone(state.adjacency);
  map.blockedEdges = [...state.blockedEdges];
  map.oneWayEdges = structuredClone(state.oneWayEdges ?? []);
  applyVisualLayers(map, state.visualLayers);
  if (state.unmappedAreaIds) map.unmappedAreaIds = [...state.unmappedAreaIds];
  else delete map.unmappedAreaIds;
  restoreAreaGeometryCache(map, state.geometryCache);
}

export class AreaRemovalCommand implements Command {
  readonly label: CommandLabel;
  private readonly before: AreaRemovalSnapshot;
  private after: AreaRemovalSnapshot | null = null;
  private forwardRemap: ReadonlyMap<number, number> | null = null;
  private reverseRemap: ReadonlyMap<number, number> | null = null;

  constructor(
    private readonly map: MapDocument,
    private readonly removedAreaId: number,
    label: CommandLabel = message("history.removeArea")
  ) {
    this.label = label;
    this.before = snapshotAreaRemovalState(map);
  }

  get memoryCost(): number {
    return estimateAreaRemovalStateMemory(this.before)
      + (this.after ? estimateAreaRemovalStateMemory(this.after) : 0)
      + 1024;
  }

  execute(): void {
    if (this.after) {
      applyAreaRemovalState(this.map, this.after);
      return;
    }
    const retained = nonContactAdjacency(this.map);
    const passages = { blockedEdges: [...this.map.blockedEdges], oneWayEdges: structuredClone(this.map.oneWayEdges ?? []) };
    const retainedIds = new Map(Object.keys(this.map.areas).map(Number)
      .filter(id => id !== this.removedAreaId).map(id => [id, id]));
    remapAreaIdsAndRecomputeGeometry(this.map, retainedIds);
    restoreNonContactPassages(this.map, retained, passages);
    this.forwardRemap = compactAreaIds(this.map);
    this.reverseRemap = this.forwardRemap
      ? new Map([...this.forwardRemap].map(([source, target]) => [target, source]))
      : null;
    applyVisualLayers(this.map, remapMapVectorTopology(
      this.before.visualLayers,
      (areaId) => areaId === this.removedAreaId ? null : this.forwardRemap?.get(areaId) ?? areaId
    ));
    this.after = snapshotAreaRemovalState(this.map);
  }

  undo(): void {
    applyAreaRemovalState(this.map, this.before);
  }

  resolveAreaId(id: number): number | null {
    if (id === this.removedAreaId) return null;
    const resolved = this.forwardRemap?.get(id) ?? id;
    return this.map.areas[resolved] ? resolved : null;
  }

  resolveAreaIdAfterUndo(id: number): number | null {
    const resolved = this.reverseRemap?.get(id) ?? id;
    return this.map.areas[resolved] ? resolved : null;
  }
}

export class MapContentRasterPatchCommand extends RasterPatchCommand {
  private readonly changedAreaIds: number[];
  private readonly beforeLayer: MapContentVisualLayer | null;
  private readonly afterLayer: MapContentVisualLayer | null;
  private resolvedAfterLayer: MapContentVisualLayer | null | undefined;

  constructor(
    private readonly targetMap: MapDocument,
    changes: RasterChange[],
    label: CommandLabel,
    beforeLayer: MapContentVisualLayer | undefined,
    afterLayer: MapContentVisualLayer | undefined,
    targetStyle?: RasterAreaStyle | readonly RasterAreaStyle[]
  ) {
    super(targetMap, changes, label, targetStyle);
    this.changedAreaIds = [...new Set(changes.flatMap(change => [change.before, change.after]))];
    this.beforeLayer = beforeLayer ? snapshotMapContentLayer(beforeLayer) : null;
    this.afterLayer = afterLayer ? snapshotMapContentLayer(afterLayer) : null;
  }

  override execute(): void {
    super.execute();
    if (this.resolvedAfterLayer === undefined) {
      try {
        const remapped = this.afterLayer
          ? remapMapVectorTopology([this.afterLayer], (areaId) => this.resolveAreaId(areaId))[0]
          : null;
        this.resolvedAfterLayer = remapped?.kind === 'map'
          ? completeMixedAreaTopology({ ...this.targetMap, visualLayers: [remapped] },
            this.changedAreaIds.flatMap(id => { const next = this.resolveAreaId(id); return next === null ? [] : [next]; })) ?? remapped : null;
      } catch (error) {
        super.undo();
        applyMapContentLayer(this.targetMap, this.beforeLayer);
        throw error;
      }
    }
    applyMapContentLayer(this.targetMap, this.resolvedAfterLayer);
  }

  override undo(): void {
    super.undo();
    applyMapContentLayer(this.targetMap, this.beforeLayer);
  }
}

export class PreparedMapContentAreaSplitCommand implements Command {
  readonly label: CommandLabel;
  private readonly beforeState: PreparedAreaSplitState;
  private readonly afterState: PreparedAreaSplitState;
  private readonly beforeLayer: MapContentVisualLayer | null;
  private readonly afterLayer: MapContentVisualLayer;
  private readonly forwardAreaIds: Int16Array;
  private readonly undoAreaIds: Int16Array;
  private readonly beforeLinework: LineworkVisualLayer | null;
  private readonly afterLinework: LineworkVisualLayer | null;

  constructor(
    private readonly targetMap: MapDocument,
    prepared: PreparedAreaSplitSuccess & { lineworkConsumption?: { layerId: string; strokeIds: string[] } },
    label: CommandLabel,
    topologyPrepared = false
  ) {
    this.label = label;
    this.beforeState = {
      areaIds: targetMap.areaIds,
      geometryCache: snapshotAreaGeometryCache(targetMap),
      areas: targetMap.areas,
      adjacency: targetMap.adjacency,
      blockedEdges: targetMap.blockedEdges,
      oneWayEdges: targetMap.oneWayEdges
    };
    this.afterState = prepared.state;
    const beforeLayer = mapContentLayer(targetMap);
    this.beforeLayer = beforeLayer ? snapshotMapContentLayer(beforeLayer) : null;
    const afterMap = { ...targetMap, ...prepared.state, visualLayers: [prepared.mapLayer] };
    this.afterLayer = snapshotMapContentLayer(topologyPrepared ? prepared.mapLayer : completeMixedAreaTopology(afterMap) ?? prepared.mapLayer);
    this.forwardAreaIds = prepared.forwardAreaIds;
    this.undoAreaIds = prepared.undoAreaIds;
    const consumed = prepared.lineworkConsumption;
    const linework = consumed && targetMap.visualLayers.find(layer => layer.kind === 'linework' && layer.id === consumed.layerId);
    this.beforeLinework = linework?.kind === 'linework' ? snapshotVisualLayers([linework])[0] as LineworkVisualLayer : null;
    const strokeIds = new Set(consumed?.strokeIds);
    this.afterLinework = this.beforeLinework ? { ...this.beforeLinework,
      strokes: this.beforeLinework.strokes.filter(stroke => !strokeIds.has(stroke.id)) } : null;
  }

  get memoryCost(): number {
    return estimatePreparedAreaStateMemory(this.beforeState)
      + estimatePreparedAreaStateMemory(this.afterState)
      + this.forwardAreaIds.byteLength
      + this.undoAreaIds.byteLength
      + estimateVisualLayersMemory([...(this.beforeLayer ? [this.beforeLayer] : []), this.afterLayer]);
  }

  execute(): void {
    applyPreparedAreaSplitState(this.targetMap, this.afterState);
    applyMapContentLayer(this.targetMap, this.afterLayer);
    this.applyLinework(this.afterLinework);
  }

  undo(): void {
    applyPreparedAreaSplitState(this.targetMap, this.beforeState);
    applyMapContentLayer(this.targetMap, this.beforeLayer);
    this.applyLinework(this.beforeLinework);
  }

  private applyLinework(layer: LineworkVisualLayer | null): void {
    if (layer) this.targetMap.visualLayers = this.targetMap.visualLayers.map(previous => previous.id === layer.id ? layer : previous);
  }

  resolveAreaId(id: number): number | null {
    return resolvePreparedAreaId(this.forwardAreaIds, id);
  }

  resolveAreaIdAfterUndo(id: number): number | null {
    return resolvePreparedAreaId(this.undoAreaIds, id);
  }
}

export class PreparedLineworkGenerationCommand implements Command {
  readonly label: CommandLabel;
  private readonly beforeState: PreparedAreaSplitState;
  private readonly afterState: PreparedAreaSplitState;
  private readonly beforeLayers: readonly MapVisualLayer[];
  private readonly afterLayers: readonly MapVisualLayer[];
  private readonly forwardAreaIds: Int16Array;
  private readonly undoAreaIds: Int16Array;

  constructor(
    private readonly targetMap: MapDocument,
    prepared: PreparedLineworkGenerationSuccess,
    label: CommandLabel
  ) {
    this.label = label;
    this.beforeState = {
      areaIds: targetMap.areaIds,
      geometryCache: snapshotAreaGeometryCache(targetMap),
      areas: targetMap.areas,
      adjacency: targetMap.adjacency,
      blockedEdges: targetMap.blockedEdges,
      oneWayEdges: targetMap.oneWayEdges
    };
    this.afterState = prepared.state;
    this.beforeLayers = snapshotVisualLayers(targetMap.visualLayers);
    const consumedStrokeIds = new Set(prepared.consumedStrokeIds);
    
    
    
    this.afterLayers = replacePreparedMapLayer(this.beforeLayers, prepared.mapLayer).map((layer) =>
      layer.kind === "linework" && layer.id === prepared.lineworkLayerId
        ? { ...layer, strokes: layer.strokes.filter((stroke) => !consumedStrokeIds.has(stroke.id)) }
        : layer
    );
    this.forwardAreaIds = prepared.forwardAreaIds;
    this.undoAreaIds = prepared.undoAreaIds;
  }

  get memoryCost(): number {
    return estimatePreparedAreaStateMemory(this.beforeState)
      + estimatePreparedAreaStateMemory(this.afterState)
      + this.forwardAreaIds.byteLength
      + this.undoAreaIds.byteLength
      + estimateVisualLayersMemory([...this.beforeLayers, ...this.afterLayers]);
  }

  execute(): void {
    applyPreparedAreaSplitState(this.targetMap, this.afterState);
    applyVisualLayers(this.targetMap, this.afterLayers);
  }

  undo(): void {
    applyPreparedAreaSplitState(this.targetMap, this.beforeState);
    applyVisualLayers(this.targetMap, this.beforeLayers);
  }

  resolveAreaId(id: number): number | null {
    return resolvePreparedAreaId(this.forwardAreaIds, id);
  }

  resolveAreaIdAfterUndo(id: number): number | null {
    return resolvePreparedAreaId(this.undoAreaIds, id);
  }
}

function applyPreparedAreaSplitState(map: MapDocument, state: PreparedAreaSplitState): void {
  map.areaIds = state.areaIds;
  map.areas = state.areas;
  map.adjacency = state.adjacency;
  map.blockedEdges = state.blockedEdges;
  map.oneWayEdges = state.oneWayEdges;
  restoreAreaGeometryCache(map, state.geometryCache);
}

function resolvePreparedAreaId(table: Int16Array, id: number): number | null {
  if (!Number.isInteger(id) || id < 0 || id >= table.length) return null;
  const resolved = table[id] ?? -1;
  return resolved >= 0 ? resolved : null;
}

export class VisualLayerTerrainDivisionMergeCommand extends TerrainDivisionMergeCommand {
  private readonly changedAreaIds: number[];
  private readonly afterLayers: readonly MapVisualLayer[];
  private resolvedAfterLayers: MapVisualLayer[] | null = null;

  constructor(
    private readonly targetMap: MapDocument,
    plan: TerrainDivisionMergePlan,
    label: CommandLabel,
    private readonly beforeLayers: readonly MapVisualLayer[],
    preparedAfterState?: TerrainDivisionMergeState,
    preparedAfterMapLayer?: MapContentVisualLayer | null
  ) {
    super(targetMap, plan, label, preparedAfterState);
    this.afterLayers = preparedAfterMapLayer === undefined
      ? createTerrainDivisionMergeVisualLayers(beforeLayers, plan)
      : replacePreparedMapLayer(beforeLayers, preparedAfterMapLayer);
    this.changedAreaIds = mergedTopologyAreaIds(plan, beforeLayers, this.afterLayers);
  }

  override get memoryCost(): number {
    return super.memoryCost
      + estimateVisualLayersMemory(this.beforeLayers)
      + estimateVisualLayersMemory(this.afterLayers);
  }

  override execute(): void {
    super.execute();
    try {
      this.resolvedAfterLayers ??= completeVisualTopology(this.targetMap, this.afterLayers, this.changedAreaIds);
    } catch (error) {
      super.undo();
      applyVisualLayers(this.targetMap, this.beforeLayers);
      throw error;
    }
    applyVisualLayers(this.targetMap, this.resolvedAfterLayers);
  }

  override undo(): void {
    super.undo();
    applyVisualLayers(this.targetMap, this.beforeLayers);
  }
}

export class PreparedVisualLayerTerrainDivisionMergeCommand implements Command {
  readonly label: CommandLabel;
  private readonly beforeState: TerrainDivisionMergeState;
  private readonly beforeLayer: MapContentVisualLayer | null;
  private readonly afterLayer: MapContentVisualLayer | null;

  constructor(
    private readonly targetMap: MapDocument,
    private readonly plan: TerrainDivisionMergePlan,
    label: CommandLabel,
    private readonly afterState: TerrainDivisionMergeState,
    preparedAfterMapLayer: MapContentVisualLayer | null,
    affectedAreaIds?: readonly number[]
  ) {
    this.label = label;
    this.beforeState = {
      areaIds: targetMap.areaIds,
      geometryCache: snapshotAreaGeometryCache(targetMap),
      areas: targetMap.areas,
      adjacency: targetMap.adjacency,
      blockedEdges: targetMap.blockedEdges,
      oneWayEdges: targetMap.oneWayEdges
    };
    const beforeLayer = mapContentLayer(targetMap);
    this.beforeLayer = beforeLayer ? snapshotMapContentLayer(beforeLayer) : null;
    const afterMap = { ...targetMap, ...afterState,
      visualLayers: replacePreparedMapLayer(targetMap.visualLayers, preparedAfterMapLayer) };
    restoreAreaGeometryCache(afterMap, afterState.geometryCache);
    const affected = mergedTopologyAreaIds(plan, targetMap.visualLayers, afterMap.visualLayers);
    const resolved = completeMixedAreaTopology(afterMap, [...new Set([...affected, ...(affectedAreaIds ?? [])])]) ?? preparedAfterMapLayer;
    this.afterLayer = resolved ? snapshotMapContentLayer(resolved) : null;
  }

  get memoryCost(): number {
    return estimatePreparedAreaStateMemory(this.beforeState)
      + estimatePreparedAreaStateMemory(this.afterState)
      + estimateVisualLayersMemory([
        ...(this.beforeLayer ? [this.beforeLayer] : []),
        ...(this.afterLayer ? [this.afterLayer] : [])
      ]);
  }

  execute(): void {
    applyPreparedTerrainDivisionMergeState(this.targetMap, this.afterState);
    applyMapContentLayer(this.targetMap, this.afterLayer);
  }

  undo(): void {
    applyPreparedTerrainDivisionMergeState(this.targetMap, this.beforeState);
    applyMapContentLayer(this.targetMap, this.beforeLayer);
  }

  resolveAreaId(id: number): number | null {
    return this.plan.remap.get(id) ?? null;
  }

  resolveAreaIdAfterUndo(id: number): number | null {
    return this.plan.survivorByTarget.get(id) ?? null;
  }
}

function applyPreparedTerrainDivisionMergeState(
  map: MapDocument,
  state: TerrainDivisionMergeState
): void {
  map.areaIds = state.areaIds;
  map.areas = state.areas;
  map.adjacency = state.adjacency;
  map.blockedEdges = state.blockedEdges;
  map.oneWayEdges = state.oneWayEdges;
  restoreAreaGeometryCache(map, state.geometryCache);
}

function replacePreparedMapLayer(
  beforeLayers: readonly MapVisualLayer[],
  preparedMapLayer: MapContentVisualLayer | null
): MapVisualLayer[] {
  const layers = snapshotVisualLayers(beforeLayers);
  if (!preparedMapLayer) return layers;
  const index = layers.findIndex((layer) => layer.kind === "map");
  if (index >= 0) layers[index] = snapshotMapContentLayer(preparedMapLayer);
  else layers.push(snapshotMapContentLayer(preparedMapLayer));
  return layers;
}

function mergedTopologyAreaIds(plan: TerrainDivisionMergePlan, before: readonly MapVisualLayer[], after: readonly MapVisualLayer[]): number[] {
  const counts = new Map<number, number>();
  for (const target of plan.remap.values()) counts.set(target, (counts.get(target) ?? 0) + 1);
  const affected = new Set([...counts].filter(([, count]) => count > 1).map(([id]) => id));
  const retained = new Set(after.flatMap(layer => layer.kind === 'map' ? layer.vectorAreaShapes.map(shape => shape.areaId) : []));
  for (const layer of before) if (layer.kind === 'map') for (const shape of layer.vectorAreaShapes) {
    const target = plan.remap.get(shape.areaId);
    if (target !== undefined && !retained.has(target)) affected.add(target);
  }
  return [...affected];
}

function completeVisualTopology(map: MapDocument, layers: readonly MapVisualLayer[], requestedAreaIds?: readonly number[]): MapVisualLayer[] {
  const candidate = { ...map, visualLayers: [...layers] };
  const repaired = completeMixedAreaTopology(candidate, requestedAreaIds);
  return candidate.visualLayers.map(layer => layer.kind === 'map' && repaired ? repaired : layer);
}

export class VisualLayerAreaPatchCommand extends BatchAreaPatchCommand {
  constructor(
    private readonly targetMap: MapDocument,
    ids: number[],
    values: Partial<Pick<MapArea, "name" | "color" | "usesGlobalColor" | "terrain" | "type" | "tax" | "industry" | "effects">>,
    label: CommandLabel,
    private readonly beforeLayers: readonly MapVisualLayer[],
    private readonly afterLayers: readonly MapVisualLayer[]
  ) {
    super(targetMap, ids, values, label);
  }

  get memoryCost(): number {
    return estimateVisualLayersMemory(this.beforeLayers)
      + estimateVisualLayersMemory(this.afterLayers)
      + 1024;
  }

  override execute(): void {
    super.execute();
    applyVisualLayers(this.targetMap, this.afterLayers);
  }

  override undo(): void {
    super.undo();
    applyVisualLayers(this.targetMap, this.beforeLayers);
  }
}

export class LineworkLayerStrokesCommand implements Command {
  readonly label: CommandLabel;
  private readonly before: LineworkStroke[];
  private after: LineworkStroke[];
  private changedAt = Date.now();

  constructor(
    private readonly targetMap: MapDocument,
    private readonly layerId: string,
    before: readonly LineworkStroke[],
    after: readonly LineworkStroke[],
    label: CommandLabel,
    private readonly mergeKey?: string,
    private readonly mergeWindow = 800
  ) {
    this.label = label;
    this.before = structuredClone(before) as LineworkStroke[];
    this.after = structuredClone(after) as LineworkStroke[];
  }

  get memoryCost(): number {
    return estimateLineworkStrokesMemory(this.before) + estimateLineworkStrokesMemory(this.after) + 512;
  }

  execute(): void {
    this.apply(this.after);
    this.changedAt = Date.now();
  }

  undo(): void {
    this.apply(this.before);
  }

  mergeWith(next: Command): boolean {
    if (!(next instanceof LineworkLayerStrokesCommand) || !this.mergeKey || this.mergeKey !== next.mergeKey) return false;
    if (next.targetMap !== this.targetMap || next.layerId !== this.layerId) return false;
    if (next.changedAt - this.changedAt > this.mergeWindow) return false;
    this.after = structuredClone(next.after) as LineworkStroke[];
    this.changedAt = next.changedAt;
    return true;
  }

  private apply(strokes: readonly LineworkStroke[]): void {
    const layer = this.targetMap.visualLayers.find((candidate): candidate is LineworkVisualLayer =>
      candidate.id === this.layerId && candidate.kind === "linework"
    );
    if (!layer) return;
    layer.strokes = structuredClone(strokes) as LineworkStroke[];
  }
}

export class LineworkStrokePresenceCommand implements Command {
  readonly label: CommandLabel;
  private readonly stroke: LineworkStroke;
  private readonly strokeIndex: number;

  constructor(
    private readonly targetMap: MapDocument,
    private readonly layerId: string,
    stroke: LineworkStroke,
    label: CommandLabel,
    private readonly beforePresent: boolean,
    private readonly afterPresent: boolean,
    private readonly beforeVisible: boolean,
    private readonly afterVisible: boolean
  ) {
    this.stroke = structuredClone(stroke);
    this.label = label;
    const layer = targetMap.visualLayers.find((candidate): candidate is LineworkVisualLayer =>
      candidate.id === layerId && candidate.kind === "linework"
    );
    const existingIndex = layer?.strokes.findIndex((candidate) => candidate.id === stroke.id) ?? -1;
    this.strokeIndex = existingIndex >= 0 ? existingIndex : layer?.strokes.length ?? 0;
  }

  get memoryCost(): number {
    return estimateLineworkStrokesMemory([this.stroke]) + 512;
  }

  execute(): void {
    this.apply(this.afterPresent, this.afterVisible);
  }

  undo(): void {
    this.apply(this.beforePresent, this.beforeVisible);
  }

  private apply(present: boolean, visible: boolean): void {
    const layer = this.targetMap.visualLayers.find((candidate): candidate is LineworkVisualLayer =>
      candidate.id === this.layerId && candidate.kind === "linework"
    );
    if (!layer) return;
    layer.visible = visible;
    const index = layer.strokes.findIndex((candidate) => candidate.id === this.stroke.id);
    if (present && index < 0) {
      layer.strokes.splice(Math.min(this.strokeIndex, layer.strokes.length), 0, structuredClone(this.stroke));
    }
    if (!present && index >= 0) layer.strokes.splice(index, 1);
  }
}

export class LineworkLayerPresenceCommand implements Command {
  readonly label: CommandLabel;
  readonly layerId: string;
  private readonly layer: LineworkVisualLayer;
  private readonly layerIndex: number;

  constructor(
    private readonly targetMap: MapDocument,
    layer: LineworkVisualLayer,
    label: CommandLabel,
    readonly presentAfterUndo: boolean,
    readonly presentAfterExecute: boolean
  ) {
    this.layer = structuredClone(layer);
    this.layerId = layer.id;
    this.label = label;
    const existingIndex = targetMap.visualLayers.findIndex((candidate) => candidate.id === layer.id);
    this.layerIndex = existingIndex >= 0 ? existingIndex : targetMap.visualLayers.length;
  }

  get memoryCost(): number {
    return estimateLineworkStrokesMemory(this.layer.strokes) + 1024;
  }

  execute(): void {
    this.apply(this.presentAfterExecute);
  }

  undo(): void {
    this.apply(this.presentAfterUndo);
  }

  private apply(present: boolean): void {
    const index = this.targetMap.visualLayers.findIndex((candidate) => candidate.id === this.layerId);
    if (present && index < 0) {
      this.targetMap.visualLayers.splice(
        Math.min(this.layerIndex, this.targetMap.visualLayers.length),
        0,
        structuredClone(this.layer)
      );
      return;
    }
    if (!present && index >= 0) this.targetMap.visualLayers.splice(index, 1);
  }
}

function applyLabelPresence(map: MapDocument, snapshot: MapLabel, present: boolean): void {
  const index = map.labels.findIndex((label) => label.id === snapshot.id);
  if (present && index < 0) map.labels.push(structuredClone(snapshot));
  if (!present && index >= 0) map.labels.splice(index, 1);
}

export function createLabelPresenceCommand(
  lookup: MapLookup,
  mapId: number,
  label: MapLabel,
  before: boolean,
  after: boolean
): Command {
  const snapshot = structuredClone(label);
  return new ValueChangeCommand(message(after ? "history.addLabel" : "history.deleteLabel"), before, after, (present) => {
    const map = lookup(mapId);
    if (map) applyLabelPresence(map, snapshot, present);
  });
}

export function createLabelPatchCommand(
  lookup: MapLookup,
  mapId: number,
  labelId: string,
  before: Partial<MapLabel>,
  after: Partial<MapLabel>
): Command {
  const keys = Object.keys(after).sort().join(",");
  return new ValueChangeCommand(message("history.editLabel"), before, after, (value) => {
    const labels = lookup(mapId)?.labels;
    const index = labels?.findIndex((item) => item.id === labelId) ?? -1;
    if (labels && index >= 0) labels[index] = { ...labels[index]!, ...value };
  }, `label:${mapId}:${labelId}:${keys}`);
}

function applyAnnotationPresence(map: MapDocument, snapshot: MapAnnotation, present: boolean): void {
  const index = map.annotations.findIndex((annotation) => annotation.id === snapshot.id);
  if (present && index < 0) map.annotations.push(structuredClone(snapshot));
  if (!present && index >= 0) map.annotations.splice(index, 1);
}

export function createAnnotationPresenceCommand(
  lookup: MapLookup,
  mapId: number,
  annotation: MapAnnotation,
  before: boolean,
  after: boolean
): Command {
  const snapshot = structuredClone(annotation);
  return new ValueChangeCommand(message(after ? "history.addAnnotation" : "history.deleteAnnotation"), before, after, (present) => {
    const map = lookup(mapId);
    if (map) applyAnnotationPresence(map, snapshot, present);
  });
}

export function createAnnotationPatchCommand(
  lookup: MapLookup,
  mapId: number,
  annotationId: string,
  before: Partial<MapAnnotation>,
  after: Partial<MapAnnotation>
): Command {
  const keys = Object.keys(after).sort().join(",");
  return new ValueChangeCommand(message("history.editAnnotation"), before, after, (value) => {
    const annotation = lookup(mapId)?.annotations.find((item) => item.id === annotationId);
    if (annotation) Object.assign(annotation, value);
  }, `annotation:${mapId}:${annotationId}:${keys}`);
}

export function createMapStyleCommand(
  lookup: MapLookup,
  mapId: number,
  before: Partial<MapStyle>,
  after: Partial<MapStyle>
): Command {
  const keys = Object.keys(after).sort().join(",");
  return new ValueChangeCommand(message("history.mapStyle"), before, after, (value) => {
    const map = lookup(mapId);
    if (map) Object.assign(map.style, value);
  }, `style:${mapId}:${keys}`);
}

export function createWrapCommand(lookup: MapLookup, mapId: number, before: boolean, after: boolean): Command {
  const source = lookup(mapId);
  if (!source) throw new Error("循环设置对应的地图已不存在。");
  const snapshot = (map: MapDocument) => ({ wrapX: map.wrapX, adjacency: structuredClone(map.adjacency),
    blockedEdges: [...map.blockedEdges], oneWayEdges: structuredClone(map.oneWayEdges ?? []) });
  const previous = { ...snapshot(source), wrapX: before };
  const next = { ...source, wrapX: after,
    adjacency: buildAdjacency(source.areaIds, source.width / source.gridSize, source.height / source.gridSize, after) };
  for (const id of Object.keys(source.areas).map(Number)) next.adjacency[id] ??= [];
  restoreNonContactPassages(next, nonContactAdjacency(source), previous);
  return new ValueChangeCommand(message("history.wrapX"), previous, snapshot(next), (value) => {
    const map = lookup(mapId);
    if (!map) throw new Error("循环设置对应的地图已不存在。");
    map.wrapX = value.wrapX;
    recomputeAreaGeometry(map);
    map.adjacency = structuredClone(value.adjacency);
    map.blockedEdges = [...value.blockedEdges];
    map.oneWayEdges = structuredClone(value.oneWayEdges);
  });
}

export function createSourceAssetCommand(
  lookup: MapLookup,
  mapId: number,
  role: "background" | "areaTexture" | "oceanTexture",
  before: SourceAsset | undefined,
  after: SourceAsset | undefined,
  label: CommandLabel
): Command {
  return new ValueChangeCommand(label, before, after, (value) => {
    const map = lookup(mapId);
    if (!map) return;
    if (value) map[role] = value;
    else delete map[role];
  }, undefined, 800, cloneOptionalSourceAsset, estimateOptionalSourceAssetMemory);
}

export class PaintStrokePresenceCommand implements Command {
  readonly label: CommandLabel;
  private readonly stroke: PaintStroke;
  private readonly strokeIndex: number;

  constructor(
    private readonly targetMap: MapDocument,
    private readonly layerId: string,
    stroke: PaintStroke,
    label: CommandLabel,
    private readonly beforePresent: boolean,
    private readonly afterPresent: boolean,
    private readonly beforeVisible: boolean,
    private readonly afterVisible: boolean
  ) {
    this.stroke = structuredClone(stroke);
    this.label = label;
    const layer = targetMap.visualLayers.find((candidate): candidate is PaintVisualLayer =>
      candidate.id === layerId && candidate.kind === "paint"
    );
    const existingIndex = layer?.strokes.findIndex((candidate) => candidate.id === stroke.id) ?? -1;
    this.strokeIndex = existingIndex >= 0 ? existingIndex : layer?.strokes.length ?? 0;
  }

  get memoryCost(): number {
    return estimatePaintStrokesMemory([this.stroke]) + 512;
  }

  execute(): void {
    this.apply(this.afterPresent, this.afterVisible);
  }

  undo(): void {
    this.apply(this.beforePresent, this.beforeVisible);
  }

  private apply(present: boolean, visible: boolean): void {
    const layer = this.targetMap.visualLayers.find((candidate): candidate is PaintVisualLayer =>
      candidate.id === this.layerId && candidate.kind === "paint"
    );
    if (!layer) return;
    layer.visible = visible;
    const index = layer.strokes.findIndex((candidate) => candidate.id === this.stroke.id);
    if (present && index < 0) {
      layer.strokes.splice(Math.min(this.strokeIndex, layer.strokes.length), 0, this.stroke);
    }
    if (!present && index >= 0) layer.strokes.splice(index, 1);
  }
}

function cloneOptionalSourceAsset(asset: SourceAsset | undefined): SourceAsset | undefined {
  return asset ? { ...asset } : undefined;
}

function estimateOptionalSourceAssetMemory(asset: SourceAsset | undefined): number {
  return asset ? 192 + (asset.blob?.size ?? 0) : 0;
}

function estimateMapStateMemory(map: MapDocument): number {
  const areaBytes = Object.keys(map.areas).length * 512;
  const adjacencyBytes = Object.values(map.adjacency)
    .reduce((bytes, neighbors) => bytes + 32 + neighbors.length * 8, 0);
  const objectBytes = (map.labels.length + map.annotations.length) * 384;
  const assetBlobs = new Set<Blob>();
  const collectBlob = (asset: SourceAsset | undefined): void => {
    if (asset?.blob) assetBlobs.add(asset.blob);
  };
  collectBlob(map.background);
  collectBlob(map.sourceMask);
  collectBlob(map.sourceColorGrid);
  collectBlob(map.areaTexture);
  collectBlob(map.oceanTexture);
  for (const asset of map.annotationAssets) collectBlob(asset);
  for (const entry of map.textureLibrary ?? []) collectBlob(entry);
  for (const layer of map.visualLayers) {
    if (layer.kind === "image") collectBlob(layer.asset);
  }
  const assetBytes = [...assetBlobs].reduce((bytes, blob) => bytes + blob.size, 0);
  return map.areaIds.byteLength
    + (map.nativeVisuals ? map.nativeVisuals.areaIds.byteLength
      + map.nativeVisuals.files.reduce((bytes, file) => bytes + file.data.byteLength, 0) : 0)
    + areaBytes
    + adjacencyBytes
    + objectBytes
    + assetBytes
    + estimateVisualLayersMemory(map.visualLayers)
    + map.blockedEdges.reduce((bytes, edge) => bytes + edge.length * 2 + 16, 0);
}

function estimateVisualLayersMemory(layers: readonly MapVisualLayer[]): number {
  let bytes = layers.length * 192;
  for (const layer of layers) {
    if (layer.kind === "image") continue;
    if (layer.kind === "linework") {
      for (const stroke of layer.strokes) bytes += 160 + stroke.points.length * 24;
      continue;
    }
    if (layer.kind === "paint") {
      bytes += estimatePaintStrokesMemory(layer.strokes);
      continue;
    }
    for (const boundary of layer.vectorBoundaries) bytes += 160 + boundary.points.length * 24;
    for (const shape of layer.vectorAreaShapes) {
      bytes += 128;
      for (const loop of shape.loops) bytes += 32 + loop.length * 24;
    }
  }
  return bytes;
}

function estimateAreaRemovalStateMemory(state: AreaRemovalSnapshot): number {
  return estimatePreparedAreaStateMemory(state) + estimateVisualLayersMemory(state.visualLayers);
}

function estimatePreparedAreaStateMemory(state: PreparedAreaSplitState | TerrainDivisionMergeState): number {
  const geometry = "geometryCache" in state ? state.geometryCache : null;
  const geometryBytes = geometry ? geometry.extents.length * 128 + geometry.adjacencyEdges.length * 128 : 0;
  const adjacencyBytes = Object.values(state.adjacency)
    .reduce((bytes, neighbors) => bytes + 32 + neighbors.length * 8, 0);
  const blockedEdgeBytes = state.blockedEdges
    .reduce((bytes, edge) => bytes + edge.length * 2 + 16, 0);
  return state.areaIds.byteLength
    + Object.keys(state.areas).length * 768
    + adjacencyBytes
    + blockedEdgeBytes
    + (state.oneWayEdges?.length ?? 0) * 48
    + geometryBytes;
}

function estimateLineworkStrokesMemory(strokes: readonly LineworkStroke[]): number {
  return strokes.reduce((bytes, stroke) => bytes + 160 + stroke.points.length * 24, 0);
}

function estimatePaintStrokesMemory(strokes: readonly PaintStroke[]): number {
  return strokes.reduce((bytes, stroke) => bytes + 320 + stroke.points.length * 24, 0);
}
