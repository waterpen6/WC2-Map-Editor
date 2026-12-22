<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { areaLinkMode, areaLinkState, type AreaLinkMode } from "@wc2/domain";
import { useEditorStore } from "@/stores/editor";
import PagedAreaConnections from "./PagedAreaConnections.vue";

const props = defineProps<{ areaId: number }>();
const store = useEditorStore();
const target = ref("");
const mode = ref<AreaLinkMode>("both");
const error = ref("");
const advancedOpen = ref(false);
const currentArea = computed(() => {
  void store.revision;
  return store.activeMap.areas[props.areaId];
});
const previewTarget = computed(() => {
  const text = target.value.trim(), id = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(id) && id !== props.areaId && store.activeMap.areas[id] ? id : null;
});
watch(previewTarget, id => store.previewLinkTarget(id), { immediate: true });
onBeforeUnmount(() => store.previewLinkTarget(null));
const neighbors = computed(() => {
  void store.revision;
  return store.activeMap.adjacency[props.areaId] ?? [];
});
function linkRows(ids: readonly number[]) {
  void store.revision;
  const map = store.activeMap;
  return ids.map(id => {
    const relation = areaLinkMode(areaLinkState(map, props.areaId, id), props.areaId);
    const outgoing = map.areas[id]!.entryCosts?.[props.areaId];
    const incoming = map.areas[props.areaId]!.entryCosts?.[id];
    return { id, mode: relation, directions: [
      { from: props.areaId, to: id, value: outgoing ?? map.areas[id]!.movementCost ?? 1,
        custom: outgoing !== undefined, allowed: relation === "both" || relation === "outbound" },
      { from: id, to: props.areaId, value: incoming ?? map.areas[props.areaId]!.movementCost ?? 1,
        custom: incoming !== undefined, allowed: relation === "both" || relation === "inbound" }
    ] };
  });
}
const existing = computed(() => {
  void store.revision;
  const id = previewTarget.value;
  return id === null || !neighbors.value.includes(id) ? null
    : { mode: areaLinkMode(areaLinkState(store.activeMap, props.areaId, id), props.areaId) };
});
watch(() => [store.activeMap.uid, props.areaId], () => { target.value = ""; error.value = ""; mode.value = "both"; });
watch(target, () => { error.value = ""; if (existing.value?.mode) mode.value = existing.value.mode; });
function update(id: number, relation: AreaLinkMode | null): void {
  error.value = "";
  try { store.setAreaLink(props.areaId, id, relation); }
  catch (cause) { error.value = cause instanceof Error ? cause.message : "地块链接保存失败。"; }
}
function submit(): void {
  const id = Number(target.value);
  if (!/^\d+$/.test(target.value.trim()) || !Number.isSafeInteger(id) || !store.activeMap.areas[id]) {
    error.value = "请输入当前地图中存在的地块编号。"; return;
  }
  update(id, mode.value);
}

function changeCost(event: Event, from: number | null, to: number, committed: boolean): void {
  const input = event.target as HTMLInputElement;
  const value = input.valueAsNumber;
  if (!Number.isInteger(value) || value < 1 || value > 99) {
    if (committed) error.value = "行动力消耗必须为 1–99 的整数，原设置已保留。";
    return;
  }
  if (committed) return;
  error.value = "";
  try {
    if (from === null) {
      if (!store.setAreaMovementCost(to, value)) error.value = "进入地块的行动力消耗未能保存。";
    } else store.setAreaEntryCost(from, to, value);
  } catch (cause) { error.value = cause instanceof Error ? cause.message : "行动力消耗保存失败。"; }
}

function resetCost(from: number, to: number): void {
  error.value = "";
  try { store.setAreaEntryCost(from, to, null); }
  catch (cause) { error.value = cause instanceof Error ? cause.message : "行动力消耗恢复失败。"; }
}
</script>

<template>
  <section class="property-section area-links" aria-label="地块通行设置">
    <h3>通行设置</h3>
    <label class="field-stack">
      <span>进入此地块的行动力消耗</span>
      <input class="number-input" type="number" min="1" max="99" step="1" required
        :value="currentArea?.movementCost ?? 1" :aria-label="`进入地块 ${areaId} 的默认行动力消耗`"
        @input="changeCost($event, null, areaId, false)" @change="changeCost($event, null, areaId, true)" />
    </label>
    <p>进入 #{{ areaId }} 默认消耗 {{ currentArea?.movementCost ?? 1 }} 点行动力；可在高级设置中为不同进入方向单独设置。</p>
    <h4>单向 / 双向通行</h4>
    <p>以 #{{ areaId }} 为起点。可设置相邻地块，也可输入编号连接远处地块。</p>
    <div class="two-column-fields">
      <label class="field-stack"><span>目标地块编号</span><input v-model="target" class="number-input" type="text" inputmode="numeric" pattern="[0-9]*" aria-label="链接目标地块编号" placeholder="地块编号" @keydown.enter.prevent="submit" /></label>
      <label class="field-stack"><span>链接关系</span><select v-model="mode" class="select-input" aria-label="新地块链接关系">
        <option value="both">↔ 双向通行</option><option value="outbound">→ 单向前往</option><option value="inbound">← 单向进入</option><option value="blocked">× 阻断通行</option>
      </select></label>
    </div>
    <button type="button" class="secondary-button" :disabled="!target" @click="submit">{{ existing ? '更新链接' : '添加链接' }}</button>
    <p v-if="error" class="area-links__error" role="alert">{{ error }}</p>
    <p v-if="!neighbors.length">当前地块没有链接。</p>
    <PagedAreaConnections v-else :ids="neighbors" v-slot="{ ids }">
    <div v-for="row in linkRows(ids)" :key="row.id" class="area-links__row">
      <span>#{{ areaId }} {{ row.mode === 'both' ? '↔' : row.mode === 'outbound' ? '→' : row.mode === 'inbound' ? '←' : '×' }} #{{ row.id }}</span>
      <select class="select-input" :value="row.mode" :aria-label="`地块 ${areaId} 与 ${row.id} 的链接关系`" @change="update(row.id, ($event.target as HTMLSelectElement).value as AreaLinkMode)">
        <option value="both">↔ 双向通行</option><option value="outbound">→ 单向前往</option><option value="inbound">← 单向进入</option><option value="blocked">× 阻断通行</option>
      </select>
      <button type="button" class="secondary-button" :aria-label="`删除地块 ${areaId} 与 ${row.id} 的链接`" @click="update(row.id, null)">删除</button>
    </div>
    </PagedAreaConnections>
    <details v-if="neighbors.length" class="area-links__advanced" @toggle="advancedOpen = ($event.target as HTMLDetailsElement).open">
      <summary>高级设置 · 分方向行动力消耗</summary>
      <p>每个方向单独计费；恢复默认后使用目标地块的进入消耗。修改消耗不会解除单向或阻断限制。</p>
      <PagedAreaConnections v-if="advancedOpen" :ids="neighbors" v-slot="{ ids }">
      <div v-for="row in linkRows(ids)" :key="row.id" class="area-links__costs">
        <div v-for="direction in row.directions" :key="direction.from" class="area-links__cost-row">
          <label :for="`map-entry-cost-${direction.from}-${direction.to}`">
            #{{ direction.from }} → #{{ direction.to }}
            <small>{{ !direction.allowed ? '不可通行' : direction.custom ? '独立消耗' : '使用目标地块默认值' }}</small>
          </label>
          <input :id="`map-entry-cost-${direction.from}-${direction.to}`" class="number-input"
            type="number" min="1" max="99" step="1" required :value="direction.value"
            :aria-label="`地块 ${direction.from} 到 ${direction.to} 的行动力消耗`"
            @input="changeCost($event, direction.from, direction.to, false)"
            @change="changeCost($event, direction.from, direction.to, true)" />
          <button type="button" class="secondary-button" :disabled="!direction.custom"
            :aria-label="`恢复地块 ${direction.from} 到 ${direction.to} 的默认行动力消耗`"
            @click="resetCost(direction.from, direction.to)">恢复默认</button>
        </div>
      </div>
      </PagedAreaConnections>
    </details>
    <p>链接随地图保存与导出，可撤销或重做。删除仅取消连接，不删除地块。</p>
  </section>
</template>

<style scoped>
.area-links { display: grid; gap: 10px; min-width: 0; }
.area-links h3, .area-links h4, .area-links p { margin: 0; }
.area-links h4 { font-size: 13px; }
.area-links p { font-size: 12px; line-height: 1.6; color: var(--text-muted); }
.area-links__row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; align-items: center; gap: 6px; font-size: 12px; }
.area-links__row > * { min-width: 0; }
.area-links .area-links__error { color: var(--danger); }
.area-links__row > span { overflow-wrap: anywhere; }
.area-links__advanced { min-width: 0; }
.area-links__advanced summary { cursor: pointer; padding: 8px 0; font-size: 12px; font-weight: 600; }
.area-links__costs { display: grid; gap: 8px; margin-top: 12px; }
.area-links__cost-row { display: grid; grid-template-columns: minmax(0, 1fr) 60px auto; align-items: center; gap: 6px; font-size: 12px; }
.area-links__cost-row > * { min-width: 0; }
.area-links__cost-row label { overflow-wrap: anywhere; }
.area-links__cost-row small { display: block; margin-top: 4px; color: var(--text-muted); }
.area-links__advanced summary:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
</style>
