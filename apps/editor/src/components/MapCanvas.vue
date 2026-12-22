<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type CSSProperties } from "vue";
import { observeRenderPixelRatio } from "@/render/render-pixel-ratio";
import { storeToRefs } from "pinia";
import { LoaderCircle } from "@lucide/vue";
import { MAX_AREA_TAX, MIN_AREA_TAX, areaAtPoint, nativeVisualChangeReason, nativeVisualForeground, nativeVisualObjectChanges, nativeVisualOverlays, nativeVisualTerrainRecovery, resolveMapObjectBoundaryPlacement, type AreaType, type Point, type TerrainType } from "@wc2/domain";
import { useMapAreaTexture } from "@/composables/use-map-area-texture";
import { useMapOceanTexture } from "@/composables/use-map-ocean-texture";
import { useMapTools } from "@/composables/use-map-tools";
import { useMapViewport } from "@/composables/use-map-viewport";
import { useAnnotationAssets } from "@/composables/use-annotation-assets";
import {
  annotationAssetIdFromDrag,
  endAnnotationAssetDrag,
  hasAnnotationAssetDrag
} from "@/composables/annotation-drag";
import {
  annotationGroupIdFromDrop,
  endAnnotationGroupDrag,
  endLabelGroupDrag,
  hasAnnotationGroupDrag,
  hasLabelGroupDrag,
  labelGroupIdFromDrop
} from "@/composables/object-group-drag";
import { useI18n } from "@/composables/use-i18n";
import { usePreferences } from "@/composables/use-preferences";
import {
  areaEconomyEditorRect,
  areaEconomyLayouts,
  hitAreaEconomyOverlay,
  type AreaEconomyField,
  type AreaEconomyOverlayFrame
} from "@/render/area-economy-overlay";
import { MapRenderer, type RenderFrame } from "@/render/map-renderer";
import { MapObjectRenderer } from "@/render/map-object-renderer";
import { MapOverlayRenderer } from "@/render/map-overlay-renderer";
import { collectAreaPassages } from "@/render/area-passage-overlay";
import { BoundaryGeometryWorkerClient } from "@/composables/boundary-geometry-client";
import { warmRasterEditWorker } from "@/composables/raster-edit-client";
import type { PreparedBoundaryGeometry } from "@/render/boundary-instance-geometry";
import { registerExportGeometrySource } from "@/render/export-geometry-source";
import { useEditorStore, type MapDisplayTarget } from "@/stores/editor";
import { writeDesktopLog } from "@/services/desktop-logging";
import MapBoundaryLayer from "@/components/MapBoundaryLayer.vue";
import MapContextMenu from "@/components/MapContextMenu.vue";
import MapImageLayer from "@/components/MapImageLayer.vue";
import { TerrainClipCache } from "@/render/terrain-clip-cache";
import MapTransformOverlay from "@/components/MapTransformOverlay.vue";
import { imageLayerBounds, textureImageLayers, type ImageVisualLayer, type Rect } from "@wc2/domain";
import MapNativeVisualLayer from "@/components/MapNativeVisualLayer.vue";
import { installNativeAreaFillGeometry, clearNativeAreaFillGeometry, hasSourceContourTopology, type NativeAreaFillGeometry } from "@wc2/render-primitives";
import MapLineworkLayer from "@/components/MapLineworkLayer.vue";
import MapPaintLayer from "@/components/MapPaintLayer.vue";
import MapFillHoverLayer from "@/components/MapFillHoverLayer.vue";
import QuickLineworkDialog from "@/components/dialogs/QuickLineworkDialog.vue";
import TerrainBoundaryMergeDialog from "@/components/dialogs/TerrainBoundaryMergeDialog.vue";
import {
  onRenderMemoryRelease,
  onRenderMemoryRestore
} from "@/services/app-memory-pressure";

interface ContextMenuApi {
  open(
    x: number,
    y: number,
    target?: { kind: "label" | "annotation"; id: string } | null,
    areaId?: number | null
  ): void;
  close(): void;
}

interface QuickLineworkDialogApi {
  open(points: readonly Point[]): void;
}

interface TerrainBoundaryMergeDialogApi {
  open(): Promise<TerrainType | null>;
  close(terrain?: TerrainType | null): void;
}

interface EconomyEditorState {
  areaId: number;
  field: AreaEconomyField;
  draft: string;
}

const store = useEditorStore();
const { locale, t } = useI18n();
const { theme } = usePreferences();
const {
  activeMap,
  activeTool,
  activeAreaId,
  brushSize,
  brushShape,
  brushTerrain,
  eraseMode,
  lineworkSnapMode,
  paintBrushMode,
  paintIconAssetId,
  paintBrushSize,
  paintColor,
  paintHardness,
  paintMagnetic,
  fitRequest,
  revision,
  surfaceRevision,
  terrainRevision,
  boundaryRevision,
  geometryRevision,
  lineworkRevision,
  geometryDirtyRegion,
  terrainFillPreview,
  linkTargetPreview,
  appearanceRevision,
  paintRevision,
  effectsRevision,
  effectPreviewRevision,
  areaEffectPreview,
  selectionRevision,
  selection,
  showAllAreaIds,
  activeVisualLayerId,
  selectedLabelId,
  selectedLabelIds,
  selectedAnnotationId,
  selectedAnnotationIds,
  movingAnnotationGroupId,
  toolNotice
} = storeToRefs(store);
const host = ref<HTMLDivElement | null>(null);
const imagePreview = ref<{ layerId: string; bounds: Rect } | null>(null);
const imagePreviewRevision = ref(0);
function previewImage(value: typeof imagePreview.value): void { imagePreview.value = value; imagePreviewRevision.value++; }
function displayedImageBounds(layer: ImageVisualLayer): Rect {
  return imagePreview.value?.layerId === layer.id ? imagePreview.value.bounds : imageLayerBounds(layer, activeMap.value);
}
const textureLayers = computed(() => { void appearanceRevision.value; return textureImageLayers(activeMap.value); });
const displayedNativeMap = computed(() => {
  const preview = imagePreview.value;
  return preview ? { ...activeMap.value, visualLayers: activeMap.value.visualLayers.map(layer =>
    layer.kind === 'image' && layer.id === preview.layerId ? { ...layer, bounds: { ...preview.bounds } } : layer) } : activeMap.value;
});
const canvas = ref<HTMLCanvasElement | null>(null);
const surfaceCanvas = ref<HTMLCanvasElement | null>(null);
const fillCanvas = ref<HTMLCanvasElement | null>(null);
const objectCanvasBelow = ref<HTMLCanvasElement | null>(null);
const objectCanvasAbove = ref<HTMLCanvasElement | null>(null);
const effectsLayer = ref<HTMLDivElement | null>(null);
const contextMenu = ref<ContextMenuApi | null>(null);
const quickLineworkDialog = ref<QuickLineworkDialogApi | null>(null);
const terrainBoundaryMergeDialog = ref<TerrainBoundaryMergeDialogApi | null>(null);
const labelInput = ref<HTMLInputElement | null>(null);
const labelDraft = ref("");
const economyInput = ref<HTMLInputElement | null>(null);
const economySelect = ref<HTMLSelectElement | null>(null);
const economyEditor = ref<EconomyEditorState | null>(null);
const renderer = new MapRenderer(scheduleMapDraw);
const objectRenderer = new MapObjectRenderer();
const overlayRenderer = new MapOverlayRenderer(scheduleOverlayDraw);
const selectedPassages = computed(() => {
  void revision.value;
  void selectionRevision.value;
  return activeTool.value === "select" || activeTool.value === "tax"
    ? collectAreaPassages(activeMap.value, selection.value,
      { revision: revision.value, geometryRevision: geometryRevision.value }) : null;
});
const boundaryGeometryClient = new BoundaryGeometryWorkerClient();
const preparedBoundaryGeometry = shallowRef<PreparedBoundaryGeometry | null>(null);
const stopExportGeometry = registerExportGeometrySource(map => {
  const prepared = preparedBoundaryGeometry.value;
  return map === activeMap.value && hasSourceContourTopology(map) && prepared?.fullBuild
    && prepared.mapUid === map.uid && prepared.revision === geometryRevision.value
    && prepared.terrainRevision === terrainRevision.value && prepared.terrainCoastline
    && !boundaryGeometryPending.value ? prepared : null;
});
const presentedBoundaryGeometry = shallowRef<PreparedBoundaryGeometry | null>(null);
const textureClipCache = new TerrainClipCache();
const textureClips = computed(() => {
  const prepared = presentedBoundaryGeometry.value;
  if (!textureLayers.value.some(layer => layer.textureTerrain === "land" || layer.textureTerrain === "sea")
    || prepared?.mapUid !== activeMap.value.uid || !prepared.terrainCoast) return null;
  return textureClipCache.clips(activeMap.value, prepared.revision, prepared.terrainCoast);
});
const boundaryGeometryPending = ref(true);
const paintBackdropRevision = ref(0);
const paintPresentationRevisions = shallowRef<ReadonlyMap<string, number>>(new Map());
let paintBackdropContentKey = "";
let boundaryRequestSerial = 0;
let renderedSurfaceGeometry = -1;
let renderedBoundaryGeometry = -1;
let renderedBoundaryRevision = -1;
let renderedMapDisplayTarget: MapDisplayTarget | null = null;
let mapFrame = 0;
let renderMemoryReleased = false;
let effectFrame = 0;
let overlayFrame = 0;
let fillFrame = 0;
let mapRenderCount = 0;
let effectRenderCount = 0;
let overlayRenderCount = 0;
const effectsInteractive = ref(false);
const appearanceInteractive = ref(false);
const boundaryStyleInteractive = ref(false);
let effectRefineTimer: ReturnType<typeof setTimeout> | undefined;
let appearanceRefineTimer: ReturnType<typeof setTimeout> | undefined;
let boundaryStyleRefineTimer: ReturnType<typeof setTimeout> | undefined;
const EFFECT_REFINE_DELAY_MS = 240;
const BRUSH_INPUT_FRAME_BUDGET_MS = 4;
const toolNoticeVisible = ref(false);
const effectsError = ref("");
let toolNoticeTimer: ReturnType<typeof setTimeout> | undefined;
const loadingMapUid = ref<string | null>(null);
watch(effectsError, message => {
  if (!message) return;
  loadingMapUid.value = null;
  store.reportMapDisplayFailure(activeMap.value.uid, geometryRevision.value, message);
});
const nativeVisualsActive = computed(() => {
  void revision.value;
  
  
  return Boolean(activeMap.value.nativeVisuals?.files.some(file =>
    new RegExp(`^map${activeMap.value.nativeVisuals!.mapId}_[0-9]+(?:@2x)?\\.(?:webp|png)$`).test(file.name)));
});
const nativeVisualEditUnsupported = computed(() => {
  void revision.value;
  return nativeVisualsActive.value && nativeVisualChangeReason(activeMap.value) !== null;
});
const nativeTerrainRecoverable = computed(() => {
  void revision.value;
  return nativeVisualEditUnsupported.value && nativeVisualTerrainRecovery(activeMap.value) !== null;
});
const nativeObjectKey = computed(() => {
  void surfaceRevision.value; void revision.value;
  if (!nativeVisualsActive.value) return "";
  const map = activeMap.value, changes = nativeVisualObjectChanges(map), overlay = nativeVisualOverlays(map, changes);
  const below = [...overlay.labels, ...overlay.annotations].filter(item =>
    resolveMapObjectBoundaryPlacement(item.boundaryPlacement, map.style.objectBoundaryPlacement) === "below");
  return JSON.stringify([[...changes.labels], [...changes.annotations], below, map.layers.labels, map.layers.annotations]);
});
const nativeVisualsReady = ref(false);
const nativeForeground = computed(() => {
  void revision.value;
  return nativeVisualsActive.value ? nativeVisualForeground(activeMap.value) : activeMap.value;
});
const nativeVisualsFailed = ref(false);
watch([() => activeMap.value.uid, nativeVisualsActive], () => {
  nativeVisualsReady.value = false;
  nativeVisualsFailed.value = false;
});
watch(nativeVisualsReady, scheduleMapDraw);
const mapSwitchLoading = computed(() => loadingMapUid.value === activeMap.value.uid
  || (nativeVisualsActive.value && !nativeVisualsReady.value && !nativeVisualsFailed.value));

function onNativeVisualReady(ready: boolean): void {
  nativeVisualsReady.value = ready;
  nativeVisualsFailed.value = false;
}

const nativeFillRevision = ref(0);
watch([() => activeMap.value.uid, geometryRevision], () => {
  clearNativeAreaFillGeometry(activeMap.value);
  nativeFillRevision.value++;
}, { flush: "sync" });
function onNativeGeometry(corrections: NativeAreaFillGeometry): void {
  if (installNativeAreaFillGeometry(activeMap.value, corrections)) {
    nativeFillRevision.value++;
    scheduleDraw();
  }
}

function onNativeVisualFailure(message: string): void {
  nativeVisualsFailed.value = true;
  loadingMapUid.value = null;
  store.reportMapDisplayFailure(activeMap.value.uid, geometryRevision.value, message);
}

watch(() => activeMap.value.uid, (mapUid) => {
  loadingMapUid.value = mapUid;
}, { flush: "sync" });

const activeToolModeLabel = computed(() => {
  if (activeTool.value === "select") return "";
  if (activeTool.value === "economy") return `自动赋值 · 已选 ${selection.value.length} 块 · 单击增减地块`;
  const label = activeTool.value === "tax"
    ? t("tool.tax")
    : activeTool.value === "brush"
    ? t("tool.brush")
    : activeTool.value === "paint"
      ? t("tool.paint")
      : activeTool.value === "linework"
      ? t("tool.linework")
      : activeTool.value === "fill"
        ? t("tool.fill")
        : activeTool.value === "erase"
          ? t(store.activeVisualLayer?.kind === "linework" || eraseMode.value === "free"
              ? "erase.modeFree"
              : "erase.modeBoundary")
          : activeTool.value === "label"
            ? t("tool.label")
            : t("tool.annotation");
  return t("tool.modeIndicator", { tool: label });
});

function scheduleDraw(): void {
  scheduleMapDraw();
  scheduleOverlayDraw();
  scheduleFillDraw();
}

function scheduleFillDraw(): void {
  if (renderMemoryReleased) return;
  if (!fillFrame) fillFrame = requestAnimationFrame(drawFill);
}

function drawFill(): void {
  fillFrame = 0;
  if (!fillCanvas.value) return;
  const preview = terrainFillPreview.value;
  if (!preview || preview.mapUid !== activeMap.value.uid || boundaryGeometryPending.value
    || preparedBoundaryGeometry.value?.revision !== geometryRevision.value) {
    if (fillCanvas.value.width || fillCanvas.value.height) {
      fillCanvas.value.width = fillCanvas.value.height = 0;
    }
    return;
  }
  renderer.renderTerrainFill(fillCanvas.value, currentRenderFrame(), preview.areaIds);
}

function scheduleMapDraw(): void {
  if (renderMemoryReleased) return;
  if (effectFrame) {
    cancelAnimationFrame(effectFrame);
    effectFrame = 0;
  }
  if (boundaryStyleInteractive.value && !viewportInteractionActive.value) {
    return;
  }
  if (mapFrame) return;
  mapFrame = requestAnimationFrame(drawMap);
}

function scheduleEffectDraw(): void {
  if (renderMemoryReleased) return;
  if (mapFrame || effectFrame) return;
  effectFrame = requestAnimationFrame(drawEffectPreview);
}

function scheduleOverlayDraw(): void {
  if (renderMemoryReleased) return;
  if (overlayFrame) return;
  overlayFrame = requestAnimationFrame(drawOverlay);
}

const linkPreview = computed(() => {
  void geometryRevision.value;
  const preview = linkTargetPreview.value;
  return preview?.mapUid === activeMap.value.uid && activeMap.value.areas[preview.areaId]
    && store.rightPanelOpen && store.propertyTab === "area" ? preview : null;
});
let linkPreviewAlpha = 0.55;
let linkPulseTimer: ReturnType<typeof setInterval> | null = null;
let linkLocateTimer: ReturnType<typeof setTimeout> | null = null;
function stopLinkPulse(): void {
  if (linkPulseTimer !== null) clearInterval(linkPulseTimer);
  linkPulseTimer = null;
  if (linkLocateTimer !== null) clearTimeout(linkLocateTimer);
  linkLocateTimer = null;
}
function refreshLinkPreview(): void {
  const preview = linkPreview.value;
  stopLinkPulse(); linkPreviewAlpha = 0.55;
  scheduleOverlayDraw();
  if (!preview || renderMemoryReleased) return;
  const map = activeMap.value, geometry = geometryRevision.value;
  const requestedView = { ...viewport.pan.value, zoom: viewport.zoom.value };
  const current = () => !renderMemoryReleased && linkPreview.value === preview
    && activeMap.value === map && geometryRevision.value === geometry;
  linkLocateTimer = setTimeout(() => {
    linkLocateTimer = null;
    if (!current() || viewport.pan.value.x !== requestedView.x || viewport.pan.value.y !== requestedView.y
      || viewport.zoom.value !== requestedView.zoom) return;
    const area = map.areas[preview.areaId];
    if (!area) return;
    const size = viewport.size(), point = area.anchors.army;
    const x = point.x * viewport.zoom.value + viewport.pan.value.x;
    const y = point.y * viewport.zoom.value + viewport.pan.value.y;
    if (x < size.width * 0.18 || x > size.width * 0.82 || y < size.height * 0.1 || y > size.height * 0.9) {
      viewport.pan.value = { x: size.width / 2 - point.x * viewport.zoom.value, y: size.height / 2 - point.y * viewport.zoom.value };
    }
  }, 300);
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  let step = 0;
  linkPulseTimer = setInterval(() => {
    if (!current()) { stopLinkPulse(); return; }
    linkPreviewAlpha = ++step % 2 ? 0.12 : 0.55;
    scheduleOverlayDraw();
    if (step === 6) stopLinkPulse();
  }, 360);
}
watch([linkPreview, geometryRevision], refreshLinkPreview);

const viewport = useMapViewport(host, canvas, activeMap, fitRequest, scheduleDraw);
const stopPixelRatio = observeRenderPixelRatio(scheduleDraw);
const { image: paperTexture, ready: paperTextureReady } = useMapAreaTexture(activeMap, scheduleMapDraw);
const { image: oceanTexture, ready: oceanTextureReady } = useMapOceanTexture(activeMap, scheduleMapDraw);
const activePaintIconAssetIds = computed(() =>
  paintBrushMode.value === "icon" && paintIconAssetId.value ? [paintIconAssetId.value] : []
);
const { images: annotationImages, ready: annotationImagesReady } = useAnnotationAssets(
  activeMap,
  computed(() => appearanceRevision.value + paintRevision.value),
  scheduleMapDraw,
  activePaintIconAssetIds
);
function offerQuickLinework(points: readonly Point[]): void {
  quickLineworkDialog.value?.open(points);
}

const stopMemoryRelease = onRenderMemoryRelease(() => {
  stopLinkPulse();
  renderMemoryReleased = true;
  if (mapFrame) cancelAnimationFrame(mapFrame);
  if (effectFrame) cancelAnimationFrame(effectFrame);
  if (overlayFrame) cancelAnimationFrame(overlayFrame);
  if (fillFrame) cancelAnimationFrame(fillFrame);
  mapFrame = 0;
  effectFrame = 0;
  overlayFrame = 0;
  fillFrame = 0;
  boundaryRequestSerial += 1;
  boundaryGeometryClient.dispose();
  preparedBoundaryGeometry.value = null;
  presentedBoundaryGeometry.value = null;
  boundaryGeometryPending.value = true;
  renderedSurfaceGeometry = -1;
  renderedBoundaryGeometry = -1;
  renderedBoundaryRevision = -1;
  renderedMapDisplayTarget = null;
  renderer.invalidate();
  textureClipCache.invalidate();
  overlayRenderer.invalidate();
  effectsLayer.value?.replaceChildren();
  for (const target of [canvas.value, surfaceCanvas.value, fillCanvas.value, objectCanvasBelow.value, objectCanvasAbove.value]) {
    if (!target) continue;
    target.width = 0;
    target.height = 0;
  }
});
const stopMemoryRestore = onRenderMemoryRestore(() => {
  renderMemoryReleased = false;
  refreshLinkPreview();
  requestBoundaryGeometry();
  scheduleDraw();
});

function chooseTerrainBoundaryMerge(): Promise<TerrainType | null> {
  return terrainBoundaryMergeDialog.value?.open() ?? Promise.resolve(null);
}

const areaTypeOptions = computed<Array<{ value: AreaType; label: string }>>(() => [
  { value: "normal", label: t("area.normal") },
  { value: "normal city", label: t("area.normalCity") },
  { value: "large city", label: t("area.largeCity") },
  { value: "capital", label: t("area.capital") },
  { value: "port", label: t("area.port") }
]);

function currentEconomyOverlayFrame(): AreaEconomyOverlayFrame {
  revision.value;
  return {
    map: activeMap.value,
    zoom: viewport.zoom.value,
    pan: viewport.pan.value,
    viewport: viewport.size(),
    activeAreaId: activeAreaId.value,
    labels: {
      tax: t("area.money"),
      industry: t("area.industry"),
      areaTypes: Object.fromEntries(areaTypeOptions.value.map((option) => [option.value, option.label])) as Record<AreaType, string>
    },
    theme: theme.value
  };
}

const economyLayouts = computed(() => activeTool.value === "tax"
  ? areaEconomyLayouts(currentEconomyOverlayFrame())
  : []);

const economyEditorStyle = computed<CSSProperties>(() => {
  const editor = economyEditor.value;
  if (!editor) return { display: "none" };
  const layout = economyLayouts.value.find((candidate) => candidate.areaId === editor.areaId);
  if (!layout) return { display: "none" };
  const rect = areaEconomyEditorRect(layout, editor.field);
  return {
    left: `${rect.x}px`,
    top: `${rect.y}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`
  };
});

function editAreaEconomy(screen: Point, mapPoint: Point): void {
  commitEconomyEditor();
  const hit = hitAreaEconomyOverlay(economyLayouts.value, screen);
  const areaId = hit?.areaId ?? areaAtPoint(activeMap.value, mapPoint);
  if (areaId < 0 || !activeMap.value.areas[areaId]) {
    store.setSelection([]);
    return;
  }
  store.setSelection([areaId]);
  store.propertyTab = "area";
  store.rightPanelOpen = true;
  if (hit?.field) openEconomyEditor(areaId, hit.field);
}

function openEconomyEditor(areaId: number, field: AreaEconomyField): void {
  const area = activeMap.value.areas[areaId];
  if (!area) return;
  economyEditor.value = { areaId, field, draft: String(area[field]) };
  void nextTick(() => {
    if (field === "type") economySelect.value?.focus({ preventScroll: true });
    else {
      economyInput.value?.focus({ preventScroll: true });
      economyInput.value?.select();
    }
  });
}

function commitEconomyEditor(): void {
  const editor = economyEditor.value;
  if (!editor) return;
  economyEditor.value = null;
  const area = activeMap.value.areas[editor.areaId];
  if (!area) return;
  if (editor.field === "type") {
    const type = areaTypeOptions.value.some((option) => option.value === editor.draft)
      ? editor.draft as AreaType
      : area.type;
    if (type !== area.type) store.patchAreaEconomy(editor.areaId, { type });
  } else {
    const value = editor.draft.trim() ? Number(editor.draft) : Number.NaN;
    if (value !== area[editor.field]) {
      store.patchAreaEconomy(editor.areaId, editor.field === "tax" ? { tax: value } : { industry: value });
    }
  }
  scheduleOverlayDraw();
}

function commitEconomyEditorAndFocus(): void {
  commitEconomyEditor();
  host.value?.focus({ preventScroll: true });
}

function cancelEconomyEditor(): void {
  economyEditor.value = null;
  host.value?.focus({ preventScroll: true });
  scheduleOverlayDraw();
}

const tools = useMapTools({
  host,
  canvas,
  map: activeMap,
  activeTool,
  activeAreaId,
  brushSize,
  brushShape,
  brushTerrain,
  eraseMode,
  lineworkSnapMode,
  paintMagnetic,
  revision,
  geometryRevision,
  lineworkRevision,
  preparedBoundaryGeometry,
  zoom: viewport.zoom,
  pan: viewport.pan,
  screenPoint: viewport.screenPoint,
  screenToMap: viewport.screenToMap,
  scheduleDraw: scheduleOverlayDraw,
  sampleColor: sampleVisualColor,
  editAreaEconomy,
  offerQuickLinework,
  chooseTerrainBoundaryMerge
});
const viewportInteractionActive = computed(() =>
  viewport.interactive.value || tools.viewportPanActive.value
);

const labelInputStyle = computed<CSSProperties>(() => {
  const placement = tools.labelPlacement.value;
  if (!placement) return { display: "none" };
  return {
    left: `${viewport.pan.value.x + placement.position.x * viewport.zoom.value}px`,
    top: `${viewport.pan.value.y + placement.position.y * viewport.zoom.value}px`
  };
});

watch(tools.labelPlacement, async (placement) => {
  labelDraft.value = "";
  if (!placement) return;
  await nextTick();
  labelInput.value?.focus({ preventScroll: true });
});

function commitPendingLabel(): void {
  if (!tools.labelPlacement.value) return;
  tools.commitLabelPlacement(labelDraft.value);
  host.value?.focus({ preventScroll: true });
}

function cancelPendingLabel(): void {
  tools.cancelLabelPlacement();
  host.value?.focus({ preventScroll: true });
}

function onAnnotationDragOver(event: DragEvent): void {
  if (!hasAnnotationAssetDrag(event) && !hasAnnotationGroupDrag(event) && !hasLabelGroupDrag(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
}

function onAnnotationDrop(event: DragEvent): void {
  const annotationGroupId = annotationGroupIdFromDrop(event);
  const labelGroupId = labelGroupIdFromDrop(event);
  const assetId = annotationAssetIdFromDrag(event);
  if (!canvas.value || (!assetId && !annotationGroupId && !labelGroupId)) return;
  event.preventDefault();
  const rect = canvas.value.getBoundingClientRect();
  const point = viewport.screenToMap({ x: event.clientX - rect.left, y: event.clientY - rect.top });
  if (labelGroupId) {
    endAnnotationAssetDrag();
    endLabelGroupDrag();
    store.duplicateLabelGroup(labelGroupId, point);
    return;
  }
  if (annotationGroupId) {
    endAnnotationAssetDrag();
    endAnnotationGroupDrag();
    store.duplicateAnnotationGroup(annotationGroupId, point);
    return;
  }
  if (!assetId) return;
  endAnnotationAssetDrag();
  const annotation = store.addAnnotation(point, assetId);
  if (annotation) store.selectAnnotation(annotation.id);
}

function currentRenderFrame(): RenderFrame {
  return {
    nativeVisualsActive: nativeVisualsActive.value,
    map: activeMap.value,
    zoom: viewport.zoom.value,
    pan: viewport.pan.value,
    viewport: viewport.size(),
    geometryRevision: geometryRevision.value,
    terrainRevision: terrainRevision.value,
    appearanceRevision: appearanceRevision.value,
    appearanceInteractive: appearanceInteractive.value,
    viewportInteractive: viewportInteractionActive.value,
    zoomInteractive: viewport.interactive.value,
    effectsRevision: effectsRevision.value,
    effectPreviewRevision: effectPreviewRevision.value,
    effectOverride: areaEffectPreview.value?.mapUid === activeMap.value.uid ? areaEffectPreview.value : null,
    effectsInteractive: effectsInteractive.value,
    selectionRevision: selectionRevision.value,
    selection: selection.value,
    showAllAreaIds: showAllAreaIds.value,
    paperTexture: paperTexture.value,
    oceanTexture: oceanTexture.value,
    boundaryGeometry: preparedBoundaryGeometry.value,
    boundaryGeometryPending: boundaryGeometryPending.value,
    geometryDirtyRegion: geometryDirtyRegion.value
  };
}

let terrainFrameTimestamp = -1;

function drawMap(timestamp?: number): void {
  mapFrame = 0;
  terrainFrameTimestamp = timestamp ?? -1;
  try {
    presentMap();
  } catch (error) {
    onMapDisplayFailure(error instanceof Error ? error.message : String(error));
  }
}

function onMapDisplayFailure(message: string): void {
  renderedMapDisplayTarget = null;
  loadingMapUid.value = null;
  tools.failGeometry(geometryRevision.value);
  store.reportMapDisplayFailure(activeMap.value.uid, geometryRevision.value, message);
}

function presentMap(): void {
  if (boundaryStyleInteractive.value && !viewportInteractionActive.value) {
    return;
  }
  if (!surfaceCanvas.value) return;
  const frame = currentRenderFrame();
  const size = frame.viewport;
  renderer.render(surfaceCanvas.value, frame);
  if (renderer.isTerrainReady) {
    presentedBoundaryGeometry.value = frame.boundaryGeometry;
  }
  const objectFrame = {
    map: nativeForeground.value,
    zoom: viewport.zoom.value,
    pan: viewport.pan.value,
    viewport: size,
    annotationImages: annotationImages.value
  };
  if (objectCanvasBelow.value) {
    objectRenderer.render(objectCanvasBelow.value, objectFrame, "below");
  }
  if (objectCanvasAbove.value) {
    objectRenderer.render(objectCanvasAbove.value, objectFrame, "above");
  }
  const nextPaintBackdropContentKey = [
    activeMap.value.uid,
    surfaceRevision.value,
    boundaryRevision.value,
    effectPreviewRevision.value,
    preparedBoundaryGeometry.value?.revision ?? -1
  ].join(":");
  if (paintBackdropContentKey !== nextPaintBackdropContentKey) {
    paintBackdropContentKey = nextPaintBackdropContentKey;
    paintBackdropRevision.value += 1;
  }
  if (
    renderer.isTerrainReady &&
    (!nativeVisualsActive.value || nativeVisualsReady.value) &&
    paperTextureReady.value &&
    oceanTextureReady.value &&
    annotationImagesReady.value &&
    !viewportInteractionActive.value &&
    !appearanceInteractive.value &&
    !effectsInteractive.value &&
    !boundaryGeometryPending.value &&
    preparedBoundaryGeometry.value?.mapUid === activeMap.value.uid &&
    preparedBoundaryGeometry.value.revision === geometryRevision.value
  ) {
    renderedSurfaceGeometry = geometryRevision.value;
    renderedMapDisplayTarget = store.captureMapDisplayTarget();
    acknowledgePreparedGeometry();
  }
  if (!canvas.value) return;
  canvas.value.dataset.effectsBackend = renderer.effectsBackend;
  canvas.value.dataset.effectsDiagnostic = renderer.effectsDiagnostic;
  effectsError.value = renderer.effectsError;
  canvas.value.dataset.renderMs = renderer.lastRenderDuration.toFixed(2);
  canvas.value.dataset.terrainReady = String(renderer.isTerrainReady);
  canvas.value.dataset.mapDisplayReady = String(isCurrentMapDisplayReady());
  canvas.value.dataset.mapRenderCount = String(++mapRenderCount);
  syncEffectPreviewCanvas();
}

function drawEffectPreview(): void {
  effectFrame = 0;
  try {
    presentEffectPreview();
  } catch (error) {
    onMapDisplayFailure(error instanceof Error ? error.message : String(error));
  }
}

function presentEffectPreview(): void {
  if (!canvas.value || !surfaceCanvas.value) return;
  if (!renderer.renderEffectPreview(surfaceCanvas.value, currentRenderFrame())) {
    scheduleMapDraw();
    return;
  }
  canvas.value.dataset.effectsBackend = renderer.effectsBackend;
  canvas.value.dataset.effectsDiagnostic = renderer.effectsDiagnostic;
  canvas.value.dataset.effectRenderMs = renderer.lastEffectRenderDuration.toFixed(2);
  effectsError.value = renderer.effectsError;
  canvas.value.dataset.effectRenderCount = String(++effectRenderCount);
  syncEffectPreviewCanvas();
}

function requestBoundaryGeometry(): void {
  if (renderMemoryReleased) return;
  const map = activeMap.value;
  const revision = geometryRevision.value;
  if (boundaryGeometryClient.isPending(map.uid, revision)) return;
  const serial = ++boundaryRequestSerial;
  if (preparedBoundaryGeometry.value?.mapUid !== map.uid) {
    preparedBoundaryGeometry.value = null;
    presentedBoundaryGeometry.value = null;
    renderedSurfaceGeometry = -1;
    renderedBoundaryGeometry = -1;
    renderedBoundaryRevision = -1;
    renderedMapDisplayTarget = null;
  }
  if (
    preparedBoundaryGeometry.value?.mapUid === map.uid &&
    preparedBoundaryGeometry.value.revision === revision &&
    preparedBoundaryGeometry.value.fields
  ) {
    boundaryGeometryPending.value = false;
    scheduleDraw();
    return;
  }
  const hasCurrentGeometry = preparedBoundaryGeometry.value?.mapUid === map.uid &&
    preparedBoundaryGeometry.value.revision === revision;
  boundaryGeometryPending.value = !hasCurrentGeometry;
  if (boundaryGeometryPending.value) scheduleMapDraw();
  if (tools.interactionActive.value) return;
  const dirtyRegion = geometryDirtyRegion.value?.mapUid === map.uid &&
    geometryDirtyRegion.value.revision === revision
    ? geometryDirtyRegion.value
    : undefined;
  boundaryGeometryClient.request(map, revision, (refined) => {
    if (
      serial !== boundaryRequestSerial ||
      refined.mapUid !== activeMap.value.uid ||
      refined.revision !== geometryRevision.value
    ) return;
    
    
    if (refined.fields && store.pendingRasterEditCount > 0) return;
    const previousTerrainCoast = preparedBoundaryGeometry.value?.terrainCoast;
    preparedBoundaryGeometry.value = refined;
    boundaryGeometryPending.value = false;
    renderedBoundaryGeometry = -1;
    if (refined.terrainCoast !== previousTerrainCoast) {
      renderedSurfaceGeometry = -1;
      renderedMapDisplayTarget = null;
    }
    scheduleMapDraw();
  }, dirtyRegion?.bounds, terrainRevision.value, (message) => {
    if (serial !== boundaryRequestSerial || map.uid !== activeMap.value.uid || revision !== geometryRevision.value) return;
    boundaryGeometryPending.value = false;
    loadingMapUid.value = null;
    tools.failGeometry(revision);
    store.reportMapDisplayFailure(map.uid, revision, message);
  }, dirtyRegion?.rasterBounds).then((prepared) => {
    if (serial !== boundaryRequestSerial) return;
    if (
      !prepared ||
      prepared.mapUid !== activeMap.value.uid ||
      prepared.revision !== geometryRevision.value
    ) {
      boundaryGeometryPending.value = false;
      scheduleMapDraw();
      return;
    }
    if (preparedBoundaryGeometry.value === prepared) {
      boundaryGeometryPending.value = false;
      scheduleMapDraw();
      return;
    }
    preparedBoundaryGeometry.value = prepared;
    boundaryGeometryPending.value = false;
    renderedSurfaceGeometry = -1;
    renderedBoundaryGeometry = -1;
    renderedBoundaryRevision = -1;
    renderedMapDisplayTarget = null;
    scheduleMapDraw();
  });
}

function onBoundaryRendered(revision: number): void {
  renderedBoundaryGeometry = revision;
  renderedBoundaryRevision = boundaryRevision.value;
  acknowledgePreparedGeometry();
}

function acknowledgePreparedGeometry(): void {
  const revision = geometryRevision.value;
  if (tools.interactionActive.value || boundaryGeometryPending.value || renderedSurfaceGeometry !== revision) return;
  const preparedMatches = preparedBoundaryGeometry.value?.mapUid === activeMap.value.uid
    && preparedBoundaryGeometry.value.revision === revision;
  if (!preparedMatches || renderedBoundaryGeometry !== revision) return;
  tools.acknowledgeGeometry(revision);
  store.markGeometryDisplayReady(activeMap.value.uid, revision);
  if (!isCurrentMapDisplayReady()) return;
  const readyTarget = store.captureMapDisplayTarget();
  store.markMapDisplayReady(readyTarget);
  warmRasterEditWorker();
  if (loadingMapUid.value === readyTarget.mapUid) {
    loadingMapUid.value = null;
    writeDesktopLog("info", "map_display.ready", "Map display is ready", {
      ...readyTarget, width: activeMap.value.width, height: activeMap.value.height,
      nativeArtwork: nativeVisualsActive.value, renderMs: renderer.lastRenderDuration
    });
  }
  if (canvas.value) canvas.value.dataset.mapDisplayReady = "true";
}

function isCurrentMapDisplayReady(): boolean {
  const rendered = renderedMapDisplayTarget;
  if (!rendered
    || (nativeVisualsActive.value && !nativeVisualsReady.value)
    || !paperTextureReady.value
    || !oceanTextureReady.value
    || !annotationImagesReady.value
    || viewportInteractionActive.value
    || appearanceInteractive.value
    || effectsInteractive.value
    || boundaryStyleInteractive.value) return false;
  const current = store.captureMapDisplayTarget();
  return rendered.mapUid === current.mapUid
    && rendered.surfaceRevision === current.surfaceRevision
    && rendered.terrainRevision === current.terrainRevision
    && rendered.geometryRevision === current.geometryRevision
    && rendered.appearanceRevision === current.appearanceRevision
    && rendered.effectsRevision === current.effectsRevision
    && renderedBoundaryGeometry === current.geometryRevision
    && renderedBoundaryRevision === current.boundaryRevision;
}

function syncEffectPreviewCanvas(): void {
  const layer = effectsLayer.value;
  if (!layer) return;
  const preview = renderer.effectPreviewCanvas;
  for (const child of Array.from(layer.children)) {
    if (child !== preview) child.remove();
  }
  if (!preview) return;
  if (preview.parentElement !== layer) layer.append(preview);
  preview.className = "map-effects-preview-canvas";
  preview.style.width = `${activeMap.value.width * viewport.zoom.value}px`;
  preview.style.height = `${activeMap.value.height * viewport.zoom.value}px`;
  preview.style.transform = `translate3d(${viewport.pan.value.x}px, ${viewport.pan.value.y}px, 0)`;
}

const mapContentLayer = computed(() => activeMap.value.visualLayers.find((layer) => layer.kind === "map") ?? null);
watch(() => activeMap.value.uid, () => { paintPresentationRevisions.value = new Map(); });

function onPaintLayerPresented(layerId: string): void {
  const revisions = new Map(paintPresentationRevisions.value);
  revisions.set(layerId, (revisions.get(layerId) ?? 0) + 1);
  paintPresentationRevisions.value = revisions;
}

function paintBackdropRevisionFor(layerId: string): number {
  let revision = paintBackdropRevision.value;
  for (const layer of activeMap.value.visualLayers) {
    if (layer.id === layerId) break;
    if (layer.visible && layer.opacity > 0) revision += paintPresentationRevisions.value.get(layer.id) ?? 0;
  }
  return revision;
}
const mapContentLayerIndex = computed(() => activeMap.value.visualLayers.findIndex((layer) => layer.kind === "map"));
const mapContentStyle = computed<CSSProperties>(() => ({
  zIndex: 10 + Math.max(0, mapContentLayerIndex.value) * 3,
  opacity: mapContentLayer.value?.opacity ?? 1
}));

function stackStyle(opacity: number, index: number): CSSProperties {
  return { zIndex: 10 + index * 3, opacity };
}

function capturePaintBackdrop(
  layerId: string,
  width: number,
  height: number,
  transform: { scale: number; offsetX: number; offsetY: number }
): HTMLCanvasElement | null {
  const container = host.value;
  if (!container || width <= 0 || height <= 0) return null;
  const targetIndex = activeMap.value.visualLayers.findIndex((layer) => layer.id === layerId);
  if (targetIndex <= 0) return null;
  const roots = Array.from(container.querySelectorAll<HTMLElement>("[data-visual-layer-id]"));
  const backdrop = document.createElement("canvas");
  backdrop.width = width;
  backdrop.height = height;
  const context = backdrop.getContext("2d", { alpha: true });
  if (!context) {
    backdrop.width = 0;
    backdrop.height = 0;
    return null;
  }
  const containerBounds = container.getBoundingClientRect();
  for (let index = 0; index < targetIndex; index += 1) {
    const layer = activeMap.value.visualLayers[index]!;
    if (!layer.visible || layer.opacity <= 0) continue;
    const root = roots.find((candidate) => candidate.dataset.visualLayerId === layer.id);
    if (!root) continue;
    const sources = root.classList.contains("map-content-layer") || root.classList.contains("map-paint-layer-stack")
      ? Array.from(root.querySelectorAll<HTMLElement>("canvas, img"))
          .sort((left, right) => compareStackingOrder(left, right, root))
      : [root];
    for (const source of sources) {
      drawBackdropElement(context, source, root, containerBounds, transform, layer.opacity);
    }
  }
  return backdrop;
}

function drawBackdropElement(
  context: CanvasRenderingContext2D,
  source: HTMLElement,
  root: HTMLElement,
  containerBounds: DOMRect,
  transform: { scale: number; offsetX: number; offsetY: number },
  layerOpacity: number
): void {
  if (!(source instanceof HTMLCanvasElement || source instanceof HTMLImageElement)) return;
  const sourceStyle = getComputedStyle(source);
  if (sourceStyle.display === "none" || sourceStyle.visibility === "hidden") return;
  const bounds = source.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) return;
  const scale = transform.scale / viewport.zoom.value;
  let opacity = layerOpacity;
  for (let current = source.parentElement; current && current !== root; current = current.parentElement) {
    const value = Number.parseFloat(getComputedStyle(current).opacity);
    if (Number.isFinite(value)) opacity *= value;
  }
  context.save();
  context.globalAlpha = opacity;
  try {
    context.drawImage(
      source,
      (bounds.left - containerBounds.left - viewport.pan.value.x) * scale + transform.offsetX,
      (bounds.top - containerBounds.top - viewport.pan.value.y) * scale + transform.offsetY,
      bounds.width * scale,
      bounds.height * scale
    );
  } catch {
    
  }
  context.restore();
}

function sampleVisualColor(screen: Point): string | null {
  const container = host.value;
  if (!container) return null;
  const bounds = container.getBoundingClientRect();
  const clientX = bounds.left + screen.x;
  const clientY = bounds.top + screen.y;
  const renderClasses = [
    "map-image-layer",
    "map-surface-canvas",
    "map-effects-preview-canvas",
    "map-object-canvas",
    "map-boundary-layer",
    "map-linework-layer",
    "map-paint-layer",
    "map-paint-layer-icons",
    "map-paint-layer-transition",
    "map-paint-layer-overlay"
  ];
  const selector = renderClasses.map((className) => `.${className}`).join(",");
  const elements = Array.from(container.querySelectorAll<HTMLElement>(selector))
    .filter((element) => {
      if (getComputedStyle(element).visibility === "hidden") return false;
      const rect = element.getBoundingClientRect();
      return clientX >= rect.left && clientX < rect.right && clientY >= rect.top && clientY < rect.bottom;
    })
    .sort((left, right) => compareStackingOrder(left, right, container));
  let red = 0;
  let green = 0;
  let blue = 0;
  let alpha = 0;
  for (const element of elements) {
    const sample = sampleElementPixel(element, clientX, clientY);
    if (!sample || sample[3] <= 0) continue;
    const sourceAlpha = sample[3] / 255 * accumulatedOpacity(element, container);
    const resultAlpha = sourceAlpha + alpha * (1 - sourceAlpha);
    if (resultAlpha <= 0) continue;
    red = (sample[0] * sourceAlpha + red * alpha * (1 - sourceAlpha)) / resultAlpha;
    green = (sample[1] * sourceAlpha + green * alpha * (1 - sourceAlpha)) / resultAlpha;
    blue = (sample[2] * sourceAlpha + blue * alpha * (1 - sourceAlpha)) / resultAlpha;
    alpha = resultAlpha;
  }
  if (alpha <= 0) return null;
  const hex = [red, green, blue]
    .map((value) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0"))
    .join("");
  return `#${hex}`;
}

function sampleElementPixel(
  element: HTMLElement,
  clientX: number,
  clientY: number
): [number, number, number, number] | null {
  const bounds = element.getBoundingClientRect();
  if (bounds.width <= 0 || bounds.height <= 0) return null;
  try {
    if (element instanceof HTMLCanvasElement) {
      const x = Math.max(0, Math.min(element.width - 1, Math.floor((clientX - bounds.left) / bounds.width * element.width)));
      const y = Math.max(0, Math.min(element.height - 1, Math.floor((clientY - bounds.top) / bounds.height * element.height)));
      const context = element.getContext("2d", { willReadFrequently: true });
      if (context) return [...context.getImageData(x, y, 1, 1).data] as [number, number, number, number];
      const bitmap = element.getContext("bitmaprenderer");
      if (bitmap) {
        const scratch = document.createElement("canvas");
        scratch.width = 1;
        scratch.height = 1;
        const scratchContext = scratch.getContext("2d", { willReadFrequently: true });
        if (!scratchContext) return null;
        scratchContext.drawImage(element, x, y, 1, 1, 0, 0, 1, 1);
        return [...scratchContext.getImageData(0, 0, 1, 1).data] as [number, number, number, number];
      }
      const webgl = element.getContext("webgl2");
      if (!webgl) return null;
      const pixel = new Uint8Array(4);
      webgl.readPixels(x, element.height - y - 1, 1, 1, webgl.RGBA, webgl.UNSIGNED_BYTE, pixel);
      return [...pixel] as [number, number, number, number];
    }
    if (element instanceof HTMLImageElement && element.naturalWidth > 0 && element.naturalHeight > 0) {
      const scratch = document.createElement("canvas");
      scratch.width = 1;
      scratch.height = 1;
      const context = scratch.getContext("2d", { willReadFrequently: true });
      if (!context) return null;
      const x = Math.max(0, Math.min(element.naturalWidth - 1, Math.floor((clientX - bounds.left) / bounds.width * element.naturalWidth)));
      const y = Math.max(0, Math.min(element.naturalHeight - 1, Math.floor((clientY - bounds.top) / bounds.height * element.naturalHeight)));
      context.drawImage(element, x, y, 1, 1, 0, 0, 1, 1);
      const sample = [...context.getImageData(0, 0, 1, 1).data] as [number, number, number, number];
      scratch.width = 0;
      scratch.height = 0;
      return sample;
    }
  } catch {
    return null;
  }
  return null;
}

function accumulatedOpacity(element: HTMLElement, stop: HTMLElement): number {
  let opacity = 1;
  for (let current: HTMLElement | null = element; current && current !== stop; current = current.parentElement) {
    const value = Number.parseFloat(getComputedStyle(current).opacity);
    if (Number.isFinite(value)) opacity *= value;
  }
  return opacity;
}

function compareStackingOrder(left: HTMLElement, right: HTMLElement, stop: HTMLElement): number {
  const leftPath = stackingPath(left, stop);
  const rightPath = stackingPath(right, stop);
  const length = Math.max(leftPath.length, rightPath.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (leftPath[index] ?? 0) - (rightPath[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
}

function stackingPath(element: HTMLElement, stop: HTMLElement): number[] {
  const path: number[] = [];
  for (let current: HTMLElement | null = element; current && current !== stop; current = current.parentElement) {
    const value = Number.parseInt(getComputedStyle(current).zIndex, 10);
    path.unshift(Number.isFinite(value) ? value : 0);
  }
  return path;
}

function drawOverlay(timestamp?: number): void {
  overlayFrame = 0;
  if (!tools.interactionActive.value && timestamp !== undefined && timestamp === terrainFrameTimestamp && renderer.lastRenderDuration > 8) {
    scheduleOverlayDraw();
    return;
  }
  if (!canvas.value) return;
  const brushInputPending = tools.flushBrushInput(BRUSH_INPUT_FRAME_BUDGET_MS);
  overlayRenderer.render(canvas.value, {
    map: activeMap.value,
    geometryRevision: geometryRevision.value,
    terrainRevision: terrainRevision.value,
    selectionRevision: selectionRevision.value,
    selectionOpacity: mapContentLayer.value?.visible === false ? 0 : mapContentLayer.value?.opacity ?? 1,
    boundaryGeometry: presentedBoundaryGeometry.value,
    boundaryGeometryPending: boundaryGeometryPending.value,
    zoom: viewport.zoom.value,
    pan: viewport.pan.value,
    viewport: viewport.size(),
    viewportInteractive: viewportInteractionActive.value,
    previewSession: tools.previewSession.value,
    previewDelta: tools.consumePreviewDelta(),
    previewStyle: tools.previewStyle(),
    pendingRasterPreviews: tools.pendingRasterPreviews.value,
    cutPaths: tools.cutPaths.value,
    cutPath: tools.cutPath.value,
    cutSnapPoint: tools.cutSnapPoint.value,
    paintSnapPoint: tools.paintSnapPoint.value,
    paintSnapSource: tools.paintSnapSource.value,
    boundaryHighlight: tools.boundaryHighlight.value,
    brushCursor: tools.hoverMapPoint.value && activeTool.value === "paint"
      ? {
          position: tools.paintSnapSource.value ?? tools.hoverMapPoint.value,
          size: paintBrushSize.value,
          shape: "circle",
          terrain: "land",
          erasing: paintBrushMode.value === "erase",
          color: paintColor.value,
          hardness: paintHardness.value,
          eyedropper: tools.paintEyedropperActive.value
        }
      : tools.hoverMapPoint.value && (activeTool.value === "brush" || activeTool.value === "erase" || activeTool.value === "fill")
      ? {
          position: tools.hoverMapPoint.value,
          size: activeTool.value === "fill" ? activeMap.value.gridSize : brushSize.value,
          shape: activeTool.value === "fill" ? "square" : brushShape.value,
          terrain: brushTerrain.value,
          erasing: activeTool.value === "erase"
        }
      : null,
    selectionRect: tools.selectionRect.value,
    selectionPath: tools.selectionPath.value,
    selectedLabelId: selectedLabelId.value,
    selectedLabelIds: selectedLabelIds.value,
    selectedAnnotationId: selectedAnnotationId.value,
    selectedAnnotationIds: selectedAnnotationIds.value,
    objectResizeEnabled: activeTool.value === "select" && movingAnnotationGroupId.value === null,
    economyOverlay: activeTool.value === "tax" ? currentEconomyOverlayFrame() : null,
    selection: selection.value,
    showAllAreaIds: showAllAreaIds.value,
    passages: selectedPassages.value,
    linkTargetPreview: linkPreview.value ? { areaId: linkPreview.value.areaId, alpha: linkPreviewAlpha, geometryRevision: geometryRevision.value } : null
  });
  canvas.value.dataset.overlayRenderMs = overlayRenderer.lastRenderDuration.toFixed(2);
  canvas.value.dataset.overlayRenderCount = String(++overlayRenderCount);
  canvas.value.dataset.brushPreviewCells = String(tools.previewChangeCount());
  canvas.value.dataset.brushInputPending = String(brushInputPending);
  if (brushInputPending) scheduleOverlayDraw();
}

function onContextMenu(event: MouseEvent): void {
  event.preventDefault();
  const screen = { x: event.offsetX, y: event.offsetY };
  const mapPoint = viewport.screenToMap(screen);
  const hit = tools.selectInteractiveObjectAt(mapPoint);
  const areaId = areaAtPoint(activeMap.value, mapPoint);
  contextMenu.value?.open(
    event.clientX,
    event.clientY,
    hit ? { kind: hit.kind, id: hit.id } : null,
    areaId >= 0 ? areaId : null
  );
}

watch([surfaceRevision, theme], scheduleMapDraw);
watch([terrainFillPreview, surfaceRevision], scheduleFillDraw);
watch(preparedBoundaryGeometry, scheduleFillDraw);
watch([revision, selectionRevision, showAllAreaIds, locale, theme], scheduleOverlayDraw);
watch([presentedBoundaryGeometry, boundaryGeometryPending, terrainRevision], scheduleOverlayDraw);
watch([selectedLabelId, selectedLabelIds, selectedAnnotationId, selectedAnnotationIds, movingAnnotationGroupId], scheduleOverlayDraw);
watch(toolNotice, (notice) => {
  if (toolNoticeTimer) clearTimeout(toolNoticeTimer);
  toolNoticeVisible.value = Boolean(notice);
  if (!notice) return;
  toolNoticeTimer = setTimeout(() => {
    toolNoticeVisible.value = false;
    toolNoticeTimer = undefined;
  }, 4500);
}, { flush: "sync" });
watch([() => activeMap.value.uid, geometryRevision], requestBoundaryGeometry, { immediate: true });
watch(boundaryRevision, () => {
  boundaryStyleInteractive.value = true;
  if (boundaryStyleRefineTimer) clearTimeout(boundaryStyleRefineTimer);
  boundaryStyleRefineTimer = setTimeout(() => {
    boundaryStyleInteractive.value = false;
    boundaryStyleRefineTimer = undefined;
    if (boundaryGeometryPending.value || !preparedBoundaryGeometry.value?.fields) requestBoundaryGeometry();
    scheduleMapDraw();
  }, 140);
}, { flush: "sync" });
watch(tools.interactionActive, (active) => {
  if (active) return;
  acknowledgePreparedGeometry();
  if (boundaryGeometryPending.value || !preparedBoundaryGeometry.value?.fields) requestBoundaryGeometry();
}, { flush: "sync" });
watch(viewportInteractionActive, (active) => {
  scheduleDraw();
  if (active) {
    return;
  }
  if (boundaryGeometryPending.value || !preparedBoundaryGeometry.value?.fields) requestBoundaryGeometry();
}, { flush: "sync" });
watch(() => activeMap.value.uid, () => {
  overlayRenderer.invalidate();
  scheduleOverlayDraw();
});
watch([
  activeTool,
  brushSize,
  brushShape,
  brushTerrain,
  lineworkSnapMode,
  paintBrushMode,
  paintBrushSize,
  paintColor,
  paintHardness,
  paintMagnetic,
  tools.paintEyedropperActive
], scheduleOverlayDraw);
watch(activeTool, (tool, previous) => {
  if (previous === "tax" && tool !== "tax") commitEconomyEditor();
});
watch(() => activeMap.value.uid, () => {
  economyEditor.value = null;
});
watch([effectsRevision, effectPreviewRevision], ([nextEffects], [previousEffects]) => {
  effectsInteractive.value = true;
  if (nextEffects !== previousEffects) scheduleMapDraw();
  else scheduleEffectDraw();
  if (effectRefineTimer) clearTimeout(effectRefineTimer);
  
  if (areaEffectPreview.value) return;
  effectRefineTimer = setTimeout(() => {
    effectsInteractive.value = false;
    effectRefineTimer = undefined;
    scheduleDraw();
    if (boundaryGeometryPending.value || !preparedBoundaryGeometry.value?.fields) requestBoundaryGeometry();
  }, EFFECT_REFINE_DELAY_MS);
}, { flush: "sync" });
watch(appearanceRevision, () => {
  appearanceInteractive.value = true;
  scheduleMapDraw();
  if (appearanceRefineTimer) clearTimeout(appearanceRefineTimer);
  appearanceRefineTimer = setTimeout(() => {
    appearanceInteractive.value = false;
    appearanceRefineTimer = undefined;
    scheduleMapDraw();
    if (boundaryGeometryPending.value || !preparedBoundaryGeometry.value?.fields) requestBoundaryGeometry();
  }, 160);
});

onBeforeUnmount(() => {
  stopExportGeometry();
  stopLinkPulse();
  stopPixelRatio();
  stopMemoryRelease();
  stopMemoryRestore();
  if (mapFrame) cancelAnimationFrame(mapFrame);
  if (effectFrame) cancelAnimationFrame(effectFrame);
  if (overlayFrame) cancelAnimationFrame(overlayFrame);
  if (fillFrame) cancelAnimationFrame(fillFrame);
  if (effectRefineTimer) clearTimeout(effectRefineTimer);
  if (appearanceRefineTimer) clearTimeout(appearanceRefineTimer);
  if (boundaryStyleRefineTimer) clearTimeout(boundaryStyleRefineTimer);
  if (toolNoticeTimer) clearTimeout(toolNoticeTimer);
  boundaryGeometryClient.dispose();
  renderer.invalidate();
  textureClipCache.invalidate();
  overlayRenderer.invalidate();
  for (const target of [canvas.value, surfaceCanvas.value, fillCanvas.value, objectCanvasBelow.value, objectCanvasAbove.value]) {
    if (!target) continue;
    target.width = 0;
    target.height = 0;
  }
});
</script>

<template>
  <div
    ref="host"
    class="map-viewport"
    tabindex="0"
    :aria-busy="mapSwitchLoading"
    @keydown="tools.onKeyDown"
    @blur="tools.resetModifierKeys"
  >
    <div class="map-visual-stack">
      <template v-for="(layer, index) in activeMap.visualLayers" :key="layer.id">
        <MapImageLayer
          v-if="layer.kind === 'image' && !layer.texture && layer.visible && layer.opacity > 0 && activeMap.layers.background"
          :source="layer.asset.dataUrl"
          :bounds="displayedImageBounds(layer)"
          @failure="store.reportToolFailure(`${layer.name}：${$event}`)"
          :map-width="activeMap.width"
          :map-height="activeMap.height"
          :zoom="viewport.zoom.value"
          :pan="viewport.pan.value"
          :style="stackStyle(layer.opacity, index)"
          :data-visual-layer-id="layer.id"
        />
      </template>
      <template v-for="(layer, index) in activeMap.visualLayers" :key="layer.id">
        <MapLineworkLayer
          v-if="layer.kind === 'linework'"
          v-show="layer.visible"
          :map="activeMap"
          :layer="layer"
          :active="layer.id === activeVisualLayerId"
          :revision="lineworkRevision + boundaryRevision"
          :zoom="viewport.zoom.value"
          :pan="viewport.pan.value"
          :style="stackStyle(layer.opacity, index)"
          :data-visual-layer-id="layer.id"
        />
      </template>
      <template v-for="(layer, index) in activeMap.visualLayers" :key="layer.id">
        <MapPaintLayer
          v-if="layer.kind === 'paint'"
          v-show="layer.visible"
          :map="activeMap"
          :layer="layer"
          :active="layer.id === activeVisualLayerId"
          :revision="paintRevision + boundaryRevision"
          :zoom="viewport.zoom.value"
          :pan="viewport.pan.value"
          :viewport-interactive="viewportInteractionActive"
          :draft="layer.id === activeVisualLayerId ? tools.paintDraft.value : null"
          :icon-images="annotationImages"
          :boundary-geometry="presentedBoundaryGeometry?.mapUid === activeMap.uid
            ? presentedBoundaryGeometry.geometry
            : null"
          :backdrop-revision="paintBackdropRevisionFor(layer.id)"
          :capture-backdrop="capturePaintBackdrop"
          @presented="onPaintLayerPresented"
          :style="stackStyle(layer.opacity, index)"
          :data-visual-layer-id="layer.id"
        />
      </template>
      <div
        v-show="mapContentLayer?.visible !== false"
        class="map-content-layer"
        :style="mapContentStyle"
        :data-visual-layer-id="mapContentLayer?.id"
      >
        <MapNativeVisualLayer
          v-if="nativeVisualsActive && activeMap.nativeVisuals"
          :key="activeMap.uid"
          :source="activeMap.nativeVisuals"
          :map="displayedNativeMap"
          :revision="geometryRevision + appearanceRevision + boundaryRevision + effectsRevision + imagePreviewRevision"
          :geometry-revision="geometryRevision"
          :dirty-bounds="geometryDirtyRegion?.mapUid === activeMap.uid && geometryDirtyRegion.revision === geometryRevision ? geometryDirtyRegion.bounds : null"
          :object-key="nativeObjectKey"
          :effect-override="areaEffectPreview"
          :zoom="viewport.zoom.value"
          :pan="viewport.pan.value"
          :viewport-interactive="viewportInteractionActive"
          @ready="onNativeVisualReady"
          @geometry="onNativeGeometry"
          @failure="onNativeVisualFailure"
          @style="store.acceptNativeArtworkStyle(activeMap.uid, $event)"
        />
        <canvas ref="surfaceCanvas" class="map-surface-canvas" aria-hidden="true" />
        <div ref="effectsLayer" class="map-effects-preview-layer" aria-hidden="true" />
        <div v-if="!nativeVisualsActive" class="map-texture-images" style="position: absolute; inset: 0; z-index: 2; pointer-events: none">
          <MapImageLayer v-for="layer in textureLayers" :key="layer.id" :source="layer.asset.dataUrl"
            @failure="store.reportToolFailure(`${layer.name}：${$event}`)"
            :clip-path="layer.textureTerrain === 'land' ? textureClips?.land ?? null : layer.textureTerrain === 'sea' ? textureClips?.sea ?? null : undefined"
            :bounds="displayedImageBounds(layer)" :map-width="activeMap.width" :map-height="activeMap.height"
            :zoom="viewport.zoom.value" :pan="viewport.pan.value" :style="{ opacity: layer.opacity }" />
        </div>
        <canvas ref="fillCanvas" class="map-fill-preview-canvas" aria-hidden="true" />
        <canvas ref="objectCanvasBelow" class="map-object-canvas map-object-canvas-below" aria-hidden="true" />
        <MapBoundaryLayer
          :native-visuals-active="nativeVisualsActive"
          :map="activeMap"
          :geometry-revision="geometryRevision"
          :boundary-revision="boundaryRevision"
          :revision="revision"
          :zoom="viewport.zoom.value"
          :pan="viewport.pan.value"
          :prepared-geometry="presentedBoundaryGeometry"
          :viewport-interactive="viewportInteractionActive"
          @rendered="onBoundaryRendered"
          @failure="onMapDisplayFailure"
        />
        <canvas ref="objectCanvasAbove" class="map-object-canvas map-object-canvas-above" aria-hidden="true" />
        <MapFillHoverLayer
          :map="activeMap"
          :area-id="activeTool === 'fill' ? tools.fillHoverAreaId.value : null"
          :geometry-revision="geometryRevision"
          :boundary-geometry="presentedBoundaryGeometry"
          :native-fill-revision="nativeFillRevision"
          :zoom="viewport.zoom.value"
          :pan="viewport.pan.value"
        />
      </div>
    </div>
    <canvas
      ref="canvas"
      :class="['map-canvas', `tool-${activeTool}`]"
      :data-brush-preview="tools.hoverMapPoint.value && (activeTool === 'brush' || activeTool === 'erase' || activeTool === 'fill')
        ? `${brushShape}:${brushSize}:${activeTool === 'erase' ? 'erase' : brushTerrain}`
        : undefined"
      :data-linework-snap-mode="activeTool === 'linework' ? lineworkSnapMode : undefined"
      :data-paint-mode="activeTool === 'paint' ? paintBrushMode : undefined"
      :data-paint-magnetic="activeTool === 'paint' ? paintMagnetic : undefined"
      :data-zoom="viewport.zoom.value"
      :data-pan-x="viewport.pan.value.x"
      :data-pan-y="viewport.pan.value.y"
      :data-cut-snap="tools.cutSnapPoint.value
        ? `${tools.cutSnapPoint.value.x}:${tools.cutSnapPoint.value.y}`
        : undefined"
      :data-cut-preview-count="tools.cutPaths.value.length"
      :data-area-merge-pending="tools.areaMergePending.value"
      :data-boundary-highlight="tools.boundaryHighlight.value
        ? `${tools.boundaryHighlight.value.areaA}:${tools.boundaryHighlight.value.areaB}`
        : undefined"
      :data-effects-interactive="effectsInteractive"
      :style="{ cursor: tools.objectResizeCursor.value ?? undefined }"
      @pointerdown="tools.onPointerDown"
      @pointermove="tools.onPointerMove"
      @pointerup="tools.onPointerUp"
      @pointercancel="tools.onPointerCancel"
      @lostpointercapture="tools.onPointerCancel"
      @pointerleave="tools.onPointerLeave"
      @wheel="viewport.onWheel"
      @contextmenu="onContextMenu"
      @dragover="onAnnotationDragOver"
      @drop="onAnnotationDrop"
    />
    <output
      v-if="mapSwitchLoading"
      class="visually-hidden"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >{{ t('operation.refreshingMapDisplay') }} · {{ activeMap.name }}</output>
    <div
      v-if="nativeVisualEditUnsupported"
      class="map-tool-notice native-appearance-notice"
      role="alert"
    >
      <span>{{ t(nativeTerrainRecoverable ? 'status.nativeAppearanceRecoverable' : 'error.nativeVisualEditUnsupported') }}</span>
      <button v-if="nativeTerrainRecoverable" class="command-button" type="button" @click="store.restoreNativeTerrainAppearance">
        {{ t('history.restoreNativeAppearance') }}
      </button>
    </div>
    <output
      v-else-if="effectsError"
      class="map-tool-notice"
      role="alert"
    >{{ t('error.areaEffectsRender', { error: effectsError }) }}</output>
    <div v-else-if="store.failedRasterEdit" class="map-tool-notice" role="alert">
      <span>{{ store.failedRasterEdit.message }}</span>
      <button class="command-button" type="button" @click="store.resolveFailedRasterEdit(true)">重试</button>
      <button class="command-button" type="button" @click="store.resolveFailedRasterEdit(false)">取消此操作</button>
    </div>
    <output
      v-else-if="toolNotice && toolNoticeVisible"
      class="map-tool-notice"
      role="alert"
    >{{ toolNotice.message }}</output>
    <output
      v-if="tools.areaMergePending.value"
      class="map-boundary-merge-progress"
      role="status"
      aria-live="polite"
    ><LoaderCircle :size="18" aria-hidden="true" /><span>{{ t('status.mergingBoundary') }}</span></output>
    <input
      v-if="tools.labelPlacement.value"
      ref="labelInput"
      v-model="labelDraft"
      class="map-label-input"
      :style="labelInputStyle"
      :placeholder="t('label.inputPlaceholder')"
      :aria-label="t('label.inputPlaceholder')"
      maxlength="500"
      @pointerdown.stop
      @click.stop
      @keydown.enter.prevent="commitPendingLabel"
      @keydown.esc.prevent="cancelPendingLabel"
      @blur="commitPendingLabel"
    />
    <input
      v-if="economyEditor && economyEditor.field !== 'type'"
      ref="economyInput"
      v-model="economyEditor.draft"
      class="map-economy-input"
      :style="economyEditorStyle"
      type="number"
      inputmode="numeric"
      :min="economyEditor.field === 'tax' ? MIN_AREA_TAX : 0"
      :max="MAX_AREA_TAX"
      step="1"
      :aria-label="t(economyEditor.field === 'tax' ? 'area.money' : 'area.industry')"
      @pointerdown.stop
      @click.stop="economyInput?.select()"
      @keydown.enter.prevent="commitEconomyEditorAndFocus"
      @keydown.esc.prevent="cancelEconomyEditor"
      @blur="commitEconomyEditor"
    />
    <select
      v-else-if="economyEditor?.field === 'type'"
      ref="economySelect"
      v-model="economyEditor.draft"
      class="map-economy-select"
      :style="economyEditorStyle"
      :aria-label="t('area.regionType')"
      @pointerdown.stop
      @click.stop
      @change="commitEconomyEditorAndFocus"
      @keydown.esc.prevent="cancelEconomyEditor"
      @blur="commitEconomyEditor"
    >
      <option v-for="option in areaTypeOptions" :key="option.value" :value="option.value">{{ option.label }}</option>
    </select>
    <MapContextMenu ref="contextMenu" />
    <MapTransformOverlay :zoom="viewport.zoom.value" :pan="viewport.pan.value" @preview="previewImage"
      @pan="viewport.pan.value = $event" @wheel="viewport.onWheel" />
    <QuickLineworkDialog ref="quickLineworkDialog" @closed="host?.focus({ preventScroll: true })" />
    <TerrainBoundaryMergeDialog ref="terrainBoundaryMergeDialog" @closed="host?.focus({ preventScroll: true })" />
    <output v-if="activeToolModeLabel" class="map-tool-mode-indicator" role="status">{{ activeToolModeLabel }}</output>
    <output class="zoom-indicator" :aria-label="t('map.zoom')">{{ viewport.zoomLabel }}</output>
  </div>
</template>
