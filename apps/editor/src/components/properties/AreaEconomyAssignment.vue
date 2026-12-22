<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { MAX_AREA_TAX, MIN_AREA_TAX } from "@wc2/domain";
import { useEditorStore } from "@/stores/editor";
import { economyRangeError, type AreaEconomyRanges } from "@/stores/area-economy-assignment";

const store = useEditorStore();
const taxEnabled = ref(true);
const industryEnabled = ref(true);
const tax = reactive({ min: 0, max: 10 });
const industry = reactive({ min: 0, max: 10 });
const ranges = computed<AreaEconomyRanges>(() => ({
  ...(taxEnabled.value ? { tax: { ...tax } } : {}),
  ...(industryEnabled.value ? { industry: { ...industry } } : {})
}));
const error = computed(() => !store.economyTerrain.land && !store.economyTerrain.sea
  ? "请至少勾选陆地或海洋。" : economyRangeError(ranges.value));
const count = computed(() => {
  store.revision;
  return Object.values(store.activeMap.areas).filter(area => store.economyTerrain[area.terrain]).length;
});
function select(scope: "all" | "none" | "invert"): void {
  const chosen = new Set(store.selection);
  store.setSelection(scope === "none" ? [] : Object.values(store.activeMap.areas)
    .filter(area => scope === "all" || !chosen.has(area.id)).map(area => area.id));
}
</script>

<template>
  <section class="property-section">
    <header class="section-header"><h2>自动赋值金钱与工业</h2></header>
    <p class="inspector-meta">高亮地块参与赋值。单击地块取消或选中；拖动画布平移，滚轮缩放。</p>
    <div role="group" aria-label="赋值的海陆范围">
      <label class="checkbox-row"><input type="checkbox" :checked="store.economyTerrain.land" @change="store.setEconomyTerrain('land', ($event.target as HTMLInputElement).checked)" />给陆地赋值</label>
      <label class="checkbox-row"><input type="checkbox" :checked="store.economyTerrain.sea" @change="store.setEconomyTerrain('sea', ($event.target as HTMLInputElement).checked)" />给海洋赋值</label>
    </div>
    <p class="inspector-meta">按地块海陆属性筛选，同时作用于金钱和工业。勾选时选中该类地块，取消勾选的地块保持原值。</p>
    <p role="status">已选 {{ store.selection.length }} / {{ count }} 个地块</p>
    <div class="segmented-control" role="group" aria-label="参与赋值的地块">
      <button type="button" @click="select('all')">全选</button>
      <button type="button" @click="select('none')">全不选</button>
      <button type="button" @click="select('invert')">反选</button>
    </div>
    <form class="property-form" @submit.prevent="store.assignAreaEconomy(ranges)">
      <label class="checkbox-row"><input v-model="taxEnabled" type="checkbox" />设置金钱</label>
      <fieldset :disabled="!taxEnabled" class="two-column-fields">
        <label class="field-stack"><span>金钱下限</span><input v-model.number="tax.min" class="number-input" type="number" :min="MIN_AREA_TAX" :max="MAX_AREA_TAX" step="1" required /></label>
        <label class="field-stack"><span>金钱上限</span><input v-model.number="tax.max" class="number-input" type="number" :min="MIN_AREA_TAX" :max="MAX_AREA_TAX" step="1" required /></label>
      </fieldset>
      <label class="checkbox-row"><input v-model="industryEnabled" type="checkbox" />设置工业</label>
      <fieldset :disabled="!industryEnabled" class="two-column-fields">
        <label class="field-stack"><span>工业下限</span><input v-model.number="industry.min" class="number-input" type="number" min="0" :max="MAX_AREA_TAX" step="1" required /></label>
        <label class="field-stack"><span>工业上限</span><input v-model.number="industry.max" class="number-input" type="number" min="0" :max="MAX_AREA_TAX" step="1" required /></label>
      </fieldset>
      <p class="inspector-meta">在上下限内为每块地随机赋整数，包含两端。上下限相同可统一赋值；取消勾选的项目保持原值。</p>
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-else-if="!store.selection.length" role="status">请在地图上选中参与赋值的地块。</p>
      <button class="command-button primary" type="submit" :disabled="Boolean(error) || !store.selection.length || Boolean(store.mapTransformTask) || store.pendingRasterEditCount > 0">应用到选中地块</button>
      <button class="command-button" type="button" @click="store.activeTool = 'select'">结束调控</button>
      <p class="inspector-meta">应用后可用顶部“撤销”整批恢复。</p>
    </form>
  </section>
</template>

<style scoped>
fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
.property-form { margin-top: 16px; }
h2 { margin: 0; font-size: 15px; }
</style>
