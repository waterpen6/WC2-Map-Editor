<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { Check, X } from "@lucide/vue";
import { assertImageLayerBounds, assertResizeDimensions, imageLayerBounds, type Point, type Rect } from "@wc2/domain";
import { useEditorStore } from "@/stores/editor";

const props = defineProps<{ zoom: number; pan: Point }>();
const emit = defineEmits<{ preview: [value: { layerId: string; bounds: Rect } | null]; pan: [point: Point]; wheel: [event: WheelEvent] }>();
const store = useEditorStore();
const host = ref<HTMLDivElement | null>(null);
const draft = ref<Rect>({ x: 0, y: 0, width: 8, height: 8 });
const error = ref("");
const applying = ref(false);
const active = computed(() => store.canvasEditRequest?.mapUid === store.activeMap.uid);
const cropping = computed(() => store.canvasEditRequest?.kind === "crop");
const handles = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
type Handle = typeof handles[number] | "move" | "pan";
let drag: { id: number; handle: Handle; start: Point; rect: Rect; pan: Point; latest: Point; shift: boolean } | null = null;
let space = false;
let original: Rect | null = null;
let geometry = 0;
let targetMap: object | null = null;

watch(() => store.canvasEditRequest, async request => {
  emit("preview", null); drag = null; error.value = "";
  if (!request || request.mapUid !== store.activeMap.uid) return;
  const map = store.activeMap;
  if (request.kind === "image") {
    const layer = map.visualLayers.find(item => item.id === request.layerId);
    if (layer?.kind !== "image") { cancel(); return; }
    draft.value = { ...imageLayerBounds(layer, map) };
  } else draft.value = { x: 0, y: 0, width: map.width, height: map.height };
  original = { ...draft.value }; geometry = store.geometryRevision; targetMap = map;
  await nextTick(); host.value?.focus({ preventScroll: true });
}, { immediate: true });
watch(draft, bounds => {
  const request = store.canvasEditRequest;
  if (request?.kind === "image" && request.layerId) emit("preview", { layerId: request.layerId, bounds: { ...bounds } });
}, { deep: true });
watch(() => [store.activeMap.uid, store.geometryRevision], () => { if (active.value && !applying.value && geometry !== store.geometryRevision) cancel(); else if (!active.value) cancel(); });
const frameStyle = computed(() => ({ left: `${props.pan.x + draft.value.x * props.zoom}px`,
  top: `${props.pan.y + draft.value.y * props.zoom}px`, width: `${draft.value.width * props.zoom}px`, height: `${draft.value.height * props.zoom}px` }));

function cancel(): void {
  drag = null; space = false; store.canvasEditRequest = null; emit("preview", null);
}

async function apply(): Promise<void> {
  const request = store.canvasEditRequest;
  if (!request || !active.value || applying.value) return;
  try {
    if (targetMap !== store.activeMap || geometry !== store.geometryRevision) throw new Error("地图已改变，请重新开始操作。");
    assertImageLayerBounds(draft.value);
    if (cropping.value) assertResizeDimensions(draft.value.width, draft.value.height);
    if (original && (Object.keys(original) as Array<keyof Rect>).every(key => original![key] === draft.value[key])) { cancel(); return; }
    applying.value = true;
    if (request.kind === "image") store.setImageLayerBounds(request.mapUid, request.layerId!, { ...draft.value });
    else await store.runMapTransform({ kind: "crop", bounds: { ...draft.value } });
    if (store.canvasEditRequest === request) cancel();
  } catch (reason) { error.value = reason instanceof Error ? reason.message : "无法应用本次修改。"; }
  finally { applying.value = false; }
}

function start(event: PointerEvent, handle: Handle): void {
  if (applying.value || event.button !== 0 && event.button !== 1) return;
  if (space || event.button === 1) handle = "pan";
  event.preventDefault(); event.stopPropagation();
  host.value?.focus({ preventScroll: true });
  host.value?.setPointerCapture(event.pointerId);
  drag = { id: event.pointerId, handle, start: { x: event.clientX, y: event.clientY },
    latest: { x: event.clientX, y: event.clientY }, rect: { ...draft.value }, pan: { ...props.pan }, shift: event.shiftKey };
}

function updateDrag(): void {
  if (!drag) return;
  const { handle, start, latest, rect } = drag;
  if (handle === "pan") { emit("pan", { x: drag.pan.x + latest.x - start.x, y: drag.pan.y + latest.y - start.y }); return; }
  const step = cropping.value ? store.activeMap.gridSize : 1;
  const dx = Math.round((latest.x - start.x) / props.zoom / step) * step;
  const dy = Math.round((latest.y - start.y) / props.zoom / step) * step;
  if (handle === "move") { draft.value = { ...rect, x: rect.x + dx, y: rect.y + dy }; return; }
  let left = rect.x, top = rect.y, right = left + rect.width, bottom = top + rect.height;
  if (handle.includes("w")) left = Math.min(right - step, left + dx);
  if (handle.includes("e")) right = Math.max(left + step, right + dx);
  if (handle.includes("n")) top = Math.min(bottom - step, top + dy);
  if (handle.includes("s")) bottom = Math.max(top + step, bottom + dy);
  if (!cropping.value && drag.shift) {
    const horizontal = handle.includes("w") || handle.includes("e");
    const vertical = handle.includes("n") || handle.includes("s");
    const sx = (right - left) / rect.width, sy = (bottom - top) / rect.height;
    const requestedScale = horizontal && vertical ? Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy : horizontal ? sx : sy;
    const scale = Math.max(requestedScale, 1 / rect.width, 1 / rect.height);
    const width = rect.width * scale, height = rect.height * scale;
    left = handle.includes("w") ? rect.x + rect.width - width : horizontal ? rect.x : rect.x + (rect.width - width) / 2;
    top = handle.includes("n") ? rect.y + rect.height - height : vertical ? rect.y : rect.y + (rect.height - height) / 2;
    right = left + width; bottom = top + height;
  }
  draft.value = { x: left, y: top, width: right - left, height: bottom - top };
}

function move(event: PointerEvent): void {
  if (!drag || drag.id !== event.pointerId) return;
  drag.latest = { x: event.clientX, y: event.clientY }; drag.shift = event.shiftKey; updateDrag();
}
function end(event: PointerEvent): void { if (drag?.id === event.pointerId) { move(event); drag = null; } }
function abortDrag(): void { if (drag) draft.value = drag.rect; drag = null; }
function updateField(key: keyof Rect, event: Event): void {
  const value = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(value)) return;
  const step = cropping.value ? store.activeMap.gridSize : 1;
  draft.value = { ...draft.value, [key]: key === "width" || key === "height" ? Math.max(step, Math.round(value / step) * step) : Math.round(value / step) * step };
}

function keydown(event: KeyboardEvent): void {
  if (!active.value || event.isComposing || document.querySelector("dialog[open]")) return;
  if (event.key === "Escape" || event.key === "Enter") {
    event.preventDefault(); event.stopImmediatePropagation();
    if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.target.dataset.field) {
      updateField(event.target.dataset.field as keyof Rect, event);
    }
    if (!applying.value) { if (event.key === "Escape") cancel(); else void apply(); }
    return;
  }
  if (event.target instanceof HTMLInputElement) return;
  if (event.code === "Space") { space = true; event.preventDefault(); }
  if (event.key === "Shift" && drag) { drag.shift = true; updateDrag(); }
  if (event.key.startsWith("Arrow")) {
    const step = (cropping.value ? store.activeMap.gridSize : 1) * (event.shiftKey ? 10 : 1);
    draft.value = { ...draft.value, x: draft.value.x + (event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0),
      y: draft.value.y + (event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0) };
    event.preventDefault();
  }
  
  if (event.ctrlKey || event.metaKey || !event.altKey) { event.stopImmediatePropagation(); if (event.ctrlKey || event.metaKey) event.preventDefault(); }
}
function keyup(event: KeyboardEvent): void {
  if (event.code === "Space") space = false;
  if (event.key === "Shift" && drag) { drag.shift = false; updateDrag(); }
}
function blur(): void { space = false; abortDrag(); }
onMounted(() => { window.addEventListener("keydown", keydown, true); window.addEventListener("keyup", keyup, true); window.addEventListener("blur", blur); });
onBeforeUnmount(() => { window.removeEventListener("keydown", keydown, true); window.removeEventListener("keyup", keyup, true); window.removeEventListener("blur", blur); emit("preview", null); });
</script>

<template>
  <div v-if="active" ref="host" class="map-transform-overlay" tabindex="0" :aria-label="cropping ? '裁剪地图画布' : '自由变换图片'"
    @pointerdown="start($event, 'pan')" @pointermove="move" @pointerup="end" @pointercancel="abortDrag" @lostpointercapture="drag = null"
    @wheel.prevent="emit('wheel', $event)" @contextmenu.prevent>
    <div :class="['transform-frame', { cropping }]" :style="frameStyle" @pointerdown="start($event, 'move')">
      <div v-if="cropping" class="crop-grid" />
      <button v-for="handle in handles" :key="handle" type="button" :class="['transform-handle', handle]" :aria-label="`拖动 ${handle} 调整边界`"
        @pointerdown="start($event, handle)" />
    </div>
    <form class="transform-controls" @submit.prevent="apply" @pointerdown.stop @wheel.stop>
      <strong>{{ cropping ? '裁剪 / 扩展画布' : '自由变换图片' }}</strong>
      <label v-for="(name, key) in { x: 'X', y: 'Y', width: '宽', height: '高' }" :key="key">{{ name }}
        <input type="number" :data-field="key" :value="Math.round(draft[key] * 100) / 100" :step="cropping ? 8 : 1" :aria-label="name" @change="updateField(key, $event)" />
      </label>
      <button class="command-button primary" type="submit" :disabled="applying" title="应用（Enter）"><Check :size="16" />应用</button>
      <button class="command-button" type="button" :disabled="applying" title="取消（Esc）" @click="cancel"><X :size="16" />取消</button>
      <small>{{ cropping ? '拖动四边或四角裁剪、向外扩展；对齐 8 像素网格。' : '拖动图片移动，拖动控制点调整大小；按住 Shift 等比例缩放。' }} 空格或中键平移，滚轮缩放。</small>
      <p v-if="error" class="transform-error" role="alert">{{ error }}</p>
    </form>
  </div>
</template>

<style scoped>
.map-transform-overlay { position: absolute; inset: 0; z-index: 130; overflow: hidden; outline: none; touch-action: none; }
.transform-frame { position: absolute; border: 1px solid var(--accent); box-sizing: border-box; cursor: move; }
.transform-frame.cropping { border-color: #fff; box-shadow: 0 0 0 100000px #0007; }
.crop-grid { position: absolute; inset: 33.333%; border: 1px solid #ffffff70; pointer-events: none; }
.transform-handle { position: absolute; width: 12px; height: 12px; padding: 0; border: 1px solid var(--accent); background: var(--bg-panel); transform: translate(-50%, -50%); }
.nw { left: 0; top: 0; cursor: nwse-resize; } .n { left: 50%; top: 0; cursor: ns-resize; } .ne { left: 100%; top: 0; cursor: nesw-resize; }
.e { left: 100%; top: 50%; cursor: ew-resize; } .se { left: 100%; top: 100%; cursor: nwse-resize; } .s { left: 50%; top: 100%; cursor: ns-resize; }
.sw { left: 0; top: 100%; cursor: nesw-resize; } .w { left: 0; top: 50%; cursor: ew-resize; }
.transform-controls { position: absolute; top: 12px; left: 12px; right: 12px; max-width: 870px; margin-inline: auto; display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--bg-panel); color: var(--text); box-shadow: 0 4px 18px var(--shadow-panel); }
.transform-controls label { display: flex; align-items: center; gap: 4px; font-size: 12px; }
.transform-controls input { width: 72px; min-width: 0; border: 1px solid var(--line); border-radius: 4px; background: var(--bg-input); color: var(--text); padding: 4px; }
.transform-controls small { width: 100%; color: var(--text-muted); line-height: 1.5; }
.transform-error { width: 100%; margin: 0; color: var(--danger-text); }
</style>
