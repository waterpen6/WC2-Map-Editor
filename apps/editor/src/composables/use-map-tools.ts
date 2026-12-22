import { computed, nextTick, onMounted, onScopeDispose, ref, shallowRef, watch, type Ref } from "vue";
import {
  areaAtPoint,
  areaDisplayColor,
  findBoundaryAtPoint,
  paintStrokeBounds,
  PackedRTree,
  type BrushShape,
  type EraserMode,
  type LineworkSnapMode,
  type LineworkStroke,
  type MapDocument,
  type PaintStroke,
  type Point,
  type RasterAreaStyle,
  type RasterChange,
  type Rect,
  type TerrainType,
  type ToolMode
} from "@wc2/domain";
import { message, t } from "@wc2/i18n";
import { annotationContainsPoint, mapLabelContainsPoint } from "@wc2/render-primitives";
import { useEditorStore } from "../stores/editor";
import { useSmallAreaMergeStore } from "../stores/small-area-merge";
import type { AnnotationPositionState } from "../stores/map-object-editor";
import { lassoAreaIds } from "./lasso-selection";
import { BrushStrokeAccumulator, createBrushTarget } from "../render/brush-stroke-accumulator";
import type { RasterPreviewSnapshot } from '../render/raster-preview-cache';
import {
  createBoundaryHighlight,
  type BoundaryHighlight
} from "../render/boundary-highlight";
import {
  BoundarySnapIndex,
  boundarySnapTolerance,
  projectPointToBoundarySegment,
  type BoundarySnap,
  type BoundarySnapKind
} from "../render/boundary-snap-index";
import type { PreparedBoundaryGeometry } from "../render/boundary-instance-geometry";
import {
  objectResizeHandleAt,
  resizedObjectScale,
  selectedObjectGeometry,
  type ObjectResizeHandle,
  type ObjectSelectionGeometry
} from "../render/object-selection-geometry";

interface MapToolOptions {
  host: Ref<HTMLDivElement | null>;
  canvas: Ref<HTMLCanvasElement | null>;
  map: Readonly<Ref<MapDocument>>;
  activeTool: Ref<ToolMode>;
  activeAreaId: Ref<number | null>;
  brushSize: Ref<number>;
  brushShape: Ref<BrushShape>;
  brushTerrain: Ref<TerrainType>;
  eraseMode: Ref<EraserMode>;
  lineworkSnapMode: Ref<LineworkSnapMode>;
  paintMagnetic: Ref<boolean>;
  revision: Ref<number>;
  geometryRevision: Ref<number>;
  lineworkRevision: Ref<number>;
  preparedBoundaryGeometry: Readonly<Ref<PreparedBoundaryGeometry | null>>;
  zoom: Ref<number>;
  pan: Ref<Point>;
  screenPoint: (event: PointerEvent | WheelEvent) => Point;
  screenToMap: (point: Point) => Point;
  scheduleDraw: () => void;
  sampleColor?: (screen: Point) => string | null;
  editAreaEconomy?: (screen: Point, mapPoint: Point) => void;
  offerQuickLinework?: (points: readonly Point[]) => void;
  chooseTerrainBoundaryMerge?: () => Promise<TerrainType | null>;
}

export interface InteractiveMapObject {
  kind: "label" | "annotation";
  id: string;
  position: Point;
}

const FREE_LINEWORK_SNAP_KINDS = new Set<BoundarySnapKind>(["coast", "frame", "linework"]);
const MAGNETIC_LINEWORK_SNAP_KINDS = new Set<BoundarySnapKind>([
  "coast",
  "land",
  "sea",
  "frame",
  "linework"
]);
const PAINT_SNAP_KINDS = new Set<BoundarySnapKind>([
  "coast",
  "land",
  "sea",
  "frame",
  "linework"
]);
const BRUSH_PREVIEW_DELTA_LIMIT = 16_384;
const BRUSH_POINTER_UP_BUDGET_MS = 6;

interface PendingCut {
  id: number;
  mapUid: string;
  points: Point[];
  state: "queued" | "committed";
  committedGeometryRevision?: number;
}

export function useMapTools(options: MapToolOptions) {
  const store = useEditorStore();
  const hoverMapPoint = shallowRef<Point | null>(null);
  const fillHoverAreaId = ref<number | null>(null);
  const hoverBoundaryHighlight = shallowRef<BoundaryHighlight | null>(null);
  const pendingBoundaryHighlight = shallowRef<BoundaryHighlight | null>(null);
  const boundaryHighlight = computed(() => pendingBoundaryHighlight.value ?? hoverBoundaryHighlight.value);
  const cutPath = shallowRef<Point[] | null>(null);
  const cutPaths = shallowRef<readonly Point[][]>([]);
  const cutSnapPoint = shallowRef<Point | null>(null);
  const paintDraft = shallowRef<PaintStroke | null>(null);
  const paintSnapPoint = shallowRef<Point | null>(null);
  const paintSnapSource = shallowRef<Point | null>(null);
  const paintEyedropperActive = ref(false);
  const selectionRect = shallowRef<Rect | null>(null);
  const selectionPath = shallowRef<Point[] | null>(null);
  let lassoDragged = false;
  const labelPlacement = shallowRef<{ position: Point } | null>(null);
  const objectResizeCursor = ref<string | null>(null);
  const areaMergePending = ref(false);
  const interactionActive = ref(false);
  const viewportPanActive = ref(false);
  const previewSession = ref(0);
  const spacePressed = ref(false);
  const ctrlPressed = ref(false);
  const altPressed = ref(false);
  const stroke = new BrushStrokeAccumulator();
  const pendingRasterPreviews = shallowRef<RasterPreviewSnapshot[]>([]);
  let rasterPreviewId = 0;
  let pointerId: number | null = null;
  let pointerStart: Point | null = null;
  let lastPointer: Point | null = null;
  let lastHoverScreen: Point | null = null;
  let lastBrushPoint: Point | null = null;
  let lineworkEraseActive = false;
  let lineworkEraseSession = 0;
  let lastLineworkErasePoint: Point | null = null;
  let panning = false;
  let panCandidate = false;
  let boxSelecting = false;
  let selectionStart: Point | null = null;
  let strokeTarget = -1;
  let strokeStartPoint: Point | null = null;
  let strokeTerrain = options.brushTerrain.value;
  let strokeTargetStyle: RasterAreaStyle | undefined;
  let brushCommitPending = false;
  let rasterStrokeKind: "brush" | "free-erase" | null = null;
  let committedPreviewRevision: number | null = null;
  let committedPreviewStyle: RasterAreaStyle | undefined;
  let currentCutSnap: BoundarySnap | null = null;
  let currentPaintSnap: BoundarySnap | null = null;
  let paintDraftEndSnap: BoundarySnap | null = null;
  let lastPaintAnchor: Point | null = null;
  let lastPaintAnchorSnap: BoundarySnap | null = null;
  let paintDrawing = false;
  let cutStartSnap: BoundarySnap | null = null;
  let previousLineworkSnap: BoundarySnap | null = null;
  let boundarySnapSource: PreparedBoundaryGeometry | null = null;
  let boundarySnapMapUid = "";
  let boundarySnapRevision = -1;
  let boundarySnapLineworkRevision = -1;
  let boundarySnapLineworkKey = "";
  let boundarySnapIndex: BoundarySnapIndex | null = null;
  let boundarySnapPrewarmTimer: ReturnType<typeof setTimeout> | undefined;
  const pendingBrushPoints: Point[] = [];
  const pendingCuts: PendingCut[] = [];
  let cutSerial = 0;
  let areaMergeRequestSerial = 0;
  let areaMergeInteractionPending = false;
  let pendingAreaMergeMapUid = "";
  let pendingAreaMergeRevision: number | null = null;
  let hoverBoundaryMapUid = "";
  let hoverBoundaryRevision = -1;
  let areaIndexKey = "";
  let areaIndex = new PackedRTree<number>([]);
  let objectDrag: {
    kind: "label" | "annotation";
    id: string;
    previewId: string | null;
    startPointer: Point;
    startPosition: Point;
    duplicate: boolean;
    moved: boolean;
  } | null = null;
  let annotationGroupDrag: {
    groupId: string;
    startPointer: Point;
    before: AnnotationPositionState[];
    after: AnnotationPositionState[];
    moved: boolean;
  } | null = null;
  let objectResize: {
    geometry: ObjectSelectionGeometry;
    handle: ObjectResizeHandle;
    moved: boolean;
    point: Point;
    shift: boolean;
  } | null = null;
  let objectSelectionConsumed = false;

  function previewChanges(): Iterable<RasterChange> {
    return stroke.values();
  }

  function previewChangeCount(): number {
    return stroke.size();
  }

  function consumePreviewDelta(): RasterChange[] {
    return stroke.consumeDelta();
  }

  function previewStyle(): RasterAreaStyle | undefined {
    return strokeTargetStyle ?? committedPreviewStyle;
  }

  function collectStroke(point: Point): void {
    stroke.queue(
      options.map.value,
      point.x,
      point.y,
      options.brushSize.value / 2,
      strokeTarget,
      options.brushShape.value
    );
  }

  function collectStrokeLine(point: Point): void {
    attachProvisionalStroke(point);
    const start = lastBrushPoint ?? point;
    stroke.queueLine(
      options.map.value,
      start.x,
      start.y,
      point.x,
      point.y,
      options.brushSize.value / 2,
      strokeTarget,
      options.brushShape.value
    );
    lastBrushPoint = point;
  }

  function attachProvisionalStroke(point: Point): void {
    if (!strokeTargetStyle) return;
    const map = options.map.value;
    const target = createBrushTarget(
      map,
      point.x,
      point.y,
      options.brushSize.value / 2,
      options.brushShape.value,
      options.brushTerrain.value,
      options.activeAreaId.value
    );
    if (!target || target.style || target.areaId === strokeTarget) return;
    retargetProvisionalStroke(target.areaId);
  }

  function attachProvisionalStrokeToSweptArea(): void {
    if (!strokeTargetStyle) return;
    const targetAreaId = stroke.resolveTouchedArea(
      options.map.value,
      options.brushTerrain.value,
      options.activeAreaId.value
    );
    if (targetAreaId >= 0) retargetProvisionalStroke(targetAreaId);
  }

  function retargetProvisionalStroke(targetAreaId: number): void {
    if (!strokeTargetStyle || targetAreaId === strokeTarget) return;
    stroke.retarget(strokeTarget, targetAreaId);
    strokeTarget = targetAreaId;
    strokeTargetStyle = undefined;
  }

  function queueBrushPoints(points: readonly Point[]): void {
    const gridSize = options.map.value.gridSize;
    let queued = false;
    for (const point of points) {
      const previous = pendingBrushPoints.at(-1) ?? lastBrushPoint;
      if (previous && sameGridCell(previous, point, gridSize)) continue;
      const anchor = pendingBrushPoints.length > 1
        ? pendingBrushPoints.at(-2)!
        : lastBrushPoint;
      if (anchor && pendingBrushPoints.length > 0 && continuesGridDirection(anchor, previous!, point, gridSize)) {
        pendingBrushPoints[pendingBrushPoints.length - 1] = point;
      } else {
        pendingBrushPoints.push(point);
      }
      queued = true;
    }
    if (queued) options.scheduleDraw();
  }

  function flushBrushInput(timeBudgetMs = Number.POSITIVE_INFINITY): boolean {
    if (pendingBrushPoints.length === 0 && !stroke.hasPending()) {
      if (brushCommitPending) {
        brushCommitPending = false;
        const preservePreview = rasterStrokeKind === "free-erase"
          ? finishFreeErase()
          : finishBrush();
        resetPointer(preservePreview);
      }
      return false;
    }
    const startedAt = performance.now();
    let processed = 0;
    while (processed < pendingBrushPoints.length) {
      collectStrokeLine(pendingBrushPoints[processed]!);
      processed += 1;
      if (performance.now() - startedAt >= timeBudgetMs) break;
    }
    pendingBrushPoints.splice(0, processed);
    const elapsed = performance.now() - startedAt;
    const remainingBudget = Number.isFinite(timeBudgetMs)
      ? Math.max(0, timeBudgetMs - elapsed)
      : Number.POSITIVE_INFINITY;
    const availablePreviewChanges = Math.max(0, BRUSH_PREVIEW_DELTA_LIMIT - stroke.pendingDeltaCount());
    const rasterPending = availablePreviewChanges === 0
      ? stroke.hasPending()
      : stroke.flushPending(options.map.value, remainingBudget, availablePreviewChanges);
    attachProvisionalStrokeToSweptArea();
    const pending = pendingBrushPoints.length > 0 || rasterPending;
    if (brushCommitPending && !pending) {
      brushCommitPending = false;
      const preservePreview = rasterStrokeKind === "free-erase"
        ? finishFreeErase()
        : finishBrush();
      resetPointer(preservePreview);
      return false;
    }
    return pending;
  }

  function collectCutPoint(point: Point): void {
    const points = cutPath.value;
    if (!points) {
      cutPath.value = [point];
      syncCutPaths();
      return;
    }
    const previous = points.at(-1);
    if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) < 1e-3) return;
    points.push(point);
  }

  function syncCutPaths(): void {
    cutPaths.value = [
      ...pendingCuts.filter(cut => cut.mapUid === options.map.value.uid).map((cut) => cut.points),
      ...(cutPath.value ? [cutPath.value] : [])
    ];
  }

  function enqueueCut(points: readonly Point[]): void {
    const cut: PendingCut = {
      id: ++cutSerial,
      mapUid: options.map.value.uid,
      points: points.map((point) => ({ ...point })),
      state: "queued"
    };
    pendingCuts.push(cut);
    syncCutPaths();
    options.scheduleDraw();
    void store.enqueueRasterEdit({ kind: 'split', points: cut.points,
      tolerance: areaSplitSimplificationTolerance(options.map.value.gridSize, options.zoom.value) },
    () => !pendingCuts.includes(cut)).then(result => {
      if (!pendingCuts.includes(cut)) return;
      if (!result.changed) { removePendingCut(cut); return; }
      cut.state = 'committed'; cut.committedGeometryRevision = result.revision;
      syncCutPaths(); options.scheduleDraw();
    });
  }

  function removePendingCut(cut: PendingCut): void {
    const index = pendingCuts.indexOf(cut);
    if (index >= 0) pendingCuts.splice(index, 1);
    syncCutPaths();
    options.scheduleDraw();
  }

  function cancelPendingCuts(): void {
    for (let i = pendingCuts.length - 1; i >= 0; i--) {
      if (pendingCuts[i]!.mapUid === options.map.value.uid && pendingCuts[i]!.state !== 'committed') pendingCuts.splice(i, 1);
    }
    store.resolveFailedRasterEdit(false, options.map.value.uid);
    syncCutPaths();
    options.scheduleDraw();
  }

  async function mergeBoundaryAt(point: Point): Promise<void> {
    if (areaMergeInteractionPending) return;
    const map = options.map.value;
    let target = store.resolveBoundaryMergeTarget(
      point,
      boundarySnapTolerance(map.gridSize, options.zoom.value)
    );
    if (!target) return;
    const requestSerial = ++areaMergeRequestSerial;
    areaMergeInteractionPending = true;
    pendingBoundaryHighlight.value = createBoundaryHighlight(
      map,
      target.survivorId,
      target.removedId
    );
    options.scheduleDraw();
    let committed = false;
    try {
      if (!target.sameTerrain) {
        const terrain = await options.chooseTerrainBoundaryMerge?.() ?? null;
        if (requestSerial !== areaMergeRequestSerial || options.map.value !== map || !terrain) return;
        const retargeted = store.retargetBoundaryMerge(target, terrain);
        if (!retargeted) {
          store.reportToolFailure(t("status.boundaryMergeMapChanged"));
          return;
        }
        target = retargeted;
      }
      if (requestSerial !== areaMergeRequestSerial || options.map.value !== map) return;
      areaMergePending.value = true;
      await renderBeforeBoundaryMerge();
      if (requestSerial !== areaMergeRequestSerial || options.map.value !== map) return;
      await store.mergeBoundaryTargetInWorker(target);
      committed = true;
      areaMergeInteractionPending = false;
      areaMergePending.value = false;
      if (requestSerial !== areaMergeRequestSerial || options.map.value !== map) return;
      pendingAreaMergeMapUid = map.uid;
      pendingAreaMergeRevision = options.geometryRevision.value;
      options.scheduleDraw();
    } catch (error) {
      if (!(error instanceof Error && error.name === "AbortError")) {
        store.reportToolFailure(error instanceof Error ? error.message : t("error.boundaryMerge"));
      }
    } finally {
      if (requestSerial === areaMergeRequestSerial && !committed) clearPendingBoundaryMerge();
    }
  }

  async function renderBeforeBoundaryMerge(): Promise<void> {
    await nextTick();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  function clearPendingBoundaryMerge(): void {
    areaMergeInteractionPending = false;
    areaMergePending.value = false;
    pendingAreaMergeMapUid = "";
    pendingAreaMergeRevision = null;
    pendingBoundaryHighlight.value = null;
    options.scheduleDraw();
  }

  function cancelPendingBoundaryMerge(): void {
    areaMergeRequestSerial += 1;
    clearPendingBoundaryMerge();
  }

  function lineworkSnapTargets(): readonly LineworkStroke[] {
    const strokes: LineworkStroke[] = [];
    for (const layer of options.map.value.visualLayers) {
      if (layer.kind !== "linework" || !layer.visible) continue;
      strokes.push(...layer.strokes);
    }
    return strokes;
  }

  function lineworkSnapCacheKey(): string {
    const parts: string[] = [];
    for (const layer of options.map.value.visualLayers) {
      if (layer.kind !== "linework" || !layer.visible) continue;
      parts.push(`${layer.id}:${layer.strokes.length}`);
    }
    return parts.join("|");
  }

  function currentBoundarySnapIndex(): BoundarySnapIndex {
    const map = options.map.value;
    const prepared = options.preparedBoundaryGeometry.value;
    const source = prepared?.mapUid === map.uid && prepared.revision === options.geometryRevision.value
      ? prepared
      : null;
    const lineworkKey = lineworkSnapCacheKey();
    if (
      boundarySnapSource !== source ||
      boundarySnapMapUid !== map.uid ||
      boundarySnapRevision !== options.geometryRevision.value ||
      boundarySnapLineworkRevision !== options.lineworkRevision.value ||
      boundarySnapLineworkKey !== lineworkKey
    ) {
      boundarySnapSource = source;
      boundarySnapMapUid = map.uid;
      boundarySnapRevision = options.geometryRevision.value;
      boundarySnapLineworkRevision = options.lineworkRevision.value;
      boundarySnapLineworkKey = lineworkKey;
      boundarySnapIndex = new BoundarySnapIndex(map, source?.geometry ?? null, lineworkSnapTargets());
    }
    return boundarySnapIndex!;
  }

  function resolveCutSnap(point: Point, ctrlKey: boolean): BoundarySnap | null {
    const map = options.map.value;
    const kinds = options.lineworkSnapMode.value === "magnetic" || ctrlKey
      ? MAGNETIC_LINEWORK_SNAP_KINDS
      : FREE_LINEWORK_SNAP_KINDS;
    const tolerance = boundarySnapTolerance(map.gridSize, options.zoom.value);
    const rendered = currentBoundarySnapIndex().find(point, tolerance, kinds, true);
    if (rendered) return rendered;
    const topology = findBoundaryAtPoint(map, point, tolerance);
    if (!topology) return null;
    const kind = topologyBoundaryKind(map, topology.areaA, topology.areaB);
    if (!kind || !kinds.has(kind)) return null;
    return {
      point: projectPointToBoundarySegment(point, topology.segment.start, topology.segment.end),
      distance: topology.distance,
      kind
    };
  }

  function resolvePaintSnap(point: Point, ctrlKey: boolean): BoundarySnap | null {
    const magnetic = options.paintMagnetic.value !== ctrlKey;
    if (!magnetic) return null;
    const tolerance = boundarySnapTolerance(options.map.value.gridSize, options.zoom.value);
    return currentBoundarySnapIndex().find(point, tolerance, PAINT_SNAP_KINDS);
  }

  function assignPaintSnap(next: BoundarySnap | null, source: Point | null): boolean {
    currentPaintSnap = next;
    const point = next?.point ?? null;
    const changed = !samePoint(point, paintSnapPoint.value) || !samePoint(source, paintSnapSource.value);
    if (!changed) return false;
    paintSnapPoint.value = point;
    paintSnapSource.value = source ? { ...source } : null;
    return true;
  }

  function resolvePaintPoint(point: Point, ctrlKey: boolean, snap = resolvePaintSnap(point, ctrlKey)): Point {
    assignPaintSnap(snap, snap ? point : null);
    const resolved = snap?.point ?? point;
    const map = options.map.value;
    return {
      x: Math.max(0, Math.min(map.width, resolved.x)),
      y: Math.max(0, Math.min(map.height, resolved.y))
    };
  }

  function ensurePaintLayer(): boolean {
    const selected = store.activeVisualLayer;
    if (selected?.kind === "paint") return true;
    const existing = [...options.map.value.visualLayers]
      .reverse()
      .find((layer) => layer.kind === "paint");
    if (existing) {
      store.selectVisualLayer(existing.id);
      return true;
    }
    if (store.paintBrushMode === "erase") {
      return false;
    }
    return store.addPaintLayer() !== null;
  }

  function beginPaint(point: Point, ctrlKey: boolean, straight: boolean): "drawing" | "committed" | "failed" {
    const map = options.map.value;
    if (point.x < 0 || point.y < 0 || point.x > map.width || point.y > map.height) return "failed";
    if (!ensurePaintLayer()) return "failed";
    const resolved = resolvePaintPoint(point, ctrlKey);
    const endpointSnap = currentPaintSnap;
    if (straight && lastPaintAnchor) {
      let points: Point[] | null = null;
      if (lastPaintAnchorSnap && endpointSnap) {
        points = currentBoundarySnapIndex().trace(lastPaintAnchorSnap, endpointSnap, PAINT_SNAP_KINDS);
      }
      points ??= [{ ...lastPaintAnchor }, { ...resolved }];
      const stroke = store.createPaintDraft(points);
      if (!stroke || !store.drawPaintStroke(stroke)) return "failed";
      lastPaintAnchor = { ...resolved };
      lastPaintAnchorSnap = endpointSnap;
      paintDraft.value = null;
      paintDrawing = false;
      options.scheduleDraw();
      return "committed";
    }
    const stroke = store.createPaintDraft([resolved]);
    if (!stroke) return "failed";
    paintDraft.value = stroke;
    paintDraftEndSnap = endpointSnap;
    paintDrawing = true;
    options.scheduleDraw();
    return "drawing";
  }

  function appendPaintPoint(point: Point, ctrlKey: boolean, snap?: BoundarySnap | null): void {
    const draft = paintDraft.value;
    if (!paintDrawing || !draft) return;
    const resolved = resolvePaintPoint(point, ctrlKey, snap);
    paintDraftEndSnap = currentPaintSnap;
    const previous = draft.points.at(-1);
    if (previous && Math.hypot(previous.x - resolved.x, previous.y - resolved.y) < Math.max(0.2, draft.size * 0.01)) return;
    if (draft.points.length >= 20_000) return;
    const nextPoint = { ...resolved };
    const pointBounds = paintStrokeBounds(
      [nextPoint],
      draft.size,
      draft.scatter,
      draft.mode === "icon" ? draft.iconSizeJitter : 0
    );
    draft.points.push(nextPoint);
    paintDraft.value = {
      ...draft,
      bounds: unionRects(draft.bounds, pointBounds)
    };
    options.scheduleDraw();
  }

  function commitPaintDraft(): void {
    const draft = paintDraft.value;
    if (draft && store.drawPaintStroke(draft)) {
      lastPaintAnchor = { ...draft.points.at(-1)! };
      lastPaintAnchorSnap = paintDraftEndSnap;
    }
    paintDraft.value = null;
    paintDraftEndSnap = null;
    paintDrawing = false;
    options.scheduleDraw();
  }

  function samplePaintColor(screen: Point): void {
    const color = options.sampleColor?.(screen) ?? null;
    if (color) store.setPaintColor(color, true);
  }

  function topologyBoundaryKind(
    map: MapDocument,
    areaA: number,
    areaB: number
  ): Extract<BoundarySnapKind, "coast" | "land" | "sea"> | null {
    const terrainA = map.areas[areaA]?.terrain;
    const terrainB = map.areas[areaB]?.terrain;
    if (!terrainA || !terrainB) return null;
    if (terrainA !== terrainB) return "coast";
    return terrainA;
  }

  function collectLineworkPoint(point: Point, ctrlKey: boolean): void {
    if (options.lineworkSnapMode.value !== 'magnetic' && !ctrlKey) {
      collectCutPoint(point);
      previousLineworkSnap = null;
      return;
    }
    const snap = resolveCutSnap(point, ctrlKey);
    const previous = cutPath.value?.at(-1);
    const traced = previous ? currentBoundarySnapIndex().connectLinework(previous, previousLineworkSnap,
      snap?.point ?? point, snap, boundarySnapTolerance(options.map.value.gridSize, options.zoom.value)) : null;
    
    
    if (traced) for (const sample of traced.slice(1)) collectCutPoint(sample);
    else collectCutPoint(snap?.point ?? point);
    previousLineworkSnap = snap;
    assignCutSnap(snap);
  }

  function assignCutSnap(next: BoundarySnap | null): boolean {
    currentCutSnap = next;
    const point = next?.point ?? null;
    if (samePoint(point, cutSnapPoint.value)) return false;
    cutSnapPoint.value = point;
    return true;
  }

  function resolveExpandTarget(point: Point): ReturnType<typeof createBrushTarget> {
    const map = options.map.value;
    return createBrushTarget(
      map,
      point.x,
      point.y,
      options.brushSize.value / 2,
      options.brushShape.value,
      options.brushTerrain.value,
      options.activeAreaId.value
    );
  }

  function beginBrush(point: Point): boolean {
    committedPreviewRevision = null;
    committedPreviewStyle = undefined;
    previewSession.value += 1;
    strokeTerrain = options.brushTerrain.value;
    stroke.begin(options.map.value, strokeTerrain, false);
    lastBrushPoint = point;
    const target = resolveExpandTarget(point);
    if (!target) {
      store.reportToolFailure(t("error.areaCapacity"));
      return false;
    }
    strokeTarget = target.areaId;
    strokeTargetStyle = target.style;
    rasterStrokeKind = "brush";
    collectStroke(point);
    options.scheduleDraw();
    return true;
  }

  function beginFreeErase(point: Point): boolean {
    const map = options.map.value;
    const targetAreaId = areaAtPoint(map, point);
    if (targetAreaId < 0 || !map.areas[targetAreaId]) return false;
    committedPreviewRevision = null;
    committedPreviewStyle = undefined;
    previewSession.value += 1;
    stroke.begin(map);
    lastBrushPoint = point;
    strokeTarget = targetAreaId;
    strokeStartPoint = { ...point };
    strokeTargetStyle = undefined;
    rasterStrokeKind = "free-erase";
    collectStroke(point);
    options.scheduleDraw();
    return true;
  }


  function eraseLineworkPoints(points: readonly Point[]): void {
    if (!lineworkEraseActive || store.activeVisualLayer?.kind !== "linework") return;
    const radius = options.brushSize.value / 2;
    const mergeKey = `linework-erase:${options.map.value.mapId}:${lineworkEraseSession}`;
    const spacing = Math.max(1, radius * 0.45);
    let previous = lastLineworkErasePoint;
    for (const point of points) {
      if (previous) {
        const distance = Math.hypot(point.x - previous.x, point.y - previous.y);
        const steps = Math.max(1, Math.ceil(distance / spacing));
        for (let step = 1; step <= steps; step += 1) {
          const ratio = step / steps;
          const sample = {
            x: previous.x + (point.x - previous.x) * ratio,
            y: previous.y + (point.y - previous.y) * ratio
          };
          store.eraseAt(sample, radius, { mergeKey, quiet: true });
        }
      } else {
        store.eraseAt(point, radius, { mergeKey, quiet: true });
      }
      previous = point;
    }
    lastLineworkErasePoint = previous;
    options.scheduleDraw();
  }

  function onPointerDown(event: PointerEvent): void {
    if (!options.canvas.value || (event.button !== 0 && event.button !== 1) || pointerId !== null) return;
    if (brushCommitPending && (options.activeTool.value === "brush" || options.activeTool.value === "erase")) return;
    ctrlPressed.value = event.ctrlKey;
    altPressed.value = event.altKey;
    paintEyedropperActive.value = options.activeTool.value === "paint" && event.altKey;
    options.host.value?.focus({ preventScroll: true });
    const initialScreen = options.screenPoint(event);
    if (options.activeTool.value === "paint" && event.altKey && event.button === 0 && !spacePressed.value) {
      samplePaintColor(initialScreen);
      paintEyedropperActive.value = true;
      updateHoverPoint(initialScreen, event.ctrlKey);
      event.preventDefault();
      return;
    }
    options.canvas.value.setPointerCapture(event.pointerId);
    pointerId = event.pointerId;
    pointerStart = initialScreen;
    lastPointer = pointerStart;
    updateHoverPoint(pointerStart, event.ctrlKey);
    panning = event.button === 1 || spacePressed.value;
    viewportPanActive.value = panning;
    interactionActive.value = !panning && isDrawingTool(options.activeTool.value);
    const startMap = options.screenToMap(pointerStart);
    const canSelectObject = !store.regionSelectionActive && !panning && options.activeTool.value === "select" && event.button === 0;
    const movingGroupId = canSelectObject ? store.movingAnnotationGroupId : null;
    const geometry = canSelectObject && !movingGroupId
      ? selectedObjectGeometry(options.map.value, store.selectedLabelId, store.selectedAnnotationId)
      : null;
    const resizeHandle = geometry ? objectResizeHandleAt(geometry, startMap, options.zoom.value) : null;
    if (geometry && resizeHandle) beginObjectResize(geometry, resizeHandle.handle, startMap, event.shiftKey);
    const hit = canSelectObject && !objectResize ? interactiveObjectAt(startMap) : null;
    if (hit && event.shiftKey) {
      if (hit.kind === "label") store.selectLabel(hit.id, true);
      else store.selectAnnotation(hit.id, true);
      objectSelectionConsumed = true;
      options.scheduleDraw();
    } else if (
      hit?.kind === "annotation"
      && movingGroupId
      && annotationBelongsToGroup(hit.id, movingGroupId)
    ) {
      beginAnnotationGroupMapDrag(movingGroupId, startMap);
    } else if (hit) {
      beginObjectDrag(hit, startMap, event.ctrlKey || event.metaKey);
    }
    panCandidate = (canSelectObject || (!panning && options.activeTool.value === "economy"))
      && !event.shiftKey
      && !objectSelectionConsumed
      && !objectDrag
      && !annotationGroupDrag
      && !objectResize;
    boxSelecting = !panning
      && !panCandidate
      && !objectSelectionConsumed
      && options.activeTool.value === "select"
      && event.button === 0
      && event.shiftKey && !store.regionSelectionActive;
    if (!panning && store.regionSelectionActive && options.activeTool.value === "select" && event.button === 0) {
      selectionPath.value = [startMap];
      lassoDragged = false;
      options.scheduleDraw();
    }
    if (boxSelecting) {
      selectionStart = options.screenToMap(pointerStart);
      selectionRect.value = normalizedRect(selectionStart, selectionStart, options.map.value);
      options.scheduleDraw();
    }
    if (!panning && options.activeTool.value === "paint") {
      const result = beginPaint(startMap, event.ctrlKey, event.shiftKey);
      if (result !== "drawing") {
        if (options.canvas.value.hasPointerCapture(event.pointerId)) {
          options.canvas.value.releasePointerCapture(event.pointerId);
        }
        resetPointer();
        return;
      }
    }
    if (!panning && options.activeTool.value === "brush" && !beginBrush(options.screenToMap(pointerStart))) resetPointer();
    if (!panning && options.activeTool.value === "erase") {
      const point = options.screenToMap(pointerStart);
      if (store.activeVisualLayer?.kind === "linework") {
        lineworkEraseActive = true;
        lineworkEraseSession += 1;
        lastLineworkErasePoint = point;
        store.eraseAt(point, options.brushSize.value / 2, {
          mergeKey: `linework-erase:${options.map.value.mapId}:${lineworkEraseSession}`,
          quiet: false
        });
      } else if (store.activeVisualLayer?.kind === "map" && options.eraseMode.value === "free") {
        if (!beginFreeErase(point)) resetPointer();
      } else if (store.activeVisualLayer?.kind === "map") {
        void mergeBoundaryAt(point);
      } else {
        store.reportToolFailure(t("status.eraseLayerRequired"));
        resetPointer();
      }
    }
    if (!panning && options.activeTool.value === "linework") {
      cutStartSnap = options.lineworkSnapMode.value === 'magnetic' || event.ctrlKey ? currentCutSnap : null;
      previousLineworkSnap = cutStartSnap;
      cutPath.value = [{ ...(cutStartSnap?.point ?? startMap) }];
      syncCutPaths();
      options.scheduleDraw();
    }
  }

  function onPointerMove(event: PointerEvent): void {
    ctrlPressed.value = event.ctrlKey;
    altPressed.value = event.altKey;
    if (options.activeTool.value === "paint") paintEyedropperActive.value = event.altKey;
    const current = options.screenPoint(event);
    updateHoverPoint(current, event.ctrlKey);
    updateObjectResizeCursor(current);
    if (pointerId !== event.pointerId || !lastPointer || !pointerStart) return;
    if (annotationGroupDrag) {
      const currentMap = options.screenToMap(current);
      annotationGroupDrag.moved ||= Math.hypot(current.x - pointerStart.x, current.y - pointerStart.y) >= 2;
      if (annotationGroupDrag.moved) {
        annotationGroupDrag.after = store.previewAnnotationGroupMove(
          annotationGroupDrag.groupId,
          annotationGroupDrag.before,
          {
            x: currentMap.x - annotationGroupDrag.startPointer.x,
            y: currentMap.y - annotationGroupDrag.startPointer.y
          }
        );
        options.scheduleDraw();
      }
    } else if (objectResize) {
      const currentMap = options.screenToMap(current);
      objectResize.moved ||= Math.hypot(current.x - pointerStart.x, current.y - pointerStart.y) >= 2;
      previewObjectResize(currentMap, event.shiftKey);
      options.scheduleDraw();
    } else if (objectDrag) {
      const currentMap = options.screenToMap(current);
      const position = {
        x: objectDrag.startPosition.x + currentMap.x - objectDrag.startPointer.x,
        y: objectDrag.startPosition.y + currentMap.y - objectDrag.startPointer.y
      };
      if (event.ctrlKey && !objectDrag.duplicate) {
        objectDrag.duplicate = true;
        if (objectDrag.kind === "label") store.previewLabelPosition(objectDrag.id, objectDrag.startPosition);
        else store.previewAnnotationPosition(objectDrag.id, objectDrag.startPosition);
      }
      objectDrag.moved ||= Math.hypot(current.x - pointerStart.x, current.y - pointerStart.y) >= 2;
      if (objectDrag.moved) {
        const targetId = objectDrag.duplicate
          ? (objectDrag.previewId ??= store.beginObjectDuplicatePreview(objectDrag.kind, objectDrag.id, position))
          : objectDrag.id;
        if (!targetId) return;
        if (objectDrag.kind === "label") store.previewLabelPosition(targetId, position);
        else store.previewAnnotationPosition(targetId, position);
        options.scheduleDraw();
      }
    } else if (!panning && panCandidate && Math.hypot(current.x - pointerStart.x, current.y - pointerStart.y) >= 4) {
      panning = true;
      viewportPanActive.value = true;
      panCandidate = false;
      options.pan.value = {
        x: options.pan.value.x + current.x - pointerStart.x,
        y: options.pan.value.y + current.y - pointerStart.y
      };
      lastPointer = current;
    }
    if (selectionPath.value) {
      const samples = event.getCoalescedEvents?.();
      for (const source of samples?.length ? samples : [event]) {
        appendLassoPoint(options.screenToMap(options.screenPoint(source)));
      }
      options.scheduleDraw();
    } else if (boxSelecting && selectionStart) {
      selectionRect.value = normalizedRect(selectionStart, options.screenToMap(current), options.map.value);
      options.scheduleDraw();
    } else if (panning) {
      options.pan.value = {
        x: options.pan.value.x + current.x - lastPointer.x,
        y: options.pan.value.y + current.y - lastPointer.y
      };
    } else if (paintDrawing && options.activeTool.value === "paint") {
      const coalescedEvents = event.getCoalescedEvents?.();
      const events = coalescedEvents?.length ? coalescedEvents : [event];
      for (const source of events) {
        const point = options.screenToMap(source === event ? current : options.screenPoint(source));
        const map = options.map.value;
        const reuseHoverSnap = source === event && !paintEyedropperActive.value &&
          point.x >= 0 && point.y >= 0 && point.x < map.width && point.y < map.height;
        appendPaintPoint(point, source.ctrlKey, reuseHoverSnap ? currentPaintSnap : undefined);
      }
    } else if (
      options.activeTool.value === "brush" ||
      options.activeTool.value === "linework" ||
      options.activeTool.value === "erase" && rasterStrokeKind === "free-erase"
    ) {
      const coalescedEvents = event.getCoalescedEvents?.();
      const events = coalescedEvents?.length ? coalescedEvents : [event];
      if (options.activeTool.value === "linework") {
        for (const source of events) {
          const point = options.screenToMap(options.screenPoint(source));
          collectLineworkPoint(point, source.ctrlKey);
        }
        options.scheduleDraw();
      } else {
        queueBrushPoints(events.map((source) => options.screenToMap(options.screenPoint(source))));
      }
    } else if (lineworkEraseActive && options.activeTool.value === "erase" && store.activeVisualLayer?.kind === "linework") {
      const coalescedEvents = event.getCoalescedEvents?.();
      const events = coalescedEvents?.length ? coalescedEvents : [event];
      const points = events.map((source) => options.screenToMap(options.screenPoint(source)));
      eraseLineworkPoints(points);
    }
    lastPointer = current;
  }

  function onPointerUp(event: PointerEvent): void {
    if (pointerId !== event.pointerId || !pointerStart) return;
    ctrlPressed.value = event.ctrlKey;
    const endScreen = options.screenPoint(event);
    updateHoverPoint(endScreen, event.ctrlKey);
    const endMap = options.screenToMap(endScreen);
    const dragDistance = Math.hypot(endScreen.x - pointerStart.x, endScreen.y - pointerStart.y);
    if (annotationGroupDrag) {
      finishAnnotationGroupMapDrag(endMap);
      resetPointer();
      updateObjectResizeCursor(endScreen);
      return;
    }
    if (objectResize) {
      finishObjectResize(endMap, event.shiftKey);
      resetPointer();
      updateObjectResizeCursor(endScreen);
      return;
    }
    if (objectSelectionConsumed) {
      resetPointer();
      updateObjectResizeCursor(endScreen);
      return;
    }
    if (objectDrag) {
      finishObjectDrag(endMap);
      resetPointer();
      updateObjectResizeCursor(endScreen);
      return;
    }
    if (selectionPath.value) {
      appendLassoPoint(endMap);
      if (lassoDragged) {
        const ids = lassoAreaIds(options.map.value, selectionPath.value);
        store.setSelection(event.shiftKey ? [...store.selection, ...ids] : ids);
      } else {
        selectAt(event, endMap);
      }
      resetPointer();
      return;
    }
    if (boxSelecting && selectionRect.value && dragDistance >= 4) selectInRect(selectionRect.value);
    if (!panning && options.activeTool.value === "select" && dragDistance < 4) selectAt(event, endMap);
    if (!panning && options.activeTool.value === "economy" && dragDistance < 4) {
      const id = areaAtPoint(options.map.value, endMap);
      if (id >= 0) store.toggleSelection(id);
    }
    if (!panning && options.activeTool.value === "tax" && dragDistance < 4) options.editAreaEconomy?.(endScreen, endMap);
    if (!panning && options.activeTool.value === "label" && dragDistance < 4) beginLabelPlacement(endMap);
    if (!panning && options.activeTool.value === "annotation" && dragDistance < 4) store.addAnnotation(endMap);
    if (!panning && options.activeTool.value === "fill" && dragDistance < 4) {
      const layer = store.activeVisualLayer;
      void store.enqueueRasterEdit({ kind: 'fill', point: { ...endMap }, terrain: options.brushTerrain.value,
        ...(layer?.kind === 'linework' ? { lineworkLayerId: layer.id } : {}) });
    }
    if (!panning && options.activeTool.value === "linework") {
      collectLineworkPoint(endMap, event.ctrlKey);
      if (cutPath.value) {
        if (store.activeVisualLayer?.kind === "map") enqueueCut(cutPath.value);
        else store.drawLinework(cutPath.value);
      }
    }
    if (!panning && options.activeTool.value === "paint" && paintDrawing) {
      appendPaintPoint(endMap, event.ctrlKey);
      commitPaintDraft();
      resetPointer();
      return;
    }
    let preservePreview = false;
    if (!panning && options.activeTool.value === "brush") {
      queueBrushPoints([endMap]);
      brushCommitPending = true;
      releaseBrushPointer();
      flushBrushInput(BRUSH_POINTER_UP_BUDGET_MS);
      return;
    }
    if (!panning && options.activeTool.value === "erase" && rasterStrokeKind === "free-erase") {
      queueBrushPoints([endMap]);
      brushCommitPending = true;
      releaseBrushPointer();
      flushBrushInput(BRUSH_POINTER_UP_BUDGET_MS);
      return;
    }
    resetPointer(preservePreview);
  }

  function selectAt(event: PointerEvent, point: Point): void {
    const id = areaAtPoint(options.map.value, point);
    if (id >= 0) {
      store.regionSelectionActive || event.ctrlKey || event.metaKey || event.shiftKey ? store.toggleSelection(id) : store.setSelection([id]);
      useSmallAreaMergeStore().sampleSelection();
      if (store.propertyTab !== "topology") store.propertyTab = "area";
      store.rightPanelOpen = true;
    } else if (!event.ctrlKey && !event.metaKey) {
      store.setSelection([]);
      store.clearLabelSelection();
      store.clearAnnotationSelection();
    }
  }

  function interactiveObjectAt(point: Point): InteractiveMapObject | null {
    const map = options.map.value;
    if (map.layers.labels) {
      for (let index = map.labels.length - 1; index >= 0; index -= 1) {
        const label = map.labels[index]!;
        if (label.visible && (label.opacity ?? 1) > 0 && label.text && mapLabelContainsPoint(label, point)) {
          return { kind: "label", id: label.id, position: label.position };
        }
      }
    }
    if (map.layers.annotations) {
      for (let index = map.annotations.length - 1; index >= 0; index -= 1) {
        const annotation = map.annotations[index]!;
        if (annotation.visible && (annotation.opacity ?? 1) > 0 && annotationContainsPoint(annotation, point)) {
          return { kind: "annotation", id: annotation.id, position: annotation.position };
        }
      }
    }
    return null;
  }

  function selectInteractiveObjectAt(point: Point): InteractiveMapObject | null {
    const hit = interactiveObjectAt(point);
    if (!hit) return null;
    if (hit.kind === "label") store.selectLabel(hit.id);
    else store.selectAnnotation(hit.id);
    options.scheduleDraw();
    return hit;
  }

  function beginObjectResize(geometry: ObjectSelectionGeometry, handle: ObjectResizeHandle, point: Point, shift: boolean): void {
    objectResize = { geometry, handle, moved: false, point, shift };
    objectResizeCursor.value = resizeCursor(handle);
    if (geometry.kind === "label") store.selectLabel(geometry.id);
    else store.selectAnnotation(geometry.id);
    options.scheduleDraw();
  }

  function previewObjectResize(point: Point, shift: boolean): { scaleX: number; scaleY: number } | null {
    if (!objectResize) return null;
    objectResize.point = point;
    objectResize.shift = shift;
    const values = resizedObjectScale(objectResize.geometry, objectResize.handle, point, shift);
    if (objectResize.geometry.kind === "label") store.previewLabelScale(objectResize.geometry.id, values);
    else store.previewAnnotationScale(objectResize.geometry.id, values);
    return values;
  }

  function finishObjectResize(point: Point, shift: boolean): void {
    if (!objectResize || !objectResize.moved) return;
    const before = {
      scaleX: objectResize.geometry.scaleX,
      scaleY: objectResize.geometry.scaleY
    };
    const after = previewObjectResize(point, shift);
    if (!after) return;
    if (objectResize.geometry.kind === "label") store.commitLabelResize(objectResize.geometry.id, before, after);
    else store.commitAnnotationResize(objectResize.geometry.id, before, after);
  }

  function cancelObjectInteraction(): void {
    if (annotationGroupDrag) {
      store.previewAnnotationGroupMove(annotationGroupDrag.groupId, annotationGroupDrag.before, { x: 0, y: 0 });
      store.cancelAnnotationGroupMove();
    }
    if (objectDrag) {
      if (objectDrag.previewId) {
        store.cancelObjectDuplicatePreview(objectDrag.kind, objectDrag.previewId, objectDrag.id);
      } else if (!objectDrag.duplicate) {
        if (objectDrag.kind === "label") store.previewLabelPosition(objectDrag.id, objectDrag.startPosition);
        else store.previewAnnotationPosition(objectDrag.id, objectDrag.startPosition);
      }
    }
    if (!objectResize) return;
    const values = {
      scaleX: objectResize.geometry.scaleX,
      scaleY: objectResize.geometry.scaleY
    };
    if (objectResize.geometry.kind === "label") store.previewLabelScale(objectResize.geometry.id, values);
    else store.previewAnnotationScale(objectResize.geometry.id, values);
  }

  function annotationBelongsToGroup(annotationId: string, groupId: string): boolean {
    return options.map.value.annotations.some(
      (annotation) => annotation.id === annotationId && annotation.groupId === groupId
    );
  }

  function beginAnnotationGroupMapDrag(groupId: string, point: Point): void {
    const before = store.annotationGroupPositions(groupId);
    if (before.length === 0) {
      store.cancelAnnotationGroupMove();
      return;
    }
    annotationGroupDrag = {
      groupId,
      startPointer: { ...point },
      before,
      after: before,
      moved: false
    };
    store.selectAnnotationGroup(groupId);
    objectResizeCursor.value = "move";
    options.scheduleDraw();
  }

  function finishAnnotationGroupMapDrag(point: Point): void {
    if (!annotationGroupDrag || !annotationGroupDrag.moved) return;
    annotationGroupDrag.after = store.previewAnnotationGroupMove(
      annotationGroupDrag.groupId,
      annotationGroupDrag.before,
      {
        x: point.x - annotationGroupDrag.startPointer.x,
        y: point.y - annotationGroupDrag.startPointer.y
      }
    );
    store.commitAnnotationGroupMove(
      annotationGroupDrag.groupId,
      annotationGroupDrag.before,
      annotationGroupDrag.after
    );
  }

  function beginObjectDrag(
    hit: { kind: "label" | "annotation"; id: string; position: Point },
    point: Point,
    duplicate: boolean
  ): void {
    objectDrag = {
      kind: hit.kind,
      id: hit.id,
      previewId: null,
      startPointer: point,
      startPosition: { ...hit.position },
      duplicate,
      moved: false
    };
    if (hit.kind === "label") store.selectLabel(hit.id);
    else store.selectAnnotation(hit.id);
    options.scheduleDraw();
  }

  function finishObjectDrag(point: Point): void {
    if (!objectDrag || !objectDrag.moved) return;
    const after = {
      x: objectDrag.startPosition.x + point.x - objectDrag.startPointer.x,
      y: objectDrag.startPosition.y + point.y - objectDrag.startPointer.y
    };
    if (objectDrag.kind === "label") {
      if (!objectDrag.duplicate) {
        store.commitLabelMove(objectDrag.id, objectDrag.startPosition, after);
        return;
      }
      const previewId = objectDrag.previewId
        ?? store.beginObjectDuplicatePreview("label", objectDrag.id, after);
      if (!previewId) return;
      store.previewLabelPosition(previewId, after);
      store.commitObjectDuplicatePreview("label", previewId);
      return;
    }
    if (!objectDrag.duplicate) {
      store.commitAnnotationMove(objectDrag.id, objectDrag.startPosition, after);
      return;
    }
    const previewId = objectDrag.previewId
      ?? store.beginObjectDuplicatePreview("annotation", objectDrag.id, after);
    if (!previewId) return;
    store.previewAnnotationPosition(previewId, after);
    store.commitObjectDuplicatePreview("annotation", previewId);
  }

  function beginLabelPlacement(point: Point): void {
    const map = options.map.value;
    labelPlacement.value = {
      position: {
        x: Math.max(0, Math.min(map.width, point.x)),
        y: Math.max(0, Math.min(map.height, point.y))
      }
    };
    store.propertyTab = "labels";
    store.rightPanelOpen = true;
    options.scheduleDraw();
  }

  function commitLabelPlacement(text: string): void {
    const placement = labelPlacement.value;
    const trimmed = text.trim();
    labelPlacement.value = null;
    if (placement && trimmed) store.addLabel(placement.position, trimmed);
    options.scheduleDraw();
  }

  function cancelLabelPlacement(): void {
    if (!labelPlacement.value) return;
    labelPlacement.value = null;
    options.scheduleDraw();
  }

  function appendLassoPoint(point: Point): void {
    const points = selectionPath.value;
    if (!points) return;
    const first = points[0]!;
    lassoDragged ||= Math.hypot(point.x - first.x, point.y - first.y) * options.zoom.value >= 4;
    const previous = points.at(-1)!;
    if (Math.hypot(point.x - previous.x, point.y - previous.y) * options.zoom.value >= 1) points.push(point);
  }

  function selectInRect(rect: Rect): void {
    const key = `${options.map.value.uid}:${options.geometryRevision.value}`;
    if (areaIndexKey !== key) {
      areaIndex = new PackedRTree(Object.values(options.map.value.areas).map((area) => ({
        bounds: area.bounds,
        value: area.id
      })));
      areaIndexKey = key;
    }
    store.setSelection([...new Set([...store.selection, ...areaIndex.search(rect)])]);
    store.propertyTab = "area";
    store.rightPanelOpen = true;
  }

  function finishBrush(): boolean {
    const map = options.map.value;
    const cells = stroke.coveredCells();
    if (!cells.length) return false;
    const preview: RasterPreviewSnapshot = { id: ++rasterPreviewId, mapUid: map.uid,
      session: previewSession.value, changes: Array.from(stroke.values()),
      style: strokeTargetStyle ? { ...strokeTargetStyle } : { areaId: strokeTarget, terrain: strokeTerrain,
        color: map.areas[strokeTarget] ? areaDisplayColor(map, map.areas[strokeTarget]!) : map.style.landColor } };
    pendingRasterPreviews.value = [...pendingRasterPreviews.value, preview];
    void store.enqueueRasterEdit({ kind: 'brush', cells, terrain: strokeTerrain,
      preferredAreaId: strokeTargetStyle ? null : strokeTarget }).then(result => {
      preview.committedRevision = result.revision;
      if (!result.changed) pendingRasterPreviews.value = pendingRasterPreviews.value.filter(item => item !== preview);
      options.scheduleDraw();
    }, error => {
      store.reportToolFailure(error instanceof Error ? error.message : '笔触未能完成，预览已保留。');
      options.scheduleDraw();
    });
    return false;
  }

  function finishFreeErase(): boolean {
    if (!strokeStartPoint) return false;
    const cells = stroke.coveredCells();
    if (!cells.length) return false;
    const preview: RasterPreviewSnapshot = { id: ++rasterPreviewId, mapUid: options.map.value.uid,
      session: previewSession.value, changes: Array.from(stroke.values()) };
    pendingRasterPreviews.value = [...pendingRasterPreviews.value, preview];
    void store.enqueueRasterEdit({ kind: 'erase', cells, point: strokeStartPoint }).then(result => {
      preview.committedRevision = result.revision;
      if (!result.changed) pendingRasterPreviews.value = pendingRasterPreviews.value.filter(item => item !== preview);
      options.scheduleDraw();
    });
    return false;
  }

  function onPointerCancel(event: PointerEvent): void {
    if (pointerId !== event.pointerId) return;
    cancelObjectInteraction();
    resetPointer();
  }

  function onPointerLeave(): void {
    if (pointerId !== null) return;
    fillHoverAreaId.value = null;
    lastHoverScreen = null;
    let changed = false;
    if (hoverMapPoint.value) {
      hoverMapPoint.value = null;
      changed = true;
    }
    if (clearHoverBoundaryHighlight()) changed = true;
    if (assignCutSnap(null)) changed = true;
    if (assignPaintSnap(null, null)) changed = true;
    if (objectResizeCursor.value) {
      objectResizeCursor.value = null;
      changed = true;
    }
    if (changed) options.scheduleDraw();
  }

  function updateHoverPoint(screen: Point, ctrlKey = ctrlPressed.value): void {
    lastHoverScreen = { ...screen };
    const fillAreaId = options.activeTool.value === "fill"
      ? areaAtPoint(options.map.value, options.screenToMap(screen)) : -1;
    fillHoverAreaId.value = fillAreaId >= 0 ? fillAreaId : null;
    if (options.activeTool.value === "paint") {
      const cutSnapChanged = assignCutSnap(null);
      const boundaryChanged = clearHoverBoundaryHighlight();
      const map = options.map.value;
      const point = options.screenToMap(screen);
      const inside = point.x >= 0 && point.y >= 0 && point.x < map.width && point.y < map.height;
      const snap = inside && !paintEyedropperActive.value ? resolvePaintSnap(point, ctrlKey) : null;
      const snapChanged = assignPaintSnap(snap, snap ? point : null);
      const next = inside ? snap?.point ?? point : null;
      if (samePoint(next, hoverMapPoint.value) && !cutSnapChanged && !boundaryChanged && !snapChanged) return;
      hoverMapPoint.value = next;
      options.scheduleDraw();
      return;
    }
    if (options.activeTool.value === "linework") {
      let changed = false;
      if (hoverMapPoint.value) {
        hoverMapPoint.value = null;
        changed = true;
      }
      if (clearHoverBoundaryHighlight()) changed = true;
      const point = options.screenToMap(screen);
      if (assignCutSnap(resolveCutSnap(point, ctrlKey))) changed = true;
      if (changed) options.scheduleDraw();
      return;
    }
    const cutSnapChanged = assignCutSnap(null);
    if (options.activeTool.value !== "brush" && options.activeTool.value !== "erase" && options.activeTool.value !== "fill") {
      const hoverChanged = hoverMapPoint.value !== null;
      if (hoverChanged) hoverMapPoint.value = null;
      const boundaryChanged = clearHoverBoundaryHighlight();
      if (hoverChanged || boundaryChanged || cutSnapChanged) options.scheduleDraw();
      return;
    }
    const map = options.map.value;
    const point = options.screenToMap(screen);
    const next = point.x >= 0 && point.y >= 0 && point.x < map.width && point.y < map.height
      ? options.activeTool.value === "fill"
        ? {
            x: Math.floor(point.x / map.gridSize) * map.gridSize + map.gridSize / 2,
            y: Math.floor(point.y / map.gridSize) * map.gridSize + map.gridSize / 2
          }
        : point
      : null;
    const boundaryChanged = next && options.activeTool.value === "erase" && options.eraseMode.value === "boundary"
      ? updateHoverBoundaryHighlight(point)
      : clearHoverBoundaryHighlight();
    if (samePoint(next, hoverMapPoint.value) && !boundaryChanged && !cutSnapChanged) return;
    hoverMapPoint.value = next;
    options.scheduleDraw();
  }

  function updateHoverBoundaryHighlight(point: Point): boolean {
    if (areaMergeInteractionPending || store.activeVisualLayer?.kind !== "map") {
      return clearHoverBoundaryHighlight();
    }
    const map = options.map.value;
    const hit = findBoundaryAtPoint(
      map,
      point,
      boundarySnapTolerance(map.gridSize, options.zoom.value)
    );
    const current = hoverBoundaryHighlight.value;
    if (
      hit &&
      current &&
      hoverBoundaryMapUid === map.uid &&
      hoverBoundaryRevision === options.geometryRevision.value &&
      sameBoundaryPair(current.areaA, current.areaB, hit.areaA, hit.areaB)
    ) return false;
    const next = hit ? createBoundaryHighlight(map, hit.areaA, hit.areaB) : null;
    if (!next && !current) return false;
    hoverBoundaryHighlight.value = next;
    hoverBoundaryMapUid = next ? map.uid : "";
    hoverBoundaryRevision = next ? options.geometryRevision.value : -1;
    return true;
  }

  function clearHoverBoundaryHighlight(): boolean {
    if (!hoverBoundaryHighlight.value) return false;
    hoverBoundaryHighlight.value = null;
    hoverBoundaryMapUid = "";
    hoverBoundaryRevision = -1;
    return true;
  }

  function updateObjectResizeCursor(screen: Point): void {
    if (annotationGroupDrag) {
      objectResizeCursor.value = "move";
      return;
    }
    if (objectResize) {
      objectResizeCursor.value = resizeCursor(objectResize.handle);
      return;
    }
    if (options.activeTool.value !== "select" || store.regionSelectionActive) {
      objectResizeCursor.value = null;
      return;
    }
    const movingGroupId = store.movingAnnotationGroupId;
    if (movingGroupId) {
      const hit = interactiveObjectAt(options.screenToMap(screen));
      objectResizeCursor.value = hit?.kind === "annotation"
        && annotationBelongsToGroup(hit.id, movingGroupId)
        ? "move"
        : null;
      return;
    }
    const geometry = selectedObjectGeometry(options.map.value, store.selectedLabelId, store.selectedAnnotationId);
    const handle = geometry
      ? objectResizeHandleAt(geometry, options.screenToMap(screen), options.zoom.value)
      : null;
    objectResizeCursor.value = handle?.cursor ?? null;
  }

  function resizeCursor(handle: ObjectResizeHandle): string {
    if (handle === "n" || handle === "s") return "ns-resize";
    if (handle === "e" || handle === "w") return "ew-resize";
    if (handle === "ne" || handle === "sw") return "nesw-resize";
    return "nwse-resize";
  }

  function resetPointer(preservePreview = false): void {
    if (pointerId !== null && options.canvas.value?.hasPointerCapture(pointerId)) {
      options.canvas.value.releasePointerCapture(pointerId);
    }
    pendingBrushPoints.length = 0;
    interactionActive.value = false;
    pointerId = null;
    pointerStart = null;
    lastPointer = null;
    lastBrushPoint = null;
    lineworkEraseActive = false;
    lastLineworkErasePoint = null;
    panning = false;
    viewportPanActive.value = false;
    panCandidate = false;
    boxSelecting = false;
    selectionStart = null;
    objectDrag = null;
    annotationGroupDrag = null;
    objectResize = null;
    objectSelectionConsumed = false;
    objectResizeCursor.value = null;
    cutStartSnap = null;
    selectionRect.value = null;
    selectionPath.value = null;
    lassoDragged = false;
    strokeTarget = -1;
    brushCommitPending = false;
    rasterStrokeKind = null;
    paintDraft.value = null;
    paintDraftEndSnap = null;
    paintDrawing = false;
    if (!preservePreview) strokeTargetStyle = undefined;
    cutPath.value = null;
    previousLineworkSnap = null;
    syncCutPaths();
    if (!preservePreview) {
      stroke.clear();
      committedPreviewRevision = null;
      committedPreviewStyle = undefined;
      previewSession.value += 1;
    }
    options.scheduleDraw();
  }

  function releaseBrushPointer(): void {
    interactionActive.value = false;
    pointerId = null;
    pointerStart = null;
    lastPointer = null;
    panning = false;
    viewportPanActive.value = false;
    panCandidate = false;
    boxSelecting = false;
    selectionStart = null;
    selectionRect.value = null;
    options.scheduleDraw();
  }

  function acknowledgeGeometry(revision: number): void {
    let changed = false;
    const retainedPreviews = pendingRasterPreviews.value.filter(item => item.mapUid !== options.map.value.uid
      || item.committedRevision === undefined || item.committedRevision > revision);
    if (retainedPreviews.length !== pendingRasterPreviews.value.length) {
      pendingRasterPreviews.value = retainedPreviews;
      changed = true;
    }
    if (committedPreviewRevision !== null && revision >= committedPreviewRevision && !brushCommitPending && rasterStrokeKind === null) {
      committedPreviewRevision = null;
      committedPreviewStyle = undefined;
      stroke.clear();
      previewSession.value += 1;
      changed = true;
    }
    const committedCuts = pendingCuts.filter((cut) =>
      cut.committedGeometryRevision !== undefined && revision >= cut.committedGeometryRevision
    );
    if (committedCuts.length > 0) {
      for (const cut of committedCuts) {
        const index = pendingCuts.indexOf(cut);
        if (index >= 0) pendingCuts.splice(index, 1);
      }
      syncCutPaths();
      changed = true;
    }
    const areaMergeDisplayed = pendingAreaMergeRevision !== null &&
      pendingAreaMergeMapUid === options.map.value.uid &&
      revision >= pendingAreaMergeRevision;
    if (areaMergeDisplayed) {
      clearPendingBoundaryMerge();
      if (lastHoverScreen) updateHoverPoint(lastHoverScreen);
      return;
    }
    if (changed) options.scheduleDraw();
  }

  function failGeometry(revision: number): void {
    if (pendingAreaMergeMapUid === options.map.value.uid && pendingAreaMergeRevision !== null &&
      revision >= pendingAreaMergeRevision) clearPendingBoundaryMerge();
  }

  watch(options.activeTool, (tool) => {
    fillHoverAreaId.value = null;
    if (tool === "fill" && lastHoverScreen) updateHoverPoint(lastHoverScreen);
    if (pointerId !== null || brushCommitPending) {
      cancelObjectInteraction();
      resetPointer();
    }
    if (tool !== "label" && labelPlacement.value) labelPlacement.value = null;
    if (tool !== "select") {
      objectResizeCursor.value = null;
      store.cancelAnnotationGroupMove();
    }
    if (tool !== "linework" && assignCutSnap(null)) options.scheduleDraw();
    if (tool === "linework" && lastHoverScreen) updateHoverPoint(lastHoverScreen);
    if (tool !== "paint" && assignPaintSnap(null, null)) options.scheduleDraw();
    paintEyedropperActive.value = tool === "paint" && altPressed.value;
    if (tool === "paint" && lastHoverScreen) updateHoverPoint(lastHoverScreen);
    if (tool !== "erase") {
      cancelPendingBoundaryMerge();
      if (clearHoverBoundaryHighlight()) options.scheduleDraw();
    } else if (lastHoverScreen) {
      updateHoverPoint(lastHoverScreen);
    }
  });

  watch(options.eraseMode, () => {
    if (rasterStrokeKind === "free-erase") resetPointer();
    if (options.activeTool.value === "erase" && lastHoverScreen) updateHoverPoint(lastHoverScreen);
  });

  watch(options.lineworkSnapMode, () => {
    if (options.activeTool.value === "linework" && lastHoverScreen) {
      updateHoverPoint(lastHoverScreen);
    }
  });

  watch(options.paintMagnetic, () => {
    if (options.activeTool.value === "paint" && lastHoverScreen) updateHoverPoint(lastHoverScreen);
  });

  watch(() => store.regionSelectionActive, () => {
    if (selectionPath.value) resetPointer();
  });

  function scheduleBoundarySnapPrewarm(): void {
    if (boundarySnapPrewarmTimer !== undefined) clearTimeout(boundarySnapPrewarmTimer);
    boundarySnapPrewarmTimer = undefined;
    if (options.activeTool.value !== "paint" && options.activeTool.value !== "linework") return;
    boundarySnapPrewarmTimer = setTimeout(() => {
      boundarySnapPrewarmTimer = undefined;
      currentBoundarySnapIndex();
    }, 0);
  }

  watch([
    () => options.activeTool.value,
    () => options.map.value.uid,
    () => options.geometryRevision.value,
    () => options.lineworkRevision.value,
    () => options.preparedBoundaryGeometry.value
  ], scheduleBoundarySnapPrewarm, { immediate: true, flush: "post" });

  watch(() => options.map.value.uid, () => {
    fillHoverAreaId.value = null;
    resetPointer();
    cutPath.value = null;
    syncCutPaths();
    cancelPendingBoundaryMerge();
    clearHoverBoundaryHighlight();
    boundarySnapSource = null;
    boundarySnapMapUid = "";
    boundarySnapRevision = -1;
    boundarySnapLineworkRevision = -1;
    boundarySnapLineworkKey = "";
    boundarySnapIndex = null;
    cutStartSnap = null;
    paintDraft.value = null;
    paintDrawing = false;
    paintDraftEndSnap = null;
    lastPaintAnchor = null;
    lastPaintAnchorSnap = null;
    assignPaintSnap(null, null);
    if (assignCutSnap(null)) options.scheduleDraw();
  });

  watch(options.geometryRevision, () => {
    if (options.activeTool.value === "fill" && lastHoverScreen) updateHoverPoint(lastHoverScreen);
    if (options.activeTool.value === "erase" && !areaMergeInteractionPending && lastHoverScreen) {
      updateHoverPoint(lastHoverScreen);
    }
    lastPaintAnchorSnap = null;
    if (options.activeTool.value === "paint" && lastHoverScreen) updateHoverPoint(lastHoverScreen);
  });

  watch(() => store.activeVisualLayerId, () => {
    if (options.activeTool.value === "erase" && lastHoverScreen) updateHoverPoint(lastHoverScreen);
    if (options.activeTool.value === "paint") {
      lastPaintAnchor = null;
      lastPaintAnchorSnap = null;
      if (lastHoverScreen) updateHoverPoint(lastHoverScreen);
    }
  });

  function resetModifierKeys(): void {
    spacePressed.value = false;
    ctrlPressed.value = false;
    altPressed.value = false;
    paintEyedropperActive.value = false;
    if (lastHoverScreen) updateHoverPoint(lastHoverScreen, false);
  }

  function onWindowBlur(): void {
    resetModifierKeys();
    if (pointerId !== null) {
      cancelObjectInteraction();
      resetPointer();
    }
  }

  onMounted(() => {
    
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("keydown", onObjectResizeModifier);
    window.addEventListener("keyup", onObjectResizeModifier);
    window.addEventListener("blur", onWindowBlur);
  });

  watch([options.zoom, () => options.pan.value.x, () => options.pan.value.y], () => {
    if (options.activeTool.value === "fill" && lastHoverScreen) updateHoverPoint(lastHoverScreen);
  });

  onScopeDispose(() => {
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("keydown", onObjectResizeModifier);
    window.removeEventListener("keyup", onObjectResizeModifier);
    window.removeEventListener("blur", onWindowBlur);
    if (boundarySnapPrewarmTimer !== undefined) clearTimeout(boundarySnapPrewarmTimer);
    cancelPendingBoundaryMerge();
  });

  function onObjectResizeModifier(event: KeyboardEvent): void {
    if (event.key !== 'Shift' || !objectResize) return;
    const shift = event.type === 'keydown';
    if (shift === objectResize.shift) return;
    if (objectResize.moved) previewObjectResize(objectResize.point, shift);
    else objectResize.shift = shift;
    options.scheduleDraw();
  }

  function onKeyDown(event: KeyboardEvent): void {
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target instanceof HTMLInputElement
      || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return;
    if (event.key === 'Escape' && objectResize) {
      cancelObjectInteraction();
      resetPointer();
      options.scheduleDraw();
      event.preventDefault();
      return;
    }
    if (event.key === "Control") {
      if (!ctrlPressed.value) {
        ctrlPressed.value = true;
        if ((options.activeTool.value === "linework" || options.activeTool.value === "paint") && lastHoverScreen) {
          updateHoverPoint(lastHoverScreen, true);
        }
      }
      return;
    }
    if (event.key === "Alt") {
      altPressed.value = true;
      paintEyedropperActive.value = options.activeTool.value === "paint";
      if (options.activeTool.value === "paint" && lastHoverScreen) updateHoverPoint(lastHoverScreen);
      event.preventDefault();
      return;
    }
    if (event.key === "Escape" && selectionPath.value) {
      resetPointer();
      event.preventDefault();
      return;
    }
    if (event.key === "Escape" && labelPlacement.value) {
      cancelLabelPlacement();
      event.preventDefault();
      return;
    }
    if (event.key === "Escape" && store.movingAnnotationGroupId) {
      cancelObjectInteraction();
      store.cancelAnnotationGroupMove();
      resetPointer();
      event.preventDefault();
      return;
    }
    if (event.key === "Escape" && (cutPath.value || pendingCuts.some((cut) => cut.state !== "committed"))) {
      cancelPendingCuts();
      resetPointer();
      event.preventDefault();
      return;
    }
    if (event.code !== "Space") return;
    spacePressed.value = true;
    event.preventDefault();
  }

  function onKeyUp(event: KeyboardEvent): void {
    if (event.key === "Control") {
      ctrlPressed.value = false;
      if ((options.activeTool.value === "linework" || options.activeTool.value === "paint") && lastHoverScreen) {
        updateHoverPoint(lastHoverScreen, false);
      }
      return;
    }
    if (event.key === "Alt") {
      altPressed.value = false;
      paintEyedropperActive.value = false;
      if (options.activeTool.value === "paint" && lastHoverScreen) updateHoverPoint(lastHoverScreen);
      return;
    }
    if (event.code === "Space") spacePressed.value = false;
  }

  return {
    hoverMapPoint,
    fillHoverAreaId,
    boundaryHighlight,
    cutPath,
    cutPaths,
    cutSnapPoint,
    paintDraft,
    paintSnapPoint,
    paintSnapSource,
    paintEyedropperActive,
    selectionRect,
    selectionPath,
    labelPlacement,
    objectResizeCursor,
    areaMergePending,
    interactionActive,
    viewportPanActive,
    previewSession,
    pendingRasterPreviews,
    previewChanges,
    previewChangeCount,
    consumePreviewDelta,
    previewStyle,
    flushBrushInput,
    onPointerDown,
    onPointerMove,
    onPointerUp,
    onPointerCancel,
    onPointerLeave,
    selectInteractiveObjectAt,
    acknowledgeGeometry,
    failGeometry,
    commitLabelPlacement,
    cancelLabelPlacement,
    onKeyDown,
    resetModifierKeys
  };
}

function isDrawingTool(tool: ToolMode): boolean {
  return tool === "brush" || tool === "paint" || tool === "linework" || tool === "erase" || tool === "fill";
}

function samePoint(left: Point | null, right: Point | null): boolean {
  if (!left || !right) return left === right;
  return Math.hypot(left.x - right.x, left.y - right.y) <= 1e-6;
}

function sameBoundaryPair(leftA: number, leftB: number, rightA: number, rightB: number): boolean {
  return leftA === rightA && leftB === rightB || leftA === rightB && leftB === rightA;
}

function sameGridCell(left: Point, right: Point, gridSize: number): boolean {
  return Math.floor(left.x / gridSize) === Math.floor(right.x / gridSize)
    && Math.floor(left.y / gridSize) === Math.floor(right.y / gridSize);
}

function continuesGridDirection(first: Point, second: Point, third: Point, gridSize: number): boolean {
  const firstX = Math.floor(first.x / gridSize);
  const firstY = Math.floor(first.y / gridSize);
  const secondX = Math.floor(second.x / gridSize);
  const secondY = Math.floor(second.y / gridSize);
  const thirdX = Math.floor(third.x / gridSize);
  const thirdY = Math.floor(third.y / gridSize);
  const firstDeltaX = secondX - firstX;
  const firstDeltaY = secondY - firstY;
  const secondDeltaX = thirdX - secondX;
  const secondDeltaY = thirdY - secondY;
  return firstDeltaX * secondDeltaY === firstDeltaY * secondDeltaX
    && firstDeltaX * secondDeltaX + firstDeltaY * secondDeltaY > 0;
}

function areaSplitSimplificationTolerance(gridSize: number, zoom: number): number {
  const screenAccurateTolerance = 0.75 / Math.max(zoom, 0.01);
  return Math.min(gridSize * 0.25, screenAccurateTolerance);
}

function normalizedRect(start: Point, end: Point, map: MapDocument): Rect {
  const startX = Math.max(0, Math.min(map.width, start.x));
  const startY = Math.max(0, Math.min(map.height, start.y));
  const endX = Math.max(0, Math.min(map.width, end.x));
  const endY = Math.max(0, Math.min(map.height, end.y));
  return {
    x: Math.min(startX, endX),
    y: Math.min(startY, endY),
    width: Math.abs(endX - startX),
    height: Math.abs(endY - startY)
  };
}

function unionRects(left: Rect, right: Rect): Rect {
  const x = Math.min(left.x, right.x);
  const y = Math.min(left.y, right.y);
  const rightEdge = Math.max(left.x + left.width, right.x + right.width);
  const bottomEdge = Math.max(left.y + left.height, right.y + right.height);
  return {
    x,
    y,
    width: rightEdge - x,
    height: bottomEdge - y
  };
}
