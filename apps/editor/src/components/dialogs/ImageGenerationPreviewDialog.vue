<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from "vue";
import { Maximize2, Minimize2, Minus, Plus, Scan, X } from "@lucide/vue";
import { mapContentLayer, textureImageLayers, type ImageVisualLayer, type MapDocument, type MapStyle, type SourceAsset } from "@wc2/domain";
import MapImageLayer from "@/components/MapImageLayer.vue";
import ImageRecognitionControls from '@/components/ImageRecognitionControls.vue';
import { TerrainClipCache } from "@/render/terrain-clip-cache";
import { DEFAULT_GENERATED_MAP_STYLE } from '@/composables/default-map-textures';
import type { ImagePreviewAppearance } from '@/composables/image-preview-appearance';
import { useI18n } from "@/composables/use-i18n";
import { BoundaryGeometryWorkerClient } from "@/composables/boundary-geometry-client";
import { MapRenderer } from "@/render/map-renderer";
import { GpuBoundaryLayerRenderer } from "@/render/gpu-boundary-layer-renderer";
import type { PreparedBoundaryGeometry } from "@/render/boundary-instance-geometry";
import type { ImageRegionPreview } from '@/workers/image-import-protocol';
import { ImageRegionPreviewRenderer } from '@/render/image-region-preview-renderer';
import { imagePreviewGeometry } from '@/render/image-preview-geometry';
import { getOriginalMapTextureTile } from '@wc2/render-primitives';
import { decodeQueuedImagePreview, type DecodedImagePreview } from '@/render/image-preview-decoder';
import { writeDesktopError } from '@/services/desktop-logging';

const props = withDefaults(defineProps<{
  map: MapDocument | null;
  sourceUrl?: string | Blob | undefined;
  busy: boolean;
  current: boolean;
  error: string;
  warnings?: string[] | undefined;
  strict: boolean;
  applying?: boolean;
  regions?: ImageRegionPreview | null;
  partitionEditable?: boolean;
  sizeEditable?: boolean;
  specifiedSize?: { width: number; height: number };
  initialStyle?: MapStyle;
  minimumAreaCount?: number;
  maximumAreaCount?: number;
  textureSources?: { land?: string | SourceAsset | undefined; sea?: string | SourceAsset | undefined };
}>(), { partitionEditable: true, minimumAreaCount: 1, maximumAreaCount: 32768 });
const threshold = defineModel<number>("threshold", { required: true });
const tolerance = defineModel<number>("tolerance", { required: true });
const areaCount = defineModel<number>('areaCount', { default: 30000 });
const landRatio = defineModel<number>('landRatio', { default: 50 });
const strictSubdivision = defineModel<boolean>('strictSubdivision', { default: false });
const sourceSize = defineModel<boolean>('sourceSize', { default: false });
const emit = defineEmits<{ cancel: []; confirm: [appearance: ImagePreviewAppearance] }>();
const { t, number } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const viewport = ref<HTMLDivElement | null>(null);
const terrainCanvas = ref<HTMLCanvasElement | null>(null);
const boundaryCanvas = ref<HTMLCanvasElement | null>(null);
const regionCanvas = ref<HTMLCanvasElement | null>(null);
const regionRenderer = new ImageRegionPreviewRenderer();
const expanded = ref(false);
const sourceView = ref(false);
const sourceReady = ref(false);
const zoom = ref(1);
const pan = reactive({ x: 0, y: 0 });
const size = reactive({ width: 1, height: 1 });
const displayed = shallowRef<MapDocument | null>(null);
const rendered = ref(false);
const readyImages = reactive(new Map<string, string>());
const textureLayers = computed(() => displayed.value ? textureImageLayers(displayed.value) : []);
const texturesReady = computed(() => textureLayers.value.every(layer => readyImages.get(layer.id) === layer.asset.dataUrl));
const finalRendered = computed(() => rendered.value && texturesReady.value);
function imageReady(layer: ImageVisualLayer, ready: boolean): void {
  if (ready) readyImages.set(layer.id, layer.asset.dataUrl);
  else readyImages.delete(layer.id);
}
const renderError = ref("");
const landStrength = ref(Math.round((props.initialStyle ?? DEFAULT_GENERATED_MAP_STYLE).landTextureOpacity * 100));
const seaStrength = ref(Math.round((props.initialStyle ?? DEFAULT_GENERATED_MAP_STYLE).oceanTextureOpacity * 100));
let appearanceInitialized = false;
let appearanceRevision = 0;
function appearance(): ImagePreviewAppearance {
  return { landTextureOpacity: landStrength.value / 100, oceanTextureOpacity: seaStrength.value / 100 };
}
const prepared = shallowRef<PreparedBoundaryGeometry | null>(null);
const textureClipCache = new TerrainClipCache();
const textureClips = computed(() => {
  const map = displayed.value, geometry = prepared.value;
  if (!map || geometry?.mapUid !== map.uid || !geometry.terrainCoast
    || !textureLayers.value.some(layer => layer.textureTerrain === "land" || layer.textureTerrain === "sea")) return null;
  return textureClipCache.clips(map, geometry.revision, geometry.terrainCoast);
});
const client = new BoundaryGeometryWorkerClient();
const renderer = new MapRenderer(scheduleDraw);
const boundaries = new GpuBoundaryLayerRenderer();
let revision = 0;
let frame = 0;
let observer: ResizeObserver | undefined;
let disposed = false;
let paper: CanvasImageSource | null = null;
let ocean: CanvasImageSource | null = null;
interface TextureLoad {
  source: string | Blob;
  controller: AbortController;
  decoded: DecodedImagePreview | null;
  promise: Promise<CanvasImageSource>;
}
const textureLoads = new Map<string, TextureLoad>();
function textureSource(asset: string | SourceAsset | undefined): string | Blob | undefined {
  return typeof asset === 'string' ? asset : asset?.blob ?? asset?.dataUrl;
}
function releaseTexture(load: TextureLoad | undefined): void {
  load?.controller.abort();
  load?.decoded?.release();
}
function loadTexture(role: 'land' | 'sea', asset: string | SourceAsset | undefined): Promise<CanvasImageSource | null> {
  const source = textureSource(asset);
  const cached = textureLoads.get(role);
  if (source && cached?.source === source) return cached.promise;
  releaseTexture(cached);
  textureLoads.delete(role);
  if (!source) return Promise.resolve(null);
  const controller = new AbortController();
  const load: TextureLoad = { source, controller, decoded: null,
    promise: decodeQueuedImagePreview(source, controller.signal).then(decoded => {
      if (controller.signal.aborted || disposed) {
        decoded.release();
        throw new DOMException('Aborted', 'AbortError');
      }
      load.decoded = decoded;
      return decoded.source;
    }).catch(cause => {
      if (textureLoads.get(role) === load) textureLoads.delete(role);
      if (controller.signal.aborted || disposed) throw cause;
      writeDesktopError('image_preview.texture_failed', cause, {
        role, name: typeof asset === 'string' ? undefined : asset?.name,
        sourceKind: typeof source === 'string' ? source.split(':', 1)[0] : 'blob'
      });
      throw new Error(t('error.imagePreviewDecode'), { cause });
    }) };
  textureLoads.set(role, load);
  return load.promise;
}
let dragging: { id: number; x: number; y: number } | null = null;
let initializeTimer: ReturnType<typeof setTimeout> | undefined;
const dimensions = computed(() => props.regions ?? displayed.value ?? props.map);
const showRegions = computed(() => !!props.regions && (props.busy || !rendered.value));
const fitZoom = computed(() => dimensions.value
  ? Math.min((size.width - 24) / dimensions.value.width, (size.height - 24) / dimensions.value.height) : 1);
const canConfirm = computed(() => props.current && !props.busy && !props.applying && finalRendered.value && !renderError.value && !props.error);

function scheduleDraw() {
  if (frame || disposed) return;
  frame = requestAnimationFrame(draw);
}

function draw() {
  frame = 0;
  if (props.regions && regionCanvas.value && showRegions.value) {
    try { regionRenderer.draw(regionCanvas.value, props.regions, zoom.value, pan, size, displayed.value?.style ?? props.initialStyle ?? DEFAULT_GENERATED_MAP_STYLE); }
    catch (cause) { renderError.value = cause instanceof Error ? cause.message : t('error.imageCanvas'); return; }
    if (props.busy) return;
  }
  const map = displayed.value;
  if (!map || !terrainCanvas.value || !boundaryCanvas.value || !prepared.value?.terrainCoast) return;
  try {
    renderer.render(terrainCanvas.value, {
      map, zoom: zoom.value, pan, viewport: size,
      geometryRevision: revision, terrainRevision: revision, appearanceRevision,
      appearanceInteractive: false, viewportInteractive: false, zoomInteractive: false,
      effectsRevision: revision, effectPreviewRevision: 0, effectOverride: null, effectsInteractive: false,
      selectionRevision: 0, selection: [], showAllAreaIds: false,
      paperTexture: paper, oceanTexture: ocean, boundaryGeometry: prepared.value, boundaryGeometryPending: false
    });
    boundaries.render(boundaryCanvas.value, map, revision, zoom.value, pan, prepared.value, false, revision);
    if (boundaries.activeBackend !== "webgl2") throw new Error(boundaries.backendDiagnostic);
    rendered.value = renderer.isTerrainReady;
  } catch (cause) {
    renderError.value = cause instanceof Error ? cause.message : t("error.imageCanvas");
    rendered.value = false;
  }
}

function fit() {
  const map = dimensions.value;
  if (!map) return;
  zoom.value = Math.max(.0001, fitZoom.value);
  pan.x = (size.width - map.width * zoom.value) / 2;
  pan.y = (size.height - map.height * zoom.value) / 2;
  scheduleDraw();
}

function scale(factor: number, x = size.width / 2, y = size.height / 2) {
  const next = Math.max(Math.max(.0001, fitZoom.value / 2), Math.min(4, zoom.value * factor));
  const ratio = next / zoom.value;
  pan.x = x - (x - pan.x) * ratio;
  pan.y = y - (y - pan.y) * ratio;
  zoom.value = next;
  scheduleDraw();
}

function wheel(event: WheelEvent) {
  const bounds = viewport.value!.getBoundingClientRect();
  scale(Math.exp(-Math.max(-200, Math.min(200, event.deltaY)) * .002), event.clientX - bounds.left, event.clientY - bounds.top);
}

function pointerDown(event: PointerEvent) {
  if (event.button !== 0) return;
  viewport.value?.focus({ preventScroll: true });
  viewport.value?.setPointerCapture(event.pointerId);
  dragging = { id: event.pointerId, x: event.clientX, y: event.clientY };
}

function pointerMove(event: PointerEvent) {
  if (!dragging || dragging.id !== event.pointerId) return;
  pan.x += event.clientX - dragging.x;
  pan.y += event.clientY - dragging.y;
  dragging.x = event.clientX; dragging.y = event.clientY;
  scheduleDraw();
}

function pointerUp(event: PointerEvent) {
  if (dragging?.id !== event.pointerId) return;
  dragging = null;
  if (viewport.value?.hasPointerCapture(event.pointerId)) viewport.value.releasePointerCapture(event.pointerId);
}

function keyboard(event: KeyboardEvent) {
  if (event.key === "+" || event.key === "=") scale(1.25);
  else if (event.key === "-") scale(.8);
  else if (event.key.toLowerCase() === "f") fit();
  else if (event.key === "ArrowLeft") pan.x += 40;
  else if (event.key === "ArrowRight") pan.x -= 40;
  else if (event.key === "ArrowUp") pan.y += 40;
  else if (event.key === "ArrowDown") pan.y -= 40;
  else return;
  event.preventDefault(); event.stopPropagation(); scheduleDraw();
}

function close() { if (!props.applying) emit("cancel"); }

watch(() => props.regions, (value, previous) => {
  if (!value) return;
  if (!dimensions.value || !displayed.value && !previous || previous && (previous.width !== value.width || previous.height !== value.height)) fit();
  scheduleDraw();
});
watch(() => props.busy, scheduleDraw);
watch(sourceView, scheduleDraw);
watch([landStrength, seaStrength], () => {
  appearanceInitialized = true;
  if (!displayed.value) return;
  displayed.value = { ...displayed.value, style: { ...displayed.value.style, ...appearance() } };
  appearanceRevision++;
  rendered.value = false;
  scheduleDraw();
});

watch([() => props.map,
  () => textureSource(props.map?.areaTexture ?? props.textureSources?.land),
  () => textureSource(props.map?.oceanTexture ?? props.textureSources?.sea)], async ([map, land, sea]) => {
  const previous = displayed.value;
  if (map && previous && rendered.value && prepared.value && !renderError.value && map.uid === previous.uid
    && textureLoads.get('land')?.source === land && textureLoads.get('sea')?.source === sea
    && map.width === previous.width && map.height === previous.height && map.gridSize === previous.gridSize
    && mapContentLayer(map)?.vectorBoundaries === mapContentLayer(previous)?.vectorBoundaries
    && map.areaTexture?.dataUrl === previous.areaTexture?.dataUrl && map.oceanTexture?.dataUrl === previous.oceanTexture?.dataUrl
    && JSON.stringify(map.style) === JSON.stringify(previous.style)) {
    displayed.value = map;
    return;
  }
  const identity = ++revision;
  client.cancel();
  prepared.value = null;
  rendered.value = false;
  renderError.value = "";
  if (!map) return;
  paper = ocean = null;
  if (!appearanceInitialized) {
    landStrength.value = Math.round(map.style.landTextureOpacity * 100);
    seaStrength.value = Math.round(map.style.oceanTextureOpacity * 100);
    appearanceInitialized = true;
  }
  appearanceRevision++;
  const accept = (geometry: PreparedBoundaryGeometry) => {
    if (identity !== revision || disposed) return;
    prepared.value = geometry;
    scheduleDraw();
  };
  try {
    const images = await Promise.all([
      loadTexture('land', map.areaTexture ?? props.textureSources?.land),
      loadTexture('sea', map.oceanTexture ?? props.textureSources?.sea)
    ]);
    if (identity !== revision || disposed) return;
    paper = images[0]!; ocean = images[1]!;
    displayed.value = { ...map, style: { ...map.style, ...appearance() } };
    if (!previous || previous.width !== map.width || previous.height !== map.height) fit();
    const generated = imagePreviewGeometry.get(map);
    if (generated) { accept({ ...generated, mapUid: map.uid, revision: identity }); return; }
    const result = await client.request(map, identity, accept, undefined, identity, message => {
      if (identity === revision && !disposed) { renderError.value = message; rendered.value = false; }
    });
    if (result) accept(result);
  } catch (cause) {
    if (identity === revision && !disposed) renderError.value = cause instanceof Error ? cause.message : t("error.imageCanvas");
  }
}, { immediate: true });

onMounted(() => {
  dialog.value?.showModal();
  initializeTimer = setTimeout(() => {
    if (disposed || prepared.value || !boundaryCanvas.value) return;
    getOriginalMapTextureTile();
    boundaries.initialize(boundaryCanvas.value);
  }, 450);
  observer = new ResizeObserver(entries => {
    const bounds = entries[0]!.contentRect;
    const first = size.width === 1;
    pan.x += (bounds.width - size.width) / 2;
    pan.y += (bounds.height - size.height) / 2;
    size.width = bounds.width; size.height = bounds.height;
    if (first) fit(); else scheduleDraw();
  });
  if (viewport.value) observer.observe(viewport.value);
});

onBeforeUnmount(() => {
  disposed = true; revision++;
  clearTimeout(initializeTimer);
  cancelAnimationFrame(frame);
  observer?.disconnect(); client.dispose(); renderer.invalidate(); boundaries.dispose();
  textureClipCache.invalidate();
  regionRenderer.dispose();
  paper = ocean = null;
  for (const load of textureLoads.values()) releaseTexture(load);
  textureLoads.clear();
  dialog.value?.close();
});
</script>

<template>
  <dialog ref="dialog" :class="['editor-dialog', 'image-generation-preview', { expanded }]" :aria-label="t('preview.title')" :data-preview-phase="showRegions ? 'regions' : finalRendered ? 'final' : 'waiting'" @cancel.prevent="close">
    <header class="preview-header">
      <strong>{{ t('preview.title') }}</strong>
      <span v-if="map || regions" class="preview-count">{{ t('common.areaCount', { count: number(showRegions ? regions!.terrain.length : Object.keys(map?.areas ?? {}).length) }) }}</span>
      <button class="icon-button" type="button" :aria-label="t(expanded ? 'preview.restoreWindow' : 'preview.expandWindow')" :title="t(expanded ? 'preview.restoreWindow' : 'preview.expandWindow')" @click="expanded = !expanded">
        <Minimize2 v-if="expanded" :size="18" /><Maximize2 v-else :size="18" />
      </button>
      <button class="icon-button" type="button" :disabled="applying" :aria-label="t('common.close')" @click="close"><X :size="18" /></button>
    </header>
    <div class="preview-toolbar">
      <button class="command-button preview-source-toggle" type="button" :disabled="!sourceUrl || !dimensions"
        :aria-pressed="sourceView" @click="sourceView = !sourceView">{{ t(sourceView ? 'preview.generated' : 'preview.source') }}</button>
      <div class="preview-zoom">
        <button class="icon-button" type="button" :aria-label="t('preview.zoomOut')" @click="scale(.8)"><Minus :size="16" /></button>
        <output>{{ dimensions ? `${Math.round(zoom * (regions ? regions.width / regions.columns : (displayed ?? map)!.gridSize) * 100)}%` : '—' }}</output>
        <button class="icon-button" type="button" :aria-label="t('preview.zoomIn')" @click="scale(1.25)"><Plus :size="16" /></button>
        <button class="command-button" type="button" @click="fit"><Scan :size="16" />{{ t('preview.fit') }}</button>
      </div>
    </div>
    <div ref="viewport" class="preview-viewport" tabindex="0" :aria-label="t('preview.navigation')"
      @wheel.prevent="wheel" @pointerdown="pointerDown" @pointermove="pointerMove" @pointerup="pointerUp" @pointercancel="pointerUp" @lostpointercapture="dragging = null" @keydown="keyboard">
      <canvas v-show="!sourceView && !showRegions" ref="terrainCanvas" aria-hidden="true" />
      <MapImageLayer v-for="layer in textureLayers" v-show="!sourceView && !showRegions" :key="layer.id"
        :source="layer.asset.blob ?? layer.asset.dataUrl" v-bind="layer.bounds ? { bounds: layer.bounds } : {}"
        :clip-path="layer.textureTerrain === 'land' ? textureClips?.land ?? null : layer.textureTerrain === 'sea' ? textureClips?.sea ?? null : undefined"
        :map-width="displayed!.width" :map-height="displayed!.height" :zoom="zoom" :pan="pan"
        :style="{ opacity: layer.opacity, width: '100%', height: '100%' }"
        @ready="imageReady(layer, $event)" @failure="renderError = $event" />
      <canvas v-show="!sourceView && !showRegions" ref="boundaryCanvas" aria-hidden="true" />
      <canvas v-show="!sourceView && showRegions" ref="regionCanvas" class="region-preview-canvas" aria-hidden="true" />
      <div v-if="sourceView && sourceUrl && dimensions" class="preview-source-image" role="img"
        :aria-label="t('dialog.baseImagePreview')" :data-source-ready="sourceReady">
        <MapImageLayer :source="sourceUrl" :map-width="dimensions.width" :map-height="dimensions.height"
          :zoom="zoom" :pan="pan" style="width: 100%; height: 100%"
          @ready="sourceReady = $event" @failure="renderError = $event" />
      </div>
      <div v-if="!map && !regions" class="preview-empty">{{ t(busy ? 'preview.updating' : 'preview.empty') }}</div>
      <span v-if="showRegions" class="preview-badge" role="status">{{ t('preview.regionsReady', { minimum: regions!.minimum, tolerance: regions!.tolerance }) }}</span>
      <span v-else-if="busy && map" class="preview-badge" role="status">{{ t('preview.updatingRetained') }}</span>
    </div>
    <div class="preview-footer">
      <section :aria-label="t('preview.adjustments')">
        <label v-if="strict && partitionEditable" class="preview-policy field-stack">
          <span>{{ t('dialog.areaCountMode') }}</span>
          <select v-model="strictSubdivision" class="select-input" :disabled="applying">
            <option :value="false">{{ t('dialog.preserveSourceCount') }}</option>
            <option :value="true">{{ t('dialog.strictSubdivision') }}</option>
          </select>
        </label>
        <ImageRecognitionControls v-model:threshold="threshold" v-model:tolerance="tolerance" :strict="strict" :disabled="applying" />
        <div class="preview-sliders">
          <template v-if="(!strict || strictSubdivision) && partitionEditable !== false">
            <label class="field-stack">
              <span>{{ t('dialog.areaCount') }} <output>{{ number(areaCount) }}</output></span>
              <input v-model.number="areaCount" data-preview-control="areaCount" type="range" :min="minimumAreaCount ?? 1" :max="maximumAreaCount ?? 32768" step="1" :disabled="applying" />
            </label>
            <label class="field-stack">
              <span>{{ t('dialog.landAreaCountRatio') }} <output>{{ t('area.land') }} {{ landRatio }}% · {{ t('area.sea') }} {{ 100 - landRatio }}%</output></span>
              <input v-model.number="landRatio" data-preview-control="landRatio" type="range" min="1" max="99" step="1" :disabled="applying" />
            </label>
          </template>
          <label class="field-stack">
            <span>{{ t('preview.landTextureStrength') }} <output>{{ landStrength }}%</output></span>
            <input v-model.number="landStrength" data-preview-control="landTexture" type="range" min="0" max="100" step="1" :disabled="applying" />
          </label>
          <label class="field-stack">
            <span>{{ t('preview.seaTextureStrength') }} <output>{{ seaStrength }}%</output></span>
            <input v-model.number="seaStrength" data-preview-control="seaTexture" type="range" min="0" max="100" step="1" :disabled="applying" />
          </label>
        </div>
      </section>
      <p class="preview-hint">{{ t(sourceView ? 'preview.sourceAdjustHint' : 'preview.adjustHint') }} {{ t('preview.textureHint') }}</p>
      <details v-if="sizeEditable" class="preview-settings">
        <summary>{{ t('preview.generationSettings') }}<span>{{ t(sourceSize ? 'dialog.sourceSizeShort' : 'dialog.specifiedMapSize') }}<template v-if="!sourceSize && specifiedSize"> · {{ number(specifiedSize.width) }} × {{ number(specifiedSize.height) }}</template></span></summary>
        <label class="field-stack">
          <span>{{ t('dialog.sizeMode') }}</span>
          <select v-model="sourceSize" class="select-input" :disabled="applying">
            <option :value="false">{{ t('dialog.specifiedMapSize') }}<template v-if="specifiedSize"> · {{ number(specifiedSize.width) }} × {{ number(specifiedSize.height) }}</template></option>
            <option :value="true">{{ t('dialog.sourceSizeShort') }}</option>
          </select>
          <small>{{ t(sourceSize ? 'dialog.sourceMapSizeDetail' : 'dialog.specifiedMapSizeDetail') }}</small>
        </label>
      </details>
      <p v-if="error || renderError" class="preview-error" role="alert">{{ error || renderError }}</p>
      <details v-else-if="warnings?.length" class="preview-warnings"><summary>{{ t('preview.recognitionNotes') }}</summary><p v-for="warning in warnings" :key="warning">{{ warning }}</p></details>
    </div>
    <footer class="preview-actions">
      <span role="status">{{ t(busy ? 'preview.updating' : current && finalRendered ? 'preview.ready' : 'preview.waiting') }}</span>
      <button class="command-button" type="button" :disabled="applying" @click="close">{{ t('common.cancel') }}</button>
      <button class="command-button primary" type="button" :disabled="!canConfirm" @click="canConfirm && emit('confirm', appearance())">{{ t(applying ? 'dialog.generating' : 'dialog.confirmGenerate') }}</button>
    </footer>
  </dialog>
</template>

<style scoped>
.image-generation-preview { width: min(1120px, calc(100vw - 32px)); height: min(820px, calc(100dvh - 32px)); max-width: none; max-height: none; overflow: hidden; }
.image-generation-preview[open] { display: grid; grid-template-rows: auto auto minmax(100px, 1fr) auto auto; }
.image-generation-preview.expanded { width: calc(100vw - 12px); height: calc(100dvh - 12px); }
.preview-header, .preview-toolbar, .preview-actions, .preview-zoom { display: flex; align-items: center; gap: 10px; }
.preview-header { padding: 10px 14px; border-bottom: 1px solid var(--line); }
.preview-header strong { margin-right: auto; }
.preview-count, .preview-hint, .preview-actions > span { color: var(--text-muted); font-size: 12px; }
.preview-toolbar { justify-content: space-between; flex-wrap: wrap; padding: 8px 14px; }
.preview-toolbar [aria-pressed="true"] { border-color: var(--accent); color: var(--accent-text); }
.preview-zoom output { min-width: 46px; text-align: center; font-variant-numeric: tabular-nums; }
.preview-viewport { position: relative; min-height: 0; overflow: hidden; background: var(--bg-deep); touch-action: none; cursor: grab; outline-offset: -3px; }
.preview-viewport:active { cursor: grabbing; }
.preview-source-image { position: absolute; inset: 0; pointer-events: none; }
.preview-viewport canvas, .preview-viewport img { position: absolute; top: 0; left: 0; transform-origin: 0 0; pointer-events: none; max-width: none; max-height: none; }
.preview-empty { position: absolute; inset: 0; display: grid; place-items: center; color: var(--text-muted); }
.preview-badge { position: absolute; top: 10px; left: 10px; padding: 7px 10px; background: var(--bg-panel); border: 1px solid var(--line); border-radius: 5px; font-size: 12px; pointer-events: none; }
.preview-footer { padding: 10px 16px; border-top: 1px solid var(--line); max-height: 35dvh; overflow-y: auto; scrollbar-gutter: stable; }
.preview-policy { display: grid; grid-template-columns: auto minmax(0, 340px); align-items: center; justify-content: start; gap: 12px; margin-bottom: 12px; }
.preview-sliders { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px 24px; }
.preview-sliders .field-stack { margin: 0; min-width: 0; }
.preview-sliders label > span { display: flex; justify-content: space-between; gap: 8px; }
.preview-sliders output { font-variant-numeric: tabular-nums; flex: none; }
.preview-sliders input { width: 100%; height: 30px; margin: 0; accent-color: var(--accent); }
.preview-hint { margin: 6px 0; line-height: 1.5; }
.preview-settings { margin-top: 8px; border-top: 1px solid var(--line); font-size: 12px; }
.preview-settings summary { padding: 9px 0; cursor: pointer; }
.preview-settings summary > span { margin-left: 12px; color: var(--text-muted); font-size: 11px; }
.preview-settings .field-stack { max-width: 500px; margin: 4px 0 8px; }
.preview-settings small { color: var(--text-muted); line-height: 1.5; }
.preview-error { color: var(--danger); margin: 8px 0; overflow-wrap: anywhere; }
.preview-warnings { font-size: 12px; margin-bottom: 8px; max-height: 90px; overflow: auto; }
.preview-warnings p { color: var(--text-muted); }
.preview-actions > span { margin-right: auto; }
.preview-actions { padding: 10px 16px; border-top: 1px solid var(--line); }
@media (max-width: 620px) {
  .preview-sliders { grid-template-columns: 1fr; gap: 5px; }
  .preview-actions { flex-wrap: wrap; }
  .preview-actions > span { flex-basis: 100%; }
  .preview-count { display: none; }
  .preview-policy { grid-template-columns: minmax(0, 1fr); justify-content: stretch; gap: 6px; }
  .preview-settings summary > span { display: block; margin: 4px 0 0 16px; }
}
</style>
