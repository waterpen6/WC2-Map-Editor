<script setup lang="ts">
import { t } from "@wc2/i18n";
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, toRaw, watch } from "vue";
import type { MapDocument, PaintStroke, PaintVisualLayer, Point } from "@wc2/domain";
import {
  createPaintBoundaryPaths, createPaintIconStrokeCursor, PaintIconRasterCache,
  renderPaintLayerStrokes, visitPaintIconStrokeRenderInstances,
  type PaintIconRenderInstance, type PaintIconStrokeCursor, type PaintRenderTransform
} from "@wc2/render-primitives";
import type { BoundaryInstanceGeometry } from "@/render/boundary-instance-geometry";
import { PaintIconWebglCompositor } from "@/render/paint-icon-webgl-compositor";
import { PaintTileRenderer } from "@/render/paint-tile-renderer";
import { PAINT_TILE_GUTTER, PAINT_TILE_PIXELS, type PaintTileAddress } from "@/render/paint-tile-layout";
import { observeRenderPixelRatio, renderPixelRatio } from "@/render/render-pixel-ratio";
import { onRenderMemoryRelease, onRenderMemoryRestore } from "@/services/app-memory-pressure";

const props = defineProps<{
  map: MapDocument;
  layer: PaintVisualLayer;
  active: boolean;
  revision: number;
  zoom: number;
  pan: Point;
  viewportInteractive: boolean;
  draft?: PaintStroke | null;
  iconImages: ReadonlyMap<string, CanvasImageSource>;
  boundaryGeometry: BoundaryInstanceGeometry | null;
  backdropRevision: number;
  captureBackdrop?: (layerId: string, width: number, height: number, transform: PaintRenderTransform) => HTMLCanvasElement | null;
}>();
const emit = defineEmits<{ presented: [layerId: string] }>();

const host = ref<HTMLDivElement | null>(null);
const canvas = ref<HTMLCanvasElement | null>(null);
const overlayCanvas = ref<HTMLCanvasElement | null>(null);
const iconCanvas = ref<HTMLCanvasElement | null>(null);
const iconRasterCache = new PaintIconRasterCache();
const committedPaintPreviews = shallowRef<readonly PaintStroke[]>([]);
const committedIconOverlayIds = new Set<string>();
const pendingIconPreviews = new Map<string, { stroke: PaintStroke; state: IconDraftState | null }>();
let knownStrokeIds = new Set(props.layer.strokes.map((stroke) => stroke.id));
let renderer: PaintTileRenderer | null = null;
let iconCompositor: PaintIconWebglCompositor | null = null;
let sceneDirty = true;
let backdropDirty = false;
let frame = 0;
let renderCount = 0;
let resizeObserver: ResizeObserver | null = null;
let released = false;
let creationFailed = false;

interface IconDraftState {
  id: string;
  pointCount: number;
  source: CanvasImageSource;
  transform: PaintRenderTransform;
  cursor: PaintIconStrokeCursor;
  complete: boolean;
}
let iconDraftState: IconDraftState | null = null;

const vectorPaintPreviews = computed(() => {
  const strokes = [...committedPaintPreviews.value];
  if (props.draft && props.draft.mode !== "icon") strokes.push(props.draft);
  return strokes.map((stroke) => ({ id: stroke.id, path: paintPreviewPath(stroke.points),
    color: paintPreviewColor(stroke), opacity: paintPreviewOpacity(stroke),
    width: stroke.size, dash: paintPreviewDash(stroke) }));
});
const paintPreviewClipId = computed(() => `paint-preview-${props.layer.id.replace(/[^a-z0-9_-]/gi, "-")}`);

function paintPreviewPath(points: readonly Point[]): string {
  const first = points[0];
  if (!first) return "";
  const stride = Math.max(1, Math.ceil(points.length / 2048));
  let path = `M${first.x.toFixed(2)} ${first.y.toFixed(2)}`;
  for (let index = stride; index < points.length; index += stride) {
    const point = points[index]!;
    path += `L${point.x.toFixed(2)} ${point.y.toFixed(2)}`;
  }
  const last = points.at(-1)!;
  if ((points.length - 1) % stride !== 0) path += `L${last.x.toFixed(2)} ${last.y.toFixed(2)}`;
  return path;
}

function paintPreviewColor(stroke: PaintStroke): string {
  if (stroke.mode === "erase") return props.map.style.selectedColor;
  if (stroke.mode === "blur") return "#4d8fb8";
  if (stroke.mode === "sharpen") return "#d18b2c";
  return stroke.color;
}
function paintPreviewOpacity(stroke: PaintStroke): number {
  if (stroke.mode === "airbrush") return Math.max(0.12, stroke.opacity * stroke.flow * 0.8);
  if (stroke.mode === "blur" || stroke.mode === "sharpen" || stroke.mode === "erase") return 0.58;
  return Math.max(0.15, stroke.opacity * 0.82);
}
function paintPreviewDash(stroke: PaintStroke): string | undefined {
  if (stroke.mode === "dissolve") return `${Math.max(1, stroke.size * 0.06)} ${Math.max(1, stroke.size * 0.1)}`;
  if (stroke.mode === "blur" || stroke.mode === "sharpen" || stroke.mode === "erase") {
    return `${Math.max(2, stroke.size * 0.18)} ${Math.max(2, stroke.size * 0.12)}`;
  }
  return undefined;
}

function scheduleRender(): void {
  if (!released && !frame) frame = requestAnimationFrame(render);
}

function invalidateScene(): void { sceneDirty = true; scheduleRender(); }

function syncScene(): void {
  if (!renderer || !sceneDirty) return;
  const style = props.map.style;
  const needsBoundary = props.layer.strokes.some((stroke) => stroke.boundaryPlacement === "below");
  renderer.updateScene({ width: props.map.width, height: props.map.height,
    strokes: props.layer.strokes.map((stroke) => toRaw(stroke)),
    boundaryGeometry: needsBoundary && props.map.layers.borders && props.boundaryGeometry ? toRaw(props.boundaryGeometry) : null,
    boundaryStyle: { borderWidth: style.borderWidth, borderLineStyle: style.borderLineStyle,
      internalDashLength: style.internalDashLength, internalDashGap: style.internalDashGap,
      seaBorderWidth: style.seaBorderWidth, seaBorderLineStyle: style.seaBorderLineStyle,
      seaInternalDashLength: style.seaInternalDashLength, seaInternalDashGap: style.seaInternalDashGap,
      coastWidth: style.coastWidth, coastLineStyle: style.coastLineStyle }
  }, props.iconImages, backdropDirty);
  sceneDirty = false;
  backdropDirty = false;
  const ids = new Set(props.layer.strokes.map((stroke) => stroke.id));
  for (const stroke of props.layer.strokes) {
    if (knownStrokeIds.has(stroke.id) || stroke.mode !== "icon" || committedIconOverlayIds.has(stroke.id)) continue;
    committedIconOverlayIds.add(stroke.id);
    pendingIconPreviews.set(stroke.id, { stroke: toRaw(stroke), state: iconDraftState?.id === stroke.id ? iconDraftState : null });
  }
  knownStrokeIds = ids;
  committedPaintPreviews.value = committedPaintPreviews.value.filter((stroke) => ids.has(stroke.id));
  for (const id of committedIconOverlayIds) {
    if (ids.has(id)) continue;
    iconCompositor?.removeBatch(id);
    committedIconOverlayIds.delete(id);
    pendingIconPreviews.delete(id);
  }
}

function render(): void {
  frame = 0;
  const target = canvas.value;
  const viewport = host.value;
  if (!target || !viewport || released) return;
  const start = performance.now();
  if (!props.layer.visible || props.layer.opacity <= 0) {
    releaseCanvases();
    target.style.visibility = "hidden";
    if (iconCanvas.value) iconCanvas.value.style.visibility = "hidden";
    if (overlayCanvas.value) overlayCanvas.value.style.visibility = "hidden";
    return;
  }
  const width = Math.max(1, viewport.clientWidth), height = Math.max(1, viewport.clientHeight);
  const pixelRatio = renderPixelRatio(width, height);
  if (!renderer && !creationFailed) {
    try { renderer = new PaintTileRenderer(target, scheduleRender, onBasePresented, captureTileBackdrop); }
    catch (error) {
      creationFailed = true;
      target.dataset.paintRasterError = error instanceof Error ? error.message : String(error);
      console.error(t("error.paintLayerInit"), error);
    }
  }
  syncScene();
  renderer?.render({ width, height, pixelRatio, zoom: props.zoom, pan: props.pan,
    interactive: props.viewportInteractive || Boolean(props.draft),
    mapWidth: props.map.width, mapHeight: props.map.height },
    committedPaintPreviews.value.length > 0 || committedIconOverlayIds.size > 0, committedPaintPreviews.value.length === 0);
  const transform = viewportTransform(width, height, pixelRatio);
  renderIconOverlay(transform, width, height, pixelRatio);
  target.dataset.paintRenderMs = (performance.now() - start).toFixed(2);
  target.dataset.paintRenderCount = String(++renderCount);
  target.dataset.paintCommittedOverlay = String(committedPaintPreviews.value.length > 0 || committedIconOverlayIds.size > 0);
  target.dataset.paintDraftPoints = String(props.draft?.points.length ?? 0);
  target.dataset.paintPreviewBytes = String(iconCompositor?.retainedBytes ?? 0);
}

function viewportTransform(width: number, height: number, pixelRatio: number): PaintRenderTransform {
  return { scale: pixelRatio * props.zoom, offsetX: pixelRatio * props.pan.x, offsetY: pixelRatio * props.pan.y,
    visible: { x: -props.pan.x / props.zoom, y: -props.pan.y / props.zoom,
      width: width / props.zoom, height: height / props.zoom } };
}

async function captureTileBackdrop(tile: PaintTileAddress): Promise<ImageBitmap | null> {
  const padding = PAINT_TILE_GUTTER;
  const size = PAINT_TILE_PIXELS + padding * 2;
  const transform: PaintRenderTransform = { scale: tile.scale,
    offsetX: -tile.bounds.x * tile.scale + padding, offsetY: -tile.bounds.y * tile.scale + padding,
    visible: { x: tile.bounds.x - padding / tile.scale, y: tile.bounds.y - padding / tile.scale,
      width: size / tile.scale, height: size / tile.scale } };
  const backdrop = props.captureBackdrop?.(props.layer.id, size, size, transform);
  if (!backdrop) return null;
  try { return await createImageBitmap(backdrop, { premultiplyAlpha: "none" }); }
  finally { backdrop.width = 0; backdrop.height = 0; }
}

function renderIconOverlay(transform: PaintRenderTransform, width: number, height: number, pixelRatio: number): void {
  const icons = iconCanvas.value;
  const overlay = overlayCanvas.value;
  if (!icons || !overlay) return;
  const draft = props.draft;
  if (draft?.mode === "icon") iconDraftState = renderIconDraft(draft, transform, icons, iconDraftState, false, 1024);
  let budget = draft?.mode === "icon" ? 1024 : 2048;
  for (const [id, pending] of pendingIconPreviews) {
    if (budget <= 0) break;
    const visits = Math.min(512, budget);
    pending.state = renderIconDraft(pending.stroke, pending.state?.transform ?? transform, icons, pending.state, true, visits);
    budget -= visits;
    if (pending.state?.complete) { iconCompositor?.sealBatch(id); pendingIconPreviews.delete(id); }
  }
  if (pendingIconPreviews.size && !canvas.value?.dataset.paintRasterError) scheduleRender();
  const rendered = iconCompositor?.render(icons, { width, height, pixelRatio, zoom: props.zoom, pan: props.pan,
    mapWidth: props.map.width, mapHeight: props.map.height }, {
    coverage: renderer?.currentCoverage ?? [], committed: committedIconOverlayIds
  });
  icons.style.visibility = rendered ? "visible" : "hidden";
  icons.style.transform = "none";
  overlay.style.visibility = "hidden";
  if (draft?.mode !== "icon" || iconCompositor?.hasBatch(draft.id)) return;
  const pixelsWide = Math.round(width * pixelRatio), pixelsHigh = Math.round(height * pixelRatio);
  if (overlay.width !== pixelsWide || overlay.height !== pixelsHigh) { overlay.width = pixelsWide; overlay.height = pixelsHigh; }
  overlay.style.width = `${width}px`;
  overlay.style.height = `${height}px`;
  overlay.style.transform = "none";
  const context = overlay.getContext("2d", { alpha: true });
  if (!context) return;
  context.clearRect(0, 0, pixelsWide, pixelsHigh);
  const mask = props.map.layers.borders && props.boundaryGeometry ? {
    paths: createPaintBoundaryPaths(props.boundaryGeometry, transform, transform.visible),
    style: props.map.style, scale: transform.scale
  } : null;
  context.save();
  context.beginPath();
  context.rect(transform.offsetX, transform.offsetY, props.map.width * transform.scale, props.map.height * transform.scale);
  context.clip();
  renderPaintLayerStrokes(context, [draft], transform, null, mask, props.iconImages, iconRasterCache);
  context.restore();
  overlay.style.visibility = "visible";
}

function renderIconDraft(draft: PaintStroke, transform: PaintRenderTransform, target: HTMLCanvasElement,
  previous: IconDraftState | null, includeTerminal: boolean, budget: number): IconDraftState | null {
  if (!draft.iconAssetId) return null;
  const source = iconRasterCache.resolve(draft.iconAssetId, draft.iconTintMode, draft.color,
    Math.max(1, draft.size * (1 + draft.iconSizeJitter) * transform.scale), props.iconImages);
  if (!source) return null;
  const dimensions = imageDimensions(source);
  const longest = Math.max(dimensions.width, dimensions.height);
  if (longest <= 0) return null;
  const compositor = iconCompositor ??= PaintIconWebglCompositor.create(target);
  if (!compositor) return null;
  let state = previous;
  if (!previous || previous.id !== draft.id || previous.source !== source || previous.pointCount > draft.points.length
    || previous.pointCount === 1 && draft.points.length > 1 || previous.transform.scale !== transform.scale
    || previous.transform.offsetX !== transform.offsetX || previous.transform.offsetY !== transform.offsetY) {
    if (previous && previous.id !== draft.id && !committedIconOverlayIds.has(previous.id)) compositor.removeBatch(previous.id);
    if (!compositor.resetBatch(draft.id, source, transform, draft.opacity)) return null;
    state = { id: draft.id, pointCount: 0, source, transform, cursor: createPaintIconStrokeCursor(), complete: false };
  }
  const instances: PaintIconRenderInstance[] = [];
  const chunk = visitPaintIconStrokeRenderInstances(draft, transform, state!.cursor, dimensions.width / longest,
    dimensions.height / longest, (instance) => { instances.push(instance); }, includeTerminal, budget);
  compositor.appendInstances(draft.id, instances);
  state!.pointCount = draft.points.length;
  state!.complete = chunk.complete;
  if (!chunk.complete) scheduleRender();
  return state;
}

function imageDimensions(source: CanvasImageSource): { width: number; height: number } {
  const image = source as { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number;
    videoWidth?: number; videoHeight?: number; displayWidth?: number; displayHeight?: number };
  return { width: image.naturalWidth ?? image.videoWidth ?? image.displayWidth ?? image.width ?? 0,
    height: image.naturalHeight ?? image.videoHeight ?? image.displayHeight ?? image.height ?? 0 };
}

function releaseCommittedOverlays(): void {
  iconCompositor?.removeBatches(committedIconOverlayIds);
  committedIconOverlayIds.clear();
  pendingIconPreviews.clear();
  committedPaintPreviews.value = [];
}

function onBasePresented(): void {
  releaseCommittedOverlays();
  emit("presented", props.layer.id);
}

function onContextLost(event: Event): void {
  event.preventDefault();
  released = true;
  releaseCanvases();
}

function onContextRestored(): void {
  released = false;
  invalidateScene();
}

function releaseCanvases(): void {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  renderer?.dispose();
  renderer = null;
  iconCompositor?.dispose();
  iconCompositor = null;
  iconDraftState = null;
  iconRasterCache.clear();
  releaseCommittedOverlays();
  for (const target of [canvas.value, iconCanvas.value, overlayCanvas.value]) {
    if (!target) continue;
    target.width = 0;
    target.height = 0;
    target.dataset.paintPreviewBytes = "0";
    target.dataset.paintTileResidentBytes = "0";
  }
  sceneDirty = true;
  creationFailed = false;
}

const stopMemoryRelease = onRenderMemoryRelease(() => { released = true; releaseCanvases(); });
const stopMemoryRestore = onRenderMemoryRestore(() => { released = false; invalidateScene(); });
const stopPixelRatio = observeRenderPixelRatio(scheduleRender);
watch(() => props.map.uid, () => {
  releaseCanvases(); knownStrokeIds = new Set(props.layer.strokes.map((stroke) => stroke.id)); invalidateScene();
});
watch([() => props.revision, () => props.map.layers.borders, () => props.boundaryGeometry], invalidateScene);
watch(() => props.iconImages, () => { iconRasterCache.clear(); invalidateScene(); });
watch(() => props.backdropRevision, () => { backdropDirty = true; invalidateScene(); });
watch([() => props.zoom, () => props.pan.x, () => props.pan.y, () => props.layer.visible,
  () => props.layer.opacity, () => props.active, () => props.viewportInteractive], scheduleRender);
watch(() => props.draft, (draft, previous) => {
  if (!draft && previous && props.layer.strokes.some((stroke) => stroke.id === previous.id)) {
    if (previous.mode === "icon") {
      committedIconOverlayIds.add(previous.id);
      const stroke = props.layer.strokes.find((stroke) => stroke.id === previous.id)!;
      pendingIconPreviews.set(previous.id, { stroke: toRaw(stroke), state: iconDraftState });
      iconDraftState = null;
    } else {
      committedPaintPreviews.value = [...committedPaintPreviews.value.filter((stroke) => stroke.id !== previous.id), previous];
    }
    invalidateScene();
  } else if (draft?.mode !== "icon" && iconDraftState) {
    if (!committedIconOverlayIds.has(iconDraftState.id)) iconCompositor?.removeBatch(iconDraftState.id);
    iconDraftState = null;
  }
  scheduleRender();
});

onMounted(() => {
  resizeObserver = new ResizeObserver(scheduleRender);
  if (host.value) resizeObserver.observe(host.value);
  invalidateScene();
});
onBeforeUnmount(() => {
  released = true;
  stopMemoryRelease();
  stopMemoryRestore();
  stopPixelRatio();
  resizeObserver?.disconnect();
  releaseCanvases();
});
</script>

<template>
  <div ref="host" class="map-paint-layer-stack" aria-hidden="true">
    <canvas ref="canvas" class="map-paint-layer" @webglcontextlost="onContextLost" @webglcontextrestored="onContextRestored" />
    <canvas ref="iconCanvas" class="map-paint-layer-icons" @webglcontextlost="onContextLost" @webglcontextrestored="onContextRestored" />
    <svg v-show="vectorPaintPreviews.length > 0" class="map-paint-layer-vector-preview">
      <defs>
        <clipPath :id="paintPreviewClipId"><rect x="0" y="0" :width="map.width" :height="map.height" /></clipPath>
      </defs>
      <g :transform="`translate(${pan.x} ${pan.y}) scale(${zoom})`" :clip-path="`url(#${paintPreviewClipId})`">
        <path v-for="preview in vectorPaintPreviews" :key="preview.id" :d="preview.path" fill="none"
          :stroke="preview.color" :stroke-opacity="preview.opacity" :stroke-width="preview.width"
          :stroke-dasharray="preview.dash" stroke-linecap="round" stroke-linejoin="round" />
      </g>
    </svg>
    <canvas ref="overlayCanvas" class="map-paint-layer-overlay" />
    <div v-show="active" class="map-paint-layer-outline" :style="{ left: `${pan.x}px`, top: `${pan.y}px`,
      width: `${map.width * zoom}px`, height: `${map.height * zoom}px`, borderColor: map.style.selectedColor }" />
  </div>
</template>
