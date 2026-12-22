<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  acquireLayerPreview,
  decodeQueuedImagePreview,
  type DecodedImagePreview,
  releasePreviewCanvas
} from "@/render/image-preview-decoder";
import {
  onRenderMemoryRelease,
  onRenderMemoryRestore
} from "@/services/app-memory-pressure";

const props = defineProps<{ source: string; mapWidth: number; mapHeight: number; visible: boolean }>();
const canvas = ref<HTMLCanvasElement | null>(null);
let controller: AbortController | null = null;
let decoded: DecodedImagePreview | null = null;
let generation = 0;
let suspended = false;

function requestPreview(): void {
  if (suspended) return;
  controller?.abort();
  controller = new AbortController();
  const currentGeneration = ++generation;
  const request = props.visible && props.source.startsWith("blob:")
    ? acquireLayerPreview(props.source, props.mapWidth, props.mapHeight, controller.signal)
    : decodeQueuedImagePreview(props.source, controller.signal, { maxWidth: 96, maxHeight: 64 });
  void request.then((next) => {
    if (currentGeneration !== generation) {
      next.release();
      return;
    }
    releaseDecoded();
    decoded = next;
    draw();
    releaseDecoded();
  }).catch((error: unknown) => {
    if (error instanceof Error && error.name === "AbortError") return;
    if (currentGeneration !== generation) return;
    releaseDecoded();
    releasePreviewCanvas(canvas.value);
  });
}

function draw(): void {
  const target = canvas.value;
  if (!target || !decoded) return;
  const width = Math.max(1, Math.round(target.clientWidth || 32));
  const height = Math.max(1, Math.round(target.clientHeight || 24));
  target.width = width;
  target.height = height;
  const context = target.getContext("2d");
  if (!context) return;
  const sourceRatio = decoded.width / decoded.height;
  const targetRatio = width / height;
  const sourceWidth = sourceRatio > targetRatio ? decoded.height * targetRatio : decoded.width;
  const sourceHeight = sourceRatio > targetRatio ? decoded.height : decoded.width / targetRatio;
  context.drawImage(
    decoded.source,
    (decoded.width - sourceWidth) / 2,
    (decoded.height - sourceHeight) / 2,
    sourceWidth,
    sourceHeight,
    0,
    0,
    width,
    height
  );
}

function releaseDecoded(): void {
  decoded?.release();
  decoded = null;
}

const stopMemoryRelease = onRenderMemoryRelease(() => {
  suspended = true;
  generation += 1;
  controller?.abort();
  releaseDecoded();
  releasePreviewCanvas(canvas.value);
});
const stopMemoryRestore = onRenderMemoryRestore(() => { suspended = false; requestPreview(); });

watch(() => props.source, requestPreview);
onMounted(requestPreview);
onBeforeUnmount(() => {
  stopMemoryRelease();
  stopMemoryRestore();
  generation += 1;
  controller?.abort();
  releaseDecoded();
  releasePreviewCanvas(canvas.value);
});
</script>

<template>
  <canvas ref="canvas" aria-hidden="true" />
</template>
