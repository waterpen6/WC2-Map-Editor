<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { LineworkVisualLayer, MapDocument, Point, Rect } from "@wc2/domain";
import { observeRenderPixelRatio, renderPixelRatio } from "@/render/render-pixel-ratio";
import {
  onRenderMemoryRelease,
  onRenderMemoryRestore
} from "@/services/app-memory-pressure";

const props = defineProps<{
  map: MapDocument;
  layer: LineworkVisualLayer;
  active: boolean;
  revision: number;
  zoom: number;
  pan: Point;
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
let frame = 0;
let suspended = false;
let resizeObserver: ResizeObserver | null = null;
const stopMemoryRelease = onRenderMemoryRelease(() => {
  suspended = true;
  if (frame) cancelAnimationFrame(frame);
  frame = 0;
  if (canvas.value) {
    canvas.value.width = 0;
    canvas.value.height = 0;
  }
});
const stopMemoryRestore = onRenderMemoryRestore(() => { suspended = false; scheduleRender(); });
const stopPixelRatio = observeRenderPixelRatio(scheduleRender);

function scheduleRender(): void {
  if (suspended) return;
  if (!frame) frame = requestAnimationFrame(render);
}

function render(): void {
  frame = 0;
  if (suspended) return;
  const target = canvas.value;
  if (!target) return;
  const dpr = renderPixelRatio(target.clientWidth, target.clientHeight);
  const width = Math.max(1, Math.round(target.clientWidth * dpr));
  const height = Math.max(1, Math.round(target.clientHeight * dpr));
  if (target.width !== width || target.height !== height) {
    target.width = width;
    target.height = height;
  }
  const context = target.getContext("2d", { alpha: true });
  if (!context) return;
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.clearRect(0, 0, width, height);
  if (!props.layer.visible || props.layer.opacity <= 0) return;

  const visible: Rect = {
    x: -props.pan.x / props.zoom,
    y: -props.pan.y / props.zoom,
    width: target.clientWidth / props.zoom,
    height: target.clientHeight / props.zoom
  };
  context.setTransform(
    dpr * props.zoom,
    0,
    0,
    dpr * props.zoom,
    dpr * props.pan.x,
    dpr * props.pan.y
  );
  if (props.active) {
    context.save();
    context.strokeStyle = props.map.style.selectedColor;
    context.lineWidth = 1 / props.zoom;
    context.setLineDash([7 / props.zoom, 5 / props.zoom]);
    context.strokeRect(0, 0, props.map.width, props.map.height);
    context.restore();
  }
  context.strokeStyle = props.map.style.borderColor;
  context.lineWidth = Math.max(props.map.style.borderWidth, 1) / props.zoom;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.setLineDash([]);
  for (const stroke of props.layer.strokes) {
    if (stroke.points.length < 2 || !intersects(stroke.bounds, visible)) continue;
    context.beginPath();
    context.moveTo(stroke.points[0]!.x, stroke.points[0]!.y);
    for (let index = 1; index < stroke.points.length; index += 1) {
      const point = stroke.points[index]!;
      context.lineTo(point.x, point.y);
    }
    if (stroke.closed) context.closePath();
    context.stroke();
  }
}

function intersects(left: Rect, right: Rect): boolean {
  return left.x <= right.x + right.width &&
    left.x + left.width >= right.x &&
    left.y <= right.y + right.height &&
    left.y + left.height >= right.y;
}

watch(
  [
    () => props.map.uid,
    () => props.revision,
    () => props.zoom,
    () => props.pan.x,
    () => props.pan.y,
    () => props.layer.visible,
    () => props.layer.opacity,
    () => props.active
  ],
  scheduleRender
);

onMounted(() => {
  resizeObserver = new ResizeObserver(scheduleRender);
  if (canvas.value) resizeObserver.observe(canvas.value);
  scheduleRender();
});

onBeforeUnmount(() => {
  stopMemoryRelease();
  stopMemoryRestore();
  stopPixelRatio();
  if (frame) cancelAnimationFrame(frame);
  resizeObserver?.disconnect();
  if (canvas.value) {
    canvas.value.width = 0;
    canvas.value.height = 0;
  }
});
</script>

<template>
  <canvas ref="canvas" class="map-linework-layer" aria-hidden="true" />
</template>
