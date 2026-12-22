<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, useId, watch } from "vue";
import { AlertCircle, ArrowLeft, FileImage, X } from "@lucide/vue";
import {
  DEFAULT_MAP_SIZE_PRESET_ID,
  createMapDocument,
  normalizeMapDimensions,
  getMapSizePreset,
  matchMapSizePreset,
  type MapSizePresetId,
  type MapSizePreset,
  type SourceAsset,
  type TerrainColorMode
} from "@wc2/domain";
import { message } from "@wc2/i18n";
import MapSizeSelector from "@/components/MapSizeSelector.vue";
import TerrainColorModeSelect from "@/components/TerrainColorModeSelect.vue";
import ImageRecognitionControls from '@/components/ImageRecognitionControls.vue';
import ImageAreaShapeSelect from "@/components/ImageAreaShapeSelect.vue";
import ImageGenerationPreviewDialog from "@/components/dialogs/ImageGenerationPreviewDialog.vue";
import { useI18n } from "@/composables/use-i18n";
import { fileToImageData, imageDataToPngAsset, readVerifiedImageFileAsDataUrl } from "@/composables/files";
import { assertTextureImageFile, TEXTURE_IMAGE_ACCEPT } from "@/composables/image-file-policy";
import { previewMapFromImage, type ImageReplacementOptions } from "@/composables/replace-map-from-image";
import { useImageGenerationPreview } from "@/composables/use-image-generation-preview";
import { ImageImportPreviewSession } from "@/composables/image-import-preview-session";
import { materializeImagePreview } from "@/composables/materialize-image-preview";
import type { ImagePreviewAppearance } from '@/composables/image-preview-appearance';
import { defaultMapTexture } from '@/composables/default-map-textures';
import { quickLargeRegions } from '@/composables/large-image-import';
import { assertSafeImageFile } from '@/composables/image-file-policy';
import { STREAM_IMAGE_PIXELS } from '@/services/png-stream';
import type { ImageRegionPreview } from '@/workers/image-import-protocol';
import { useEditorStore } from "@/stores/editor";
import { useLongTaskStore } from "@/stores/long-task";

const props = withDefaults(defineProps<{
  embedded?: boolean;
  startup?: boolean;
  addMode?: boolean;
  startupMode?: "smart" | "blank";
  prepare?: () => Promise<void>;
}>(), {
  embedded: false,
  startup: false,
  addMode: false,
  startupMode: "smart"
});
const emit = defineEmits<{
  cancel: [];
  completed: [];
  createBlank: [preset: MapSizePreset, textures: Partial<Record<"land" | "sea", SourceAsset>>];
}>();
const store = useEditorStore();
const longTasks = useLongTaskStore();
const { number, t } = useI18n();
const formId = useId();
const dialog = ref<HTMLElement | null>(null);
const pendingFile = ref<File | null>(null);
const previewUrl = ref("");
const thumbnailUrl = ref('');
let thumbnailController: AbortController | undefined;
const sourceInput = ref<HTMLInputElement | null>(null);
const landTextureInput = ref<HTMLInputElement | null>(null);
const seaTextureInput = ref<HTMLInputElement | null>(null);
const landTextureFile = ref<File | null>(null);
const seaTextureFile = ref<File | null>(null);
const landTexturePreview = ref("");
const seaTexturePreview = ref("");
const landTextureDataUrl = ref("");
const seaTextureDataUrl = ref("");
let textureSelectionVersion = 0;
const working = ref(false);
const errorMessage = ref("");
const previewOpen = ref(false);
const regionPreview = shallowRef<ImageRegionPreview | null>(null);
const previewSession = new ImageImportPreviewSession(value => { regionPreview.value = value; });
watch(previewOpen, open => { if (!open) { previewSession.dispose(); regionPreview.value = null; } }, { flush: "sync" });
const options = reactive({
  terrainColorMode: "light-land" as TerrainColorMode,
  landAreaCountRatio: 50,
  terrainOnly: false,
  reuseExistingAreas: false,
  strictSourceRegions: false,
  strictSubdivision: false,
  strictMinRegionPixels: 16,
  colorTolerance: 18,
  minComponentCells: 2,
  sizePresetId: DEFAULT_MAP_SIZE_PRESET_ID as MapSizePresetId,
  useSourceSize: false,
  width: store.activeMap.width,
  height: store.activeMap.height,
  targetAreaCount: getMapSizePreset(DEFAULT_MAP_SIZE_PRESET_ID).targetAreaCount
});
const selectedPreset = computed(() => getMapSizePreset(options.sizePresetId, options));
const blankStartup = computed(() => props.startup && props.startupMode === "blank");
const editableAreaCount = computed(() => !options.terrainOnly && (!options.strictSourceRegions || options.strictSubdivision));
const validAreaCount = computed(() => Number.isInteger(options.targetAreaCount)
  && options.targetAreaCount >= selectedPreset.value.minAreaCount
  && options.targetAreaCount <= selectedPreset.value.maxAreaCount);
const areaAllocation = computed(() => {
  const total = options.targetAreaCount;
  const land = Math.round(total * options.landAreaCountRatio / 100);
  return { land, sea: total - land };
});
const previewThreshold = computed({
  get: () => options.strictSourceRegions && !options.terrainOnly ? options.strictMinRegionPixels : options.minComponentCells,
  set: value => {
    if (options.strictSourceRegions && !options.terrainOnly) options.strictMinRegionPixels = value;
    else options.minComponentCells = value;
  }
});
const preview = useImageGenerationPreview(() => {
  if (!previewOpen.value || !pendingFile.value || blankStartup.value) return null;
  const recognition: ImageReplacementOptions = {
    mode: "smart", terrainColorMode: options.terrainColorMode,
    ...(!options.terrainOnly ? { landAreaCountRatio: options.landAreaCountRatio } : {}),
    areaLimitMergePriority: "sea", targetAreaCount: options.targetAreaCount,
    subdivideAreas: !options.terrainOnly, reuseExistingAreas: options.reuseExistingAreas,
    strictSourceRegions: !options.terrainOnly && options.strictSourceRegions,
    strictSubdivision: options.strictSourceRegions && options.strictSubdivision,
    strictMinRegionPixels: options.strictMinRegionPixels, colorTolerance: options.colorTolerance,
    minComponentCells: options.minComponentCells, useSourceSize: options.useSourceSize,
    ...(!options.useSourceSize ? { sizePreset: { ...selectedPreset.value } } : {})
  };
  return { file: pendingFile.value, map: store.activeMap, revision: store.revision,
    project: store.project, recognition, textures: startupTextures(),
    nextMapId: Math.max(0, ...store.project.maps.map(map => map.mapId)) + 1 };
}, async (request, signal) => {
  const target = props.startup || props.addMode
    ? createMapDocument(props.addMode ? request.nextMapId : 1, t("common.mapPrefix", { id: props.addMode ? request.nextMapId : 1 }), 8, 8)
    : { ...request.map, style: structuredClone(request.map.style), layers: { ...request.map.layers },
      annotationAssets: request.map.annotationAssets.map(asset => ({ ...asset })),
      ...(request.map.areaTexture ? { areaTexture: { ...request.map.areaTexture } } : {}),
      ...(request.map.oceanTexture ? { oceanTexture: { ...request.map.oceanTexture } } : {}) };
  regionPreview.value = null;
  const size = await assertSafeImageFile(request.file);
  signal.throwIfAborted();
  const draft = new AbortController();
  const cancelDraft = () => draft.abort();
  signal.addEventListener('abort', cancelDraft, {once:true});
  if (size && size.width*size.height > STREAM_IMAGE_PIXELS && window.wc2Desktop?.decodeImagePixels) {
    const output = request.recognition.sizePreset ?? normalizeMapDimensions(size.width*8,size.height*8);
    void quickLargeRegions(request.file,request.recognition,output.width,output.height,target.wrapX,draft.signal)
      .then(value=>{if (!draft.signal.aborted) regionPreview.value=value;})
      .catch(cause=>{if(!draft.signal.aborted) console.warn('Early partition preview unavailable',cause);});
  }
  const prepared = await previewMapFromImage(request.file, target, { ...request.recognition, signal }, previewSession)
    .finally(()=>{draft.abort();signal.removeEventListener('abort',cancelDraft);});
  if (request.textures.land) prepared.result.map.areaTexture = request.textures.land;
  if (request.textures.sea) prepared.result.map.oceanTexture = request.textures.sea;
  return prepared;
}, () => t("error.imageConvert"));

watch(() => options.sizePresetId, (id, previous) => {
  if (id === previous) return;
  if (id !== "custom") options.targetAreaCount = getMapSizePreset(id).targetAreaCount;
});

function warningSuffix(warnings: string[]): string {
  if (!warnings.length) return "";
  const separator = t("common.listSeparator");
  return `${separator}${warnings.join(separator)}`;
}

function replacePendingFile(file: File | null): void {
  thumbnailController?.abort();
  if (thumbnailUrl.value) URL.revokeObjectURL(thumbnailUrl.value);
  thumbnailUrl.value = '';
  if (previewUrl.value) URL.revokeObjectURL(previewUrl.value);
  pendingFile.value = file;
  previewUrl.value = file ? URL.createObjectURL(file) : "";
  if (file) {
    const controller = new AbortController();
    thumbnailController = controller;
    void prepareThumbnail(file, controller.signal).catch(cause => {
      if (!controller.signal.aborted) errorMessage.value = cause instanceof Error ? cause.message : t('error.imageDecode');
    });
  }
}

async function prepareThumbnail(file: File, signal: AbortSignal): Promise<void> {
  const decoded = await fileToImageData(file, dimensions => {
    const scale = Math.min(1, 512 / Math.max(dimensions.width, dimensions.height));
    return { width: Math.max(1, Math.round(dimensions.width * scale)),
      height: Math.max(1, Math.round(dimensions.height * scale)), interpolation: 'nearest' };
  }, signal);
  URL.revokeObjectURL(decoded.dataUrl);
  signal.throwIfAborted();
  const asset = await imageDataToPngAsset(decoded.imageData, signal);
  if (signal.aborted) { URL.revokeObjectURL(asset.dataUrl); return; }
  thumbnailUrl.value = asset.dataUrl;
}

function open(file?: File, presetId?: MapSizePresetId): void {
  previewOpen.value = false;
  replacePendingFile(file ?? null);
  options.landAreaCountRatio = 50;
  options.terrainColorMode = "light-land";
  options.terrainOnly = false;
  options.reuseExistingAreas = false;
  options.strictSourceRegions = false;
  options.strictSubdivision = false;
  options.strictMinRegionPixels = 16;
  options.colorTolerance = 18;
  options.minComponentCells = 2;
  options.useSourceSize = false;
  errorMessage.value = "";
  options.sizePresetId = presetId
    ?? matchMapSizePreset(store.activeMap.width, store.activeMap.height)
    ?? "custom";
  options.width = store.activeMap.width;
  options.height = store.activeMap.height;
  options.targetAreaCount = getMapSizePreset(options.sizePresetId).targetAreaCount;
  const modal = dialog.value instanceof HTMLDialogElement ? dialog.value : null;
  if (!props.embedded && modal && !modal.open) modal.showModal();
}

function close(): void {
  if (working.value) return;
  previewOpen.value = false;
  if (props.embedded) emit("cancel");
  else if (dialog.value instanceof HTMLDialogElement) dialog.value.close();
  replacePendingFile(null);
  errorMessage.value = "";
}


function replaceTextureFile(kind: "land" | "sea", file: File | null, dataUrl = ""): void {
  if (kind === "land") {
    if (landTexturePreview.value) URL.revokeObjectURL(landTexturePreview.value);
    landTextureFile.value = file;
    landTextureDataUrl.value = dataUrl;
    landTexturePreview.value = file ? URL.createObjectURL(file) : "";
    return;
  }
  if (seaTexturePreview.value) URL.revokeObjectURL(seaTexturePreview.value);
  seaTextureFile.value = file;
  seaTextureDataUrl.value = dataUrl;
  seaTexturePreview.value = file ? URL.createObjectURL(file) : "";
}

async function chooseTexture(kind: "land" | "sea", event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = "";
  if (!file || working.value) return;
  const version = ++textureSelectionVersion;
  working.value = true;
  try {
    assertTextureImageFile(file);
    const dataUrl = await readVerifiedImageFileAsDataUrl(file);
    if (version !== textureSelectionVersion) return;
    replaceTextureFile(kind, file, dataUrl);
    errorMessage.value = "";
  } catch (error) {
    if (version === textureSelectionVersion) {
      errorMessage.value = error instanceof Error ? error.message : t("error.textureType");
    }
  } finally {
    if (version === textureSelectionVersion) working.value = false;
  }
}

async function chooseLandTexture(event: Event): Promise<void> {
  await chooseTexture("land", event);
}

async function chooseSeaTexture(event: Event): Promise<void> {
  await chooseTexture("sea", event);
}

function startupTextures(): Partial<Record<"land" | "sea", SourceAsset>> {
  const textures: Partial<Record<"land" | "sea", SourceAsset>> = {};
  if (landTextureFile.value) {
    const mimeType = assertTextureImageFile(landTextureFile.value);
    textures.land = {
      name: landTextureFile.value.name,
      textureSampling: 'stretch',
      mimeType,
      dataUrl: landTextureDataUrl.value
    };
  }
  if (seaTextureFile.value) {
    const mimeType = assertTextureImageFile(seaTextureFile.value);
    textures.sea = {
      name: seaTextureFile.value.name,
      textureSampling: 'stretch',
      mimeType,
      dataUrl: seaTextureDataUrl.value
    };
  }
  if (!textures.land && (props.startup || props.addMode || !store.activeMap.areaTexture)) textures.land = defaultMapTexture('land');
  if (!textures.sea && (props.startup || props.addMode || !store.activeMap.oceanTexture)) textures.sea = defaultMapTexture('sea');
  return textures;
}

function chooseSource(event: Event): void {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (file) replacePendingFile(file);
  input.value = "";
}

async function convert(appearance: ImagePreviewAppearance): Promise<void> {
  const accepted = preview.take();
  if (!accepted) return;
  const result = accepted.result;
  result.map.style = { ...result.map.style, ...appearance };
  const textures = startupTextures();
  let applied = false;
  working.value = true;
  previewOpen.value = false;
  errorMessage.value = "";
  try {
    if (props.embedded && props.startup) await props.prepare?.();
    const target = store.activeMap;
    const targetProject = store.project;
    const targetRevision = store.revision;
    await longTasks.run({
      label: message("operation.generateMap"),
      detail: message("operation.refreshingMapDisplay"),
      cancellable: false
    }, async ({ signal, update }) => {
      await materializeImagePreview(result.map);
      if (store.project !== targetProject || store.activeMap.uid !== target.uid || store.revision !== targetRevision) {
        throw new Error(t("preview.stale"));
      }
      if (props.addMode) {
        store.addMap(result.map.mapId, result.map.name, result.map.width, result.map.height);
      }
      result.map.uid = store.activeMap.uid;
      result.map.mapId = store.activeMap.mapId;
      store.replaceActiveMap(result.map);
      applied = true;
      for (const [kind, asset] of Object.entries(textures)) {
        store.addTextureLibraryEntry(kind as "land" | "sea", asset, true);
      }
      update({
        detail: message("operation.refreshingMapDisplay"),
        percent: null,
        cancellable: false
      });
      await store.waitForMapDisplayReady(store.captureMapDisplayTarget(), signal);
      store.status = t("status.generatedAreas", {
        count: result.detectedAreas,
        warnings: warningSuffix(result.warnings)
      });
      if (props.embedded) emit("completed");
      else if (dialog.value instanceof HTMLDialogElement) dialog.value.close();
      replacePendingFile(null);
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      errorMessage.value = "";
      store.status = t("error.operationCanceled");
    } else {
      errorMessage.value = error instanceof Error ? error.message : t("error.imageConvert");
      store.status = errorMessage.value;
    }
  } finally {
    if (!applied) accepted.dispose();
    working.value = false;
  }
}

async function submit(): Promise<void> {
  if (working.value) return;
  try {
    if (blankStartup.value || !options.useSourceSize) normalizeMapDimensions(selectedPreset.value.width, selectedPreset.value.height);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t("error.mapDimensionNumber");
    return;
  }
  if (!blankStartup.value && !options.terrainOnly && (!options.strictSourceRegions || options.strictSubdivision) && !validAreaCount.value) {
    errorMessage.value = t("dialog.areaCountRange", {
      min: selectedPreset.value.minAreaCount, max: selectedPreset.value.maxAreaCount
    });
    return;
  }
  if (blankStartup.value) {
    const preset = { ...selectedPreset.value }, textures = startupTextures();
    working.value = true;
    errorMessage.value = "";
    try {
      if (props.embedded && props.startup) await props.prepare?.();
      emit("createBlank", preset, textures);
    } catch (error) {
      errorMessage.value = error instanceof Error ? error.message : t('error.projectSave');
    } finally {
      working.value = false;
    }
    return;
  }
  previewOpen.value = true;
}

onBeforeUnmount(() => {
  previewSession.dispose();
  textureSelectionVersion++;
  replacePendingFile(null);
  replaceTextureFile("land", null);
  replaceTextureFile("sea", null);
});

defineExpose({ open });
</script>

<template>
  <component
    :is="embedded ? 'div' : 'dialog'"
    ref="dialog"
    :class="embedded ? 'embedded-image-import' : 'editor-dialog image-import-modal'"
    @cancel.self.prevent="close"
  >
    <form
      :class="['dialog-panel', 'image-import-dialog', { 'startup-image-import-dialog': startup }]"
      method="dialog"
      :aria-busy="working"
      @submit.prevent="submit"
    >
      <header class="dialog-header">
        <div class="dialog-title-lockup">
          <div>
            <template v-if="startup">
              <span class="eyebrow">{{ t(addMode ? 'dialog.multiMapProject' : 'startHome.createEyebrow') }}</span>
              <h2 class="dialog-brand-title">{{ t(addMode ? 'dialog.newMap' : 'startHome.createHeading') }}</h2>
              <p class="dialog-brand-tagline">{{ t(addMode ? 'startHome.addMapDescription' : 'startHome.createDescription') }}</p>
            </template>
            <template v-else>
              <span class="eyebrow">{{ pendingFile?.name ?? t('dialog.replaceCurrentMap') }}</span>
              <h2>{{ t('dialog.imageImportTitle') }}</h2>
            </template>
          </div>
        </div>
        <button
          class="icon-button"
          type="button"
          :title="t(startup && !addMode ? 'dialog.backToStart' : 'common.close')"
          :aria-label="t(startup && !addMode ? 'dialog.backToStart' : 'common.close')"
          :disabled="working"
          @click="close"
        >
          <ArrowLeft v-if="startup && !addMode" :size="18" />
          <X v-else :size="18" />
        </button>
      </header>
      <div class="generation-body">
        <slot name="startup-mode-selector" />
        <section v-if="!blankStartup" class="generation-section" :aria-labelledby="formId + '-source'">
          <h3 :id="formId + '-source'"><span class="step-number" aria-hidden="true">1</span>{{ t('dialog.baseImage') }}</h3>
          <button :class="['command-button', 'base-image-choice', { 'has-preview': previewUrl }]" type="button" :disabled="working" @click="sourceInput?.click()">
            <span v-if="previewUrl" class="base-image-thumbnail"><img v-if="thumbnailUrl" :src="thumbnailUrl" :alt="t('dialog.baseImagePreview')" /></span>
            <span class="base-image-choice-copy">
              <FileImage :size="18" />
              <span><strong>{{ pendingFile?.name ?? t('dialog.chooseBaseImage') }}</strong><small>{{ t(pendingFile ? 'dialog.replaceBaseImage' : 'dialog.chooseBaseImageDetail') }}</small></span>
            </span>
          </button>
          <input ref="sourceInput" class="visually-hidden" type="file" accept="image/png,image/webp,image/jpeg" @change="chooseSource" />
        </section>
        <section class="generation-section" :aria-labelledby="formId + '-size'">
          <h3 :id="formId + '-size'"><span class="step-number" aria-hidden="true">{{ blankStartup ? 1 : 2 }}</span>{{ t('dialog.outputMapSize') }}</h3>
          <div class="generation-fields">
            <label v-if="!blankStartup" class="field-stack">
              <span>{{ t('dialog.sizeMode') }}</span>
              <select v-model="options.useSourceSize" class="select-input" :disabled="working">
                <option :value="false">{{ t('dialog.specifiedMapSize') }}</option>
                <option :value="true">{{ t('dialog.sourceSizeShort') }}</option>
              </select>
            </label>
            <MapSizeSelector v-if="blankStartup || !options.useSourceSize" v-model="options.sizePresetId"
              v-model:width="options.width" v-model:height="options.height" compact :show-target="false"
              :disabled="working" :legend="t('mapSize.legend')" />
          </div>
          <p v-if="!blankStartup" class="generation-hint">{{ t(options.useSourceSize ? 'dialog.sourceMapSizeDetail' : 'dialog.specifiedMapSizeDetail') }}</p>
        </section>
        <section v-if="!blankStartup" class="generation-section" :aria-labelledby="formId + '-areas'">
          <h3 :id="formId + '-areas'"><span class="step-number" aria-hidden="true">3</span>{{ t('dialog.partitionSettings') }}</h3>
          <div class="generation-fields">
            <ImageAreaShapeSelect v-model="options.reuseExistingAreas" v-model:strict-source-regions="options.strictSourceRegions"
              v-model:terrain-only="options.terrainOnly" allow-terrain-only :disabled="working" />
            <label v-if="options.strictSourceRegions && !options.terrainOnly" class="field-stack">
              <span>{{ t('dialog.areaCountMode') }}</span>
              <select v-model="options.strictSubdivision" class="select-input" :disabled="working">
                <option :value="false">{{ t('dialog.preserveSourceCount') }}</option>
                <option :value="true">{{ t('dialog.strictSubdivision') }}</option>
              </select>
              <small>{{ t('dialog.strictSubdivisionDetail') }}</small>
            </label>
          </div>
          <div v-if="editableAreaCount" class="generation-fields allocation-fields">
            <div class="field-stack">
              <label class="area-count-heading" :for="formId + '-count'">{{ t('dialog.areaCount') }}
                <input :id="formId + '-count'" v-model.number="options.targetAreaCount" class="number-input count-input" type="number"
                  :min="selectedPreset.minAreaCount" :max="selectedPreset.maxAreaCount" step="1" required :disabled="working" />
              </label>
              <input v-model.number="options.targetAreaCount" class="dialog-range" type="range" :aria-label="t('dialog.areaCount')"
                :min="selectedPreset.minAreaCount" :max="selectedPreset.maxAreaCount" step="1" :disabled="working" />
              <small>{{ t('dialog.areaCountRange', { min: number(selectedPreset.minAreaCount), max: number(selectedPreset.maxAreaCount) }) }}</small>
            </div>
            <label class="field-stack terrain-allocation-field">
              <span class="area-count-heading"><span>{{ t('dialog.landAreaCountRatio') }}</span><output>{{ options.landAreaCountRatio }}%</output></span>
              <input v-model.number="options.landAreaCountRatio" class="dialog-range" type="range" min="1" max="99" step="1" :disabled="working" />
              <small>{{ t('area.land') }} {{ number(areaAllocation.land) }} · {{ t('area.sea') }} {{ number(areaAllocation.sea) }} ({{ 100 - options.landAreaCountRatio }}%)</small>
            </label>
          </div>
        </section>
        <details class="generation-advanced">
          <summary>{{ t('dialog.advancedGeneration') }}<span>{{ t(blankStartup ? 'dialog.startupTextures' : 'dialog.advancedGenerationSummary') }}</span></summary>
          <section v-if="!blankStartup" class="advanced-section">
            <h4>{{ t('dialog.recognitionSettings') }}</h4>
            <TerrainColorModeSelect v-model="options.terrainColorMode" :disabled="working" />
            <ImageRecognitionControls v-model:threshold="previewThreshold" v-model:tolerance="options.colorTolerance"
              :strict="options.strictSourceRegions && !options.terrainOnly" :disabled="working" />
          </section>
          <section v-if="startup" class="advanced-section">
            <h4>{{ t('dialog.startupTextures') }}</h4>
            <p class="generation-hint">{{ t('dialog.defaultTexturesHint') }}</p>
            <div class="texture-startup-grid">
              <div class="texture-choice">
                <button class="command-button base-image-choice" type="button" :disabled="working" @click="landTextureInput?.click()">
                  <span v-if="landTexturePreview" class="base-image-thumbnail"><img :src="landTexturePreview" alt="" /></span>
                  <span class="base-image-choice-copy"><FileImage :size="18" />
                    <span><strong>{{ landTextureFile?.name ?? t('dialog.uploadLandTexture') }}</strong><small>{{ t('dialog.uploadLandTextureDetail') }}</small></span>
                  </span>
                </button>
                <button v-if="landTextureFile" class="command-button texture-reset" type="button" :disabled="working" @click="replaceTextureFile('land', null)">{{ t('dialog.defaultTexture') }}</button>
              </div>
              <div class="texture-choice">
                <button class="command-button base-image-choice" type="button" :disabled="working" @click="seaTextureInput?.click()">
                  <span v-if="seaTexturePreview" class="base-image-thumbnail"><img :src="seaTexturePreview" alt="" /></span>
                  <span class="base-image-choice-copy"><FileImage :size="18" />
                    <span><strong>{{ seaTextureFile?.name ?? t('dialog.uploadSeaTexture') }}</strong><small>{{ t('dialog.uploadSeaTextureDetail') }}</small></span>
                  </span>
                </button>
                <button v-if="seaTextureFile" class="command-button texture-reset" type="button" :disabled="working" @click="replaceTextureFile('sea', null)">{{ t('dialog.defaultTexture') }}</button>
              </div>
            </div>
            <input ref="landTextureInput" class="visually-hidden" type="file" :accept="TEXTURE_IMAGE_ACCEPT" @change="chooseLandTexture" />
            <input ref="seaTextureInput" class="visually-hidden" type="file" :accept="TEXTURE_IMAGE_ACCEPT" @change="chooseSeaTexture" />
          </section>
        </details>
      </div>
      <div v-if="errorMessage" class="diagnostic-item error" role="alert"><AlertCircle :size="16" /><span>{{ errorMessage }}</span></div>
      <footer class="dialog-actions">
        <p v-if="!blankStartup" class="generation-hint">{{ t('dialog.previewNextHint') }}</p>
        <button class="command-button" type="button" :disabled="working" @click="close">{{ t(startup && !addMode ? 'dialog.backToStart' : 'common.cancel') }}</button>
        <button
          class="command-button primary"
          type="submit"
          :disabled="working || (!blankStartup && !pendingFile)"
        >{{ t(blankStartup ? 'dialog.createBlank' : working ? 'dialog.generating' : 'preview.open') }}</button>
      </footer>
    </form>
  </component>
  <ImageGenerationPreviewDialog v-if="previewOpen"
    v-model:source-size="options.useSourceSize" size-editable
    :specified-size="{ width: selectedPreset.width, height: selectedPreset.height }"
    v-model:strict-subdivision="options.strictSubdivision"
    v-model:threshold="previewThreshold" v-model:tolerance="options.colorTolerance"
    v-model:area-count="options.targetAreaCount" v-model:land-ratio="options.landAreaCountRatio"
    :minimum-area-count="selectedPreset.minAreaCount" :maximum-area-count="selectedPreset.maxAreaCount" :partition-editable="!options.terrainOnly"
    :map="preview.result.value?.map ?? null" :source-url="previewUrl" :regions="regionPreview"
    :texture-sources="{ land: startupTextures().land ?? store.activeMap.areaTexture, sea: startupTextures().sea ?? store.activeMap.oceanTexture }"
    :busy="preview.busy.value" :current="preview.current.value" :error="preview.error.value"
    :warnings="preview.result.value?.warnings" :strict="options.strictSourceRegions && !options.terrainOnly" :applying="working"
    @cancel="previewOpen = false" @confirm="convert" />
</template>

<style scoped>
.embedded-image-import { display: contents; }
.image-import-modal { width: min(900px, calc(100vw - 24px)); overflow: hidden; }
.image-import-dialog { display: flex; flex-direction: column; max-height: calc(100dvh - 26px); min-height: 0; overflow: hidden; }
.image-import-dialog .dialog-header { flex: none; margin-bottom: 14px; }
.generation-body { min-width: 0; min-height: 0; overflow-y: auto; overflow-x: hidden; scrollbar-gutter: stable; padding: 4px 8px 4px 4px; scroll-padding-block: 4px; }
.generation-section { min-width: 0; padding: 14px 0; border-top: 1px solid var(--line); }
.generation-section h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 12px; font-size: 13px; font-weight: 650; }
.step-number { display: grid; place-items: center; width: 22px; height: 22px; border-radius: 50%; color: var(--accent-text); background: var(--accent-soft); font-size: 11px; }
.generation-fields, .texture-startup-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 20px; align-items: start; }
.generation-fields > :only-child { grid-column: 1 / -1; }
.generation-fields :deep(.map-size-selector) { margin: 0; }
.generation-fields :deep(.map-size-selector > select) { width: 100%; }
.generation-fields :deep(.custom-map-dimensions) { margin: 10px 0 0; }
.generation-section :deep(.field-stack small), .advanced-section :deep(.field-stack small) { color: var(--text-muted); line-height: 1.5; }
.allocation-fields { margin-top: 14px; grid-template-columns: minmax(0, 1fr); }
.area-count-heading { display: flex; justify-content: space-between; align-items: center; min-height: 30px; gap: 8px; font-variant-numeric: tabular-nums; }
.count-input { width: 106px; }
.dialog-range { width: 100%; min-width: 0; height: 30px; margin: 0; accent-color: var(--accent); cursor: pointer; }
.dialog-range:disabled { cursor: not-allowed; opacity: .45; }
.generation-hint { margin: 8px 0 0; color: var(--text-muted); font-size: 11px; line-height: 1.5; }
.generation-advanced { margin: 2px 0 4px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg-raised); }
.generation-advanced summary { padding: 12px; font-size: 12px; font-weight: 600; cursor: pointer; }
.generation-advanced summary > span { margin-left: 12px; color: var(--text-muted); font-size: 11px; font-weight: 400; }
.generation-advanced summary:focus-visible { outline: 2px solid var(--accent); outline-offset: -3px; }
.advanced-section { display: grid; gap: 12px; padding: 14px; border-top: 1px solid var(--line); }
.advanced-section h4 { margin: 0; font-size: 12px; }
.advanced-section .generation-hint { margin: 0; }
.base-image-choice { display: flex; justify-content: flex-start; align-items: center; gap: 12px; width: 100%; height: auto; min-height: 58px; min-width: 0; padding: 9px 11px; text-align: left; }
.base-image-choice.has-preview { display: grid; grid-template-columns: 112px minmax(0, 1fr); min-height: 82px; }
.base-image-thumbnail { display: block; flex: none; width: 112px; aspect-ratio: 16 / 9; overflow: hidden; border: 1px solid var(--line); border-radius: 5px; background: var(--bg-control); }
.base-image-thumbnail img { display: block; width: 100%; height: 100%; object-fit: contain; }
.base-image-choice-copy { display: flex; align-items: center; gap: 10px; min-width: 0; }
.base-image-choice-copy > svg { flex: none; }
.base-image-choice-copy > span { display: grid; gap: 4px; min-width: 0; }
.base-image-choice-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.base-image-choice-copy small { color: var(--text-muted); font-size: 11px; }
.texture-choice { display: grid; gap: 6px; min-width: 0; }
.texture-choice .base-image-thumbnail { width: 64px; }
.texture-reset { justify-self: end; font-size: 11px; }
.image-import-dialog .diagnostic-item { flex: none; margin-top: 10px; max-height: 70px; overflow-y: auto; }
.image-import-dialog .dialog-actions { flex: none; align-items: center; border-top: 1px solid var(--line); margin-top: 12px; padding-top: 12px; }
.dialog-actions .generation-hint { margin: 0 auto 0 0; }
.dialog-actions .command-button { flex: none; }
@media (max-width: 620px) {
  .generation-fields, .texture-startup-grid { grid-template-columns: minmax(0, 1fr); }
  .generation-body { padding-right: 4px; }
  .generation-advanced summary > span { display: block; margin: 4px 0 0 16px; }
  .image-import-dialog .dialog-actions { flex-wrap: wrap; }
  .dialog-actions .generation-hint { flex-basis: 100%; }
  .base-image-choice.has-preview { grid-template-columns: 80px minmax(0, 1fr); }
  .base-image-thumbnail { width: 80px; }
}
</style>
