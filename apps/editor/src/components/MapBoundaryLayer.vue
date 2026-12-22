<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { MapDocument, Point } from "@wc2/domain";
import { GpuBoundaryLayerRenderer } from "@/render/gpu-boundary-layer-renderer";
import { observeRenderPixelRatio } from "@/render/render-pixel-ratio";
import type { PreparedBoundaryGeometry } from "@/render/boundary-instance-geometry";
import {
  onRenderMemoryRelease,
  onRenderMemoryRestore
} from "@/services/app-memory-pressure";

const props = defineProps<{
  nativeVisualsActive?: boolean;
  map: MapDocument;
  geometryRevision: number;
  boundaryRevision: number;
  revision: number;
  zoom: number;
  pan: Point;
  preparedGeometry: PreparedBoundaryGeometry | null;
  viewportInteractive: boolean;
}>();
const emit = defineEmits<{ rendered: [revision: number]; failure: [message: string] }>();

const canvas = ref<HTMLCanvasElement | null>(null);
const renderer = new GpuBoundaryLayerRenderer();
let frame = 0;
let renderMemoryReleased = false;
let renderCount = 0;
let resizeObserver: ResizeObserver | null = null;
const stopMemoryRelease = onRenderMemoryRelease(() => {
  renderMemoryReleased = true;
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  renderer.invalidate();
  if (canvas.value) {
    canvas.value.width = 0;
    canvas.value.height = 0;
  }
});
const stopMemoryRestore = onRenderMemoryRestore(() => {
  renderMemoryReleased = false;
  scheduleRender();
});
const stopPixelRatio = observeRenderPixelRatio(scheduleRender);

function scheduleRender(): void {
  if (renderMemoryReleased) return;
  if (frame) return;
  frame = requestAnimationFrame(render);
}

function render(): void {
  frame = 0;
  if (renderMemoryReleased) return;
  if (!canvas.value) return;
  try {
    presentBoundary();
  } catch (error) {
    emit("failure", error instanceof Error ? error.message : String(error));
  }
}

function presentBoundary(): void {
  if (!canvas.value) return;
  
  if (!props.map.layers.borders || props.nativeVisualsActive) {
    if (props.preparedGeometry?.mapUid === props.map.uid &&
      props.preparedGeometry.revision === props.geometryRevision && !props.viewportInteractive) {
      emit("rendered", props.geometryRevision);
    }
    return;
  }
  renderer.render(
    canvas.value,
    props.map,
    props.geometryRevision,
    props.zoom,
    props.pan,
    props.preparedGeometry,
    props.viewportInteractive,
    props.boundaryRevision
  );
  canvas.value.dataset.boundaryRenderMs = renderer.lastRenderDuration.toFixed(2);
  canvas.value.dataset.boundaryRenderCount = String(++renderCount);
  canvas.value.dataset.boundaryBackend = renderer.activeBackend;
  canvas.value.dataset.boundaryMode = renderer.activeMode;
  canvas.value.dataset.boundaryDiagnostic = renderer.backendDiagnostic;
  if (renderer.activeBackend === "unavailable") {
    emit("failure", renderer.backendDiagnostic);
    return;
  }
  if (
    props.preparedGeometry?.mapUid === props.map.uid &&
    props.preparedGeometry.revision === props.geometryRevision &&
    !props.viewportInteractive
  ) emit("rendered", props.geometryRevision);
}

watch(
  [
    () => props.map.uid,
    () => props.geometryRevision,
    () => props.boundaryRevision,
    () => props.map.layers.borders,
    () => props.nativeVisualsActive,
    () => props.zoom,
    () => props.pan,
    () => props.viewportInteractive
  ],
  scheduleRender,
  { deep: true }
);



watch(() => props.preparedGeometry, () => {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  render();
}, { flush: "post" });

onMounted(() => {
  resizeObserver = new ResizeObserver(scheduleRender);
  if (canvas.value?.parentElement) resizeObserver.observe(canvas.value.parentElement);
  scheduleRender();
});
onBeforeUnmount(() => {
  stopMemoryRelease();
  stopMemoryRestore();
  stopPixelRatio();
  if (frame) cancelAnimationFrame(frame);
  resizeObserver?.disconnect();
  renderer.dispose();
  if (canvas.value) {
    canvas.value.width = 0;
    canvas.value.height = 0;
  }
});
</script>

<template>
  <canvas
    v-show="map.layers.borders && !nativeVisualsActive"
    ref="canvas"
    class="map-boundary-layer"
    aria-hidden="true"
    :data-revision="revision"
  />
</template>
