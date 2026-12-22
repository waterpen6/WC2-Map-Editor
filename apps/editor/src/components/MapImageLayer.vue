<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Point, Rect } from "@wc2/domain";
import {
  acquireLayerPreview,
  type DecodedImagePreview,
  releasePreviewCanvas
} from "@/render/image-preview-decoder";
import { observeRenderPixelRatio, renderPixelRatio } from "@/render/render-pixel-ratio";
import {
  onRenderMemoryRelease,
  onRenderMemoryRestore
} from "@/services/app-memory-pressure";

const props = defineProps<{
  source: string | Blob;
  mapWidth: number;
  mapHeight: number;
  zoom: number;
  pan: Point;
  bounds?: Rect;
  
  clipPath?: Path2D | null | undefined;
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
const emit = defineEmits<{ failure: [message: string]; ready: [ready: boolean] }>();
let generation = 0;
let controller: AbortController | null = null;
let decoded: DecodedImagePreview | null = null;
let renderFrame = 0;
let settleTimer = 0;
function scheduleInteractionRender(): void {
  window.clearTimeout(settleTimer);
  settleTimer = window.setTimeout(() => {
    settleTimer = 0;
    scheduleRender();
  }, 120);
  scheduleRender();
}
let suspended = false;
let resizeObserver: ResizeObserver | null = null;
const stopMemoryRelease = onRenderMemoryRelease(() => {
  suspended = true;
  if (renderFrame) cancelAnimationFrame(renderFrame);
  renderFrame = 0;
  generation += 1;
  controller?.abort();
  releaseDecoded();
  releasePreviewCanvas(canvas.value);
});
const stopMemoryRestore = onRenderMemoryRestore(() => { suspended = false; requestPreview(); });
const stopPixelRatio = observeRenderPixelRatio(scheduleRender);

function requestPreview(): void {
  if (suspended) return;
  emit("ready", false);
  controller?.abort();
  controller = new AbortController();
  const currentGeneration = ++generation;
  void acquireLayerPreview(props.source, props.mapWidth, props.mapHeight, controller.signal).then((next) => {
    if (currentGeneration !== generation) {
      next.release();
      return;
    }
    releaseDecoded();
    decoded = next;
    scheduleRender();
  }).catch((error: unknown) => {
    if (error instanceof Error && error.name === "AbortError") return;
    if (currentGeneration !== generation) return;
    releaseDecoded();
    releasePreviewCanvas(canvas.value);
    emit("failure", error instanceof Error ? error.message : "图片无法解码。");
  });
}

function scheduleRender(): void {
  if (suspended) return;
  if (!renderFrame) {
    emit("ready", false);
    renderFrame = requestAnimationFrame(render);
  }
}

function render(): void {
  renderFrame = 0;
  if (suspended) return;
  const target = canvas.value;
  if (!target) return;
  const viewportWidth = Math.max(1, target.clientWidth);
  const viewportHeight = Math.max(1, target.clientHeight);
  const dpr = renderPixelRatio(viewportWidth, viewportHeight);
  const targetWidth = Math.max(1, Math.round(viewportWidth * dpr));
  const targetHeight = Math.max(1, Math.round(viewportHeight * dpr));
  if (target.width !== targetWidth || target.height !== targetHeight) {
    target.width = targetWidth;
    target.height = targetHeight;
  }
  const context = target.getContext("2d", { alpha: true });
  if (!context) return;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, target.width, target.height);
  if (!decoded || props.clipPath === null || props.zoom <= 0 || props.mapWidth <= 0 || props.mapHeight <= 0) return;

  const rect = props.bounds ?? { x: 0, y: 0, width: props.mapWidth, height: props.mapHeight };
  const left = Math.max(0, rect.x, -props.pan.x / props.zoom);
  const top = Math.max(0, rect.y, -props.pan.y / props.zoom);
  const right = Math.min(props.mapWidth, rect.x + rect.width, (viewportWidth - props.pan.x) / props.zoom);
  const bottom = Math.min(props.mapHeight, rect.y + rect.height, (viewportHeight - props.pan.y) / props.zoom);
  if (right <= left || bottom <= top) { emit("ready", true); return; }

  const visibleWidth = right - left;
  const visibleHeight = bottom - top;
  context.save();
  if (props.clipPath) {
    context.setTransform(target.width / viewportWidth * props.zoom, 0, 0, target.height / viewportHeight * props.zoom,
      target.width / viewportWidth * props.pan.x, target.height / viewportHeight * props.pan.y);
    context.clip(props.clipPath, "evenodd");
  }
  context.setTransform(target.width / viewportWidth, 0, 0, target.height / viewportHeight, 0, 0);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = settleTimer ? "low" : "high";
  context.drawImage(
    decoded.source,
    (left - rect.x) / rect.width * decoded.width,
    (top - rect.y) / rect.height * decoded.height,
    visibleWidth / rect.width * decoded.width,
    visibleHeight / rect.height * decoded.height,
    props.pan.x + left * props.zoom,
    props.pan.y + top * props.zoom,
    visibleWidth * props.zoom,
    visibleHeight * props.zoom
  );
  context.restore();
  emit("ready", true);
}

function releaseDecoded(): void {
  decoded?.release();
  decoded = null;
}

watch([() => props.source, () => props.mapWidth, () => props.mapHeight], requestPreview, { immediate: true });
watch(
  [
    () => props.mapWidth,
    () => props.mapHeight,
    () => props.zoom,
    () => props.pan.x,
    () => props.pan.y,
    () => props.clipPath
  ],
  scheduleInteractionRender
);
watch(() => props.bounds, scheduleRender, { deep: true });

onMounted(() => {
  resizeObserver = new ResizeObserver(scheduleRender);
  if (canvas.value) resizeObserver.observe(canvas.value);
  scheduleRender();
});

onBeforeUnmount(() => {
  window.clearTimeout(settleTimer);
  stopMemoryRelease();
  stopMemoryRestore();
  stopPixelRatio();
  generation += 1;
  controller?.abort();
  if (renderFrame) cancelAnimationFrame(renderFrame);
  resizeObserver?.disconnect();
  releaseDecoded();
  releasePreviewCanvas(canvas.value);
});
</script>

<template>
  <canvas ref="canvas" class="map-image-layer" aria-hidden="true" />
</template>
