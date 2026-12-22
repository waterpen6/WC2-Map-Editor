<script setup lang="ts">
import { RotateCcw } from "@lucide/vue";
import { computed } from "vue";
import { MAX_AREA_TAX, MIN_AREA_TAX, areaDisplayColor, type AreaType, type MapArea } from "@wc2/domain";
import { useI18n } from "@/composables/use-i18n";
import { useEditorStore } from "@/stores/editor";
import TextureLibraryProperties from "@/components/properties/TextureLibraryProperties.vue";
import AreaLinksProperties from "./AreaLinksProperties.vue";
import AreaEconomyAssignment from "./AreaEconomyAssignment.vue";

const store = useEditorStore();
const { t } = useI18n();
const current = computed<MapArea | null>(() => store.selectedAreas.length === 1 ? store.selectedAreas[0]! : null);
const sharedTax = computed(() => sharedSelectionValue("tax"));
const sharedIndustry = computed(() => sharedSelectionValue("industry"));
const resources = computed(() => store.activeMap.roundtrip?.resourceEconomy?.definitions.resources ?? []);
function resourceValue(id:string): number | undefined { const first=store.selectedAreas[0]?.resourceYields?.[id]??0;return store.selectedAreas.every(a=>(a.resourceYields?.[id]??0)===first)?first:undefined; }
const sharedMovementCost = computed(() => {
  const value = store.selectedAreas[0]?.movementCost ?? 1;
  return store.selectedAreas.every(area => (area.movementCost ?? 1) === value) ? value : undefined;
});
const sharedType = computed(() => sharedSelectionValue("type"));
const sharedUnitCapacity = computed(() => {
  const value = store.selectedAreas[0]?.unitCapacity ?? 4;
  return store.selectedAreas.every(area => (area.unitCapacity ?? 4) === value) ? value : undefined;
});
const currentDisplayColor = computed(() => current.value ? areaDisplayColor(store.activeMap, current.value) : "#89966f");
const selectionUsesGlobalColor = computed(() => store.selectedAreas.length > 0 && store.selectedAreas.every((area) => area.usesGlobalColor));
const selectionTitle = computed(() => {
  if (store.selection.length === 0) return t("area.noneSelected");
  return store.selection.length === 1
    ? t("common.area", { id: store.selection[0]! })
    : t("common.areaCount", { count: store.selection.length });
});
const currentTypeLabel = computed(() => current.value ? areaTypeLabel(current.value.type) : t("common.batch"));
const currentTerrainLabel = computed(() => current.value?.terrain === "sea" ? t("area.sea") : t("area.land"));
const currentBoundsLabel = computed(() => current.value
  ? `${Math.round(current.value.bounds.width)} × ${Math.round(current.value.bounds.height)}`
  : "");

function numberValue(event: Event): number {
  return (event.target as HTMLInputElement).valueAsNumber;
}

function sharedSelectionValue<K extends "tax" | "industry" | "type">(key: K): MapArea[K] | undefined {
  const first = store.selectedAreas[0];
  return first && store.selectedAreas.every((area) => area[key] === first[key])
    ? first[key]
    : undefined;
}

function areaTypeLabel(type: AreaType): string {
  if (type === "capital") return t("area.capital");
  if (type === "port") return t("area.port");
  if (type === "large city") return t("area.largeCity");
  if (type === "normal city") return t("area.normalCity");
  return t("area.normal");
}
</script>

<template>
  <div class="property-scroll">
    <AreaEconomyAssignment v-if="store.activeTool === 'economy'" :key="store.activeMap.uid" />
    <template v-else>
    <section class="property-section">
      <button class="command-button" type="button" @click="store.activeTool = 'economy'">自动赋值金钱与工业</button>
    </section>
    <section class="property-section">
      <header class="inspector-heading">
        <div>
          <span class="eyebrow">{{ t('area.details') }}</span>
          <h2>{{ current?.name || selectionTitle }}</h2>
          <p v-if="current" class="inspector-meta">{{ selectionTitle }}</p>
        </div>
        <span v-if="current" class="area-color-dot" :style="{ background: currentDisplayColor }" />
      </header>
      <div v-if="current" class="area-facts" :aria-label="t('area.details')">
        <div><span>{{ t('area.terrain') }}</span><strong>{{ currentTerrainLabel }}</strong></div>
        <div><span>{{ t('area.regionType') }}</span><strong>{{ currentTypeLabel }}</strong></div>
        <div><span>{{ t('area.areaId') }}</span><strong>{{ current.id }}</strong></div>
        <div><span>{{ t('common.size') }}</span><strong>{{ currentBoundsLabel }}</strong></div>
      </div>
      <p v-if="current?.tags.length" class="inspector-meta">{{ current.tags.join(' · ') }}</p>
      <p v-if="current?.terrain === 'land'" class="inspector-meta">{{ t('area.joinTerritoryHint') }}</p>
      <p v-if="store.activeMap.nativeVisuals" class="inspector-meta">海陆颜色、线色和线宽按原图采样回显；图片内的文字与图标需有独立源数据才能单独编辑。</p>
    </section>
    <AreaLinksProperties v-if="current" :key="`${store.activeMap.uid}:${current.id}`" :area-id="current.id" />
    <section class="property-section">
      <fieldset :disabled="store.selection.length === 0" class="property-form">
        <label v-if="current" class="field-stack">
          <span>{{ t('common.name') }}</span>
          <input class="text-input" :value="current.name" @change="store.patchSelectedAreas({ name: ($event.target as HTMLInputElement).value })" />
        </label>
        <div class="field-stack">
          <span class="field-title-actions"><span>{{ t('common.color') }}</span><button class="icon-button" type="button" :disabled="selectionUsesGlobalColor" :title="t('area.restoreGlobalColor')" :aria-label="t('area.restoreGlobalColor')" @click="store.resetSelectedAreaColor"><RotateCcw :size="14" /></button></span>
          <span class="color-field">
            <input type="color" :value="currentDisplayColor" @change="store.patchSelectedAreas({ color: ($event.target as HTMLInputElement).value })" />
            <code>{{ current?.usesGlobalColor ? t('area.globalColor') : current?.color ?? t('common.batch') }}</code>
          </span>
        </div>
        <div class="field-stack">
          <span>{{ t('area.terrain') }}</span>
          <div class="segmented-control">
            <button type="button" :class="{ active: current?.terrain === 'land' }" @click="store.setSelectedAreaTerrain('land')">{{ t('area.land') }}</button>
            <button type="button" :class="{ active: current?.terrain === 'sea' }" @click="store.setSelectedAreaTerrain('sea')">{{ t('area.sea') }}</button>
          </div>
        </div>
        <label class="field-stack">
          <span>{{ t('area.regionType') }}</span>
          <select class="select-input" :value="sharedType ?? ''" @change="store.patchSelectedAreas({ type: ($event.target as HTMLSelectElement).value as AreaType })">
            <option v-if="sharedType === undefined" value="" disabled>{{ t(store.selection.length > 1 ? 'common.mixedValues' : 'area.noneSelected') }}</option>
            <option value="normal">{{ t('area.normal') }}</option><option value="capital">{{ t('area.capital') }}</option><option value="port">{{ t('area.port') }}</option>
            <option value="large city">{{ t('area.largeCity') }}</option><option value="normal city">{{ t('area.normalCity') }}</option>
          </select>
        </label>
        <div class="two-column-fields">
          <label class="field-stack"><span>{{ t('area.tax') }}</span><input class="number-input" type="number" :min="MIN_AREA_TAX" :max="MAX_AREA_TAX" step="1" required :value="sharedTax ?? ''" :placeholder="store.selection.length > 1 && sharedTax === undefined ? t('common.mixedValues') : undefined" @change="store.patchSelectedAreas({ tax: numberValue($event) })" /></label>
          <label class="field-stack"><span>{{ t('area.industry') }}</span><input class="number-input" type="number" min="0" max="9999" step="1" required :value="sharedIndustry ?? ''" :placeholder="store.selection.length > 1 && sharedIndustry === undefined ? t('common.mixedValues') : undefined" @change="store.patchSelectedAreas({ industry: numberValue($event) })" /></label>
        </div>
        <label v-if="!current" class="field-stack"><span>{{ t('area.movementCost') }}</span><input class="number-input" type="number" min="1" max="99" step="1" required :value="sharedMovementCost ?? ''" :placeholder="t('common.mixedValues')" @change="store.patchSelectedAreas({ movementCost: numberValue($event) })" /></label>
        <label class="field-stack"><span>{{ t('area.unitCapacity') }}</span><input class="number-input" type="number" min="1" max="4" step="1" required :value="sharedUnitCapacity ?? ''" :placeholder="t('common.mixedValues')" @change="store.patchSelectedAreas({ unitCapacity: numberValue($event) })" /></label>
      </fieldset>
      <fieldset v-if="resources.length" :disabled="!store.selection.length" class="property-form">
        <legend>自定义资源收益</legend>
        <label v-for="resource in resources" :key="resource.id" class="field-stack"><span>{{resource.name}}</span><input class="number-input" type="number" min="0" max="999999" step="1" :value="resourceValue(resource.id) ?? ''" :placeholder="t('common.mixedValues')" @change="store.patchSelectedAreas({resourceYields:{[resource.id]:numberValue($event)}})"/></label>
      </fieldset>
    </section>
    <TextureLibraryProperties />
    </template>
  </div>
</template>
