<script setup lang="ts">
import { computed, onBeforeUnmount, ref, toRaw, watch } from "vue";
import { LoaderCircle, WandSparkles, X } from "@lucide/vue";
import { assertResizeDimensions, type SelectedTopologyLimits } from "@wc2/domain";
import { useEditorStore } from "@/stores/editor";
import { transformMapInWorker } from "@/composables/map-transform-client";

const store = useEditorStore();
const targetCount = ref(0);
const limits = ref<SelectedTopologyLimits | null>(null);
const analyzing = ref(false);
const error = ref("");
let analysisController: AbortController | null = null;
let analysisTimer: ReturnType<typeof setTimeout> | undefined;
const showRegion = computed(() => store.regionSelectionActive && store.activeTool === "select");
const busy = computed(() => Boolean(store.mapTransformTask));
const countValid = computed(() => Boolean(limits.value && Number.isInteger(targetCount.value)
  && targetCount.value >= limits.value.minimum && targetCount.value <= limits.value.maximum));
const nativeRedraw = computed(() => Boolean(store.activeMap.nativeVisuals));

watch(() => [showRegion.value, store.activeMap.uid, store.selectionRevision, store.geometryRevision], () => {
  analysisController?.abort();
  if (analysisTimer) clearTimeout(analysisTimer);
  limits.value = null;
  error.value = "";
  targetCount.value = store.selection.length;
  analyzing.value = showRegion.value && store.selection.length > 0;
  if (!analyzing.value) return;
  const controller = new AbortController();
  analysisController = controller;
  const source = toRaw(store.activeMap);
  const selected = [...store.selection];
  analysisTimer = setTimeout(async () => {
    try {
      const result = await transformMapInWorker(source, { kind: "limits", areaIds: selected }, controller.signal);
      if (controller.signal.aborted) return;
      if (result.kind === "limits") limits.value = result.limits;
    } catch (reason) {
      if (!controller.signal.aborted) error.value = reason instanceof Error ? reason.message : "无法分析选区。";
    } finally {
      if (!controller.signal.aborted) analyzing.value = false;
    }
  }, 180);
}, { immediate: true });

async function regenerate(): Promise<void> {
  if (busy.value || !countValid.value) return;
  error.value = "";
  try {
    await store.runMapTransform({ kind: "region", areaIds: [...store.selection], count: targetCount.value, seed: Math.floor(Math.random() * 0x7fffffff) });
  } catch (reason) {
    if (!(reason instanceof DOMException && reason.name === "AbortError")) error.value = reason instanceof Error ? reason.message : "重新生成失败。";
  }
}

const resizeDialog = ref<HTMLDialogElement | null>(null);
const width = ref(0), height = ref(0);
const keepRatio = ref(true);
const resizeError = ref("");
let originalWidth = 0, originalHeight = 0, resizeMapUid = "";

function openResize(): void {
  originalWidth = width.value = store.activeMap.width;
  originalHeight = height.value = store.activeMap.height;
  resizeMapUid = store.activeMap.uid;
  resizeError.value = "";
  resizeDialog.value?.showModal();
}

function updateDimension(axis: "width" | "height"): void {
  if (!keepRatio.value) return;
  if (axis === "width" && Number.isFinite(width.value)) height.value = Math.max(8, Math.round(width.value * originalHeight / originalWidth / 8) * 8);
  if (axis === "height" && Number.isFinite(height.value)) width.value = Math.max(8, Math.round(height.value * originalWidth / originalHeight / 8) * 8);
}

function resize(): void {
  try {
    if (busy.value) return;
    if (store.activeMap.uid !== resizeMapUid) throw new Error("当前地图已切换，请重新打开尺寸设置。");
    assertResizeDimensions(width.value, height.value);
    if (width.value === originalWidth && height.value === originalHeight) { resizeDialog.value?.close(); return; }
    const operation = store.runMapTransform({ kind: "resize", width: width.value, height: height.value });
    resizeDialog.value?.close();
    void operation.catch(() => {   });
  } catch (reason) { resizeError.value = reason instanceof Error ? reason.message : "无法调整地图尺寸。"; }
}

onBeforeUnmount(() => { analysisController?.abort(); if (analysisTimer) clearTimeout(analysisTimer); });
defineExpose({ openResize });
</script>

<template>
  <section v-if="showRegion || busy" class="map-geometry-panel" aria-label="地图区域编辑">
    <template v-if="showRegion">
      <header class="geometry-heading">
        <strong>区域重划 <span class="geometry-count">已选 {{ store.selection.length }} 个地块</span></strong>
        <button class="icon-button" type="button" aria-label="退出套索划选" title="退出套索划选" @click="store.regionSelectionActive = false"><X :size="16" /></button>
      </header>
      <p class="geometry-hint">按住左键自由划选，松开自动闭合并选中圈内涉及的地块；Shift 追加，单击增减，Esc 取消本次划选，空格或中键平移。</p>
      <div class="geometry-count-controls">
        <label for="region-target-count">生成数量</label>
        <input v-model.number="targetCount" type="range" :min="limits?.minimum ?? 1" :max="limits?.maximum ?? Math.max(1, targetCount)" step="1" :disabled="analyzing || !limits || busy" aria-label="选区重新生成地块数量" />
        <input id="region-target-count" v-model.number="targetCount" class="number-input" type="number" :min="limits?.minimum ?? 1" :max="limits?.maximum" step="1" :disabled="busy || !store.selection.length" />
        <button class="command-button primary" type="button" :disabled="busy || analyzing || !countValid" @click="regenerate"><WandSparkles :size="16" />重新生成</button>
      </div>
      <p class="geometry-hint" aria-live="polite">
        <template v-if="analyzing">正在后台分析选区…</template>
        <template v-else-if="limits">目标数量 {{ limits.minimum }}–{{ limits.maximum }} 个；海陆分开处理，新生成的极小碎块自动归并，数量可能减少。未选地块形状保留，编号可能因合并而顺排。选区内通行关系随新边界重建。</template>
        <template v-else>请先用套索划选需要调整的区域。</template>
      </p>
      <p v-if="nativeRedraw" class="geometry-hint">沿用原图，在选区内补画新边界并修补已移除的边界；线条采用原图采样样式，支持撤销。</p>
      <p v-if="error" class="geometry-error" role="alert">{{ error }}</p>
    </template>
    <div v-if="store.mapTransformTask" class="geometry-task" role="status" aria-live="polite">
      <LoaderCircle class="geometry-spinner" :size="16" /><span>{{ store.mapTransformTask.title }}中，可继续浏览…</span>
      <button class="command-button" type="button" @click="store.cancelMapTransform">取消任务</button>
    </div>
  </section>
  <dialog ref="resizeDialog" class="editor-dialog" @cancel.prevent="resizeDialog?.close()">
    <form class="dialog-panel" method="dialog" @submit.prevent="resize">
      <header class="dialog-header">
        <div><span class="eyebrow">{{ store.activeMap.name }}</span><h2>调整当前地图尺寸</h2></div>
        <button class="icon-button" type="button" aria-label="关闭尺寸设置" @click="resizeDialog?.close()"><X :size="18" /></button>
      </header>
      <p>当前 {{ originalWidth }} × {{ originalHeight }}。地图整体缩放，地块、文字、图标与绘制内容同步调整。</p>
      <div class="dialog-fields">
        <label class="field-stack"><span>宽度（像素）</span><input v-model.number="width" class="number-input" type="number" min="8" step="8" required @input="updateDimension('width')" /></label>
        <label class="field-stack"><span>高度（像素）</span><input v-model.number="height" class="number-input" type="number" min="8" step="8" required @input="updateDimension('height')" /></label>
      </div>
      <label class="geometry-ratio"><input v-model="keepRatio" type="checkbox" />保持宽高比例（对齐 8 像素网格）</label>
      <p class="geometry-hint">关闭保持比例可独立设置宽高。后台完成后更新地图，支持撤销；尺寸按 8 像素网格保存。若小地块会消失或超出文件容量，会保留原地图并提示。</p>
      <p v-if="nativeRedraw" class="geometry-hint">原图随地图尺寸同步缩放，保留原有画面与编辑记录。</p>
      <p v-if="resizeError" class="geometry-error" role="alert">{{ resizeError }}</p>
      <footer class="dialog-actions">
        <button class="command-button" type="button" @click="resizeDialog?.close()">取消</button>
        <button class="command-button primary" type="submit" :disabled="busy">应用尺寸</button>
      </footer>
    </form>
  </dialog>
</template>

<style scoped>
.map-geometry-panel { position: absolute; z-index: 145; bottom: 16px; left: 74px; right: 16px; max-width: 780px; max-height: calc(100% - 32px); overflow: auto; overscroll-behavior: contain; margin-inline: auto; padding: 12px 16px; border: 1px solid var(--line); border-radius: 12px; background: var(--bg-panel); color: var(--text); box-shadow: 0 4px 18px var(--shadow-panel); }
.geometry-heading, .geometry-count-controls, .geometry-task { display: flex; align-items: center; gap: 10px; }
.geometry-heading { justify-content: space-between; }
.geometry-count { margin-left: 8px; font-size: 12px; font-weight: 400; }
.geometry-count-controls { flex-wrap: wrap; }
.geometry-count-controls input[type=range] { flex: 1; min-width: 100px; accent-color: var(--accent); }
.geometry-count-controls .number-input { width: 90px; }
.geometry-hint { font-size: 12px; line-height: 1.6; color: var(--text-muted); margin: 6px 0; }
.geometry-error { color: var(--danger-text); font-size: 13px; margin: 6px 0; }
.geometry-task { padding-top: 8px; font-size: 13px; }
.geometry-task span { flex: 1; }
.geometry-ratio { display: flex; align-items: center; gap: 8px; margin-top: 12px; }
.geometry-spinner { animation: geometry-spin 1s linear infinite; flex-shrink: 0; }
@keyframes geometry-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .geometry-spinner { animation: none; } }
@media (max-width: 760px) { .map-geometry-panel { left: 66px; right: 8px; bottom: 8px; padding: 10px; } .geometry-count-controls label { width: 100%; } }
</style>
