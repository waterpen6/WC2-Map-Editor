<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { AreaEffectOverride, MapDocument, MapStyle, NativeVisualSource, Point, Rect } from "@wc2/domain";
import { markNativeArtworkSnapshot, nativeArtworkHasEdits, nativeArtworkTileNeedsEdits } from "@wc2/runtime-assets";
import { t } from "@wc2/i18n";
import { observeRenderPixelRatio } from "@/render/render-pixel-ratio";
import { decodeNativeTileImage, nativeTileViewportRect } from "@/render/native-tile-image";
import { onRenderBudgetChange, onRenderMemoryRelease, onRenderMemoryRestore } from "@/services/app-memory-pressure";
import { memoryBudget, nativeMemoryBudget } from "@/services/memory-budget";
import { NativeArtworkWorkerClient } from "@/composables/native-artwork-client";
import { annotationBounds, mapLabelBounds, type NativeAreaFillGeometry } from "@wc2/render-primitives";
import { writeDesktopLog } from "@/services/desktop-logging";

const props = defineProps<{
  source: NativeVisualSource; map: MapDocument; revision: number; geometryRevision: number; dirtyBounds: Rect | null; objectKey: string; effectOverride: AreaEffectOverride | null; zoom: number; pan: Point; viewportInteractive: boolean;
}>();
const emit = defineEmits<{ ready: [value: boolean]; failure: [message: string]; style: [value: Partial<MapStyle>]; geometry: [value: NativeAreaFillGeometry] }>();
const canvas = ref<HTMLCanvasElement | null>(null);
const artworkClient = new NativeArtworkWorkerClient();
const artworkClients = [artworkClient];
const busyClients = new Set<NativeArtworkWorkerClient>();
interface Tile { edge: number; image: ImageBitmap; geometry: NativeAreaFillGeometry | undefined }
interface DecodeJob { version: number; index: number; repair: boolean; client?: NativeArtworkWorkerClient }
interface View {
  key: string; dpr: number; edge: number; required: number[];
  zoom: number; pan: Point; interactive: boolean;
}
const cache = new Map<number, Tile>();
const inFlight = new Map<number, DecodeJob>();
const failedTiles = new Set<number>();
const overviewTiles = new Set<number>();
const presentedEdges = new Map<number, number>();
const dirtyTiles = new Set<number>();
const editedTiles = new Map<number, { edge: number; needed: boolean }>();
const repairedTiles = new Set<number>();
const retainedTiles = new Set<number>();
let overview: HTMLCanvasElement | null = null;
let stagedSurface: HTMLCanvasElement | null = null;
let holdingEdits = false;
const stagedTiles = new Set<number>();
const stagedGeometry = new Map<number, NativeAreaFillGeometry>();
let files = new Map(props.source.files.map(file => [file.name, file]));
let sourceEdge = props.source.files.some(file => file.name.includes("@2x") && /\.(?:webp|png)$/.test(file.name)) ? 1000 : 500;
let version = 0;
let running = 0;
let repairRunning = 0;
let frame = 0;
let suspended = false;
let disposed = false;
let sourceReady = false;
let view: View | null = null;
let observer: ResizeObserver | null = null;
let renderAbort = new AbortController();
let renderMap = snapshotMap();
let artworkEdited = nativeArtworkHasEdits(renderMap);
let lastProgressAt = 0;
let displayStartedAt = performance.now();

function snapshotMap(): MapDocument {
  const map = props.map;
  
  return markNativeArtworkSnapshot({ ...map, areaIds: map.areaIds.slice(), areas: { ...map.areas }, style: { ...map.style }, layers: { ...map.layers },
    labels: map.labels.map(label => ({ ...label, position: { ...label.position } })),
    annotations: map.annotations.map(icon => ({ ...icon, position: { ...icon.position } })) });
}

function sampleArtwork(): void {
  const source = props.source;
  void artworkClient.sampleStyle(source).then(style => {
    if (!disposed && props.source === source) emit("style", style);
  }).catch(error => {
    if (!disposed && props.source === source && !(error instanceof DOMException && error.name === 'AbortError')) reportFailure(error);
  });
}

function discardStage(): void {
  if (stagedSurface) stagedSurface.width = stagedSurface.height = 0;
  stagedSurface = null; stagedTiles.clear(); stagedGeometry.clear();
}

function release(preserveScreen = false): void {
  renderAbort.abort(); renderAbort = new AbortController();
  for (const client of artworkClients) client.dispose();
  artworkClients.splice(1);
  version += 1;
  sourceReady = false;
  if (!preserveScreen) view = null;
  discardStage(); holdingEdits = false;
  emit("ready", false);
  for (const item of cache.values()) item.image.close();
  cache.clear();
  inFlight.clear();
  failedTiles.clear();
  overviewTiles.clear();
  presentedEdges.clear();
  dirtyTiles.clear();
  editedTiles.clear(); repairedTiles.clear(); retainedTiles.clear();
  if (overview) overview.width = overview.height = 0;
  overview = null;
  if (canvas.value && !preserveScreen) { canvas.value.width = 0; canvas.value.height = 0; }
  
}

function schedule(): void { if (!frame && !suspended && !disposed) frame = requestAnimationFrame(render); }

function render(): void {
  frame = 0;
  const target = canvas.value;
  if (!target || suspended || disposed) return;
  try { present(target); }
  catch (error) { reportFailure(error); }
}

function present(target: HTMLCanvasElement): void {
  const width = Math.max(1, target.clientWidth), height = Math.max(1, target.clientHeight);
  
  
  const dpr = Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  const columns = Math.ceil(props.map.width / 500);
  const rows = Math.ceil(props.map.height / 500);
  const left = Math.max(0, Math.floor(-props.pan.x / props.zoom / 500));
  const right = Math.min(columns, Math.ceil((width - props.pan.x) / props.zoom / 500));
  const top = Math.max(0, Math.floor(-props.pan.y / props.zoom / 500));
  const bottom = Math.min(rows, Math.ceil((height - props.pan.y) / props.zoom / 500));
  const required: number[] = [];
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) required.push(y * columns + x + 1);
  const centerX = (left + right - 1) / 2, centerY = (top + bottom - 1) / 2;
  const distance = (index: number): number => ((index - 1) % columns - centerX) ** 2
    + (Math.floor((index - 1) / columns) - centerY) ** 2;
  required.sort((a, b) => distance(a) - distance(b));
  const edge = Math.min(sourceEdge, [64, 128, 256, 500, 1000].find(value => value >= 500 * props.zoom * dpr) ?? 1000);
  const key = `${width}:${height}:${dpr}:${props.zoom}:${props.pan.x}:${props.pan.y}`;
  const previous = view;
  const viewportChanged = previous?.key !== key;
  const refineQuality = previous?.interactive === true && !props.viewportInteractive;
  view = { key, dpr, edge, required, zoom: props.zoom, pan: { ...props.pan }, interactive: props.viewportInteractive };
  const targetWidth = Math.max(1, Math.round(width * dpr)), targetHeight = Math.max(1, Math.round(height * dpr));
  const resized = target.width !== targetWidth || target.height !== targetHeight;
  if (target.width !== targetWidth) target.width = targetWidth;
  if (target.height !== targetHeight) target.height = targetHeight;
  const context = target.getContext("2d");
  if (!context) throw new Error(t("error.backgroundCanvas"));
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = props.viewportInteractive ? "low" : "high";
  if (viewportChanged) {
    displayStartedAt = performance.now();
    sourceReady = false;
    emit("ready", false);
    presentedEdges.clear();
    if (previous && !resized && (holdingEdits || !required.every(index => cache.has(index)))) {
      
      const scale = props.zoom / previous.zoom;
      context.save();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalCompositeOperation = "copy";
      context.drawImage(target, (props.pan.x - previous.pan.x * scale) * dpr,
        (props.pan.y - previous.pan.y * scale) * dpr,
        target.width * scale * dpr / previous.dpr, target.height * scale * dpr / previous.dpr);
      context.restore();
    } else context.clearRect(0, 0, width, height);
    if (overview) {
      context.save();
      context.globalCompositeOperation = "destination-over";
      context.drawImage(overview, props.pan.x, props.pan.y,
        props.map.width * props.zoom, props.map.height * props.zoom);
      context.restore();
    }
  }
  if (holdingEdits && (viewportChanged || !stagedSurface)) {
    if (stagedSurface) stagedSurface.width = stagedSurface.height = 0;
    stagedSurface = document.createElement('canvas');
    stagedSurface.width = target.width; stagedSurface.height = target.height;
    stagedSurface.getContext('2d')!.drawImage(target, 0, 0);
    stagedTiles.clear();
    for (const index of required) {
      
      
      if (presentedEdges.has(index) && (!needsRepair(index) || repairedTiles.has(index))) stagedTiles.add(index);
      else if (needsRepair(index) && !cache.has(index)) repairedTiles.delete(index);
    }
  }
  const destination = stagedSurface?.getContext('2d') ?? context;
  destination.setTransform(dpr, 0, 0, dpr, 0, 0);
  destination.imageSmoothingEnabled = true;
  destination.imageSmoothingQuality = context.imageSmoothingQuality;
  for (const index of required) {
      const item = cache.get(index);
      
      
      if (!item || !viewportChanged && !refineQuality && !dirtyTiles.has(index)
        && (presentedEdges.get(index) ?? 0) >= item.edge && (!holdingEdits || stagedTiles.has(index))) continue;
      const x = (index - 1) % columns * 500, y = Math.floor((index - 1) / columns) * 500;
      const tileWidth = Math.min(500, props.map.width - x), tileHeight = Math.min(500, props.map.height - y);
      const rect = nativeTileViewportRect({ x, y, width: tileWidth, height: tileHeight }, props.zoom, props.pan, dpr);
      destination.clearRect(rect.x, rect.y, rect.width, rect.height);
      destination.drawImage(item.image, rect.x, rect.y, rect.width, rect.height);
      if (holdingEdits && (!needsRepair(index) || repairedTiles.has(index))) stagedTiles.add(index);
      presentedEdges.set(index, item.edge);
      cache.delete(index);
      cache.set(index, item);
  }
  dirtyTiles.clear();
  if (!sourceReady && required.every(index => (presentedEdges.get(index) ?? 0) >= edge && overviewTiles.has(index)
    && (!needsRepair(index) || repairedTiles.has(index) && (!holdingEdits || stagedTiles.has(index))))) {
    if (stagedSurface) {
      context.save(); context.setTransform(1, 0, 0, 1, 0, 0); context.globalCompositeOperation = 'copy';
      context.drawImage(stagedSurface, 0, 0); context.restore();
      for (const geometry of stagedGeometry.values()) emit('geometry', geometry);
      discardStage(); holdingEdits = false;
    }
    sourceReady = true;
    emit("ready", true);
    writeDesktopLog("info", "map_display.native_ready", "Visible native artwork is fully presented", {
      mapUid: props.map.uid, version, edge, required: required.length,
      durationMs: Math.round(performance.now() - displayStartedAt), targetMs: 5000,
      withinTarget: performance.now() - displayStartedAt <= 5000
    });
  }
  trimCache(new Set(required));
  target.dataset.nativeTiles = String(cache.size);
  target.dataset.nativeDecodedPixels = String(cachedPixels());
  target.dataset.nativeDecodes = String(running);
  if (!sourceReady && Date.now() - lastProgressAt >= 2000) {
    lastProgressAt = Date.now();
    writeDesktopLog("info", "map_display.native_progress", "Native artwork display preparation", {
      mapUid: props.map.uid, version, width: props.map.width, height: props.map.height, edge,
      required: required.length, presented: required.filter(index => (presentedEdges.get(index) ?? 0) >= edge
        && (!needsRepair(index) || repairedTiles.has(index))).length,
      running, repairRunning, cachedPixels: cachedPixels(), holdingEdits
    });
  }
  pump();
}

function cachedPixels(): number {
  let total = 0;
  for (const item of cache.values()) total += item.image.width * item.image.height;
  return total;
}

function trimCache(required: Set<number>): void {
  let pixels = cachedPixels();
  const limit = Math.max(0, nativeMemoryBudget().cacheBytes / 4 - (stagedSurface ? stagedSurface.width * stagedSurface.height : 0));
  for (const includeVisible of [false, true]) {
    for (const [index, item] of cache) {
      if (pixels <= limit) return;
      if (!includeVisible && required.has(index)) continue;
      pixels -= item.image.width * item.image.height;
      item.image.close();
      cache.delete(index);
    }
  }
}

function needsRepair(index: number): boolean {
  if (!artworkEdited && !props.effectOverride) return false;
  const edge = view?.edge ?? sourceEdge;
  const cached = editedTiles.get(index);
  if (cached?.edge === edge) return cached.needed;
  const columns = Math.ceil(renderMap.width / 500), x = (index - 1) % columns * 500, y = Math.floor((index - 1) / columns) * 500;
  const style = renderMap.style;
  const padding = Math.ceil(Math.max(128, renderMap.gridSize * 4, style.coastWidth * 2,
    style.coastGlowWidth + Math.abs(style.coastGlowOffset), style.coastShadowWidth + Math.abs(style.coastShadowOffset)));
  const needed = nativeArtworkTileNeedsEdits(renderMap, { x: x - padding, y: y - padding,
    width: Math.min(500, renderMap.width - x) + padding * 2, height: Math.min(500, renderMap.height - y) + padding * 2 }, props.effectOverride, edge / 500);
  editedTiles.set(index, { edge, needed });
  return needed;
}

function pump(): void {
  if (suspended || disposed || !view) return;
  const budget = nativeMemoryBudget();
  const halo = Math.max(128, renderMap.gridSize * 4, renderMap.style.coastWidth * 2,
    renderMap.style.coastGlowWidth + Math.abs(renderMap.style.coastGlowOffset),
    renderMap.style.coastShadowWidth + Math.abs(renderMap.style.coastShadowOffset));
  const taskBytes = Math.max(32 * 1024 * 1024, (view.edge * (1 + halo / 250)) ** 2 * 64 + 24 * 1024 * 1024);
  const capacity = Math.max(1, Math.min(8, Math.floor((navigator.hardwareConcurrency || 2) / 2), Math.floor(budget.workingBytes / taskBytes)));
  for (let i = artworkClients.length - 1; i >= capacity; i--) {
    const client = artworkClients[i]!;
    if (!busyClients.has(client)) { client.dispose(); artworkClients.splice(i, 1); }
  }
  while (running < memoryBudget().decodeConcurrency + capacity) {
    const available = (index: number): boolean => !inFlight.has(index) && !failedTiles.has(index);
    const eligible = (index: number, refinement: boolean): boolean => {
      if (!available(index)) return false;
      const repair = needsRepair(index);
      if (repair && (repairRunning >= capacity || props.viewportInteractive && repairedTiles.has(index))) return false;
      if (!repair && running - repairRunning >= memoryBudget().decodeConcurrency) return false;
      const availableEdge = Math.max(presentedEdges.get(index) ?? 0, cache.get(index)?.edge ?? 0);
      return !overviewTiles.has(index) || repair && !repairedTiles.has(index)
        || refinement && !props.viewportInteractive && availableEdge < view!.edge;
    };
    const index = view.required.find(index => eligible(index, false))
      ?? view.required.find(index => eligible(index, true));
    if (index === undefined) return;
    const repair = needsRepair(index);
    const job: DecodeJob = { version, index, repair };
    if (repair) {
      let client = artworkClients.find(client => !busyClients.has(client));
      if (!client) { client = new NativeArtworkWorkerClient(); artworkClients.push(client); }
      client.setMemoryBudget(budget.cacheBytes / 4 / capacity, budget.workingBytes / capacity);
      busyClients.add(client); job.client = client;
    }
    inFlight.set(index, job);
    running++;
    if (repair) repairRunning++;
    
    
    const edge = view.edge;
    void decode(job, edge);
  }
}

async function decode(job: DecodeJob, edge: number): Promise<void> {
  let bitmap: ImageBitmap | null = null;
  let geometry: NativeAreaFillGeometry | undefined;
  try {
    const map = renderMap, signal = renderAbort.signal;
    const source = props.source;
    const columns = Math.ceil(props.map.width / 500);
    const x = (job.index - 1) % columns * 500, y = Math.floor((job.index - 1) / columns) * 500;
    const width = Math.min(500, props.map.width - x), height = Math.min(500, props.map.height - y);
    const file = files.get(`map${source.mapId}_${job.index}@2x.webp`)
      ?? files.get(`map${source.mapId}_${job.index}@2x.png`)
      ?? files.get(`map${source.mapId}_${job.index}.webp`)
      ?? files.get(`map${source.mapId}_${job.index}.png`);
    if (!file && !job.repair) throw new Error(t("error.nativeVisualSourceInvalid"));
    if (job.client && job.client !== artworkClient) await artworkClient.sampleStyle(source);
    bitmap = job.repair ? await job.client!.render(map, job.index, edge, props.effectOverride, signal, corrections => {
      geometry = corrections;
    })
      : await decodeNativeTileImage(file!.data, width, height, edge, file!.name.includes("@2x") ? 2 : 1,
        file!.name.endsWith(".png") ? "image/png" : "image/webp");
    if (job.version !== version || suspended || disposed) return;
    if (geometry) {
      if (holdingEdits) stagedGeometry.set(job.index, geometry);
      else emit("geometry", geometry);
    }
    if (!overview) {
      const scale = Math.min(1, 2048 / props.map.width, 2048 / props.map.height,
        Math.sqrt(512 * 1024 * memoryBudget().previewScale / (props.map.width * props.map.height)));
      overview = document.createElement("canvas");
      overview.width = Math.max(1, Math.floor(props.map.width * scale));
      overview.height = Math.max(1, Math.floor(props.map.height * scale));
    }
    const context = overview.getContext("2d");
    if (!context) throw new Error(t("error.backgroundCanvas"));
    const scaleX = overview.width / props.map.width, scaleY = overview.height / props.map.height;
    const left = Math.round(x * scaleX), top = Math.round(y * scaleY);
    const previewWidth = Math.round((x + width) * scaleX) - left;
    const previewHeight = Math.round((y + height) * scaleY) - top;
    context.clearRect(left, top, previewWidth, previewHeight);
    context.drawImage(bitmap, left, top, previewWidth, previewHeight);
    overviewTiles.add(job.index);
    retainedTiles.delete(job.index);
    if (job.repair) repairedTiles.add(job.index);
    cache.get(job.index)?.image.close();
    cache.set(job.index, { edge, image: bitmap, geometry });
    dirtyTiles.add(job.index);
    bitmap = null;
  } catch (error) {
    if (job.version === version && !suspended && !disposed) {
      failedTiles.add(job.index);
      reportFailure(error);
    }
  } finally {
    bitmap?.close();
    if (inFlight.get(job.index) === job) inFlight.delete(job.index);
    running--;
    if (job.repair) repairRunning--;
    if (job.client) busyClients.delete(job.client);
    
    
    schedule();
    pump();
  }
}

function reportFailure(error: unknown): void {
  emit("failure", error instanceof Error ? error.message : String(error));
}

const stopRelease = onRenderMemoryRelease(() => {
  suspended = true;
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  release(true);
});
const stopBudget = onRenderBudgetChange(() => {
  const budget = nativeMemoryBudget();
  for (const client of artworkClients) client.setMemoryBudget(budget.cacheBytes / 4 / artworkClients.length, budget.workingBytes / artworkClients.length);
  trimCache(new Set(view?.required ?? [])); schedule();
});
const stopRestore = onRenderMemoryRestore(() => { suspended = false; schedule(); });
const stopPixelRatio = observeRenderPixelRatio(schedule);
watch(() => props.source, () => {
  release();
  files = new Map(props.source.files.map(file => [file.name, file]));
  sourceEdge = props.source.files.some(file => file.name.includes("@2x") && /\.(?:webp|png)$/.test(file.name)) ? 1000 : 500;
  renderMap = snapshotMap();
  artworkEdited = nativeArtworkHasEdits(renderMap);
  sampleArtwork();
  schedule();
});
watch([() => props.revision, () => props.objectKey, () => props.effectOverride, () => props.geometryRevision], (current, previous) => {
  const previouslyEdited = artworkEdited;
  const previousMap = renderMap;
  renderAbort.abort(); renderAbort = new AbortController();
  renderMap = snapshotMap();
  artworkEdited = nativeArtworkHasEdits(renderMap);
  discardStage(); holdingEdits = Boolean(view && canvas.value?.width);
  editedTiles.clear();
  
  version++;
  displayStartedAt = performance.now();
  sourceReady = false;
  emit("ready", false);
  const geometryOnly = current[3] !== previous[3] && current[0] - current[3] === previous[0] - previous[3]
    && current[1] === previous[1] && current[2] === previous[2];
  const objectsOnly = current[1] !== previous[1] && current[0] === previous[0] && current[2] === previous[2]
    && current[3] === previous[3] && previousMap.layers.labels === renderMap.layers.labels
    && previousMap.layers.annotations === renderMap.layers.annotations;
  const dirty = objectsOnly ? changedObjectBounds(previousMap, renderMap) : geometryOnly ? props.dirtyBounds : null;
  const local = dirty !== null;
  const columns = Math.ceil(renderMap.width / 500), padding = Math.max(256, renderMap.gridSize * 8);
  const affected = (index: number): boolean => {
    if (!previouslyEdited && !artworkEdited && !current[2] && !previous[2]) return false;
    if (!local) return needsRepair(index) || repairedTiles.has(index);
    const x = (index - 1) % columns * 500, y = Math.floor((index - 1) / columns) * 500;
    return (renderMap.wrapX ? [-renderMap.width, 0, renderMap.width] : [0]).some(shift =>
      x + shift < dirty!.x + dirty!.width + padding && x + shift + 500 > dirty!.x - padding
      && y < dirty!.y + dirty!.height + padding && y + 500 > dirty!.y - padding);
  };
  for (const [index, item] of cache) if (!affected(index) && item.geometry) emit("geometry", item.geometry);
  for (const index of overviewTiles) if (affected(index)) { retainedTiles.add(index); overviewTiles.delete(index); }
  for (const index of repairedTiles) if (affected(index)) repairedTiles.delete(index);
  for (const index of presentedEdges.keys()) if (affected(index)) presentedEdges.delete(index);
  inFlight.clear(); failedTiles.clear(); dirtyTiles.clear();
  schedule();
});
function changedObjectBounds(before: MapDocument, after: MapDocument): Rect | null {
  let result: Rect | null = null;
  const include = (bounds: Rect) => {
    if (!result) { result = { ...bounds }; return; }
    const x = Math.min(result.x, bounds.x), y = Math.min(result.y, bounds.y);
    result = { x, y, width: Math.max(result.x + result.width, bounds.x + bounds.width) - x,
      height: Math.max(result.y + result.height, bounds.y + bounds.height) - y };
  };
  const compare = <T extends { id: string }>(old: T[], next: T[], bounds: (item: T) => Rect) => {
    const prior = new Map(old.map(item => [item.id, item]));
    for (const item of next) {
      const previous = prior.get(item.id); prior.delete(item.id);
      if (previous && JSON.stringify(previous) === JSON.stringify(item)) continue;
      if (previous) include(bounds(previous));
      include(bounds(item));
    }
    for (const item of prior.values()) include(bounds(item));
  };
  compare(before.labels, after.labels, mapLabelBounds);
  compare(before.annotations, after.annotations, annotationBounds);
  return result;
}
watch([() => props.zoom, () => props.pan.x, () => props.pan.y, () => props.viewportInteractive], schedule);
onMounted(() => { observer = new ResizeObserver(schedule); observer.observe(canvas.value!); sampleArtwork(); schedule(); });
onBeforeUnmount(() => { disposed = true; stopRelease(); stopRestore(); stopBudget(); stopPixelRatio(); observer?.disconnect();
  if (frame) cancelAnimationFrame(frame); release(); });
</script>

<template>
  <canvas ref="canvas" class="map-image-layer map-native-visual-layer" aria-hidden="true" />
</template>
