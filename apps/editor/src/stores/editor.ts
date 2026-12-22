import { computed, markRaw, onScopeDispose, ref, shallowRef, toRaw, triggerRef, watch } from "vue";
import { defineStore } from "pinia";
import { imagePreviewGeometry, publishImagePreviewGeometry } from '../render/image-preview-geometry';
import {
  areaVisualTerrain,
  adoptNativeArtworkStyle,
  areaLinkState,
  areaLinkStateForMode,
  type AreaLinkMode,
  MAX_MAP_ID,
  MIN_AREA_TAX,
  MAX_AREA_TAX,
  MAX_PROJECT_MAPS,
  BatchAreaPatchCommand,
  AreaEffectsPatchCommand,
  AreaEffectValueCommand,
  CommandHistory,
  CommandHistoryBudget,
  RasterPatchCommand,
  TerrainDivisionMergeCommand,
  ValueChangeCommand,
  areaAtPoint,
  cloneMap,
  cloneProject,
  restoreGeneratedSeaBorderContrast,
  countAreaCells,
  createAreaMergeChanges,
  createLineworkFillChanges,
  createLineworkStroke,
  createMapDocument,
  createPaintStroke,
  DEFAULT_PAINT_STROKE_SETTINGS,
  resolveMapObjectBoundaryPlacement,
  createRegionResizeChanges,
  createProject,
  createTerrainDivisionMergePlan,
  createUid,
  addMapVectorSplit,
  findBoundaryAtPoint,
  eraseLineworkStrokesAt,
  findLineworkStrokeAtPoint,
  hasBoundaryStyleKeys,
  isBoundaryOnlyStylePatch,
  invalidateMapVectorTopology,
  mapContentLayer,
  patchMapVectorTopology,
  nativeVisualTerrainRecovery,
  normalizeAreaEffects,
  primeAreaGeometryCache,
  reconcileMapVectorBoundaries,
  remapMapVectorTopology,
  removeMapVectorTopologyForAreas,
  type Command,
  type CommandLabel,
  type AreaEffects,
  type AreaEffectOverride,
  type AreaEffectScope,
  type BrushShape,
  type BoundaryPlacement,
  type EraserMode,
  type LineworkSnapMode,
  type MapAnnotation,
  type MapAnnotationAsset,
  type MapArea,
  type MapDocument,
  type LineworkStroke,
  type LineworkVisualLayer,
  type PaintBrushMode,
  type PaintFalloff,
  type PaintIconRotationMode,
  type PaintIconTintMode,
  type PaintStroke,
  type PaintStrokeSettings,
  type PaintVisualLayer,
  type MapStyle,
  type MapVisualLayer,
  type MapProject,
  type NativeTerrainAppearance,
  type Point,
  type RasterAreaStyle,
  type RasterChange,
  type Rect,
  type SourceAsset,
  type ImageTextureTerrain,
  type TextureLibraryEntry,
  type SplitFailureReason,
  type TerrainType,
  type ToolMode
} from "@wc2/domain";
import {
  completeMixedAreaTopology,
  createLineworkFillVectorTopology,
  reconcileLineworkStrokes
} from "@wc2/render-primitives";
import { message, resolveMessage, t, type MessageDescriptor } from "@wc2/i18n";
import { validateProject, type ValidationIssue } from "@wc2/validation";
import { upgradedSourceAreaLayer } from '@wc2/render-primitives';
import { freezeMapGeometry } from '../services/immutable-map-geometry';
import { assertImageLayerBounds } from "@wc2/domain";
import { upgradeProjectGeometry } from '../services/project-geometry-opening';
import { invalidateAreaGeometryCache } from '@wc2/domain';
import { prepareCompatibilityInWorker } from '../composables/project-compatibility-client';
import { needsNativeCompatibilityUpgrade } from '@wc2/compatibility';
import { writeDesktopLog as logCompatibilityUpgrade, writeDesktopError } from '../services/desktop-logging';
import {
  AreaRemovalCommand,
  createBlockedEdgeCommand,
  createAreaLinkCommand,
  createAreaEntryCostCommand,
  createBlockedEdgesCommand,
  createLayerCommand,
  createMapStyleCommand,
  createMapReplacementCommand,
  prepareMapReplacementCommand,
  createSourceAssetCommand,
  createVisualLayersCommand,
  createImageLayerPresenceCommand,
  LineworkLayerPresenceCommand,
  LineworkLayerStrokesCommand,
  LineworkStrokePresenceCommand,
  PaintStrokePresenceCommand,
  PreparedLineworkGenerationCommand,
  PreparedMapContentAreaSplitCommand,
  PreparedVisualLayerTerrainDivisionMergeCommand,
  snapshotVisualLayers,
  snapshotMapTransformState,
  createTopologyReplacementCommand,
  VisualLayerRasterPatchCommand,
  VisualLayerTerrainDivisionMergeCommand,
  createWrapCommand
} from "./map-edit-commands";
import { effectTargetKey, resolveEffectTargetIds } from "./effect-scope";
import { createMapObjectEditor } from "./map-object-editor";
import { createAreaEconomyAssignment, type AreaEconomyRanges } from "./area-economy-assignment";
import {
  rasterChangesBounds,
  paddedAreaBounds,
  sharedBoundaryBounds,
  type GeometryDirtyRegion
} from "./boundary-dirty-region";
import type { PreparedTerrainDivisionMerge } from "../workers/terrain-division-merge-protocol";
import type { PreparedAreaSplit } from "../workers/area-split-protocol";
import type { PreparedLineworkGeneration } from "../workers/linework-generation-protocol";
import { createAreaSplitRequest } from "../workers/area-split-request";
import { prepareAreaSplit } from "../workers/area-split-preparation";
import { ProjectValidationWorkerClient } from "../composables/project-validation-client";
import { releaseMapAssetUrls, releaseProjectAssetUrls } from "../services/project-asset-urls";
import { transformMapInWorker } from "../composables/map-transform-client";
import { prepareRasterEditInWorker } from '../composables/raster-edit-client';
import type { RasterEditIntent } from '../workers/raster-edit-protocol';
import { AreaMergeWorkerClient } from "../composables/terrain-division-merge-client";
import type { MapTransformOperation } from "../workers/map-transform.worker";

export interface MapDisplayTarget {
  mapUid: string;
  surfaceRevision: number;
  terrainRevision: number;
  boundaryRevision: number;
  geometryRevision: number;
  appearanceRevision: number;
  effectsRevision: number;
}

const PROJECT_VALIDATION_IDLE_MS = 2_000;

interface BoundaryMergeTarget {
  multipart?: boolean;
  mapUid: string;
  mapRevision: number;
  geometryRevision: number;
  survivorId: number;
  removedId: number;
  sameTerrain: boolean;
  dirtyBounds?: Rect;
}

const BRUSH_SIZE_MINIMUM = 8;
const BRUSH_SIZE_STEP = 8;
const PAINT_BRUSH_SIZE_MINIMUM = 1;
const PAINT_BRUSH_SIZE_MAXIMUM = 1024;

function nextAvailableMapId(usedIds: ReadonlySet<number>): number {
  const highest = Math.max(0, ...usedIds);
  for (let mapId = highest + 1; mapId <= MAX_MAP_ID; mapId += 1) {
    if (!usedIds.has(mapId)) return mapId;
  }
  for (let mapId = 1; mapId <= highest; mapId += 1) {
    if (!usedIds.has(mapId)) return mapId;
  }
  throw new Error(t("error.mapIdCapacity"));
}

function projectMapCapacityError(currentCount: number, addedCount = 1): string | null {
  if (currentCount + addedCount <= MAX_PROJECT_MAPS) return null;
  return t("error.mapAppendCapacity", {
    count: addedCount,
    available: Math.max(0, MAX_PROJECT_MAPS - currentCount)
  });
}

function assertProjectMapCapacity(currentCount: number, addedCount = 1): void {
  const error = projectMapCapacityError(currentCount, addedCount);
  if (error) throw new Error(error);
}

function maximumBrushSize(map: Pick<MapDocument, "width" | "height">): number {
  const halfLongestSide = Math.max(map.width, map.height) / 2;
  return Math.max(BRUSH_SIZE_MINIMUM, Math.ceil(halfLongestSide / BRUSH_SIZE_STEP) * BRUSH_SIZE_STEP);
}

interface AnnotationAssetHistoryState {
  assets: MapAnnotationAsset[];
  annotations: MapAnnotation[];
  visualLayers: MapVisualLayer[];
}

function cloneAnnotationAssets(assets: readonly MapAnnotationAsset[]): MapAnnotationAsset[] {
  return assets.map((asset) => ({ ...asset }));
}

function cloneAnnotationAssetHistoryState(value: AnnotationAssetHistoryState): AnnotationAssetHistoryState {
  return {
    assets: cloneAnnotationAssets(value.assets),
    annotations: structuredClone(value.annotations),
    visualLayers: snapshotVisualLayers(value.visualLayers)
  };
}

function estimateAnnotationAssetsMemory(assets: readonly MapAnnotationAsset[]): number {
  return assets.reduce((bytes, asset) => bytes + 256 + (asset.blob?.size ?? 0), 0);
}

function estimateAnnotationAssetHistoryState(value: AnnotationAssetHistoryState): number {
  const paintStrokeCount = value.visualLayers.reduce((count, layer) =>
    count + (layer.kind === "paint" ? layer.strokes.length : 0), 0
  );
  return estimateAnnotationAssetsMemory(value.assets)
    + value.annotations.length * 384
    + value.visualLayers.length * 512
    + paintStrokeCount * 384;
}

function cloneTextureLibrary(entries: readonly TextureLibraryEntry[]): TextureLibraryEntry[] {
  return entries.map((entry) => ({ ...entry }));
}

function textureEntryAsset(entry: TextureLibraryEntry): SourceAsset {
  const { id: _id, kind: _kind, enabled: _enabled, ...asset } = entry;
  return asset;
}

function estimateTextureLibraryMemory(entries: readonly TextureLibraryEntry[]): number {
  return entries.reduce((bytes, entry) => bytes + 256 + (entry.blob?.size ?? 0), 0);
}

export const useEditorStore = defineStore("editor", () => {
  const project = shallowRef<MapProject>(createProject());
  const revision = ref(0);
  const surfaceRevision = ref(0);
  const terrainRevision = ref(0);
  const boundaryRevision = ref(0);
  const geometryRevision = ref(0);
  const lineworkRevision = ref(0);
  const geometryDirtyRegion = shallowRef<GeometryDirtyRegion | null>(null);
  const terrainFillPreview = shallowRef<{ mapUid: string; revision: number; areaIds: number[] } | null>(null);
  const linkTargetPreview = shallowRef<{ mapUid: string; areaId: number } | null>(null);
  function previewLinkTarget(areaId: number | null): void {
    linkTargetPreview.value = areaId !== null && activeMap.value.areas[areaId]
      ? { mapUid: activeMap.value.uid, areaId } : null;
  }
  const appearanceRevision = ref(0);
  const paintRevision = ref(0);
  const effectsRevision = ref(0);
  const effectPreviewRevision = ref(0);
  const selectionRevision = ref(0);
  const selection = ref<number[]>([]);
  const regionSelectionActive = ref(false);
  const mapTransformTask = shallowRef<{ title: string; mapUid: string } | null>(null);
  const mapMutationVersions = new WeakMap<MapDocument, number>();
  let mapTransformPromise: Promise<void> | null = null;
  const pendingRasterEditCount = ref(0);
  const failedRasterEdit = shallowRef<{ message: string; mapUid: string; kind: RasterEditIntent['kind'] } | null>(null);
  const failedRasterEdits: Array<{ failure: NonNullable<typeof failedRasterEdit.value>; settle: (retry: boolean) => void }> = [];
  let notifyRasterFailure: (error: Error) => void = () => undefined;
  const createRasterFailureSignal = () => new Promise<Error>(resolve => { notifyRasterFailure = resolve; });
  let rasterFailureSignal = createRasterFailureSignal();
  let rasterEditTail: Promise<unknown> = Promise.resolve();
  const rasterIntents: Array<{ source: MapDocument; intent: RasterEditIntent }> = [];
  const compatibilityUpgrading = ref(false);
  let compatibilityPromise: Promise<number> | null = null;
  let automaticCompatibilityPromise: Promise<void> | null = null;
  let automaticCompatibilityTimer: ReturnType<typeof setTimeout> | undefined;
  const automaticCompatibilityFailures = new WeakMap<NonNullable<MapDocument['nativeVisuals']>, Error>();
  let mapTransformController: AbortController | null = null;
  const showAllAreaIds = ref(false);
  const activeTool = ref<ToolMode>("select");
  watch(activeTool, tool => { if (tool !== "select") regionSelectionActive.value = false; });
  const brushSize = ref(32);
  const brushShape = ref<BrushShape>("circle");
  const eraseMode = ref<EraserMode>("boundary");
  const lineworkSnapMode = ref<LineworkSnapMode>("magnetic");
  const brushTerrain = ref<TerrainType>("land");
  const paintBrushMode = ref<PaintBrushMode>("normal");
  const paintBoundaryPlacement = ref<BoundaryPlacement>("above");
  const paintBrushSize = ref(32);
  const paintColor = ref("#6d978d");
  const paintOpacity = ref(1);
  const paintHardness = ref(0.8);
  const paintSpacing = ref(0.15);
  const paintDensity = ref(0.65);
  const paintScatter = ref(0);
  const paintFalloff = ref<PaintFalloff>("soft");
  const paintFlow = ref(0.2);
  const paintIntensity = ref(0.5);
  const paintIconAssetId = ref<string | null>(null);
  const paintIconRotation = ref(0);
  const paintIconRotationMode = ref<PaintIconRotationMode>("fixed");
  const paintIconSizeJitter = ref(0);
  const paintIconAngleJitter = ref(0);
  const paintIconTintMode = ref<PaintIconTintMode>("none");
  const paintMagnetic = ref(false);
  const effectScope = ref<AreaEffectScope>("selection");
  interface AreaEffectPreview extends AreaEffectOverride {
    mapUid: string;
    scope: AreaEffectScope;
    targetIds: readonly number[];
    targetKey: string;
  }
  const areaEffectPreview = shallowRef<AreaEffectPreview | null>(null);
  const activeAnnotationAssetId = ref<string | null>(null);
  const activeAreaId = ref<number | null>(null);
  const propertyTab = ref<"area" | "effects" | "labels" | "annotations" | "topology" | "style">("area");
  const status = ref(t("status.blankProjectCreated"));
  const toolNotice = shallowRef<{ id: number; message: string; tone: "error" } | null>(null);
  let toolNoticeSerial = 0;
  const fitRequest = ref(0);
  const leftPanelOpen = ref(true);
  const rightPanelOpen = ref(true);
  const historyMemoryBudget = markRaw(new CommandHistoryBudget(32 * 1024 * 1024));
  const histories = markRaw(new Map<number, CommandHistory>());
  const topologyOnlyCommands = new WeakSet<Command>();
  const geometryOnlyCommands = new WeakSet<Command>();
  const rasterLineworkCommands = new WeakSet<Command>();
  const historyRevision = ref(0);
  const geometryDisplayReady = shallowRef<{ mapUid: string; revision: number } | null>(null);
  const mapDisplayReady = shallowRef<MapDisplayTarget | null>(null);
  const mapDisplayFailure = shallowRef<{ mapUid: string; revision: number; message: string } | null>(null);

  const activeMap = shallowRef<MapDocument>(project.value.maps[0]!);
  const economyTerrain = ref({ land: true, sea: true });
  function setEconomyTerrain(terrain: "land" | "sea", enabled: boolean): void {
    economyTerrain.value = { ...economyTerrain.value, [terrain]: enabled };
    if (activeTool.value !== "economy") return;
    const ids = new Set(selection.value);
    for (const area of Object.values(activeMap.value.areas)) {
      if (area.terrain !== terrain) continue;
      if (enabled) ids.add(area.id);
      else ids.delete(area.id);
    }
    setSelection([...ids]);
  }
  watch(activeTool, (tool, previous) => {
    if (tool === "economy") {
      regionSelectionActive.value = false;
      setSelection(Object.values(activeMap.value.areas).map(area => area.id));
      propertyTab.value = "area";
      rightPanelOpen.value = true;
    } else if (previous === "economy") setSelection([]);
  }, { flush: "sync" });
  watch(() => activeMap.value.uid, () => {
    if (activeTool.value === "economy") activeTool.value = "select";
  }, { flush: "sync" });
  watch(propertyTab, tab => {
    if (tab !== "area" && activeTool.value === "economy") activeTool.value = "select";
  }, { flush: "sync" });
  let topologyPrimeGeneration = 0;
  let topologyPrimeSource: MapDocument | null = null;
  let topologyPrimeRevision = -1;
  watch(activeMap, (map) => {
    const source = toRaw(map);
    const targetGeometryRevision = geometryRevision.value;
    if (topologyPrimeSource === source && topologyPrimeRevision === targetGeometryRevision) return;
    topologyPrimeSource = source;
    topologyPrimeRevision = targetGeometryRevision;
    const generation = ++topologyPrimeGeneration;
    void primeAreaGeometryCache(source, () =>
      generation === topologyPrimeGeneration &&
      toRaw(activeMap.value) === source &&
      geometryRevision.value === targetGeometryRevision
    );
  }, { immediate: true, flush: "post" });
  const brushSizeMaximum = computed(() => maximumBrushSize(activeMap.value));
  watch(brushSizeMaximum, (maximum) => {
    if (brushSize.value > maximum) brushSize.value = maximum;
  }, { flush: "sync" });
  const activeVisualLayerId = ref<string | null>(
    activeMap.value.visualLayers.find((layer) => layer.kind === "map")?.id ?? null
  );
  const activeVisualLayer = computed(() => {
    revision.value;
    return activeMap.value.visualLayers.find((layer) => layer.id === activeVisualLayerId.value) ?? null;
  });
  const selectedAreas = computed(() => {
    revision.value;
    return selection.value.map((id) => activeMap.value.areas[id]).filter(Boolean) as MapArea[];
  });
  let effectTargetCacheKey = "";
  let effectTargetCache: number[] = [];
  function cachedEffectTargetIds(scope: AreaEffectScope): number[] {
    const key = [
      activeMap.value.uid,
      geometryRevision.value,
      appearanceRevision.value,
      selectionRevision.value,
      scope
    ].join(":");
    if (effectTargetCacheKey !== key) {
      effectTargetCache = resolveEffectTargetIds(activeMap.value, selection.value, scope);
      effectTargetCacheKey = key;
    }
    return effectTargetCache;
  }
  const effectTargetIds = computed(() => cachedEffectTargetIds(effectScope.value));

  function clearAreaEffectPreview(): void {
    if (!areaEffectPreview.value) return;
    areaEffectPreview.value = null;
    effectPreviewRevision.value += 1;
  }

  function previewAreaEffect(key: keyof AreaEffects, value: number, scope = effectScope.value): void {
    const ids = scope === effectScope.value
      ? cachedEffectTargetIds(scope)
      : resolveEffectTargetIds(activeMap.value, selection.value, scope);
    if (ids.length === 0) return;
    const normalizedValue = normalizeAreaEffects({ [key]: value })[key];
    const targetKey = scope === effectScope.value
      ? `${effectTargetCacheKey}:${key}`
      : `${activeMap.value.uid}:${scope}:${effectTargetKey(ids)}:${key}`;
    const current = areaEffectPreview.value;
    const targetAreaIds = current?.targetKey === targetKey
      ? current.targetAreaIds
      : markRaw(new Set(ids));
    areaEffectPreview.value = markRaw({
      mapUid: activeMap.value.uid,
      scope,
      key,
      value: normalizedValue,
      targetIds: ids,
      targetKey,
      targetAreaIds
    });
    effectPreviewRevision.value += 1;
  }

  function commitAreaEffectPreview(): void {
    const preview = areaEffectPreview.value;
    if (!preview) return;
    clearAreaEffectPreview();
    if (preview.mapUid !== activeMap.value.uid) return;
    commitAreaEffectValue(preview.key, preview.value, preview.scope, preview.targetIds);
  }
  const issues = shallowRef<ValidationIssue[]>(validateProject(project.value));
  const validationClient = new ProjectValidationWorkerClient();
  const areaMergeClient = new AreaMergeWorkerClient();
  const activeHistory = computed(() => historyFor(activeMap.value.mapId));
  const canUndo = computed(() => {
    historyRevision.value;
    return activeHistory.value.canUndo;
  });
  const canRedo = computed(() => {
    historyRevision.value;
    return activeHistory.value.canRedo;
  });
  let validationTimer: ReturnType<typeof setTimeout> | undefined;
  let validationGeneration = 0;
  let validationPending = false;
  let validationHolds = 0;
  const validationPointerIds = new Set<number>();

  type MutationScope = "content" | "economy" | "paint" | "appearance" | "surface-style" | "style" | "boundary" | "effects" | "geometry" | "topology" | "linework" | "all";

  function historyFor(mapId: number): CommandHistory {
    let history = histories.get(mapId);
    if (!history) {
      history = new CommandHistory(120, historyMemoryBudget);
      histories.set(mapId, history);
    }
    return history;
  }

  function clearHistories(): void {
    for (const history of histories.values()) history.clear();
    histories.clear();
  }

  function mapById(mapId: number): MapDocument | undefined {
    return project.value.maps.find((map) => map.mapId === mapId);
  }

  function selectDefaultVisualLayer(map = activeMap.value): void {
    activeVisualLayerId.value = map.visualLayers.find((layer) => layer.kind === "map")?.id
      ?? map.visualLayers.at(-1)?.id
      ?? null;
  }

  const commandScopes = new WeakMap<Command, MutationScope>();

  function rememberCommandScope(history: CommandHistory, scope: MutationScope): void {
    const command = history.undoCommand;
    if (!command) return;
    const previous = commandScopes.get(command);
    commandScopes.set(command, previous && previous !== scope ? "all" : scope);
  }

  function commitMapCommand(command: Command, mapId: number, statusMessage: string | MessageDescriptor, scope: MutationScope = "content"): void {
    const history = historyFor(mapId);
    history.execute(command);
    rememberCommandScope(history, scope);
    const changedMap = mapById(mapId);
    if (changedMap) mapMutationVersions.set(changedMap, (mapMutationVersions.get(changedMap) ?? 0) + 1);
    historyRevision.value += 1;
    touch(statusMessage, scope);
  }

  const {
    clearObjectSelection,
    normalizeObjectSelection,
    ...mapObjectStore
  } = createMapObjectEditor({
    activeMap,
    activeTool,
    activeAnnotationAssetId,
    activeAreaId,
    propertyTab,
    rightPanelOpen,
    selection,
    selectionRevision,
    surfaceRevision,
    status,
    mapById,
    commitMapCommand
  });

  function scheduleValidationAfter(delayMs: number): void {
    if (validationTimer) clearTimeout(validationTimer);
    validationClient.cancel();
    const generation = ++validationGeneration;
    validationPending = true;
    validationTimer = undefined;
    if (validationPointerIds.size > 0 || validationHolds > 0) return;
    validationTimer = setTimeout(() => {
      validationTimer = undefined;
      const targetRevision = revision.value;
      void validationClient.request(
        toRaw(project.value),
        () => validationGeneration === generation && revision.value === targetRevision
      ).then((nextIssues) => {
        if (
          nextIssues &&
          validationGeneration === generation &&
          revision.value === targetRevision
        ) {
          issues.value = nextIssues;
          validationPending = false;
        }
      }).catch((error: unknown) => {
        if (validationGeneration !== generation || revision.value !== targetRevision) return;
        validationPending = false;
        status.value = error instanceof Error ? error.message : t("error.workerProjectValidationThread");
      });
    }, delayMs);
  }

  function scheduleValidation(): void {
    scheduleValidationAfter(PROJECT_VALIDATION_IDLE_MS);
  }

  function pauseProjectValidation(): () => void {
    validationHolds += 1;
    if (validationTimer) clearTimeout(validationTimer);
    validationTimer = undefined;
    validationClient.cancel();
    validationGeneration += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      validationHolds -= 1;
      if (validationPending && validationHolds === 0) scheduleValidation();
    };
  }

  function suspendValidationForPointer(event: PointerEvent): void {
    validationPointerIds.add(event.pointerId);
    if (!validationPending) return;
    if (validationTimer) clearTimeout(validationTimer);
    validationTimer = undefined;
    validationClient.cancel();
    validationGeneration += 1;
  }

  function resumeValidationAfterPointer(event: PointerEvent): void {
    validationPointerIds.delete(event.pointerId);
    if (validationPending && validationPointerIds.size === 0) {
      scheduleValidationAfter(PROJECT_VALIDATION_IDLE_MS);
    }
  }

  function postponeValidationForWheel(): void {
    if (validationPending) scheduleValidationAfter(PROJECT_VALIDATION_IDLE_MS);
  }

  if (typeof document !== "undefined") {
    document.addEventListener("pointerdown", suspendValidationForPointer, true);
    document.addEventListener("pointerup", resumeValidationAfterPointer, true);
    document.addEventListener("pointercancel", resumeValidationAfterPointer, true);
    document.addEventListener("wheel", postponeValidationForWheel, { passive: true });
  }

  onScopeDispose(() => {
    if (validationTimer) clearTimeout(validationTimer);
    validationClient.dispose();
    areaMergeClient.dispose();
    if (typeof document !== "undefined") {
      document.removeEventListener("pointerdown", suspendValidationForPointer, true);
      document.removeEventListener("pointerup", resumeValidationAfterPointer, true);
      document.removeEventListener("pointercancel", resumeValidationAfterPointer, true);
      document.removeEventListener("wheel", postponeValidationForWheel);
    }
    clearHistories();
    releaseProjectAssetUrls(project.value);
  });

  function touch(statusMessage?: string | MessageDescriptor, scope: MutationScope = "content", mutation = true): void {
    if(mutation && scope !== "economy")imagePreviewGeometry.delete(activeMap.value);
    if (mutation) mapMutationVersions.set(activeMap.value, (mapMutationVersions.get(activeMap.value) ?? 0) + 1);
    if (scope === "geometry" || scope === "topology" || scope === "all") terrainFillPreview.value = null;
    project.value.updatedAt = new Date().toISOString();
    project.value = { ...project.value, maps: [...project.value.maps] };
    revision.value += 1;
    if (scope !== "economy" && scope !== "boundary" && scope !== "topology" && scope !== "linework" && scope !== "paint") surfaceRevision.value += 1;
    const nextActiveMap = project.value.maps.find((map) => map.mapId === project.value.activeMapId) ?? project.value.maps[0]!;
    if (scope === "effects" || scope === "all") {
      const monitoredId = activeAreaId.value;
      const monitoredArea = monitoredId === null ? undefined : nextActiveMap.areas[monitoredId];
      if (monitoredArea) nextActiveMap.areas[monitoredId!] = { ...monitoredArea, effects: { ...monitoredArea.effects } };
    }
    if (activeMap.value === nextActiveMap) triggerRef(activeMap);
    else activeMap.value = nextActiveMap;
    if (scope === "geometry" || scope === "all") terrainRevision.value += 1;
    if (scope === "geometry" || scope === "topology" || scope === "all") geometryRevision.value += 1;
    if (scope === "linework" || scope === "all") lineworkRevision.value += 1;
    if (scope === "paint" || scope === "appearance" || scope === "style" || scope === "all") paintRevision.value += 1;
    if (scope === "appearance" || scope === "surface-style" || scope === "style" || scope === "all") appearanceRevision.value += 1;
    if (scope === "boundary" || scope === "style" || scope === "all") boundaryRevision.value += 1;
    if (scope === "effects" || scope === "all") effectsRevision.value += 1;
    if (
      scope !== "surface-style" &&
      scope !== "style" &&
      scope !== "boundary" &&
      scope !== "effects" &&
      scope !== "paint" &&
      scope !== "linework"
    ) scheduleValidation();
    if (statusMessage) status.value = resolveMessage(statusMessage);
  }

  async function setProject(next: MapProject): Promise<void> {
    if (failedRasterEdit.value) throw new Error(failedRasterEdit.value.message);
    await waitForMapTransform();
    if (mapTransformTask.value) throw new Error("当前地图仍在后台处理，请等待完成后再更换工程。");
    const previous = project.value;
    const expectedRevision = revision.value;
    logCompatibilityUpgrade('info', 'project.open_stage', '准备旧工程数据', { projectId: next.id, stage: 'normalize', mapCount: next.maps.length });
    const replacement = cloneProject(toRaw(next));
    logCompatibilityUpgrade('info', 'project.open_stage', '检查旧地图兼容性', { projectId: next.id, stage: 'compatibility' });
    const compatibilityWarning = await upgradeProjectGeometry(replacement);
    logCompatibilityUpgrade('info', 'project.open_stage', '准备地图显示几何', { projectId: next.id, stage: 'geometry' });
    for (const map of replacement.maps) {
      const layer = mapContentLayer(map);
      if (layer) await freezeMapGeometry(layer);
    }
    if (project.value !== previous || revision.value !== expectedRevision || mapTransformTask.value) {
      throw new Error('工程在兼容转换期间发生变化，原工程和转换备份均已保留，请重新打开目标工程。');
    }
    regionSelectionActive.value = false;
    clearAreaEffectPreview();
    toolNotice.value = null;
    for (const map of replacement.maps) restoreGeneratedSeaBorderContrast(map);
    clearHistories();
    project.value = replacement;
    releaseProjectAssetUrls(previous, replacement);
    historyRevision.value += 1;
    selection.value = [];
    activeAreaId.value = null;
    clearObjectSelection();
    touch(message("status.projectOpened", { name: project.value.name }), "all");
    selectDefaultVisualLayer();
    logCompatibilityUpgrade('info', 'project.open_stage', '旧工程已接纳', { projectId: next.id, stage: 'accepted', compatibilityWarning });
    if (compatibilityWarning) reportToolFailure(compatibilityWarning);
    scheduleAutomaticCompatibility();
  }

  function scheduleAutomaticCompatibility(): void {
    clearTimeout(automaticCompatibilityTimer);
    automaticCompatibilityTimer = setTimeout(() => {
      automaticCompatibilityTimer = undefined;
      void runAutomaticCompatibility();
    }, 800);
  }

  function runAutomaticCompatibility(): Promise<void> {
    if (automaticCompatibilityPromise) return automaticCompatibilityPromise;
    if (compatibilityPromise || mapTransformTask.value || pendingRasterEditCount.value) return Promise.resolve();
    const source = project.value;
    const task = (async () => {
      for (const original of source.maps) {
        const native = original.nativeVisuals;
        if (!native || !needsNativeCompatibilityUpgrade(original) || automaticCompatibilityFailures.has(native)) continue;
        const expectedRevision = revision.value;
        const isCurrent = () => project.value === source && revision.value === expectedRevision
          && original.nativeVisuals === native && !mapTransformTask.value && !pendingRasterEditCount.value;
        
        const snapshot = cloneProject({ ...toRaw(source), maps: [toRaw(original)], activeMapId: original.mapId });
        try {
          const result = await prepareCompatibilityInWorker(snapshot, isCurrent, undefined, true);
          if (!isCurrent()) break;
          const replacement = result.replacements.find(item => item.map.uid === original.uid);
          if (!replacement?.nativeVisuals) continue;
          original.nativeVisuals = replacement.nativeVisuals;
          if (replacement.state) Object.assign(original, replacement.state);
          original.visualLayers = original.visualLayers.map(layer => layer.kind === 'map' ? replacement.layer : layer);
          invalidateAreaGeometryCache(original);
          touch(undefined, 'geometry');
          logCompatibilityUpgrade('info', 'project.compatibility_automatic_completed', '旧地图填充已自动升级并保留原件', {
            projectId: source.id, mapId: original.mapId, receipts: result.receipts
          });
          return;
        } catch (error) {
          if (!isCurrent()) break;
          const failure = error instanceof Error ? error : new Error(String(error));
          automaticCompatibilityFailures.set(native, failure);
          logCompatibilityUpgrade('error', 'project.compatibility_automatic_failed', failure.message, { projectId: source.id, mapId: original.mapId });
          reportToolFailure(failure.message);
        }
      }
    })().finally(() => {
      automaticCompatibilityPromise = null;
      if (project.value.maps.some(map => needsNativeCompatibilityUpgrade(map)
        && !automaticCompatibilityFailures.has(map.nativeVisuals!))) scheduleAutomaticCompatibility();
    });
    automaticCompatibilityPromise = task;
    return task;
  }

  watch([revision, mapTransformTask, pendingRasterEditCount], scheduleAutomaticCompatibility, { flush: 'post' });

  function reportToolFailure(message: string): void {
    status.value = message;
    toolNotice.value = { id: ++toolNoticeSerial, message, tone: "error" };
  }

  function upgradeProjectCompatibility(selectedOriginal?: MapProject): Promise<number> {
    clearTimeout(automaticCompatibilityTimer);
    if (automaticCompatibilityPromise) return automaticCompatibilityPromise.then(() => upgradeProjectCompatibility(selectedOriginal));
    if (compatibilityPromise) return compatibilityPromise;
    if (mapTransformTask.value) return Promise.reject(new Error('请等待当前地图处理完成后再升级。'));
    const source = project.value, expectedRevision = revision.value;
    const started = performance.now();
    compatibilityUpgrading.value = true;
    const task = prepareCompatibilityInWorker(toRaw(source), () =>
      project.value === source && revision.value === expectedRevision && !mapTransformTask.value
    , selectedOriginal, true).then(result => {
      if (project.value !== source || revision.value !== expectedRevision || mapTransformTask.value) {
        throw new Error('地图在升级期间已有新修改，已保留最新草稿，请再次点击无损升级。');
      }
      const commands = result.replacements.map(({ map, layer, state, nativeVisuals }) => ({ map,
        command: new ValueChangeCommand('地图格式无损升级', { layer: mapContentLayer(map)!, nativeVisuals: nativeVisuals ? map.nativeVisuals : undefined, state: state ? {
          areaIds: map.areaIds, areas: map.areas, adjacency: map.adjacency,
          blockedEdges: map.blockedEdges, oneWayEdges: map.oneWayEdges
        } : undefined }, { layer, state, nativeVisuals }, value => {
          const target = mapById(map.mapId);
          if (target) {
            target.visualLayers = target.visualLayers.map(previous => previous.kind === 'map' ? value.layer : previous);
            if (value.state) { Object.assign(target, value.state); invalidateAreaGeometryCache(target); }
            if (value.nativeVisuals) target.nativeVisuals = value.nativeVisuals;
          }
        }) }));
      const formatCommand = source.formatVersion === result.formatVersion ? null
        : new ValueChangeCommand('地图格式无损升级', source.formatVersion, result.formatVersion,
          value => { project.value.formatVersion = value; });
      for (const { map, command } of commands) commitMapCommand(command, map.mapId, '地图兼容转换已完成。', 'geometry');
      if (formatCommand) commitMapCommand(formatCommand, activeMap.value.mapId, '地图格式已更新。');
      const elapsedMs = Math.round(performance.now() - started);
      logCompatibilityUpgrade('info', 'project.compatibility_manual_completed', '地图格式无损升级完成', {
        projectId: source.id, mapIds: result.replacements.map(({ map }) => map.mapId),
        receipts: result.receipts, elapsedMs, targetMs: 5000, withinTarget: elapsedMs <= 5000
      });
      return commands.length + (formatCommand ? 1 : 0);
    }).catch(error => {
      logCompatibilityUpgrade('error', 'project.compatibility_manual_failed',
        error instanceof Error ? error.message : '地图升级失败，原地图已保留。',
        { projectId: source.id, revision: expectedRevision, elapsedMs: Math.round(performance.now() - started) });
      throw error;
    }).finally(() => { compatibilityUpgrading.value = false; compatibilityPromise = null; });
    compatibilityPromise = task;
    return task;
  }

  async function waitForCompatibilityUpgrade(): Promise<void> {
    await waitForMapTransform();
    await rasterEditTail;
    for (let attempt = 0; attempt < Math.max(4, project.value.maps.length * 2 + 2); attempt++) {
      clearTimeout(automaticCompatibilityTimer);
      if (compatibilityPromise) await compatibilityPromise;
      await runAutomaticCompatibility();
      const pending = project.value.maps.filter(needsNativeCompatibilityUpgrade);
      for (const map of pending) {
        const failure = map.nativeVisuals && automaticCompatibilityFailures.get(map.nativeVisuals);
        if (failure) throw failure;
      }
      if (!pending.length) return;
    }
    throw new Error('地图仍在变化，自动兼容尚未完成；请稍后保存。原件与草稿已保留。');
  }

  function setProjectName(name: string): void {
    const trimmed = name.trim();
    if (!trimmed || trimmed === project.value.name) return;
    const before = project.value.name;
    const mapId = activeMap.value.mapId;
    commitMapCommand(new ValueChangeCommand(message("history.projectRename"), before, trimmed, (value) => {
      project.value.name = value;
    }), mapId, message("status.projectRenamed"));
  }

  function suggestMapId(): number {
    assertProjectMapCapacity(project.value.maps.length);
    return nextAvailableMapId(new Set(project.value.maps.map((map) => map.mapId)));
  }

  function addMap(mapId: number, name: string, width: number, height: number): void {
    assertProjectMapCapacity(project.value.maps.length);
    if (!Number.isInteger(mapId) || mapId < 1 || mapId > MAX_MAP_ID) {
      throw new Error(t("validation.invalid-map-id", { id: mapId }));
    }
    if (project.value.maps.some((map) => map.mapId === mapId)) throw new Error(t("error.mapIdExists", { id: mapId }));
    const map = createMapDocument(mapId, name.trim() || t("common.mapPrefix", { id: mapId }), width, height);
    project.value.maps.push(map);
    project.value.activeMapId = mapId;
    selection.value = [];
    clearObjectSelection();
    historyRevision.value += 1;
    touch(message("status.mapAdded", { id: mapId }), "all");
    selectDefaultVisualLayer(map);
  }

  function renameMap(mapId: number, name: string): void {
    const trimmed = name.trim().slice(0, 200);
    const map = mapById(mapId);
    if (!map || !trimmed || map.name === trimmed) return;
    commitMapCommand(new ValueChangeCommand(
      message("history.renameMap"),
      map.name,
      trimmed,
      (value) => {
        const target = mapById(mapId);
        if (target) target.name = value;
      }
    ), mapId, message("status.mapRenamed", { name: trimmed }));
  }

  function replaceActiveMap(
    map: MapDocument,
    statusMessage = t("status.mapGeneratedFromImage", { id: activeMap.value.mapId }),
    fit = true,
    mergeKey?: string
  ): void {
    const state = mapReplacementState(map);
    applyMapReplacement(state, createMapReplacementCommand(mapById, state.mapId,
      state.current, state.replacement, mergeKey), statusMessage, fit);
  }

  async function replaceActiveMapAsync(
    map: MapDocument, statusMessage: string, fit = true, mergeKey?: string, signal?: AbortSignal
  ): Promise<void> {
    const state = mapReplacementState(map);
    const expectedProject = project.value, expectedRevision = revision.value;
    const command = await prepareMapReplacementCommand(mapById, state.mapId, state.current, state.replacement, mergeKey, signal);
    signal?.throwIfAborted();
    if (project.value !== expectedProject || revision.value !== expectedRevision || activeMap.value !== state.current) {
      throw new Error(t("preview.stale"));
    }
    applyMapReplacement(state, command, statusMessage, fit);
  }

  function mapReplacementState(map: MapDocument) {
    clearAreaEffectPreview();
    const current = activeMap.value;
    const mapId = current.mapId;
    const replacement = { ...map };
    const upgradedLayer = upgradedSourceAreaLayer(replacement);
    const originalLayer = mapContentLayer(replacement);
    const geometryChanged = upgradedLayer && (upgradedLayer.vectorAreaShapes !== originalLayer?.vectorAreaShapes
      || upgradedLayer.vectorBoundaries !== originalLayer?.vectorBoundaries);
    if (upgradedLayer) replacement.visualLayers = replacement.visualLayers.map(layer => layer.kind === 'map' ? upgradedLayer : layer);
    const preparedGeometry=imagePreviewGeometry.get(map);
    if(preparedGeometry && !geometryChanged)imagePreviewGeometry.set(replacement,preparedGeometry);
    replacement.mapId = mapId;
    return { source: map, current, mapId, replacement, geometryChanged };
  }

  function applyMapReplacement(state: ReturnType<typeof mapReplacementState>, command: Command, statusMessage: string, fit: boolean): void {
    commitMapCommand(command, state.mapId, statusMessage, "all");
    if (!state.geometryChanged) publishImagePreviewGeometry(state.source,activeMap.value,geometryRevision.value,terrainRevision.value);
    selection.value = [];
    activeAreaId.value = null;
    clearObjectSelection();
    selectDefaultVisualLayer(activeMap.value);
    if (fit) fitRequest.value += 1;
  }

  function duplicateActiveMap(): void {
    const capacityError = projectMapCapacityError(project.value.maps.length);
    if (capacityError) {
      reportToolFailure(capacityError);
      return;
    }
    const nextId = nextAvailableMapId(new Set(project.value.maps.map((map) => map.mapId)));
    const copy = cloneMap(toRaw(activeMap.value));
    copy.mapId = nextId;
    copy.name = t("common.copyName", { name: activeMap.value.name });
    project.value.maps.push(copy);
    project.value.activeMapId = nextId;
    selection.value = [];
    clearObjectSelection();
    historyRevision.value += 1;
    touch(message("status.mapDuplicated", { id: nextId }), "all");
    selectDefaultVisualLayer(copy);
  }

  function beginRegionSelection(): void {
    activeTool.value = "select";
    clearObjectSelection();
    regionSelectionActive.value = !regionSelectionActive.value;
    if (regionSelectionActive.value) status.value = "按住左键套索划选，松开自动闭合；Shift 追加，单击增减，空格或中键平移。";
  }

  function runMapTransform(operation: Exclude<MapTransformOperation, { kind: "limits" }>): Promise<void> {
    if (mapTransformPromise) return Promise.reject(new Error("已有地图处理任务正在运行。"));
    const source = toRaw(activeMap.value);
    const version = mapMutationVersions.get(source) ?? 0;
    const title = operation.kind === "resize" ? "调整地图尺寸" : operation.kind === "crop" ? "裁剪地图画布"
      : operation.kind === "topology" ? "重新生成地块划分" : "重新生成选区地块";
    const controller = new AbortController();
    mapTransformController = controller;
    mapTransformTask.value = { title, mapUid: source.uid };
    status.value = `${title}已开始，可继续查看地图和切换页面。`;
    const task = (async () => {
      
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      const result = await transformMapInWorker(source, operation, controller.signal);
      if (result.kind !== "map") throw new Error("地图处理结果类型不正确。");
      const current = mapById(source.mapId);
      if (current !== source || (mapMutationVersions.get(source) ?? 0) !== version) {
        throw new Error("处理期间目标地图内容已修改，已保留最新编辑内容；请重新执行此操作。");
      }
      clearAreaEffectPreview();
      const topology = operation.kind === "region" || operation.kind === "topology";
      const command = topology
        ? createTopologyReplacementCommand(source, result.map, `${title}`, result.selected)
        : createMapReplacementCommand(mapById, source.mapId, source, result.map, undefined, snapshotMapTransformState);
      commitMapCommand(command,
        source.mapId, `${title}完成，可撤销。`, operation.kind === "region" || operation.kind === "topology" ? "topology" : "all");
      if (activeMap.value.uid === source.uid) {
        setSelection(operation.kind === "topology" && operation.sourceAreaId === undefined ? [] : result.selected);
        clearObjectSelection();
        if (operation.kind === "resize" || operation.kind === "crop") fitRequest.value += 1;
      }
    })().catch((error: unknown) => {
      if (controller.signal.aborted) status.value = `${title}已取消，原地图未改变。`;
      else reportToolFailure(error instanceof Error ? error.message : "地图处理失败。");
      throw error;
    }).finally(() => {
      mapTransformTask.value = null;
      mapTransformController = null;
      mapTransformPromise = null;
    });
    mapTransformPromise = task;
    return task;
  }

  async function waitForMapTransform(): Promise<void> {
    if (failedRasterEdit.value) throw new Error(failedRasterEdit.value.message);
    await Promise.race([rasterEditTail, rasterFailureSignal.then(error => { throw error; })]);
    const failure = failedRasterEdits[0]?.failure;
    if (failure) throw new Error(failure.message);
    if (mapTransformPromise) await mapTransformPromise;
  }

  function remapPendingBrushTargets(source: MapDocument, remap: (id: number) => number | null): void {
    for (const queued of rasterIntents) {
      if (queued.source !== source || queued.intent.kind !== 'brush' || queued.intent.preferredAreaId === null) continue;
      queued.intent.preferredAreaId = remap(queued.intent.preferredAreaId);
    }
  }

  function enqueueRasterEdit(intent: RasterEditIntent, isCancelled: () => boolean = () => false): Promise<{ selectedAreaId: number; revision: number; changed: boolean; timings?: Record<string, number> }> {
    const source = toRaw(activeMap.value);
    const dimensions = [source.width, source.height, source.gridSize];
    const copiedIntent: RasterEditIntent = intent.kind === 'brush' ? { ...intent, cells: intent.cells.slice() }
      : intent.kind === 'erase' ? { ...intent, cells: intent.cells.slice(), point: { ...intent.point } }
      : intent.kind === 'fill' ? { ...intent, point: { ...intent.point } }
      : { ...intent, points: intent.points.map(point => ({ ...point })) };
    const job = { source, intent: copiedIntent };
    rasterIntents.push(job);
    const prepare = async () => {
      if (isCancelled()) return { selectedAreaId: -1, revision: geometryRevision.value, changed: false };
      
      
      for (let attempt = 0; attempt < 3; attempt++) {
        if (mapById(source.mapId) !== source || dimensions.some((size, i) => size !== [source.width, source.height, source.gridSize][i])) {
          throw new Error('目标地图或尺寸已改变，笔触预览已保留，未覆盖其它地图。');
        }
        const version = mapMutationVersions.get(source) ?? 0;
        const isCurrent = () => mapById(source.mapId) === source && (mapMutationVersions.get(source) ?? 0) === version;
        let result;
        try {
          result = await prepareRasterEditInWorker(source, job.intent, revision.value, geometryRevision.value, isCurrent);
        } catch (error) {
          if (isCancelled()) return { selectedAreaId: -1, revision: geometryRevision.value, changed: false };
          if (!isCurrent() && attempt < 2) continue;
          throw error;
        }
        
        
        await new Promise(resolve => setTimeout(resolve, 0));
        if (isCancelled()) return { selectedAreaId: -1, revision: geometryRevision.value, changed: false };
        if (!isCurrent()) {
          if (job.intent.kind === 'brush') job.intent.preferredAreaId = null;
          continue;
        }
        if (!result.unchanged) {
          const commandStarted = performance.now();
          const label = message(job.intent.kind === 'brush' ? 'history.expandArea'
            : job.intent.kind === 'erase' ? 'history.eraseBoundary' : job.intent.kind === 'split' ? 'history.cutArea' : 'history.fillArea');
          const command = new PreparedMapContentAreaSplitCommand(source, result, label, true);
          const commitStarted = performance.now();
          commitMapCommand(command, source.mapId, label, job.intent.kind === 'split' ? 'topology' : 'geometry');
          result.timings = { ...result.timings, command: commitStarted - commandStarted, commit: performance.now() - commitStarted };
          if (result.lineworkConsumption) { rasterLineworkCommands.add(command); lineworkRevision.value++; }
          remapPendingBrushTargets(source, id => {
            const mapped = result.forwardAreaIds[id] ?? -1;
            return mapped >= 0 ? mapped : null;
          });
          geometryDirtyRegion.value = result.dirtyBounds
            ? { mapUid: source.uid, revision: geometryRevision.value, bounds: result.dirtyBounds,
                ...(result.rasterBounds ? { rasterBounds: result.rasterBounds } : {}) }
            : null;
        }
        if (activeMap.value.uid === source.uid && result.selectedAreaId >= 0) setSelection([result.selectedAreaId]);
        return { selectedAreaId: result.selectedAreaId, revision: geometryRevision.value, changed: !result.unchanged,
          ...(result.timings ? { timings: result.timings } : {}) };
      }
      throw new Error('地图仍在变化，笔触预览已保留，请待其它操作完成后重试。');
    };
    return new Promise(resolve => {
      const finish = (result: Awaited<ReturnType<typeof prepare>>) => {
        const index = rasterIntents.indexOf(job);
        if (index >= 0) rasterIntents.splice(index, 1);
        resolve(result);
      };
      const schedule = () => {
        pendingRasterEditCount.value++;
        const resumeValidation=pauseProjectValidation();
        
        
        rasterEditTail = rasterEditTail.then(async () => {
          try { finish(await prepare()); }
          catch (error) {
            const message = error instanceof Error ? error.message : '地块处理失败，笔触已保留。';
            writeDesktopError('map.raster_edit.failed', error, { mapUid: source.uid, kind: job.intent.kind,
              details: error instanceof Error ? error.cause : undefined,
              ...(job.intent.kind === 'split' ? { points: job.intent.points.slice(0, 256) } : {}) });
            const failure = { message, mapUid: source.uid, kind: job.intent.kind };
            failedRasterEdits.push({ failure, settle: retry => {
              if (retry) schedule();
              else finish({ selectedAreaId: -1, revision: geometryRevision.value, changed: false });
            } });
            failedRasterEdit.value = failedRasterEdits[0]!.failure;
            notifyRasterFailure(new Error(message, { cause: error }));
          } finally { pendingRasterEditCount.value--; resumeValidation(); }
        });
      };
      schedule();
    });
  }

  function resolveFailedRasterEdit(retry: boolean, cancelledMapUid?: string): void {
    const settled = cancelledMapUid ? failedRasterEdits.filter(item => item.failure.mapUid === cancelledMapUid && item.failure.kind === 'split')
      : failedRasterEdits.slice(0, 1);
    if (!settled.length) return;
    for (const failed of settled) failedRasterEdits.splice(failedRasterEdits.indexOf(failed), 1);
    failedRasterEdit.value = failedRasterEdits[0]?.failure ?? null;
    rasterFailureSignal = createRasterFailureSignal();
    if (failedRasterEdit.value) notifyRasterFailure(new Error(failedRasterEdit.value.message));
    for (const failed of settled) failed.settle(retry);
  }

  function cancelMapTransform(): void { mapTransformController?.abort(); }

  function removeMap(mapId: number): boolean {
    if (mapTransformTask.value?.mapUid === mapById(mapId)?.uid) {
      reportToolFailure("这张地图正在后台处理，请等待完成或取消任务后再删除。");
      return false;
    }
    if (project.value.maps.length <= 1) {
      status.value = t("status.projectNeedsMap");
      return false;
    }
    const removedIndex = project.value.maps.findIndex((map) => map.mapId === mapId);
    if (removedIndex < 0) return false;
    const removedMap = project.value.maps[removedIndex]!;
    const remainingMaps = project.value.maps.filter((map) => map.mapId !== mapId);
    project.value.maps = remainingMaps;
    histories.get(mapId)?.clear();
    histories.delete(mapId);
    releaseMapAssetUrls(removedMap, project.value.maps);
    historyRevision.value += 1;
    if (activeMap.value.mapId === mapId) {
      const nextMap = remainingMaps[Math.min(removedIndex, remainingMaps.length - 1)]!;
      project.value.activeMapId = nextMap.mapId;
      selection.value = [];
      activeAreaId.value = null;
      clearObjectSelection();
      selectDefaultVisualLayer(nextMap);
      fitRequest.value += 1;
    }
    touch(message("status.mapRemoved", { id: mapId }), "all");
    return true;
  }

  function removeActiveMap(): boolean {
    return removeMap(activeMap.value.mapId);
  }

  function activateMap(mapId: number): void {
    if (!project.value.maps.some((map) => map.mapId === mapId)) return;
    clearAreaEffectPreview();
    project.value.activeMapId = mapId;
    selection.value = [];
    activeAreaId.value = null;
    clearObjectSelection();
    historyRevision.value += 1;
    touch(undefined, "content", false);
    selectDefaultVisualLayer();
    fitRequest.value += 1;
  }

  function setSelection(ids: number[]): void {
    clearAreaEffectPreview();
    const next = [...new Set(ids)].filter((id) => {
      const area = activeMap.value.areas[id];
      return area && (activeTool.value !== "economy" || economyTerrain.value[area.terrain]);
    }).sort((a, b) => a - b);
    if (next.length === selection.value.length && next.every((id, index) => id === selection.value[index])) {
      activeAreaId.value = next.at(-1) ?? null;
      return;
    }
    selection.value = next;
    if (selection.value.length > 0) clearObjectSelection();
    activeAreaId.value = selection.value.at(-1) ?? null;
    selectionRevision.value += 1;
  }

  function toggleSelection(id: number): void {
    const next = new Set(selection.value);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelection(Array.from(next));
  }

  function createAreaPatchCommand(
    ids: number[],
    values: Partial<Pick<MapArea, "name" | "color" | "usesGlobalColor" | "terrain" | "visualTerrain" | "type" | "tax" | "industry" | "resourceYields" | "movementCost" | "unitCapacity" | "effects">>,
    label: CommandLabel
  ): Command {
    
    return new BatchAreaPatchCommand(activeMap.value, ids, values, label);
  }

  function patchAreas(
    ids: readonly number[],
    values: Partial<Pick<MapArea, "name" | "color" | "usesGlobalColor" | "terrain" | "type" | "tax" | "industry" | "resourceYields" | "movementCost" | "unitCapacity" | "effects">>
  ): boolean {
    const targetIds = [...new Set(ids)].filter((id) => Boolean(activeMap.value.areas[id]));
    if (targetIds.length === 0) return false;
    if ("unitCapacity" in values && (!Number.isInteger(values.unitCapacity) || Number(values.unitCapacity) < 1 || Number(values.unitCapacity) > 4)) {
      reportToolFailure(t("area.invalidUnitCapacity"));
      return false;
    }
    if ("movementCost" in values && (!Number.isInteger(values.movementCost) || Number(values.movementCost) < 1 || Number(values.movementCost) > 99)) {
      reportToolFailure(t("area.invalidMovementCost"));
      return false;
    }
    for (const field of ["tax", "industry"] as const) {
      if (!(field in values)) continue;
      const value = values[field];
      const minimum = field === "tax" ? MIN_AREA_TAX : 0;
      if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > MAX_AREA_TAX) {
        reportToolFailure(t(field === "tax" ? "validation.tax-range" : "validation.industry-range", { id: targetIds[0]! }));
        return false;
      }
    }
    const patch = { ...values };
    if (values.resourceYields) {
      const known = new Set(activeMap.value.roundtrip?.resourceEconomy?.definitions.resources?.map(r=>r.id) ?? []);
      if(Object.entries(values.resourceYields).some(([id,amount])=>!known.has(id)||!Number.isInteger(amount)||amount<0||amount>999999)) {
        reportToolFailure("资源收益必须引用已定义资源，且为 0–999999 的整数。"); return false;
      }
    }
    if ("color" in patch && !("usesGlobalColor" in patch)) patch.usesGlobalColor = false;
    activeHistory.value.execute(createAreaPatchCommand(targetIds, patch, message("history.batchArea")));
    historyRevision.value += 1;
    let scope: MutationScope = "content";
    if ("effects" in values) scope = "effects";
    else if ("color" in values) scope = "appearance";
    rememberCommandScope(activeHistory.value, scope);
    touch(message("status.areasPatched", { count: targetIds.length }), scope);
    return true;
  }

  function patchSelectedAreas(values: Partial<Pick<MapArea, "name" | "color" | "usesGlobalColor" | "terrain" | "type" | "tax" | "industry" | "resourceYields" | "movementCost" | "unitCapacity" | "effects">>): void {
    patchAreas(selection.value, values);
  }

  function assignAreaEconomy(ranges: AreaEconomyRanges): void {
    if (activeTool.value !== "economy" || mapTransformTask.value || pendingRasterEditCount.value) return;
    const map = activeMap.value;
    const targets = selection.value.filter(id => {
      const area = map.areas[id];
      return !area || economyTerrain.value[area.terrain];
    });
    let command: ReturnType<typeof createAreaEconomyAssignment>;
    try {
      command = createAreaEconomyAssignment(map, targets, ranges, mapById);
    } catch (error) {
      reportToolFailure(error instanceof Error ? error.message : "自动赋值失败，原值已保留。");
      return;
    }
    commitMapCommand(command, map.mapId, `已为 ${targets.length} 个地块赋值，可整批撤销。`, "economy");
  }

  function patchAreaEconomy(
    areaId: number,
    values: Partial<Pick<MapArea, "type" | "tax" | "industry">>
  ): boolean {
    return patchAreas([areaId], values);
  }

  function resetSelectedAreaColor(): void {
    patchSelectedAreas({ usesGlobalColor: true });
  }

  function applyAreaEffects(effects: AreaEffects, scope = effectScope.value): void {
    clearAreaEffectPreview();
    const ids = scope === effectScope.value
      ? cachedEffectTargetIds(scope)
      : resolveEffectTargetIds(activeMap.value, selection.value, scope);
    if (ids.length === 0) return;
    activeHistory.value.execute(new BatchAreaPatchCommand(activeMap.value, ids, { effects: normalizeAreaEffects(effects) }));
    rememberCommandScope(activeHistory.value, "effects");
    historyRevision.value += 1;
    touch(message("status.areasPatched", { count: ids.length }), "effects");
  }

  function patchSelectedAreaEffect(key: keyof AreaEffects, value: number): void {
    patchAreaEffect(key, value, "selection");
  }

  function patchAreaEffect(key: keyof AreaEffects, value: number, scope = effectScope.value): void {
    clearAreaEffectPreview();
    const ids = scope === effectScope.value
      ? cachedEffectTargetIds(scope)
      : resolveEffectTargetIds(activeMap.value, selection.value, scope);
    commitAreaEffectValue(key, value, scope, ids);
  }

  function commitAreaEffectValue(
    key: keyof AreaEffects,
    value: number,
    scope: AreaEffectScope,
    ids: readonly number[]
  ): void {
    if (ids.length === 0) return;
    const normalizedValue = normalizeAreaEffects({ [key]: value })[key];
    const mapId = activeMap.value.mapId;
    commitMapCommand(new AreaEffectValueCommand(
      activeMap.value,
      ids,
      key,
      normalizedValue,
      message("history.editAreaEffect"),
      `area-effect:${mapId}:${scope}:${effectTargetKey(ids)}:${key}`,
      1200
    ), mapId, message("status.areaEffectUpdated"), "effects");
  }

  function patchAreaEffects(values: Partial<AreaEffects>, scope = effectScope.value): void {
    clearAreaEffectPreview();
    const keys = Object.keys(values) as Array<keyof AreaEffects>;
    if (keys.length === 0) return;
    const normalized = normalizeAreaEffects(values);
    const patch = Object.fromEntries(keys.map((key) => [key, normalized[key]])) as Partial<AreaEffects>;
    const ids = scope === effectScope.value
      ? cachedEffectTargetIds(scope)
      : resolveEffectTargetIds(activeMap.value, selection.value, scope);
    if (ids.length === 0) return;
    commitMapCommand(
      new AreaEffectsPatchCommand(activeMap.value, ids, patch, message("history.editAreaEffect")),
      activeMap.value.mapId,
      message("status.areaEffectUpdated"),
      "effects"
    );
  }

  function executeRasterCommand(
    command: RasterPatchCommand,
    changes: readonly RasterChange[],
    label?: CommandLabel,
    dirtyBoundsOverride?: Rect | null,
    scope: "geometry" | "topology" = "geometry"
  ): number | null {
    const map = activeMap.value;
    const dirtyBounds = dirtyBoundsOverride === null ? null : dirtyBoundsOverride ?? rasterChangesBounds(map, changes);
    activeHistory.value.execute(command);
    if (scope === "topology") topologyOnlyCommands.add(command);
    historyRevision.value += 1;
    const nextSelection = selection.value
      .map((id) => command.resolveAreaId(id))
      .filter((id): id is number => id !== null);
    if (nextSelection.join(":") !== selection.value.join(":")) setSelection(nextSelection);
    touch(label ?? message("status.boundaryUpdated"), scope);
    const rasterBounds = command.remapsRasterIds ? null : rasterChangesBounds(map, changes);
    geometryDirtyRegion.value = dirtyBounds
      ? { mapUid: map.uid, revision: geometryRevision.value, bounds: dirtyBounds,
          ...(rasterBounds ? { rasterBounds } : {}) }
      : null;
    const targetId = changes.find((change) => change.after >= 0)?.after;
    return targetId === undefined ? null : command.resolveAreaId(targetId);
  }

  function applyRasterChanges(changes: RasterChange[], label?: CommandLabel, targetStyle?: RasterAreaStyle): number | null {
    if (changes.length === 0) return null;
    const map = activeMap.value;
    const scope = changes.some(change => change.before === change.after)
      || rasterChangesTerrainGeometry(map, changes, targetStyle) ? "geometry" : "topology";
    
    const dirtyBounds = targetStyle && map.areas[targetStyle.areaId] &&
      map.areas[targetStyle.areaId]!.terrain !== targetStyle.terrain ? null : undefined;
    const affectedAreaIds = new Set<number>();
    for (const change of changes) {
      if (change.before >= 0) affectedAreaIds.add(change.before);
      if (change.after >= 0) affectedAreaIds.add(change.after);
    }
    const mapLayer = mapContentLayer(map);
    const hasVectorTopology = Boolean(mapLayer?.vectorBoundaries.length || mapLayer?.vectorAreaShapes.length);
    if (!hasVectorTopology) {
      return executeRasterCommand(
        new RasterPatchCommand(map, changes, label, targetStyle),
        changes,
        label,
        dirtyBounds,
        scope
      );
    }
    const beforeLayers = map.visualLayers;
    const completed = completeMixedAreaTopology(map, [...affectedAreaIds]);
    const source = completed ? { ...map, visualLayers: beforeLayers.map(layer => layer.kind === 'map' ? completed : layer) } : map;
    const afterLayers = mapContentLayer(source)?.vectorAreaShapes.length
      ? patchMapVectorTopology(source, changes)
      : removeLocalMapVectorTopology(beforeLayers, affectedAreaIds);
    return executeRasterCommand(
      new VisualLayerRasterPatchCommand(map, changes, label ?? message("history.drawBoundary"), beforeLayers, afterLayers, targetStyle),
      changes,
      label,
      dirtyBounds,
      scope
    );
  }

  function resizeSelection(direction: "expand" | "shrink"): void {
    const changes = createRegionResizeChanges(activeMap.value, selection.value, direction);
    if (changes.length === 0) {
      status.value = t(direction === "expand" ? "status.noExpandBoundary" : "status.noShrinkBoundary");
      return;
    }
    applyRasterChanges(changes, message(direction === "expand" ? "history.expandSelection" : "history.shrinkSelection"));
  }

  function setSelectedAreaTerrain(terrain: TerrainType): void {
    const ids = selection.value.filter(id => {
      const area = activeMap.value.areas[id];
      return area && (area.terrain !== terrain || areaVisualTerrain(area) !== terrain);
    });
    if (ids.length === 0) return;
    applyAreaTerrain(ids, terrain, message("history.fillArea"), message("status.areaFilled"));
  }

  function acceptNativeArtworkStyle(mapUid: string, style: Partial<MapStyle>): void {
    if (activeMap.value.uid !== mapUid) return;
    if (adoptNativeArtworkStyle(activeMap.value, style)) touch(undefined, "appearance");
  }

  function restoreNativeTerrainAppearance(): void {
    const map = activeMap.value;
    const after = nativeVisualTerrainRecovery(map);
    if (!after) return;
    const before: Record<number, NativeTerrainAppearance> = Object.fromEntries(Object.keys(after).map(id => {
      const area = map.areas[Number(id)]!;
      return [id, { usesGlobalColor: area.usesGlobalColor,
        ...(area.visualTerrain === undefined ? {} : { visualTerrain: area.visualTerrain }) }];
    }));
    const label = message("history.restoreNativeAppearance");
    commitMapCommand(new ValueChangeCommand(label, before, after, value => {
      const target = mapById(map.mapId);
      if (!target) return;
      for (const [id, appearance] of Object.entries(value)) {
        const area = target.areas[Number(id)];
        if (!area) continue;
        const restored = { ...area, ...appearance };
        if (appearance.visualTerrain === undefined) delete restored.visualTerrain;
        target.areas[Number(id)] = restored;
      }
    }), map.mapId, message("status.nativeAppearanceRestored"), "all");
  }

  function removeArea(areaId: number): boolean {
    const map = activeMap.value;
    if (!Number.isInteger(areaId) || !map.areas[areaId]) return false;
    const dirtyBounds = paddedAreaBounds(map, areaId);
    const command = new AreaRemovalCommand(map, areaId, message("history.removeArea"));
    activeHistory.value.execute(command);
    historyRevision.value += 1;
    setSelection(selection.value
      .map((id) => command.resolveAreaId(id))
      .filter((id): id is number => id !== null));
    touch(message("status.areaRemoved", { id: areaId }), "geometry");
    geometryDirtyRegion.value = dirtyBounds
      ? { mapUid: map.uid, revision: geometryRevision.value, bounds: dirtyBounds }
      : null;
    return true;
  }

  function resolveBoundaryMergeTarget(point: Point, tolerance?: number): BoundaryMergeTarget | null {
    const map = activeMap.value;
    const hit = findBoundaryAtPoint(map, point, tolerance);
    if (!hit) return null;
    const selected = new Set(selection.value);
    const selectedSurvivor = selected.has(hit.areaA) !== selected.has(hit.areaB)
      ? selected.has(hit.areaA) ? hit.areaA : hit.areaB
      : null;
    const survivor = selectedSurvivor ?? (
      countAreaCells(map, hit.areaA) >= countAreaCells(map, hit.areaB) ? hit.areaA : hit.areaB
    );
    const removed = survivor === hit.areaA ? hit.areaB : hit.areaA;
    const sameTerrain = map.areas[survivor]?.terrain === map.areas[removed]?.terrain;
    const a = map.areas[survivor]!, b = map.areas[removed]!;
    const sameAppearance = areaVisualTerrain(a) === areaVisualTerrain(b) && a.color === b.color
      && a.usesGlobalColor === b.usesGlobalColor && JSON.stringify(a.effects) === JSON.stringify(b.effects);
    const dirtyBounds = sameTerrain && sameAppearance
      ? sharedBoundaryBounds(map, [], survivor, removed) ?? paddedAreaBounds(map, removed)
      : paddedAreaBounds(map, removed);
    return {
      mapUid: map.uid,
      mapRevision: revision.value,
      geometryRevision: geometryRevision.value,
      survivorId: survivor,
      removedId: removed,
      sameTerrain,
      ...(dirtyBounds ? { dirtyBounds } : {})
    };
  }

  function retargetBoundaryMerge(
    target: BoundaryMergeTarget,
    terrain: TerrainType
  ): BoundaryMergeTarget | null {
    const map = activeMap.value;
    const survivorArea = map.areas[target.survivorId];
    const removedArea = map.areas[target.removedId];
    if (
      target.mapUid !== map.uid ||
      target.mapRevision !== revision.value ||
      target.geometryRevision !== geometryRevision.value ||
      !survivorArea ||
      !removedArea ||
      survivorArea.terrain === removedArea.terrain
    ) return null;
    const survivorId = survivorArea.terrain === terrain
      ? target.survivorId
      : removedArea.terrain === terrain ? target.removedId : null;
    if (survivorId === null) return null;
    const removedId = survivorId === target.survivorId ? target.removedId : target.survivorId;
    const dirtyBounds = paddedAreaBounds(map, removedId);
    return {
      mapUid: target.mapUid,
      mapRevision: target.mapRevision,
      geometryRevision: target.geometryRevision,
      survivorId,
      removedId,
      sameTerrain: false,
      ...(dirtyBounds ? { dirtyBounds } : {})
    };
  }

  function mergeBoundaryTarget(
    target: BoundaryMergeTarget,
    prepared?: PreparedTerrainDivisionMerge | null
  ): boolean {
    const map = activeMap.value;
    const survivor = target.survivorId;
    const removed = target.removedId;
    const sameTerrain = map.areas[survivor]?.terrain === map.areas[removed]?.terrain;
    const sameVisualTerrain = areaVisualTerrain(map.areas[survivor]) === areaVisualTerrain(map.areas[removed]);
    if (
      target.mapUid !== map.uid ||
      target.mapRevision !== revision.value ||
      target.geometryRevision !== geometryRevision.value ||
      sameTerrain !== target.sameTerrain ||
      !map.areas[survivor] ||
      !map.areas[removed]
    ) return false;
    const label = message("history.eraseBoundary");
    if (prepared !== undefined) {
      if (!prepared) return false;
      const preparedTargetId = prepared.plan.remap.get(survivor);
      if (
        prepared.mapUid !== map.uid ||
        prepared.mapRevision !== revision.value ||
        prepared.geometryRevision !== geometryRevision.value ||
        preparedTargetId === undefined ||
        prepared.plan.remap.get(removed) !== preparedTargetId
      ) return false;
      const command = new PreparedVisualLayerTerrainDivisionMergeCommand(
        map,
        prepared.plan,
        label,
        prepared.state,
        prepared.mapLayer,
        prepared.affectedAreaIds
      );
      activeHistory.value.execute(command);
      historyRevision.value += 1;
      setSelection(selection.value
        .map((id) => command.resolveAreaId(id))
        .filter((id): id is number => id !== null));
      touch(label, sameTerrain && sameVisualTerrain ? "topology" : "geometry");
      geometryDirtyRegion.value = target.dirtyBounds
        ? { mapUid: map.uid, revision: geometryRevision.value, bounds: target.dirtyBounds }
        : null;
      return true;
    }
    const changes = createAreaMergeChanges(map, survivor, removed);
    if (changes.length === 0) return false;
    const beforeLayers = map.visualLayers;
    const hasVectorTopology = Boolean(
      mapContentLayer(map)?.vectorBoundaries.length || mapContentLayer(map)?.vectorAreaShapes.length
    );
    const dirtyBounds = target.dirtyBounds ?? rasterChangesBounds(map, changes) ?? undefined;
    const afterLayers = hasVectorTopology
      ? createMergedVectorTopologyLayers(map, survivor, removed)
      : beforeLayers;
    const passageRemap = new Map([[removed, survivor]]);
    const command = hasVectorTopology
      ? new VisualLayerRasterPatchCommand(map, changes, label, beforeLayers, afterLayers, undefined, passageRemap)
      : new RasterPatchCommand(map, changes, label, undefined, passageRemap);
    const resolved = executeRasterCommand(
      command,
      changes,
      label,
      dirtyBounds,
      sameTerrain && sameVisualTerrain ? "topology" : "geometry"
    );
    if (resolved !== null) setSelection([resolved]);
    return resolved !== null;
  }

  function mergeBoundaryAt(point: Point): boolean {
    const target = resolveBoundaryMergeTarget(point);
    return target ? mergeBoundaryTarget(target) : false;
  }


  function markGeometryDisplayReady(mapUid: string, revision: number): void {
    if (terrainFillPreview.value?.mapUid === mapUid && terrainFillPreview.value.revision <= revision) {
      terrainFillPreview.value = null;
    }
    const current = geometryDisplayReady.value;
    if (current?.mapUid === mapUid && current.revision >= revision) return;
    geometryDisplayReady.value = { mapUid, revision };
  }

  function waitForGeometryDisplayReady(
    mapUid: string,
    revision: number,
    signal?: AbortSignal,
    timeoutMs = 30_000
  ): Promise<void> {
    if (signal?.aborted) return Promise.reject(createAbortError());
    const failure = mapDisplayFailure.value;
    if (failure?.mapUid === mapUid && failure.revision >= revision) return Promise.reject(new Error(failure.message));
    if (geometryDisplayReady.value?.mapUid === mapUid && geometryDisplayReady.value.revision >= revision) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(createAbortError());
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stop = (): void => {};
      const onAbort = (): void => {
        cleanup();
        reject(createAbortError());
      };
      const cleanup = (): void => {
        stop();
        if (timer !== undefined) globalThis.clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      stop = watch([geometryDisplayReady, mapDisplayFailure], ([value, failure]) => {
        if (failure?.mapUid === mapUid && failure.revision >= revision) {
          cleanup();
          reject(new Error(failure.message));
          return;
        }
        if (value?.mapUid === mapUid && value.revision >= revision) {
          cleanup();
          resolve();
        }
      });
      timer = globalThis.setTimeout(() => {
        cleanup();
        reject(new Error(t("error.mapDisplayTimeout")));
      }, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  function mergeBoundaryTargetInWorker(target: BoundaryMergeTarget): Promise<void> {
    if (mapTransformPromise) return Promise.reject(new Error("已有地图处理任务正在运行。"));
    const source = toRaw(activeMap.value);
    if (target.mapUid !== source.uid || target.mapRevision !== revision.value
      || target.geometryRevision !== geometryRevision.value) {
      return Promise.reject(new Error(t("status.boundaryMergeMapChanged")));
    }
    const version = mapMutationVersions.get(source) ?? 0;
    const client = areaMergeClient;
    const controller = new AbortController();
    const cancel = (): void => client.cancel();
    controller.signal.addEventListener("abort", cancel, { once: true });
    mapTransformController = controller;
    mapTransformTask.value = { title: "合并地块", mapUid: source.uid };
    const dirtyBounds = target.dirtyBounds ?? (target.multipart ? paddedAreaBounds(source, target.removedId) : undefined);
    const previousSelection = selection.value;
    if (target.multipart) setSelection([target.survivorId, target.removedId]);
    const previewRevision = selectionRevision.value;
    const task = (async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      if (controller.signal.aborted) throw createAbortError();
      const prepared = await client.request(source, target.survivorId, target.removedId,
        target.mapRevision, target.geometryRevision, target.multipart);
      if (mapById(source.mapId) !== source || (mapMutationVersions.get(source) ?? 0) !== version) {
        throw new Error(t("status.boundaryMergeMapChanged"));
      }
      if (!prepared) throw new Error(t("error.boundaryMerge"));
      const label = message(target.multipart ? "history.joinTerritory" : "history.eraseBoundary");
      const sameVisualTerrain = areaVisualTerrain(source.areas[target.survivorId]) === areaVisualTerrain(source.areas[target.removedId]);
      const command = new PreparedVisualLayerTerrainDivisionMergeCommand(
        source, prepared.plan, label, prepared.state, prepared.mapLayer, prepared.affectedAreaIds
      );
      commitMapCommand(command, source.mapId, label, target.sameTerrain && sameVisualTerrain ? "topology" : "geometry");
      geometryDirtyRegion.value = dirtyBounds && !prepared.repairedFragments
        ? { mapUid: source.uid, revision: geometryRevision.value, bounds: dirtyBounds,
          ...(prepared.rasterBounds ? { rasterBounds: prepared.rasterBounds } : {}) }
        : null;
      if (activeMap.value.uid === source.uid) {
        setSelection(selection.value.map(id => command.resolveAreaId(id)).filter((id): id is number => id !== null));
      }
    })().catch((error: unknown) => {
      if (target.multipart && activeMap.value.uid === source.uid && selectionRevision.value === previewRevision) {
        setSelection(previousSelection);
      }
      if (controller.signal.aborted) status.value = "合并已取消，原地图未改变。";
      else reportToolFailure(error instanceof Error ? error.message : t("error.boundaryMerge"));
      throw error;
    }).finally(() => {
      controller.signal.removeEventListener("abort", cancel);
      mapTransformTask.value = null;
      mapTransformController = null;
      mapTransformPromise = null;
    });
    mapTransformPromise = task;
    return task;
  }

  function captureMapDisplayTarget(): MapDisplayTarget {
    return {
      mapUid: activeMap.value.uid,
      surfaceRevision: surfaceRevision.value,
      terrainRevision: terrainRevision.value,
      boundaryRevision: boundaryRevision.value,
      geometryRevision: geometryRevision.value,
      appearanceRevision: appearanceRevision.value,
      effectsRevision: effectsRevision.value
    };
  }

  function coversMapDisplayTarget(
    ready: MapDisplayTarget | null,
    target: MapDisplayTarget
  ): boolean {
    return ready?.mapUid === target.mapUid
      && ready.surfaceRevision >= target.surfaceRevision
      && ready.terrainRevision >= target.terrainRevision
      && ready.boundaryRevision >= target.boundaryRevision
      && ready.geometryRevision >= target.geometryRevision
      && ready.appearanceRevision >= target.appearanceRevision
      && ready.effectsRevision >= target.effectsRevision;
  }

  function markMapDisplayReady(target: MapDisplayTarget): void {
    if (mapDisplayFailure.value?.mapUid === target.mapUid && mapDisplayFailure.value.revision <= target.geometryRevision) {
      mapDisplayFailure.value = null;
    }
    if (coversMapDisplayTarget(mapDisplayReady.value, target)) return;
    mapDisplayReady.value = target;
  }

  function waitForMapDisplayReady(
    target: MapDisplayTarget,
    signal?: AbortSignal,
    timeoutMs = 120_000
  ): Promise<void> {
    if (signal?.aborted) return Promise.reject(createAbortError());
    const failure = mapDisplayFailure.value;
    if (failure?.mapUid === target.mapUid && failure.revision >= target.geometryRevision) {
      return Promise.reject(new Error(failure.message));
    }
    if (coversMapDisplayTarget(mapDisplayReady.value, target)) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(createAbortError());
        return;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stop = (): void => {};
      const onAbort = (): void => {
        cleanup();
        reject(createAbortError());
      };
      const cleanup = (): void => {
        stop();
        if (timer !== undefined) globalThis.clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      stop = watch([mapDisplayReady, mapDisplayFailure], ([value, failure]) => {
        if (failure?.mapUid === target.mapUid && failure.revision >= target.geometryRevision) {
          cleanup();
          reject(new Error(failure.message));
          return;
        }
        if (!coversMapDisplayTarget(value, target)) return;
        cleanup();
        resolve();
      });
      timer = globalThis.setTimeout(() => {
        cleanup();
        reject(new Error(t("error.mapDisplayTimeout")));
      }, timeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  function reportMapDisplayFailure(mapUid: string, revision: number, message: string): void {
    if (activeMap.value.uid !== mapUid || geometryRevision.value !== revision) return;
    mapDisplayFailure.value = { mapUid, revision, message };
    reportToolFailure(message);
  }

  function createAbortError(): Error {
    const error = new Error(t("error.operationCanceled"));
    error.name = "AbortError";
    return error;
  }

  function mergeSmallAreas(prepared: PreparedTerrainDivisionMerge): boolean {
    const map = activeMap.value;
    if (prepared.mapUid !== map.uid || prepared.mapRevision !== revision.value
      || prepared.geometryRevision !== geometryRevision.value) return false;
    const command = new PreparedVisualLayerTerrainDivisionMergeCommand(
      map, prepared.plan, message("history.mergeSmallAreas"), prepared.state, prepared.mapLayer, prepared.affectedAreaIds
    );
    const before = Object.keys(map.areas).length;
    const count = before - Object.keys(prepared.state.areas).length;
    if (count <= 0 && !prepared.repairedFragments) return false;
    const scope: MutationScope = prepared.repairedFragments || [...prepared.plan.remap].some(([source, target]) =>
      areaVisualTerrain(map.areas[source]) !== areaVisualTerrain(prepared.state.areas[target]))
      ? "geometry" : "topology";
    activeHistory.value.execute(command);
    historyRevision.value += 1;
    setSelection(selection.value.map((id) => command.resolveAreaId(id))
      .filter((id): id is number => id !== null));
    rememberCommandScope(activeHistory.value, scope);
    geometryDirtyRegion.value = null;
    touch(prepared.repairedFragments
      ? message("topology.smallAreaFragmentsRepaired", {
          before,
          after: Object.keys(map.areas).length,
          count: prepared.repairedFragments
        })
      : message("status.smallAreasMerged", { count }), scope);
    return true;
  }

  function removeTerrainDivisions(
    terrain: TerrainType,
    prepared?: PreparedTerrainDivisionMerge | null
  ): boolean {
    const map = activeMap.value;
    if (prepared && (
      prepared.mapUid !== map.uid ||
      prepared.mapRevision !== revision.value ||
      prepared.geometryRevision !== geometryRevision.value
    )) return false;
    const plan = prepared === undefined
      ? createTerrainDivisionMergePlan(map, terrain)
      : prepared?.plan ?? null;
    if (!plan) {
      status.value = t(terrain === "land"
        ? "status.noLandDivisionsToRemove"
        : "status.noSeaDivisionsToRemove");
      return false;
    }
    const label = message(terrain === "land"
      ? "history.removeLandDivisions"
      : "history.removeSeaDivisions");
    const changesVisibleTerrain = [...plan.remap].some(([source, target]) =>
      areaVisualTerrain(map.areas[source]) !== areaVisualTerrain(prepared?.state.areas[target]
        ?? map.areas[plan.survivorByTarget.get(target)!]));
    const command = prepared
      ? new PreparedVisualLayerTerrainDivisionMergeCommand(
          map,
          plan,
          label,
          prepared.state,
          prepared.mapLayer,
          prepared.affectedAreaIds
        )
      : new VisualLayerTerrainDivisionMergeCommand(
          map,
          plan,
          label,
          map.visualLayers
        );
    activeHistory.value.execute(command);
    historyRevision.value += 1;
    setSelection(selection.value
      .map((id) => command.resolveAreaId(id))
      .filter((id): id is number => id !== null));
    touch(message(terrain === "land"
      ? "status.landDivisionsRemoved"
      : "status.seaDivisionsRemoved"), changesVisibleTerrain ? "geometry" : "topology");
    return true;
  }

  function eraseAt(point: Point, radius = brushSize.value / 2, options: { mergeKey?: string; quiet?: boolean } = {}): boolean {
    const layer = activeVisualLayer.value;
    if (layer?.kind !== "linework") return mergeBoundaryAt(point);
    const map = activeMap.value;
    const eraseRadius = Math.max(0.5, radius);
    const result = eraseLineworkStrokesAt(map, layer.strokes, point, eraseRadius);
    if (!result.changed) return false;
    commitMapCommand(
      new LineworkLayerStrokesCommand(
        map,
        layer.id,
        layer.strokes,
        result.strokes,
        message("history.eraseLinework"),
        options.mergeKey
      ),
      map.mapId,
      message("status.lineworkErased"),
      "linework"
    );
    return true;
  }

  function adjustBrushSize(delta: number): void {
    if (activeTool.value === "paint") {
      const step = paintBrushSize.value < 10 ? 1 : paintBrushSize.value < 50 ? 5 : 10;
      const next = Math.max(
        PAINT_BRUSH_SIZE_MINIMUM,
        Math.min(PAINT_BRUSH_SIZE_MAXIMUM, paintBrushSize.value + delta * step)
      );
      if (next === paintBrushSize.value) return;
      paintBrushSize.value = next;
      status.value = t("status.brushSizeAdjusted", { size: next });
      return;
    }
    const next = Math.max(
      BRUSH_SIZE_MINIMUM,
      Math.min(
        brushSizeMaximum.value,
        Math.round((brushSize.value + delta * BRUSH_SIZE_STEP) / BRUSH_SIZE_STEP) * BRUSH_SIZE_STEP
      )
    );
    if (next === brushSize.value) return;
    brushSize.value = next;
    status.value = t("status.brushSizeAdjusted", { size: next });
  }

  function areaSplitFailureMessage(result: {
    reason: SplitFailureReason;
    requiredAreaIds?: number;
    availableAreaIds?: number;
  }): string {
    if (
      result.reason === "area-capacity" &&
      result.requiredAreaIds !== undefined &&
      result.availableAreaIds !== undefined
    ) {
      return t("error.areaCapacityForCut", {
        required: result.requiredAreaIds,
        available: result.availableAreaIds
      });
    }
    const keys = {
      "stroke-too-short": "status.cutTooShort",
      "outside-area": "status.cutOutsideArea",
      "crosses-multiple-areas": "status.cutCrossesAreas",
      "open-line-must-touch-boundary": "status.cutMustTouchBoundary",
      "line-does-not-split": "status.cutDoesNotSplit",
      "area-too-small": "status.cutAreaTooSmall",
      "area-capacity": "error.areaCapacity"
    } as const;
    return t(keys[result.reason]);
  }

  function splitArea(points: readonly Point[], prepared?: PreparedAreaSplit): boolean {
    const map = activeMap.value;
    const result = prepared ?? prepareAreaSplit(structuredClone(createAreaSplitRequest(
      map,
      revision.value,
      geometryRevision.value,
      points,
      0
    )));
    if (
      result.mapUid !== map.uid ||
      result.mapRevision !== revision.value ||
      result.geometryRevision !== geometryRevision.value
    ) return false;
    if (!result.ok) {
      if (result.fused) {
        toolNotice.value = null;
        status.value = t("status.cutFused");
        return true;
      }
      reportToolFailure(areaSplitFailureMessage(result));
      return false;
    }
    const label = message("history.cutArea");
    const command = new PreparedMapContentAreaSplitCommand(map, result, label, true);
    activeHistory.value.execute(command);
    toolNotice.value = null;
    topologyOnlyCommands.add(command);
    historyRevision.value += 1;
    touch(label, "topology");
    geometryDirtyRegion.value = result.dirtyBounds
      ? { mapUid: map.uid, revision: geometryRevision.value, bounds: result.dirtyBounds,
          ...(result.rasterBounds ? { rasterBounds: result.rasterBounds } : {}) }
      : null;
    setSelection([result.selectedAreaId]);
    return true;
  }

  function drawLinework(points: readonly Point[]): boolean {
    const map = activeMap.value;
    const selectedLayer = activeVisualLayer.value;
    if (selectedLayer?.kind === "map") return splitArea(points);
    return recordLinework(
      points,
      selectedLayer?.kind === "linework" ? selectedLayer : null,
      message("status.lineworkRecorded")
    );
  }

  function enterQuickLinework(points: readonly Point[]): boolean {
    const targetLayer = [...activeMap.value.visualLayers]
      .reverse()
      .find((layer): layer is LineworkVisualLayer => layer.kind === "linework") ?? null;
    const recorded = recordLinework(points, targetLayer, message("status.quickLineworkEntered"));
    if (recorded) activeTool.value = "linework";
    return recorded;
  }

  function recordLinework(
    points: readonly Point[],
    targetLayer: LineworkVisualLayer | null,
    statusMessage: MessageDescriptor
  ): boolean {
    const map = activeMap.value;
    const rawStroke = createLineworkStroke(
      map,
      points,
      createUid("stroke"),
      0
    );
    if (!rawStroke) {
      if (targetLayer?.strokes.length) {
        status.value = resolveMessage(statusMessage);
        activeVisualLayerId.value = targetLayer.id;
        return true;
      }
      reportToolFailure(t("status.cutTooShort"));
      return false;
    }
    
    
    const stroke = rawStroke;
    if (targetLayer) {
      commitMapCommand(
        new LineworkStrokePresenceCommand(
          map,
          targetLayer.id,
          stroke,
          message("history.drawLinework"),
          false,
          true,
          targetLayer.visible,
          true
        ),
        map.mapId,
        statusMessage,
        "linework"
      );
      activeVisualLayerId.value = targetLayer.id;
      return true;
    }
    if (map.visualLayers.length >= 128) {
      status.value = t("status.visualLayerCapacity");
      return false;
    }
    const index = map.visualLayers.filter((layer) => layer.kind === "linework").length + 1;
    const newLayer: LineworkVisualLayer = {
      id: createUid("linework"),
      kind: "linework",
      name: t("layer.lineworkNumber", { index }),
      visible: true,
      opacity: 1,
      strokes: [stroke]
    };
    commitMapCommand(
      new LineworkLayerPresenceCommand(
        map,
        newLayer,
        message("history.drawLinework"),
        false,
        true
      ),
      map.mapId,
      statusMessage,
      "linework"
    );
    activeVisualLayerId.value = newLayer.id;
    return true;
  }

  function applyLineworkGeneration(result: PreparedLineworkGeneration): boolean {
    const map = activeMap.value;
    if (
      result.mapUid !== map.uid ||
      result.mapRevision !== revision.value ||
      result.geometryRevision !== geometryRevision.value ||
      !map.visualLayers.some((layer) => layer.id === result.lineworkLayerId && layer.kind === "linework")
    ) {
      reportToolFailure(t("status.lineworkGenerationMapChanged"));
      return false;
    }
    if (!result.ok) {
      const reason = result.reason;
      if (reason === "no-linework") {
        reportToolFailure(t("error.lineworkGenerationEmpty"));
        return false;
      }
      reportToolFailure(reason === "area-capacity"
        ? areaSplitFailureMessage({
            reason,
            ...(result.requiredAreaIds === undefined ? {} : { requiredAreaIds: result.requiredAreaIds }),
            ...(result.availableAreaIds === undefined ? {} : { availableAreaIds: result.availableAreaIds })
          })
        : t("error.lineworkGenerationNoArea"));
      return false;
    }

    const label = message("history.generateFromLinework");
    const command = new PreparedLineworkGenerationCommand(map, result, label);
    activeHistory.value.execute(command);
    toolNotice.value = null;
    if (result.terrainChanged) geometryOnlyCommands.add(command);
    else topologyOnlyCommands.add(command);
    historyRevision.value += 1;
    touch(message("status.lineworkAreasGenerated", {
      count: result.pathCount,
      closed: result.autoClosedCount
    }), result.terrainChanged ? "geometry" : "topology");
    geometryDirtyRegion.value = result.dirtyBounds
      ? { mapUid: map.uid, revision: geometryRevision.value, bounds: result.dirtyBounds }
      : null;
    setSelection(result.selectedAreaIds);
    selectDefaultVisualLayer(map);
    return true;
  }

  function fillAreaAt(point: Point, terrain = brushTerrain.value): boolean {
    const map = activeMap.value;
    const activeLinework = activeVisualLayer.value?.kind === "linework"
      ? activeVisualLayer.value
      : null;
    const recordedLineworkStrokes = activeLinework?.visible && activeLinework.opacity > 0
      ? activeLinework.strokes
      : [];
    const lineworkStrokes = recordedLineworkStrokes.length > 0
      ? reconcileLineworkStrokes(map, recordedLineworkStrokes)
      : [];
    if (lineworkStrokes.length > 0) {
      const fill = createLineworkFillChanges(map, point, lineworkStrokes);
      if (!fill.ok && fill.reason === "area-capacity") {
        status.value = t("error.areaCapacity");
        return false;
      }
      if (!fill.ok && fill.reason === "outside-map") {
        status.value = t("status.fillOutsideArea");
        return false;
      }
      if (fill.ok && (!fill.reusesExistingArea || fill.usedStrokeIds.length > 0)) {
        const fallbackColor = terrain === "land" ? map.style.landColor : map.style.oceanColor;
        const targetStyle: RasterAreaStyle = {
          areaId: fill.targetAreaId,
          terrain,
          color: fill.reusesExistingArea
            ? map.areas[fill.targetAreaId]?.color ?? fallbackColor
            : fallbackColor,
          usesGlobalColor: terrain === "land",
          ...(fill.inheritFromAreaId === undefined ? {} : { inheritFromAreaId: fill.inheritFromAreaId })
        };
        let resolved: number | null;
        if (activeLinework && fill.usedStrokeIds.length > 0) {
          const beforeLayers = snapshotVisualLayers(map.visualLayers);
          const vectorTopology = createLineworkFillVectorTopology(
            map,
            point,
            fill,
            lineworkStrokes,
            createUid("boundary")
          );
          const affectedAreaIds = new Set<number>([fill.targetAreaId]);
          const changedBeforeAreaIds = new Set<number>();
          for (const change of fill.changes) {
            if (change.before >= 0) {
              affectedAreaIds.add(change.before);
              changedBeforeAreaIds.add(change.before);
            }
            if (change.after >= 0) affectedAreaIds.add(change.after);
          }
          let afterLayers: MapVisualLayer[];
          if (vectorTopology) {
            const preservedAreaIds = new Set(vectorTopology.shapes.map((shape) => shape.areaId));
            const staleAreaIds = [...changedBeforeAreaIds].filter((areaId) => !preservedAreaIds.has(areaId));
            afterLayers = removeMapVectorTopologyForAreas(beforeLayers, staleAreaIds);
            for (let index = 0; index < vectorTopology.boundaries.length; index += 1) {
              afterLayers = addMapVectorSplit(
                afterLayers,
                vectorTopology.boundaries[index]!,
                index === 0 ? vectorTopology.shapes : []
              );
            }
          } else {
            afterLayers = removeLocalMapVectorTopology(beforeLayers, affectedAreaIds);
          }
          const targetLayer = afterLayers.find((layer): layer is LineworkVisualLayer =>
            layer.id === activeLinework.id && layer.kind === "linework"
          );
          if (targetLayer) {
            const consumed = new Set(fill.usedStrokeIds);
            targetLayer.strokes = targetLayer.strokes.filter((stroke) => !consumed.has(stroke.id));
          }
          const command = new VisualLayerRasterPatchCommand(
            map,
            fill.changes,
            message("history.fillArea"),
            beforeLayers,
            afterLayers,
            targetStyle
          );
          executeRasterCommand(
            command,
            fill.changes,
            message("history.fillArea"),
            map.areas[fill.targetAreaId] && map.areas[fill.targetAreaId]!.terrain !== terrain ? null : undefined,
            rasterChangesTerrainGeometry(map, fill.changes, targetStyle) ? "geometry" : "topology"
          );
          resolved = command.resolveAreaId(fill.targetAreaId);
        } else {
          resolved = applyRasterChanges(fill.changes, message("history.fillArea"), targetStyle);
        }
        if (resolved === null) return false;
        setSelection([resolved]);
        status.value = t("status.areaFilled");
        return true;
      }
    }
    const areaId = areaAtPoint(map, point);
    const area = map.areas[areaId];
    if (!area) {
      status.value = t("status.fillOutsideArea");
      return false;
    }
    setSelection([areaId]);
    if (area.terrain === terrain && areaVisualTerrain(area) === terrain) {
      status.value = t("status.fillUnchanged");
      return true;
    }
    applyAreaTerrain([areaId], terrain, message("history.fillArea"), message("status.areaFilled"));
    return true;
  }

  function applyAreaTerrain(ids: number[], terrain: TerrainType, label: CommandLabel, statusMessage: MessageDescriptor): void {
    const map = activeMap.value;
    const patch: Partial<Pick<MapArea, "terrain" | "visualTerrain" | "usesGlobalColor">> = {
      terrain,
      visualTerrain: terrain,
      usesGlobalColor: terrain === "land"
    };
    const previousFill = terrainFillPreview.value;
    const command = createAreaPatchCommand(ids, patch, label);
    geometryOnlyCommands.add(command);
    commitMapCommand(
      command,
      map.mapId,
      statusMessage,
      "geometry"
    );
    const bounds = ids.length === 1 ? paddedAreaBounds(map, ids[0]!) : undefined;
    geometryDirtyRegion.value = bounds
      ? { mapUid: map.uid, revision: geometryRevision.value, bounds }
      : null;
    terrainFillPreview.value = {
      mapUid: map.uid,
      revision: geometryRevision.value,
      areaIds: [...new Set([...(previousFill?.mapUid === map.uid ? previousFill.areaIds : []), ...ids])]
    };
  }

  function setAreaLink(from: number, to: number, mode: AreaLinkMode | null): void {
    const map = activeMap.value;
    const before = areaLinkState(map, from, to);
    const after = areaLinkStateForMode(from, to, mode);
    if (before.connected === after.connected && before.blocked === after.blocked
      && before.direction?.from === after.direction?.from && before.direction?.to === after.direction?.to) return;
    commitMapCommand(createAreaLinkCommand(mapById, map.mapId, from, to, before, after), map.mapId,
      mode === null ? `已删除地块 #${from} 与 #${to} 的链接` : `已更新地块 #${from} 与 #${to} 的链接`, "topology");
  }

  function setAreaMovementCost(areaId: number, value: number): boolean {
    const area = activeMap.value.areas[areaId];
    if (!area) throw new Error("行动力设置对应的地块已不存在。");
    if ((area.movementCost ?? 1) === value) return true;
    return patchAreas([areaId], { movementCost: value });
  }

  function setAreaEntryCost(from: number, to: number, value: number | null): void {
    const map = activeMap.value;
    if (!areaLinkState(map, from, to).connected) throw new Error("请先连接这两个地块，再设置方向行动力消耗。");
    if (value !== null && (!Number.isInteger(value) || value < 1 || value > 99)) {
      throw new Error("行动力消耗必须为 1–99 的整数。");
    }
    const before = map.areas[to]!.entryCosts?.[from];
    const after = value ?? undefined;
    if (before === after) return;
    commitMapCommand(createAreaEntryCostCommand(mapById, map.mapId, from, to, before, after), map.mapId,
      after === undefined ? `地块 #${from} → #${to} 已恢复默认进入消耗` : `地块 #${from} → #${to} 的行动力消耗已更新`);
  }

  function setBlockedEdge(left: number, right: number, blocked: boolean): void {
    const mapId = activeMap.value.mapId;
    const key = left < right ? `${left}:${right}` : `${right}:${left}`;
    const before = activeMap.value.blockedEdges.includes(key);
    if (before === blocked) return;
    commitMapCommand(createBlockedEdgeCommand(mapById, mapId, left, right, before, blocked), mapId, message(blocked ? "status.edgeBlocked" : "status.edgeUnblocked"));
  }

  function setSelectionEdgesBlocked(blocked: boolean): void {
    if (selection.value.length === 0) return;
    const map = activeMap.value;
    const selected = new Set(selection.value);
    const affected = new Set<string>();
    for (const id of selected) {
      for (const neighbor of map.adjacency[id] ?? []) affected.add(id < neighbor ? `${id}:${neighbor}` : `${neighbor}:${id}`);
    }
    const next = new Set(map.blockedEdges);
    for (const key of affected) blocked ? next.add(key) : next.delete(key);
    const after = [...next].sort();
    if (after.join("|") === map.blockedEdges.join("|")) return;
    commitMapCommand(
      createBlockedEdgesCommand(mapById, map.mapId, map.blockedEdges, after),
      map.mapId,
      message(blocked ? "status.edgesBlocked" : "status.edgesUnblocked", { count: affected.size })
    );
  }

  function toggleLayer(layer: keyof MapDocument["layers"]): void {
    const mapId = activeMap.value.mapId;
    const before = activeMap.value.layers[layer];
    const scope: MutationScope = layer === "background" ? "style" : "content";
    commitMapCommand(createLayerCommand(mapById, mapId, layer, before, !before), mapId, message("status.layerToggled"), scope);
  }

  function commitVisualLayers(
    after: readonly MapVisualLayer[],
    label: CommandLabel,
    statusMessage: string | MessageDescriptor,
    mergeKey?: string
  ): boolean {
    const map = activeMap.value;
    const before = map.visualLayers;
    if (before.length === after.length && before.every((layer, index) => layer === after[index])) return false;
    commitMapCommand(
      createVisualLayersCommand(mapById, map.mapId, before, after, label, mergeKey),
      map.mapId,
      statusMessage,
      "appearance"
    );
    return true;
  }

  function selectVisualLayer(id: string): void {
    if (activeMap.value.visualLayers.some((layer) => layer.id === id)) activeVisualLayerId.value = id;
  }

  function addLineworkLayer(): string | null {
    if (activeMap.value.visualLayers.length >= 128) {
      status.value = t("status.visualLayerCapacity");
      return null;
    }
    const index = activeMap.value.visualLayers.filter((layer) => layer.kind === "linework").length + 1;
    const layer: LineworkVisualLayer = {
      id: createUid("linework"),
      kind: "linework",
      name: t("layer.lineworkNumber", { index }),
      visible: true,
      opacity: 1,
      strokes: []
    };
    commitMapCommand(
      new LineworkLayerPresenceCommand(
        activeMap.value,
        layer,
        message("history.addVisualLayer"),
        false,
        true
      ),
      activeMap.value.mapId,
      message("status.visualLayerAdded"),
      "linework"
    );
    activeVisualLayerId.value = layer.id;
    return layer.id;
  }

  function addPaintLayer(): string | null {
    const map = activeMap.value;
    if (map.visualLayers.length >= 128) {
      status.value = t("status.visualLayerCapacity");
      return null;
    }
    const index = map.visualLayers.filter((layer) => layer.kind === "paint").length + 1;
    const layer: PaintVisualLayer = {
      id: createUid("paint-layer"),
      kind: "paint",
      name: t("layer.paintNumber", { index }),
      visible: true,
      opacity: 1,
      strokes: []
    };
    if (!commitVisualLayers(
      [...map.visualLayers, layer],
      message("history.addVisualLayer"),
      message("status.visualLayerAdded")
    )) return null;
    activeVisualLayerId.value = layer.id;
    return layer.id;
  }

  







  function mergeAnnotationsIntoPaint(ids?: readonly string[]): { merged: number; skipped: number } {
    const map = activeMap.value;
    const wanted = ids ? new Set(ids) : null;
    const assets = new Map(map.annotationAssets.map((asset) => [asset.id, asset]));
    const near = (left: number, right: number, tolerance: number) => Math.abs(left - right) <= tolerance;
    const convertible = (annotation: MapAnnotation): boolean => {
      const asset = assets.get(annotation.assetId);
      if (!asset || !annotation.visible || !(annotation.opacity > 0)) return false;
      const scaleX = Number.isFinite(annotation.scaleX) ? annotation.scaleX : 1;
      const scaleY = Number.isFinite(annotation.scaleY) ? annotation.scaleY : 1;
      const size = Math.max(8, annotation.size) * scaleX;
      return near(asset.width, asset.height, Math.max(asset.width, asset.height) * 0.02)
        && scaleX > 0 && scaleY > 0 && near(scaleX, scaleY, Math.max(scaleX, scaleY) * 0.01)
        && near(annotation.skewX || 0, 0, 0.01) && near(annotation.skewY || 0, 0, 0.01)
        && near(annotation.bend || 0, 0, 0.001) && size >= 1 && size <= 1024;
    };
    const targets = map.annotations.filter((annotation) => !wanted || wanted.has(annotation.id));
    const merged = targets.filter(convertible);
    const skipped = targets.length - merged.length;
    if (!merged.length) {
      status.value = targets.length ? t("status.annotationsMergeNone") : t("status.annotationsMergeEmpty");
      return { merged: 0, skipped };
    }
    const strokes = merged.flatMap((annotation) => {
      const rotation = ((annotation.rotation % 360) + 540) % 360 - 180;
      const stroke = createPaintStroke(createUid("paint-stroke"), [annotation.position], {
        ...DEFAULT_PAINT_STROKE_SETTINGS,
        mode: "icon",
        boundaryPlacement: resolveMapObjectBoundaryPlacement(annotation.boundaryPlacement, map.style.objectBoundaryPlacement),
        size: Math.max(8, annotation.size) * (Number.isFinite(annotation.scaleX) ? annotation.scaleX : 1),
        opacity: Math.max(0, Math.min(1, annotation.opacity)),
        iconAssetId: annotation.assetId,
        iconRotation: rotation,
        iconRotationMode: "fixed",
        iconSizeJitter: 0,
        iconAngleJitter: 0,
        iconTintMode: "none",
        scatter: 0,
        seed: 1
      });
      return stroke ? [stroke] : [];
    });
    const layers: PaintVisualLayer[] = [];
    const existingPaintLayers = map.visualLayers.filter((layer) => layer.kind === "paint").length;
    for (let index = 0; index < strokes.length; index += 5000) {
      layers.push({ id: createUid("paint-layer"), kind: "paint",
        name: t("layer.mergedAnnotations", { index: existingPaintLayers + layers.length + 1 }),
        visible: true, opacity: 1, strokes: strokes.slice(index, index + 5000) });
    }
    if (map.visualLayers.length + layers.length > 128) {
      status.value = t("status.visualLayerCapacity");
      return { merged: 0, skipped: targets.length };
    }
    
    
    const contentIndex = map.visualLayers.findIndex((layer) => layer.kind === "map");
    const insertAt = contentIndex >= 0 ? contentIndex + 1 : map.visualLayers.length;
    const layersBefore = map.visualLayers;
    const layersAfter = [...layersBefore.slice(0, insertAt), ...layers, ...layersBefore.slice(insertAt)];
    const mergedIds = new Set(merged.map((annotation) => annotation.id));
    const annotationsBefore = structuredClone(toRaw(map.annotations));
    const annotationsAfter = annotationsBefore.filter((annotation) => !mergedIds.has(annotation.id));
    const mapId = map.mapId;
    const label = message("history.mergeAnnotationsIntoPaint");
    const layerCommand = createVisualLayersCommand(mapById, mapId, layersBefore, layersAfter, label);
    const annotationCommand = new ValueChangeCommand(label, annotationsBefore, annotationsAfter, (value) => {
      const target = mapById(mapId);
      if (target) target.annotations = structuredClone(value);
    });
    const command: Command = {
      label,
      memoryCost: (layerCommand.memoryCost ?? 0) + (annotationCommand.memoryCost ?? 0),
      execute() { layerCommand.execute(); annotationCommand.execute(); },
      undo() { annotationCommand.undo(); layerCommand.undo(); }
    };
    commitMapCommand(command, mapId, message("status.annotationsMerged", { count: merged.length, skipped }), "appearance");
    clearObjectSelection();
    activeVisualLayerId.value = layers[0]!.id;
    return { merged: merged.length, skipped };
  }

  function paintStrokeSettings(seed: number): PaintStrokeSettings {
    return {
      mode: paintBrushMode.value,
      boundaryPlacement: paintBoundaryPlacement.value,
      size: paintBrushSize.value,
      color: paintColor.value,
      opacity: paintOpacity.value,
      hardness: paintHardness.value,
      spacing: paintSpacing.value,
      density: paintDensity.value,
      scatter: paintScatter.value,
      falloff: paintFalloff.value,
      flow: paintFlow.value,
      intensity: paintIntensity.value,
      iconAssetId: paintIconAssetId.value,
      iconRotation: paintIconRotation.value,
      iconRotationMode: paintIconRotationMode.value,
      iconSizeJitter: paintIconSizeJitter.value,
      iconAngleJitter: paintIconAngleJitter.value,
      iconTintMode: paintIconTintMode.value,
      seed
    };
  }

  function createPaintDraft(points: readonly Point[], id = createUid("paint-stroke"), seed = Math.floor(Math.random() * 0x7fffffff)): PaintStroke | null {
    if (paintBrushMode.value === "icon" && (
      !paintIconAssetId.value
      || !activeMap.value.annotationAssets.some((asset) => asset.id === paintIconAssetId.value)
    )) {
      reportToolFailure(t("status.paintIconSourceRequired"));
      return null;
    }
    return createPaintStroke(id, points, paintStrokeSettings(seed));
  }

  function drawPaintStroke(stroke: PaintStroke): boolean {
    const map = activeMap.value;
    let layer = activeVisualLayer.value?.kind === "paint"
      ? activeVisualLayer.value
      : [...map.visualLayers].reverse().find((candidate): candidate is PaintVisualLayer => candidate.kind === "paint") ?? null;
    if (!layer) {
      if (stroke.mode === "erase") {
        return false;
      }
      if (map.visualLayers.length >= 128) {
        status.value = t("status.visualLayerCapacity");
        return false;
      }
      const index = map.visualLayers.filter((candidate) => candidate.kind === "paint").length + 1;
      layer = {
        id: createUid("paint-layer"),
        kind: "paint",
        name: t("layer.paintNumber", { index }),
        visible: true,
        opacity: 1,
        strokes: [structuredClone(stroke)]
      };
      if (!commitVisualLayers(
        [...map.visualLayers, layer],
        message("history.paintStroke"),
        message("status.paintStrokeRecorded")
      )) return false;
      activeVisualLayerId.value = layer.id;
      return true;
    }
    if (
      stroke.mode === "erase"
      && !layer.strokes.some((candidate) => candidate.mode !== "erase")
    ) {
      return false;
    }
    if (layer.strokes.length >= 5000) {
      reportToolFailure(t("status.paintStrokeCapacity"));
      return false;
    }
    commitMapCommand(
      new PaintStrokePresenceCommand(
        map,
        layer.id,
        stroke,
        message("history.paintStroke"),
        false,
        true,
        layer.visible,
        true
      ),
      map.mapId,
      message("status.paintStrokeRecorded"),
      "paint"
    );
    activeVisualLayerId.value = layer.id;
    return true;
  }

  function setPaintColor(color: string, sampled = false): void {
    if (!/^#[0-9a-f]{6}$/i.test(color)) return;
    paintColor.value = color.toLowerCase();
    if (sampled) status.value = t("status.paintColorSampled", { color: paintColor.value });
  }

  const canvasEditRequest = ref<{ kind: "image" | "crop"; mapUid: string; layerId?: string } | null>(null);

  function beginImageTransform(): void {
    const layer = activeVisualLayer.value;
    if (layer?.kind !== "image") return;
    canvasEditRequest.value = { kind: "image", mapUid: activeMap.value.uid, layerId: layer.id };
  }

  function beginMapCrop(): void {
    canvasEditRequest.value = { kind: "crop", mapUid: activeMap.value.uid };
  }

  function setImageLayerBounds(mapUid: string, id: string, bounds: Rect): void {
    assertImageLayerBounds(bounds);
    if (activeMap.value.uid !== mapUid) throw new Error("目标地图已切换，请重新变换图片。");
    const layer = activeMap.value.visualLayers.find(item => item.id === id);
    if (layer?.kind !== "image") throw new Error("目标图片图层已移除。");
    const before = layer.bounds ? { ...layer.bounds } : undefined;
    const mapId = activeMap.value.mapId;
    commitMapCommand(new ValueChangeCommand("自由变换图片", before, { ...bounds }, value => {
      const target = mapById(mapId)?.visualLayers.find(item => item.id === id);
      if (target?.kind !== "image") return;
      if (value) target.bounds = { ...value };
      else delete target.bounds;
    }), mapId, "图片变换已应用", "appearance");
  }

  function setImageLayerTexture(id: string, terrain: ImageTextureTerrain | null): void {
    const map = activeMap.value;
    const layer = map.visualLayers.find(item => item.id === id);
    if (layer?.kind !== "image") return;
    const before = { texture: layer.texture, textureTerrain: layer.textureTerrain };
    const after = { texture: terrain !== null, textureTerrain: terrain ?? layer.textureTerrain };
    if (before.texture === after.texture && before.textureTerrain === after.textureTerrain) return;
    commitMapCommand(new ValueChangeCommand("设置图片纹理", before, after, value => {
      const target = mapById(map.mapId)?.visualLayers.find(item => item.id === id);
      if (target?.kind !== "image") return;
      if (value.texture === undefined) delete target.texture;
      else target.texture = value.texture;
      if (value.textureTerrain === undefined) delete target.textureTerrain;
      else target.textureTerrain = value.textureTerrain;
    }), map.mapId, "图片图层已更新", "appearance");
  }

  function addImageLayer(asset: SourceAsset): string | null {
    if (activeMap.value.visualLayers.length >= 128) {
      status.value = t("status.visualLayerCapacity");
      return null;
    }
    const layer = {
      id: createUid("image-layer"),
      kind: "image" as const,
      name: asset.name,
      texture: false,
      visible: true,
      opacity: 1,
      asset: { ...asset }
    };
    const map = activeMap.value;
    commitMapCommand(createImageLayerPresenceCommand(mapById, map.mapId, layer, map.visualLayers.length,
      false, true, message("history.addVisualLayer")), map.mapId, message("status.visualLayerAdded"), "appearance");
    activeVisualLayerId.value = layer.id;
    return layer.id;
  }

  function removeVisualLayer(id: string): void {
    const layer = activeMap.value.visualLayers.find((item) => item.id === id);
    if (!layer) return;
    if (layer.kind === "map") {
      status.value = t("status.mapLayerProtected");
      return;
    }
    if (layer.kind === "image") {
      const map = activeMap.value;
      commitMapCommand(createImageLayerPresenceCommand(mapById, map.mapId, layer,
        map.visualLayers.indexOf(layer), true, false, message("history.deleteVisualLayer")),
        map.mapId, message("status.visualLayerDeleted"), "appearance");
      if (activeVisualLayerId.value === id) selectDefaultVisualLayer();
      return;
    }
    if (layer.kind === "linework") {
      commitMapCommand(
        new LineworkLayerPresenceCommand(
          activeMap.value,
          layer,
          message("history.deleteVisualLayer"),
          true,
          false
        ),
        activeMap.value.mapId,
        message("status.visualLayerDeleted"),
        "linework"
      );
      if (activeVisualLayerId.value === id) selectDefaultVisualLayer();
      return;
    }
    const after = activeMap.value.visualLayers.filter((item) => item.id !== id);
    if (!commitVisualLayers(after, message("history.deleteVisualLayer"), message("status.visualLayerDeleted"))) return;
    if (activeVisualLayerId.value === id) selectDefaultVisualLayer();
  }

  function moveVisualLayer(sourceId: string, targetId: string): void {
    if (sourceId === targetId) return;
    const map = activeMap.value;
    const before = map.visualLayers.map(layer => layer.id);
    const after = [...before];
    const sourceIndex = after.indexOf(sourceId);
    const targetIndex = after.indexOf(targetId);
    if (sourceIndex < 0 || targetIndex < 0) return;
    const source = after[sourceIndex]!;
    after[sourceIndex] = after[targetIndex]!;
    after[targetIndex] = source;
    commitMapCommand(new ValueChangeCommand(message("history.reorderVisualLayer"), before, after, ids => {
      const target = mapById(map.mapId);
      if (!target) return;
      const layers = new Map(target.visualLayers.map(layer => [layer.id, layer]));
      target.visualLayers = ids.map(id => layers.get(id)!);
    }), map.mapId, message("status.visualLayerReordered"), "appearance");
  }

  function toggleVisualLayerVisibility(id: string): void {
    const layer = activeMap.value.visualLayers.find((item) => item.id === id);
    if (!layer) return;
    patchVisualLayerProperties(id, { visible: !layer.visible }, message("history.toggleVisualLayer"), message("status.visualLayerUpdated"));
  }

  function setVisualLayerOpacity(id: string, opacity: number): void {
    if (!Number.isFinite(opacity)) return;
    patchVisualLayerProperties(
      id, { opacity: Math.max(0, Math.min(1, opacity)) },
      message("history.visualLayerOpacity"),
      message("status.visualLayerUpdated"),
      `visual-layer-opacity:${activeMap.value.mapId}:${id}`
    );
  }

  function renameVisualLayer(id: string, name: string): void {
    const trimmed = name.trim().slice(0, 200);
    if (!trimmed) return;
    patchVisualLayerProperties(
      id, { name: trimmed },
      message("history.renameVisualLayer"),
      message("status.visualLayerRenamed", { name: trimmed })
    );
  }

  function patchVisualLayerProperties(
    id: string,
    values: Partial<Pick<MapVisualLayer, "name" | "opacity" | "visible">>,
    label: CommandLabel,
    statusMessage: MessageDescriptor,
    mergeKey?: string
  ): void {
    const map = activeMap.value;
    const layer = map.visualLayers.find(item => item.id === id);
    if (!layer) return;
    const keys = Object.keys(values) as Array<keyof typeof values>;
    if (keys.every(key => layer[key] === values[key])) return;
    const before = Object.fromEntries(keys.map(key => [key, layer[key]])) as typeof values;
    const scope = layer.kind === "paint" ? "paint" : layer.kind === "linework" ? "linework" : "appearance";
    commitMapCommand(new ValueChangeCommand(label, before, values, patch => {
      const target = mapById(map.mapId)?.visualLayers.find(item => item.id === id);
      if (target) Object.assign(target, patch);
    }, mergeKey), map.mapId, statusMessage, scope);
  }

  function mergeAnnotationAssets(assets: readonly MapAnnotationAsset[]): void {
    if (assets.length === 0) return;
    const map = activeMap.value;
    const merged = new Map(map.annotationAssets.map((asset) => [asset.id, asset]));
    for (const asset of assets) merged.set(asset.id, { ...asset });
    const before = cloneAnnotationAssets(map.annotationAssets);
    const after = [...merged.values()];
    commitMapCommand(new ValueChangeCommand(message("history.importAnnotationAssets"), before, after, (value) => {
      const target = mapById(map.mapId);
      if (target) target.annotationAssets = cloneAnnotationAssets(value);
    }, undefined, 800, cloneAnnotationAssets, estimateAnnotationAssetsMemory), map.mapId, message("status.annotationAssetsImported", { count: assets.length }), "appearance");
    activeAnnotationAssetId.value ??= assets[0]?.id ?? null;
  }

  function removeAnnotationAsset(id: string): void {
    const map = activeMap.value;
    if (!map.annotationAssets.some((asset) => asset.id === id)) return;
    const before = {
      assets: cloneAnnotationAssets(map.annotationAssets),
      annotations: structuredClone(map.annotations),
      visualLayers: snapshotVisualLayers(map.visualLayers)
    };
    const after = {
      assets: map.annotationAssets.filter((asset) => asset.id !== id),
      annotations: map.annotations.filter((annotation) => annotation.assetId !== id),
      visualLayers: snapshotVisualLayers(map.visualLayers).map((layer) => layer.kind === "paint"
        ? { ...layer, strokes: layer.strokes.filter((stroke) => stroke.iconAssetId !== id) }
        : layer)
    };
    commitMapCommand(new ValueChangeCommand(message("history.deleteAnnotationAsset"), before, after, (value) => {
      const target = mapById(map.mapId);
      if (!target) return;
      target.annotationAssets = cloneAnnotationAssets(value.assets);
      target.annotations = structuredClone(value.annotations);
      target.visualLayers = snapshotVisualLayers(value.visualLayers);
    }, undefined, 800, cloneAnnotationAssetHistoryState, estimateAnnotationAssetHistoryState), map.mapId, message("status.annotationAssetDeleted"), "appearance");
    if (activeAnnotationAssetId.value === id) activeAnnotationAssetId.value = after.assets[0]?.id ?? null;
    if (paintIconAssetId.value === id) paintIconAssetId.value = after.assets[0]?.id ?? null;
    normalizeObjectSelection();
  }

  function patchMapStyle(values: Partial<MapStyle>): void {
    const map = activeMap.value;
    const before = Object.fromEntries(Object.keys(values).map((key) => [key, map.style[key as keyof MapStyle]])) as Partial<MapStyle>;
    const mapId = map.mapId;
    let scope: MutationScope = "surface-style";
    if (isBoundaryOnlyStylePatch(values)) scope = "boundary";
    else if (hasBoundaryStyleKeys(values)) scope = "style";
    commitMapCommand(createMapStyleCommand(mapById, mapId, before, values), mapId, message("status.styleUpdated"), scope);
  }

  function setWrapX(value: boolean): void {
    const map = activeMap.value;
    if (map.wrapX === value) return;
    commitMapCommand(createWrapCommand(mapById, map.mapId, map.wrapX, value), map.mapId, message("status.wrapUpdated"), "geometry");
  }

  function setBackground(name: string, mimeType: string, dataUrl: string): void {
    const asset = { name, mimeType, dataUrl };
    const after = snapshotVisualLayers(activeMap.value.visualLayers);
    const imageLayer = after.find((layer) => layer.kind === "image");
    if (imageLayer?.kind === "image") {
      imageLayer.name = name;
      imageLayer.asset = asset;
      imageLayer.visible = true;
    } else {
      after.unshift({
        id: createUid("image-layer"),
        kind: "image",
        name,
        visible: true,
        opacity: 1,
        asset
      });
    }
    commitVisualLayers(after, message("history.replaceBackground"), message("status.backgroundLoaded"));
  }


  function setOceanTexture(asset?: SourceAsset): void {
    const mapId = activeMap.value.mapId;
    commitMapCommand(
      createSourceAssetCommand(mapById, mapId, "oceanTexture", activeMap.value.oceanTexture, asset, message(asset ? "history.replaceOceanTexture" : "history.restoreOceanTexture")),
      mapId,
      message(asset ? "status.oceanTextureReplaced" : "status.oceanTextureRestored"),
      "appearance"
    );
  }

  function addTextureLibraryEntry(kind: "land" | "sea", asset: SourceAsset, enable = true): string {
    asset = { ...asset, textureSampling: asset.textureSampling ?? "stretch" };
    const map = activeMap.value;
    const before = cloneTextureLibrary(map.textureLibrary ?? []);
    const entry = {
      id: createUid("texture"),
      kind,
      enabled: enable,
      name: asset.name,
      mimeType: asset.mimeType,
      dataUrl: asset.dataUrl,
      textureSampling: asset.textureSampling!,
      ...(asset.blob ? { blob: asset.blob } : {})
    };
    const after = [...before, entry];
    if (enable) {
      for (const item of after) {
        if (item.kind === kind && item.id !== entry.id) item.enabled = false;
      }
    }
    commitTextureLibrary(before, after, message("history.addTextureLibrary"), message("status.textureLibraryAdded", { name: asset.name }));
    if (enable) {
      if (kind === "land") setAreaTexture(asset);
      else setOceanTexture(asset);
    }
    return entry.id;
  }

  function setTextureLibraryEntryEnabled(id: string, enabled: boolean): void {
    const map = activeMap.value;
    const before = cloneTextureLibrary(map.textureLibrary ?? []);
    const after = cloneTextureLibrary(before);
    const target = after.find((item) => item.id === id);
    if (!target) return;
    target.enabled = enabled;
    if (enabled) {
      for (const item of after) {
        if (item.kind === target.kind && item.id !== id) item.enabled = false;
      }
    }
    commitTextureLibrary(before, after, message("history.toggleTextureLibrary"), message(enabled ? "status.textureLibraryEnabled" : "status.textureLibraryDisabled", { name: target.name }));
    if (enabled) {
      const asset = textureEntryAsset(target);
      if (target.kind === "land") setAreaTexture(asset);
      else setOceanTexture(asset);
    } else if (target.kind === "land") {
      const active = after.find((item) => item.kind === "land" && item.enabled);
      setAreaTexture(active ? textureEntryAsset(active) : undefined);
    } else {
      const active = after.find((item) => item.kind === "sea" && item.enabled);
      setOceanTexture(active ? textureEntryAsset(active) : undefined);
    }
  }

  function setTextureSampling(kind: "land" | "sea", sampling: "stretch" | "source" | "features"): void {
    const map = activeMap.value;
    const key = kind === "land" ? "areaTexture" : "oceanTexture";
    const asset = map[key];
    if (!asset || (asset.textureSampling ?? "features") === sampling) return;
    const before = { asset: { ...asset }, library: cloneTextureLibrary(map.textureLibrary ?? []) };
    const after = { asset: { ...asset, textureSampling: sampling }, library: before.library.map(entry =>
      entry.kind === kind && entry.enabled ? { ...entry, textureSampling: sampling } : entry) };
    commitMapCommand(new ValueChangeCommand(message("history.textureSampling"), before, after, value => {
      const target = mapById(map.mapId);
      if (!target) return;
      target[key] = { ...value.asset };
      if (value.library.length) target.textureLibrary = cloneTextureLibrary(value.library);
      else delete target.textureLibrary;
    }, undefined, 800, value => ({ asset: { ...value.asset }, library: cloneTextureLibrary(value.library) }),
    value => 256 + estimateTextureLibraryMemory(value.library)), map.mapId, message("status.textureSamplingChanged"), "appearance");
  }

  function removeTextureLibraryEntry(id: string): void {
    const map = activeMap.value;
    const before = cloneTextureLibrary(map.textureLibrary ?? []);
    const target = before.find((item) => item.id === id);
    if (!target) return;
    const after = before.filter((item) => item.id !== id);
    commitTextureLibrary(before, after, message("history.removeTextureLibrary"), message("status.textureLibraryRemoved", { name: target.name }));
    if (target.enabled) {
      if (target.kind === "land") setAreaTexture();
      else setOceanTexture();
    }
  }

  function commitTextureLibrary(
    before: TextureLibraryEntry[],
    after: TextureLibraryEntry[],
    label: MessageDescriptor | string,
    statusMessage: MessageDescriptor | string
  ): void {
    const map = activeMap.value;
    commitMapCommand(new ValueChangeCommand(label, before, after, (value) => {
      const target = mapById(map.mapId);
      if (!target) return;
      if (!value.length) delete target.textureLibrary;
      else target.textureLibrary = cloneTextureLibrary(value);
    }, undefined, 800, cloneTextureLibrary, estimateTextureLibraryMemory), map.mapId, statusMessage, "appearance");
  }

  function setAreaTexture(asset?: SourceAsset): void {
    const mapId = activeMap.value.mapId;
    commitMapCommand(
      createSourceAssetCommand(mapById, mapId, "areaTexture", activeMap.value.areaTexture, asset, message(asset ? "history.replaceTexture" : "history.restoreTexture")),
      mapId,
      message(asset ? "status.textureReplaced" : "status.textureRestored"),
      "appearance"
    );
  }

  function undo(): void {
    if (pendingRasterEditCount.value) { void rasterEditTail.then(() => undo()); return; }
    clearAreaEffectPreview();
    const label = activeHistory.value.undoLabel;
    const command = activeHistory.value.undoCommand;
    if (activeHistory.value.undo()) {
      if (command && rasterLineworkCommands.has(command)) lineworkRevision.value++;
      if (
        command instanceof RasterPatchCommand ||
        command instanceof AreaRemovalCommand ||
        command instanceof TerrainDivisionMergeCommand ||
        command instanceof PreparedVisualLayerTerrainDivisionMergeCommand ||
        command instanceof PreparedLineworkGenerationCommand ||
        command instanceof PreparedMapContentAreaSplitCommand
      ) {
        setSelection(selection.value
          .map((id) => command.resolveAreaIdAfterUndo(id))
          .filter((id): id is number => id !== null));
        remapPendingBrushTargets(toRaw(activeMap.value), id => command.resolveAreaIdAfterUndo(id));
      } else if (selection.value.some((id) => !activeMap.value.areas[id])) {
        setSelection(selection.value);
      }
      historyRevision.value += 1;
      touch(
        label ? message("status.undoneAction", { action: resolveMessage(label) }) : message("status.undone"),
        command && commandScopes.has(command)
          ? commandScopes.get(command)!
          : command && topologyOnlyCommands.has(command)
          ? "topology"
          : command && geometryOnlyCommands.has(command)
            ? "geometry"
          : command instanceof LineworkLayerPresenceCommand || command instanceof LineworkStrokePresenceCommand
            ? "linework"
          : command instanceof PaintStrokePresenceCommand
            ? "paint"
          : "all"
      );
      if (command instanceof LineworkLayerPresenceCommand && command.presentAfterUndo) {
        activeVisualLayerId.value = command.layerId;
      } else if (!activeMap.value.visualLayers.some((layer) => layer.id === activeVisualLayerId.value)) {
        selectDefaultVisualLayer();
      }
      normalizeObjectSelection();
    }
  }

  function redo(): void {
    if (pendingRasterEditCount.value) { void rasterEditTail.then(() => redo()); return; }
    clearAreaEffectPreview();
    const label = activeHistory.value.redoLabel;
    const command = activeHistory.value.redoCommand;
    if (activeHistory.value.redo()) {
      if (command && rasterLineworkCommands.has(command)) lineworkRevision.value++;
      if (
        command instanceof RasterPatchCommand ||
        command instanceof AreaRemovalCommand ||
        command instanceof TerrainDivisionMergeCommand ||
        command instanceof PreparedVisualLayerTerrainDivisionMergeCommand ||
        command instanceof PreparedLineworkGenerationCommand ||
        command instanceof PreparedMapContentAreaSplitCommand
      ) {
        setSelection(selection.value
          .map((id) => command.resolveAreaId(id))
          .filter((id): id is number => id !== null));
        remapPendingBrushTargets(toRaw(activeMap.value), id => command.resolveAreaId(id));
      }
      historyRevision.value += 1;
      touch(
        label ? message("status.redoneAction", { action: resolveMessage(label) }) : message("status.redone"),
        command && commandScopes.has(command)
          ? commandScopes.get(command)!
          : command && topologyOnlyCommands.has(command)
          ? "topology"
          : command && geometryOnlyCommands.has(command)
            ? "geometry"
          : command instanceof LineworkLayerPresenceCommand || command instanceof LineworkStrokePresenceCommand
            ? "linework"
          : command instanceof PaintStrokePresenceCommand
            ? "paint"
          : "all"
      );
      if (command instanceof LineworkLayerPresenceCommand && command.presentAfterExecute) {
        activeVisualLayerId.value = command.layerId;
      } else if (!activeMap.value.visualLayers.some((layer) => layer.id === activeVisualLayerId.value)) {
        selectDefaultVisualLayer();
      }
      normalizeObjectSelection();
    }
  }

  function requestFit(): void {
    fitRequest.value += 1;
  }

  return {
    project,
    pauseProjectValidation,
    regionSelectionActive,
    mapTransformTask,
    beginRegionSelection,
    runMapTransform,
    waitForMapTransform,
    cancelMapTransform,
    revision,
    surfaceRevision,
    terrainRevision,
    boundaryRevision,
    geometryRevision,
    lineworkRevision,
    geometryDirtyRegion,
    geometryDisplayReady,
    mapDisplayFailure,
    terrainFillPreview,
    linkTargetPreview,
    previewLinkTarget,
    appearanceRevision,
    paintRevision,
    effectsRevision,
    effectPreviewRevision,
    selectionRevision,
    selection,
    showAllAreaIds,
    selectedAreas,
    effectTargetIds,
    areaEffectPreview,
    activeAreaId,
    activeMap,
    activeVisualLayerId,
    activeVisualLayer,
    activeTool,
    brushSize,
    brushSizeMaximum,
    brushShape,
    eraseMode,
    lineworkSnapMode,
    brushTerrain,
    paintBrushMode,
    paintBoundaryPlacement,
    paintBrushSize,
    paintColor,
    paintOpacity,
    paintHardness,
    paintSpacing,
    paintDensity,
    paintScatter,
    paintFalloff,
    paintFlow,
    paintIntensity,
    paintIconAssetId,
    paintIconRotation,
    paintIconRotationMode,
    paintIconSizeJitter,
    paintIconAngleJitter,
    paintIconTintMode,
    paintMagnetic,
    effectScope,
    activeAnnotationAssetId,
    ...mapObjectStore,
    propertyTab,
    status,
    toolNotice,
    issues,
    activeHistory,
    canUndo,
    canRedo,
    fitRequest,
    leftPanelOpen,
    rightPanelOpen,
    setProject,
    compatibilityUpgrading,
    upgradeProjectCompatibility,
    waitForCompatibilityUpgrade,
    setProjectName,
    suggestMapId,
    addMap,
    renameMap,
    replaceActiveMap,
    replaceActiveMapAsync,
    duplicateActiveMap,
    removeMap,
    removeActiveMap,
    activateMap,
    setSelection,
    toggleSelection,
    patchSelectedAreas,
    assignAreaEconomy,
    economyTerrain,
    setEconomyTerrain,
    setSelectedAreaTerrain,
    acceptNativeArtworkStyle,
    restoreNativeTerrainAppearance,
    patchAreaEconomy,
    resetSelectedAreaColor,
    applyAreaEffects,
    previewAreaEffect,
    commitAreaEffectPreview,
    clearAreaEffectPreview,
    patchSelectedAreaEffect,
    patchAreaEffect,
    patchAreaEffects,
    applyRasterChanges,
    enqueueRasterEdit,
    pendingRasterEditCount,
    failedRasterEdit,
    resolveFailedRasterEdit,
    resizeSelection,
    removeArea,
    resolveBoundaryMergeTarget,
    retargetBoundaryMerge,
    mergeBoundaryTarget,
    mergeBoundaryTargetInWorker,
    mergeBoundaryAt,
    removeTerrainDivisions,
    mergeSmallAreas,
    markGeometryDisplayReady,
    waitForGeometryDisplayReady,
    captureMapDisplayTarget,
    markMapDisplayReady,
    reportMapDisplayFailure,
    waitForMapDisplayReady,
    eraseAt,
    adjustBrushSize,
        splitArea,
    drawLinework,
    enterQuickLinework,
    applyLineworkGeneration,
    fillAreaAt,
    setBlockedEdge,
    setAreaLink,
    setAreaMovementCost,
    setAreaEntryCost,
    setSelectionEdgesBlocked,
    toggleLayer,
    selectVisualLayer,
    addLineworkLayer,
    addPaintLayer,
    addImageLayer,
    canvasEditRequest,
    beginImageTransform,
    beginMapCrop,
    setImageLayerBounds,
    setImageLayerTexture,
    createPaintDraft,
    drawPaintStroke,
    setPaintColor,
    removeVisualLayer,
    moveVisualLayer,
    toggleVisualLayerVisibility,
    setVisualLayerOpacity,
    renameVisualLayer,
    mergeAnnotationAssets,
    removeAnnotationAsset,
    mergeAnnotationsIntoPaint,
    patchMapStyle,
    setWrapX,
    setBackground,
    setAreaTexture,
    setOceanTexture,
    addTextureLibraryEntry,
    setTextureSampling,
    setTextureLibraryEntryEnabled,
    removeTextureLibraryEntry,
    undo,
    redo,
    requestFit,
    reportToolFailure,
    touch
  };
});

function createMergedVectorTopologyLayers(
  map: MapDocument,
  survivorId: number,
  removedId: number
): MapVisualLayer[] {
  const remappedLayers = remapMapVectorTopology(
    map.visualLayers,
    (areaId) => areaId === removedId ? survivorId : areaId
  );
  const mapLayer = mapContentLayer(map);
  if (!mapLayer) return remappedLayers;
  const hasSurvivorShape = mapLayer.vectorAreaShapes.some((shape) => shape.areaId === survivorId);
  const hasRemovedShape = mapLayer.vectorAreaShapes.some((shape) => shape.areaId === removedId);
  if (hasSurvivorShape !== hasRemovedShape) {
    return removeLocalMapVectorTopology(remappedLayers, [survivorId]);
  }
  return hasSurvivorShape
    ? reconcileLocalMapVectorBoundaries(remappedLayers, [survivorId])
    : remappedLayers;
}

function reconcileLocalMapVectorBoundaries(
  layers: readonly MapVisualLayer[],
  seedAreaIds: Iterable<number>
): MapVisualLayer[] {
  const mapLayer = layers.find((layer) => layer.kind === "map");
  if (!mapLayer) return [...layers];
  const seeds = new Set([...seedAreaIds].filter((areaId) => areaId >= 0));
  const localAreaIds = new Set(seeds);
  for (const boundary of mapLayer.vectorBoundaries) {
    if (!seeds.has(boundary.areaA) && !seeds.has(boundary.areaB)) continue;
    if (boundary.areaA >= 0) localAreaIds.add(boundary.areaA);
    if (boundary.areaB >= 0) localAreaIds.add(boundary.areaB);
  }
  const localBoundaries = mapLayer.vectorBoundaries.filter((boundary) =>
    localAreaIds.has(boundary.areaA) || localAreaIds.has(boundary.areaB)
  );
  if (localBoundaries.length === 0) return [...layers];
  for (const boundary of localBoundaries) {
    if (boundary.areaA >= 0) localAreaIds.add(boundary.areaA);
    if (boundary.areaB >= 0) localAreaIds.add(boundary.areaB);
  }
  const localLayer = {
    ...mapLayer,
    vectorBoundaries: localBoundaries,
    vectorAreaShapes: mapLayer.vectorAreaShapes.filter((shape) => localAreaIds.has(shape.areaId))
  };
  const reconciledLayer = reconcileMapVectorBoundaries([localLayer])[0];
  if (!reconciledLayer || reconciledLayer.kind !== "map") return [...layers];
  const localBoundaryIds = new Set(localBoundaries.map((boundary) => boundary.id));
  let inserted = false;
  const vectorBoundaries = mapLayer.vectorBoundaries.flatMap((boundary) => {
    if (!localBoundaryIds.has(boundary.id)) return [boundary];
    if (inserted) return [];
    inserted = true;
    return reconciledLayer.vectorBoundaries;
  });
  return layers.map((layer) => layer === mapLayer ? { ...mapLayer, vectorBoundaries } : layer);
}

function removeLocalMapVectorTopology(
  layers: readonly MapVisualLayer[],
  affectedAreaIds: Iterable<number>
): MapVisualLayer[] {
  const affected = new Set([...affectedAreaIds].filter((areaId) => areaId >= 0));
  const seeds = new Set(affected);
  const mapLayer = layers.find((layer) => layer.kind === "map");
  for (const boundary of mapLayer?.vectorBoundaries ?? []) {
    if (!seeds.has(boundary.areaA) && !seeds.has(boundary.areaB)) continue;
    if (boundary.areaA >= 0) affected.add(boundary.areaA);
    if (boundary.areaB >= 0) affected.add(boundary.areaB);
  }
  return removeMapVectorTopologyForAreas(layers, affected);
}

function rasterChangesTerrainGeometry(
  map: MapDocument,
  changes: readonly RasterChange[],
  targetStyle?: RasterAreaStyle | readonly RasterAreaStyle[]
): boolean {
  const targetStyles = targetStyle === undefined
    ? []
    : "areaId" in targetStyle ? [targetStyle] : [...targetStyle];
  const targetTerrain = new Map(targetStyles.map((style) => [style.areaId, style.terrain]));
  for (const style of targetStyles) {
    const current = map.areas[style.areaId];
    if (current && current.terrain !== style.terrain) return true;
  }
  for (const change of changes) {
    const beforeTerrain = map.areas[change.before]?.terrain;
    const afterTerrain = targetTerrain.get(change.after) ?? map.areas[change.after]?.terrain;
    if (!beforeTerrain || !afterTerrain || beforeTerrain !== afterTerrain) return true;
  }
  return false;
}
