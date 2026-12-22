<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { areaVisualTerrain, type MapDocument, type Point } from "@wc2/domain";
import { AreaVectorPathCache } from "@/render/area-vector-path-cache";
import { TerrainClipCache } from "@/render/terrain-clip-cache";
import { observeRenderPixelRatio, renderPixelRatio } from "@/render/render-pixel-ratio";
import { onRenderMemoryRelease, onRenderMemoryRestore } from "@/services/app-memory-pressure";
import type { PreparedBoundaryGeometry } from '@/render/boundary-instance-geometry';

const props = defineProps<{
  map: MapDocument;
  areaId: number | null;
  geometryRevision: number;
  boundaryGeometry: PreparedBoundaryGeometry | null;
  nativeFillRevision: number;
  zoom: number;
  pan: Point;
}>();
const canvas = ref<HTMLCanvasElement | null>(null);
const paths = new AreaVectorPathCache();
const terrain = new TerrainClipCache();
let frame = 0;
let observer: ResizeObserver | null = null;
let released = false;

function scheduleDraw(): void {
  if (!released && !frame) frame = requestAnimationFrame(draw);
}

function draw(): void {
  frame = 0;
  const target = canvas.value;
  if (!target) return;
  const prepared = props.boundaryGeometry;
  if (props.areaId === null || prepared?.mapUid !== props.map.uid || prepared.revision !== props.geometryRevision) {
    if (target.width || target.height) target.width = target.height = 0;
    return;
  }
  const width = target.clientWidth, height = target.clientHeight;
  const ratio = renderPixelRatio(width, height);
  target.width = Math.round(width * ratio);
  target.height = Math.round(height * ratio);
  const context = target.getContext("2d");
  const path = paths.path(props.map, props.geometryRevision, props.areaId, prepared.terrainCoastline);
  if (!context || !path) return;
  context.setTransform(ratio * props.zoom, 0, 0, ratio * props.zoom, ratio * props.pan.x, ratio * props.pan.y);
  context.beginPath();
  context.rect(0, 0, props.map.width, props.map.height);
  context.clip();
  const clips = terrain.clips(props.map, props.geometryRevision, prepared.terrainCoast);
  context.clip(areaVisualTerrain(props.map.areas[props.areaId]) === 'land' ? clips.land : clips.sea, 'evenodd');
  context.fillStyle = props.map.style.selectedColor;
  context.globalAlpha = 0.36;
  context.fill(path, "evenodd");
  context.globalAlpha = 1;
  context.strokeStyle = props.map.style.selectedColor;
  context.lineWidth = 2 / props.zoom;
  context.stroke(path);
}

function release(): void {
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  paths.invalidate();
  terrain.invalidate();
  if (canvas.value) canvas.value.width = canvas.value.height = 0;
}

const stopPixelRatio = observeRenderPixelRatio(scheduleDraw);
const stopRelease = onRenderMemoryRelease(() => { released = true; release(); });
const stopRestore = onRenderMemoryRestore(() => { released = false; scheduleDraw(); });
watch([() => props.map.uid, () => props.geometryRevision, () => props.boundaryGeometry, () => props.nativeFillRevision, () => props.areaId,
  () => props.zoom, () => props.pan.x, () => props.pan.y, () => props.map.style.selectedColor], scheduleDraw);
onMounted(() => {
  observer = new ResizeObserver(scheduleDraw);
  if (canvas.value) observer.observe(canvas.value);
  scheduleDraw();
});
onBeforeUnmount(() => {
  observer?.disconnect();
  stopPixelRatio();
  stopRelease();
  stopRestore();
  release();
});
</script>

<template>
  <canvas ref="canvas" class="map-fill-hover" :class="{ active: areaId !== null }" aria-hidden="true" />
</template>

<style scoped>
.map-fill-hover {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  z-index: 5;
  pointer-events: none;
  opacity: 0;
}
.map-fill-hover.active { animation: fill-target-pulse 1.4s ease-in-out infinite alternate; }
@keyframes fill-target-pulse { from { opacity: 0.35; } to { opacity: 0.95; } }
@media (prefers-reduced-motion: reduce) {
  .map-fill-hover.active { animation: none; opacity: 0.7; }
}
</style>
