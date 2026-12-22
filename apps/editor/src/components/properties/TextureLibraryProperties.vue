<script setup lang="ts">
import { computed, ref } from "vue";
import { ArchiveRestore, Image, RotateCcw, Trash2 } from "@lucide/vue";
import { readAssetPack } from "@wc2/asset-pack";
import type { MapStyle } from "@wc2/domain";
import { readFileAsDataUrl } from "@/composables/files";
import { assertTextureImageFile, TEXTURE_IMAGE_ACCEPT } from "@/composables/image-file-policy";
import { ORIGINAL_AREA_TEXTURE_PATH, publicAssetUrl } from "@/composables/public-assets";
import { useI18n } from "@/composables/use-i18n";
import { useRafObjectPatch } from "@/composables/use-raf-patch";
import { useEditorStore } from "@/stores/editor";
import {
  LAND_TEXTURE_STYLE_KEYS,
  OCEAN_TEXTURE_STYLE_KEYS,
  defaultStyleValues
} from "@/components/properties/style-groups";

const store = useEditorStore();
const { t } = useI18n();
const stylePatch = useRafObjectPatch<MapStyle>((values) => store.patchMapStyle(values), () => store.activeMap);
const assetPackInput = ref<HTMLInputElement | null>(null);
const landTextureInput = ref<HTMLInputElement | null>(null);
const seaTextureInput = ref<HTMLInputElement | null>(null);
const originalAreaTextureUrl = publicAssetUrl(ORIGINAL_AREA_TEXTURE_PATH);
const landTextureEntries = computed(() => (store.activeMap.textureLibrary ?? []).filter((item) => item.kind === "land"));
const seaTextureEntries = computed(() => (store.activeMap.textureLibrary ?? []).filter((item) => item.kind === "sea"));

function patchNumber(key: keyof MapStyle, event: Event): void {
  stylePatch.queue({ [key]: Number.parseFloat((event.target as HTMLInputElement).value) });
}

function patchColor(key: keyof MapStyle, event: Event): void {
  stylePatch.queue({ [key]: (event.target as HTMLInputElement).value });
}

function changeSampling(kind: "land" | "sea", event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  if (value === "stretch" || value === "source" || value === "features") store.setTextureSampling(kind, value);
}

async function useTemplateTexture(kind: "land" | "sea"): Promise<void> {
  const targetMap = store.activeMap;
  const key = kind === "land" ? "areaTexture" : "oceanTexture";
  const previousTexture = targetMap[key];
  try {
    const name = kind === "land" ? "template-land-parchment.png" : "template-ocean-slate.png";
    const response = await fetch(publicAssetUrl(`assets/${name}`));
    if (!response.ok) throw new Error(t("error.textureRead"));
    const blob = await response.blob();
    const dataUrl = await readFileAsDataUrl(new File([blob], name, { type: "image/png" }));
    if (store.activeMap !== targetMap) throw new Error(t("error.importTargetChanged"));
    if (targetMap[key] !== previousTexture) return;
    store.addTextureLibraryEntry(kind, { name, mimeType: "image/png", dataUrl, textureSampling: "stretch" }, true);
    stylePatch.commit(kind === "land"
      ? { landTextureOpacity: 1, landTextureScale: 1, landTextureTintStrength: 0 }
      : { oceanTextureOpacity: 1, oceanTextureScale: 1, oceanTextureTintStrength: 0 });
  } catch (error) {
    store.status = error instanceof Error ? error.message : t("error.textureRead");
  }
}

async function chooseLibraryTexture(kind: "land" | "sea", event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const targetMap = store.activeMap;
  try {
    const mimeType = assertTextureImageFile(file);
    const dataUrl = await readFileAsDataUrl(file);
    if (store.activeMap !== targetMap) throw new Error(t("error.importTargetChanged"));
    store.addTextureLibraryEntry(kind, {
      name: file.name,
      mimeType,
      dataUrl
    }, true);
  } catch (error) {
    store.status = error instanceof Error ? error.message : t("error.textureRead");
  }
}

async function chooseAssetPack(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file) return;
  const targetMap = store.activeMap;
  try {
    const pack = await readAssetPack(await file.arrayBuffer());
    if (store.activeMap !== targetMap) throw new Error(t("error.importTargetChanged"));
    if (Object.keys(pack.style).length) stylePatch.commit(pack.style);
    if (pack.areaTexture) store.addTextureLibraryEntry("land", { ...pack.areaTexture, textureSampling: pack.areaTexture.textureSampling ?? "features" }, true);
    store.status = t("status.assetPackApplied", { name: pack.name });
  } catch (error) {
    store.status = error instanceof Error ? error.message : t("error.assetPackRead");
  }
}
</script>

<template>
  <section class="property-section texture-library-section">
    <header class="section-header">
      <div class="section-title"><Image :size="16" />{{ t('sidebar.textureLibrary') }}</div>
      <button class="icon-button" type="button" :title="t('sidebar.importAssetPack')" :aria-label="t('sidebar.importAssetPack')" @click="assetPackInput?.click()"><ArchiveRestore :size="16" /></button>
    </header>

    <div class="texture-library-block">
      <div class="texture-library-heading">
        <strong>{{ t('sidebar.landTextures') }}</strong>
        <div class="texture-library-actions">
          <button class="icon-button" type="button" :title="t('preset.resetGroup')" :aria-label="t('preset.resetGroup')" @click="stylePatch.commit(defaultStyleValues(LAND_TEXTURE_STYLE_KEYS))"><RotateCcw :size="14" /></button>
          <button class="icon-button" type="button" :title="t('sidebar.uploadLandTexture')" :aria-label="t('sidebar.uploadLandTexture')" @click="landTextureInput?.click()"><Image :size="15" /></button>
        </div>
      </div>
      <div class="texture-adjustments">
        <label class="style-compact-field">
          <span>{{ t('style.textureSampling') }}</span>
          <select class="select-input" :value="store.activeMap.areaTexture?.textureSampling ?? 'features'" :disabled="!store.activeMap.areaTexture" @change="changeSampling('land', $event)">
            <option value="stretch">{{ t('style.textureStretch') }}</option>
            <option value="source">{{ t('style.textureSource') }}</option>
            <option value="features">{{ t('style.textureFeatures') }}</option>
          </select>
        </label>
        <p v-if="store.activeMap.areaTexture?.textureSampling === 'source'" class="texture-method-hint">{{ t('style.textureSourceHint') }}</p>
        <p v-if="store.activeMap.areaTexture?.textureSampling === 'stretch'" class="texture-method-hint">{{ t('style.textureStretchHint') }}</p>
        <button type="button" class="command-button" @click="useTemplateTexture('land')">{{ t('sidebar.templateTexture') }}</button>
        <label class="style-range-field">
          <span>{{ t('style.textureOpacity') }}</span>
          <input type="range" min="0" max="1" step="0.01" :value="store.activeMap.style.landTextureOpacity" @input="patchNumber('landTextureOpacity', $event)" />
          <output>{{ store.activeMap.style.landTextureOpacity.toFixed(2) }}</output>
        </label>
        <label v-if="store.activeMap.areaTexture?.textureSampling !== 'stretch'" class="style-range-field">
          <span>{{ t('style.textureScale') }}</span>
          <input type="range" min="0.1" max="4" step="0.05" :value="store.activeMap.style.landTextureScale" @input="patchNumber('landTextureScale', $event)" />
          <output>{{ store.activeMap.style.landTextureScale.toFixed(2) }}</output>
        </label>
        <label class="style-compact-field">
          <span>{{ t('style.textureTint') }}</span>
          <input type="color" :value="store.activeMap.style.landTextureTint" @input="patchColor('landTextureTint', $event)" />
          <code>{{ store.activeMap.style.landTextureTint }}</code>
        </label>
        <label class="style-range-field">
          <span>{{ t('style.textureTintStrength') }}</span>
          <input type="range" min="0" max="1" step="0.01" :value="store.activeMap.style.landTextureTintStrength" @input="patchNumber('landTextureTintStrength', $event)" />
          <output>{{ store.activeMap.style.landTextureTintStrength.toFixed(2) }}</output>
        </label>
      </div>
      <label v-for="entry in landTextureEntries" :key="entry.id" class="texture-library-row">
        <input type="checkbox" :checked="entry.enabled" @change="store.setTextureLibraryEntryEnabled(entry.id, ($event.target as HTMLInputElement).checked)" />
        <img :src="entry.dataUrl" alt="" />
        <span><strong>{{ entry.name }}</strong><small>{{ t('sidebar.landTextureHint') }}</small></span>
        <button class="icon-button danger" type="button" :title="t('sidebar.removeTexture')" :aria-label="t('sidebar.removeTexture')" @click.prevent="store.removeTextureLibraryEntry(entry.id)"><Trash2 :size="14" /></button>
      </label>
      <button class="asset-texture-row" type="button" @click="landTextureInput?.click()">
        <img :src="store.activeMap.areaTexture?.dataUrl ?? originalAreaTextureUrl" alt="" />
        <span><strong>{{ store.activeMap.areaTexture?.name ?? t('common.originalTexture') }}</strong><small>{{ t('sidebar.uploadLandTextureDetail') }}</small></span>
      </button>
    </div>

    <div class="texture-library-block">
      <div class="texture-library-heading">
        <strong>{{ t('sidebar.seaTextures') }}</strong>
        <div class="texture-library-actions">
          <button class="icon-button" type="button" :title="t('preset.resetGroup')" :aria-label="t('preset.resetGroup')" @click="stylePatch.commit(defaultStyleValues(OCEAN_TEXTURE_STYLE_KEYS))"><RotateCcw :size="14" /></button>
          <button class="icon-button" type="button" :title="t('sidebar.uploadSeaTexture')" :aria-label="t('sidebar.uploadSeaTexture')" @click="seaTextureInput?.click()"><Image :size="15" /></button>
        </div>
      </div>
      <div class="texture-adjustments">
        <label class="style-compact-field">
          <span>{{ t('style.textureSampling') }}</span>
          <select class="select-input" :value="store.activeMap.oceanTexture?.textureSampling ?? 'features'" :disabled="!store.activeMap.oceanTexture" @change="changeSampling('sea', $event)">
            <option value="stretch">{{ t('style.textureStretch') }}</option>
            <option value="source">{{ t('style.textureSource') }}</option>
            <option value="features">{{ t('style.textureFeatures') }}</option>
          </select>
        </label>
        <p v-if="store.activeMap.oceanTexture?.textureSampling === 'source'" class="texture-method-hint">{{ t('style.textureSourceHint') }}</p>
        <p v-if="store.activeMap.oceanTexture?.textureSampling === 'stretch'" class="texture-method-hint">{{ t('style.textureStretchHint') }}</p>
        <button type="button" class="command-button" @click="useTemplateTexture('sea')">{{ t('sidebar.templateTexture') }}</button>
        <label class="style-range-field">
          <span>{{ t('style.textureOpacity') }}</span>
          <input type="range" min="0" max="1" step="0.01" :value="store.activeMap.style.oceanTextureOpacity" @input="patchNumber('oceanTextureOpacity', $event)" />
          <output>{{ store.activeMap.style.oceanTextureOpacity.toFixed(2) }}</output>
        </label>
        <label v-if="store.activeMap.oceanTexture?.textureSampling !== 'stretch'" class="style-range-field">
          <span>{{ t('style.textureScale') }}</span>
          <input type="range" min="0.1" max="4" step="0.05" :value="store.activeMap.style.oceanTextureScale" @input="patchNumber('oceanTextureScale', $event)" />
          <output>{{ store.activeMap.style.oceanTextureScale.toFixed(2) }}</output>
        </label>
        <label class="style-compact-field">
          <span>{{ t('style.textureTint') }}</span>
          <input type="color" :value="store.activeMap.style.oceanTextureTint" @input="patchColor('oceanTextureTint', $event)" />
          <code>{{ store.activeMap.style.oceanTextureTint }}</code>
        </label>
        <label class="style-range-field">
          <span>{{ t('style.textureTintStrength') }}</span>
          <input type="range" min="0" max="1" step="0.01" :value="store.activeMap.style.oceanTextureTintStrength" @input="patchNumber('oceanTextureTintStrength', $event)" />
          <output>{{ store.activeMap.style.oceanTextureTintStrength.toFixed(2) }}</output>
        </label>
      </div>
      <label v-for="entry in seaTextureEntries" :key="entry.id" class="texture-library-row">
        <input type="checkbox" :checked="entry.enabled" @change="store.setTextureLibraryEntryEnabled(entry.id, ($event.target as HTMLInputElement).checked)" />
        <img :src="entry.dataUrl" alt="" />
        <span><strong>{{ entry.name }}</strong><small>{{ t('sidebar.seaTextureHint') }}</small></span>
        <button class="icon-button danger" type="button" :title="t('sidebar.removeTexture')" :aria-label="t('sidebar.removeTexture')" @click.prevent="store.removeTextureLibraryEntry(entry.id)"><Trash2 :size="14" /></button>
      </label>
      <button class="asset-texture-row" type="button" @click="seaTextureInput?.click()">
        <img :src="store.activeMap.oceanTexture?.dataUrl ?? originalAreaTextureUrl" alt="" />
        <span><strong>{{ store.activeMap.oceanTexture?.name ?? t('sidebar.defaultOceanTexture') }}</strong><small>{{ t('sidebar.uploadSeaTextureDetail') }}</small></span>
      </button>
    </div>

    <input ref="landTextureInput" class="visually-hidden" type="file" :accept="TEXTURE_IMAGE_ACCEPT" @change="chooseLibraryTexture('land', $event)" />
    <input ref="seaTextureInput" class="visually-hidden" type="file" :accept="TEXTURE_IMAGE_ACCEPT" @change="chooseLibraryTexture('sea', $event)" />
    <input ref="assetPackInput" class="visually-hidden" type="file" accept=".zip,.wc2assets" @change="chooseAssetPack" />
  </section>
</template>

<style scoped>
.texture-method-hint {
  margin: 0;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.texture-adjustments select {
  min-width: 0;
  max-width: 100%;
}

.texture-library-block {
  display: grid;
  gap: 8px;
  margin-bottom: 14px;
}

.texture-library-block:last-of-type {
  margin-bottom: 0;
}

.texture-library-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.texture-library-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.texture-adjustments {
  display: grid;
  gap: 5px;
  padding: 7px 0 9px;
  border-bottom: 1px solid var(--line);
}

.texture-library-heading strong {
  font-size: 12px;
}

.texture-library-heading .icon-button,
.texture-library-row .icon-button {
  width: 28px;
  height: 28px;
  flex-basis: 28px;
}

.texture-library-row {
  display: grid;
  grid-template-columns: 16px 36px minmax(0, 1fr) 28px;
  gap: 8px;
  align-items: center;
  padding: 6px 8px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--bg-raised);
}

.texture-library-row img {
  width: 36px;
  height: 36px;
  border: 1px solid var(--line);
  border-radius: 4px;
  object-fit: cover;
}

.texture-library-row span {
  display: grid;
  min-width: 0;
  gap: 2px;
}

.texture-library-row strong,
.texture-library-row small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.texture-library-row small {
  color: var(--text-muted);
  font-size: 11px;
}

.asset-texture-row {
  display: grid;
  grid-template-columns: 38px minmax(0, 1fr);
  align-items: center;
  gap: 9px;
  width: 100%;
  min-height: 50px;
  padding: 5px;
  border: 1px solid var(--line);
  border-radius: 6px;
  color: var(--text);
  background: var(--bg-control);
  text-align: left;
  cursor: pointer;
}

.asset-texture-row:hover {
  border-color: var(--line-strong);
  background: var(--bg-hover);
}

.asset-texture-row img {
  width: 38px;
  height: 38px;
  border-radius: 4px;
  object-fit: cover;
}

.asset-texture-row > span {
  display: flex;
  min-width: 0;
  flex-direction: column;
}

.asset-texture-row strong,
.asset-texture-row small {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.asset-texture-row strong {
  font-size: 12px;
}

.asset-texture-row small {
  margin-top: 3px;
  color: var(--text-muted);
  font-size: 10px;
}
</style>
