<script setup lang="ts">
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDown,
  ChevronsUp,
  Copy,
  Eye,
  EyeOff,
  Folder,
  FolderPlus,
  GripVertical,
  Image as ImageIcon,
  ImagePlus,
  Merge,
  Trash2,
  X
} from "@lucide/vue";
import { computed, nextTick, onMounted, ref } from "vue";

import type { MapAnnotation, MapAnnotationAsset } from "@wc2/domain";
import { builtinAnnotationIcons } from "@/services/builtin-annotation-icons";
import {
  annotationAssetIdFromDrag,
  beginAnnotationAssetDrag,
  endAnnotationAssetDrag,
  hasAnnotationAssetDrag
} from "@/composables/annotation-drag";
import {
  beginAnnotationGroupDrag,
  beginMapObjectDrag,
  endAnnotationGroupDrag,
  endMapObjectDrag,
  hasMapObjectDrag,
  mapObjectIdFromDrop
} from "@/composables/object-group-drag";
import { useI18n } from "@/composables/use-i18n";
import { useShortcutCommands } from "@/composables/use-shortcut-commands";
import {
  formatShortcut,
  shortcutBindings,
  type ShortcutCommandId
} from "@/services/keyboard-shortcuts";
import {
  deletePersistedAnnotationIcon,
  importAnnotationIconFiles,
  loadAnnotationIconLibrary,
  persistAnnotationIcons
} from "@/services/annotation-icon-library";
import { useEditorStore } from "@/stores/editor";
import ObjectTransformControls from "@/components/properties/ObjectTransformControls.vue";
import { readObjectName, readObjectNumber } from "@/services/object-property-input";

const store = useEditorStore();
const { t } = useI18n();
const input = ref<HTMLInputElement | null>(null);
const busy = ref(false);
const builtins = ref<readonly MapAnnotationAsset[]>([]);
const builtinError = ref("");
const customAssets = computed(() => store.activeMap.annotationAssets.filter(asset =>
  !builtins.value.some(builtin => builtin.id === asset.id || builtin.dataUrl === asset.dataUrl)));

function builtinSelected(asset: MapAnnotationAsset): boolean {
  return store.activeMap.annotationAssets.some(item => item.id === store.activeAnnotationAssetId
    && (item.id === asset.id || item.dataUrl === asset.dataUrl));
}

function prepareBuiltins(): void {
  try {
    builtins.value = builtinAnnotationIcons();
    builtinError.value = "";
  } catch (error) {
    builtinError.value = error instanceof Error ? error.message : "内置图标准备失败。";
  }
}

function chooseBuiltin(asset: MapAnnotationAsset): string {
  
  const existing = store.activeMap.annotationAssets.find(item => item.id === asset.id || item.dataUrl === asset.dataUrl);
  const id = existing?.id ?? asset.id;
  if (!existing) store.mergeAnnotationAssets([{ ...asset, id }]);
  store.activeAnnotationAssetId = id;
  store.activeTool = "annotation";
  store.regionSelectionActive = false;
  return id;
}

function dragBuiltin(event: DragEvent, asset: MapAnnotationAsset): void {
  beginAssetDrag(event, chooseBuiltin(asset));
}
const collapsedGroups = ref(new Set<string>());
const expandedItems = ref(new Set<string>());
const creatingGroup = ref(false);
const newGroupName = ref("");
const newGroupInput = ref<HTMLInputElement | null>(null);
const editingGroupId = ref<string | null>(null);
const editingGroupName = ref("");
const editingAnnotationId = ref<string | null>(null);
const editingAnnotationName = ref("");
const dragOverGroupKey = ref<string | null>(null);
const globalBoundaryPlacementOptions = [
  { value: "above", labelKey: "object.boundaryAbove" },
  { value: "below", labelKey: "object.boundaryBelow" }
] as const;
const boundaryPlacementOptions = [
  { value: "inherit", labelKey: "object.boundaryInherit" },
  ...globalBoundaryPlacementOptions
] as const;

function withShortcut(description: string, id: ShortcutCommandId): string {
  const binding = formatShortcut(shortcutBindings.value[id]);
  return binding ? t("shortcut.withBinding", { description, binding }) : description;
}

const sections = computed(() => [
  {
    id: null,
    name: t("group.ungrouped"),
    managed: false,
    items: store.activeMap.annotations.filter((annotation) => annotation.groupId === null)
  },
  ...store.activeMap.annotationGroups.map((group) => ({
    id: group.id,
    name: group.name,
    managed: true,
    items: store.activeMap.annotations.filter((annotation) => annotation.groupId === group.id)
  }))
]);
const anyAnnotationVisible = computed(() => store.activeMap.annotations.some((annotation) => annotation.visible));

onMounted(async () => {
  prepareBuiltins();
  try {
    const persisted = await loadAnnotationIconLibrary();
    const current = new Set(store.activeMap.annotationAssets.map((asset) => asset.id));
    store.mergeAnnotationAssets(persisted.filter((asset) => !current.has(asset.id)));
  } catch {
    store.status = t("error.annotationLibraryRead");
  }
});

async function importFiles(event: Event): Promise<void> {
  const target = event.target as HTMLInputElement;
  const files = Array.from(target.files ?? []);
  target.value = "";
  if (files.length === 0) return;
  busy.value = true;
  try {
    const assets = await importAnnotationIconFiles(files);
    await persistAnnotationIcons(assets);
    store.mergeAnnotationAssets(assets);
    store.activeAnnotationAssetId = assets[0]?.id ?? store.activeAnnotationAssetId;
  } catch (error) {
    store.status = error instanceof Error ? error.message : t("error.annotationImport");
  } finally {
    busy.value = false;
  }
}

async function removeAsset(id: string): Promise<void> {
  store.removeAnnotationAsset(id);
  try {
    await deletePersistedAnnotationIcon(id);
  } catch {
    store.status = t("error.annotationLibraryWrite");
  }
}

function patchNumber(annotation: MapAnnotation, key: "size" | "rotation", event: Event): void {
  const value = readObjectNumber(event);
  if (value !== null) store.patchAnnotation(annotation.id, { [key]: value });
}

function patchName(annotation: MapAnnotation, event: Event): void {
  const name = readObjectName(event);
  if (name !== null) store.patchAnnotation(annotation.id, { name });
}

function patchPosition(annotation: MapAnnotation, axis: "x" | "y", event: Event): void {
  const value = readObjectNumber(event);
  if (value !== null) store.patchAnnotation(annotation.id, { position: { ...annotation.position, [axis]: value } });
}

function groupKey(id: string | null): string {
  return id ?? "__ungrouped__";
}

function isGroupCollapsed(id: string | null): boolean {
  return collapsedGroups.value.has(groupKey(id));
}

function toggleGroup(id: string | null): void {
  const key = groupKey(id);
  const next = new Set(collapsedGroups.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  collapsedGroups.value = next;
}

function isItemExpanded(id: string): boolean {
  return expandedItems.value.has(id);
}

function toggleItem(id: string): void {
  const next = new Set(expandedItems.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedItems.value = next;
}

function selectAnnotation(event: MouseEvent, annotation: MapAnnotation): void {
  store.selectAnnotation(annotation.id, event.shiftKey);
}

function expandAll(): void {
  collapsedGroups.value = new Set();
  expandedItems.value = new Set(store.activeMap.annotations.map((annotation) => annotation.id));
}

function collapseAll(): void {
  expandedItems.value = new Set();
  collapsedGroups.value = new Set(store.activeMap.annotationGroups.map((group) => groupKey(group.id)));
}

function toggleAllVisibility(): void {
  store.setAllAnnotationsVisible(!anyAnnotationVisible.value);
}

async function startCreateGroup(): Promise<void> {
  creatingGroup.value = true;
  newGroupName.value = "";
  await nextTick();
  newGroupInput.value?.focus();
}

function submitGroup(): void {
  if (!newGroupName.value.trim()) return;
  store.createAnnotationGroup(newGroupName.value);
  creatingGroup.value = false;
  newGroupName.value = "";
}

async function startRenameGroup(id: string, name: string): Promise<void> {
  editingGroupId.value = id;
  editingGroupName.value = name;
  await nextTick();
  const rename = document.querySelector<HTMLInputElement>(".object-group-name-input");
  rename?.focus();
  rename?.select();
}

function submitRename(): void {
  const id = editingGroupId.value;
  if (id && editingGroupName.value.trim()) store.renameAnnotationGroup(id, editingGroupName.value);
  editingGroupId.value = null;
}

async function startRenameAnnotation(annotation: MapAnnotation): Promise<void> {
  editingAnnotationId.value = annotation.id;
  editingAnnotationName.value = annotation.name;
  store.selectAnnotation(annotation.id);
  await nextTick();
  const input = document.querySelector<HTMLInputElement>(".object-editor-name-input");
  input?.focus();
  input?.select();
}

function submitAnnotationRename(): void {
  const id = editingAnnotationId.value;
  const name = editingAnnotationName.value.trim();
  if (id && name) store.patchAnnotation(id, { name });
  editingAnnotationId.value = null;
}

function beginPlacedIconDrag(event: DragEvent, id: string): void {
  if (!store.selectedAnnotationIds.includes(id)) store.selectAnnotation(id);
  beginMapObjectDrag(event, "annotation", id);
}

function beginAssetDrag(event: DragEvent, id: string): void {
  endAnnotationGroupDrag();
  beginAnnotationAssetDrag(event, id);
}

function beginPlacedGroupDrag(event: DragEvent, id: string): void {
  endAnnotationAssetDrag();
  beginAnnotationGroupDrag(event, id);
}

function endPlacedGroupDrag(): void {
  endAnnotationGroupDrag();
}

function onGroupDragOver(event: DragEvent, id: string | null): void {
  const movingAnnotation = hasMapObjectDrag(event, "annotation");
  const copyingAsset = hasAnnotationAssetDrag(event);
  if (!movingAnnotation && !copyingAsset) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = copyingAsset ? "copy" : "move";
  dragOverGroupKey.value = groupKey(id);
}

function onGroupDragLeave(event: DragEvent, id: string | null): void {
  const current = event.currentTarget as HTMLElement | null;
  if (current && event.relatedTarget instanceof Node && current.contains(event.relatedTarget)) return;
  if (dragOverGroupKey.value === groupKey(id)) dragOverGroupKey.value = null;
}

function onGroupDrop(event: DragEvent, groupId: string | null): void {
  const annotationId = mapObjectIdFromDrop(event, "annotation");
  const assetId = annotationId ? null : annotationAssetIdFromDrag(event);
  if (!annotationId && !assetId) return;
  event.preventDefault();
  dragOverGroupKey.value = null;
  if (annotationId) {
    endMapObjectDrag();
    const annotation = store.activeMap.annotations.find((item) => item.id === annotationId);
    if (!annotation) return;
    const movingIds = store.selectedAnnotationIds.includes(annotationId)
      ? store.selectedAnnotationIds
      : [annotationId];
    store.moveAnnotationsToGroup(movingIds, groupId);
    if (!store.selectedAnnotationIds.includes(annotationId)) store.selectAnnotation(annotationId);
  } else {
    endAnnotationAssetDrag();
    const annotation = store.addAnnotation(undefined, assetId, groupId);
    if (!annotation) return;
    store.selectAnnotation(annotation.id);
  }
  const next = new Set(collapsedGroups.value);
  next.delete(groupKey(groupId));
  collapsedGroups.value = next;
}

function endPlacedIconDrag(): void {
  endMapObjectDrag();
  dragOverGroupKey.value = null;
}

function groupOpacityPercent(id: string): number {
  return Math.round(store.annotationGroupOpacity(id) * 100);
}

function patchGroupOpacity(id: string, event: Event): void {
  const value = readObjectNumber(event);
  if (value !== null) store.setAnnotationGroupOpacity(id, value / 100);
}

function patchGroupRotation(id: string, event: Event): void {
  const value = readObjectNumber(event);
  if (value !== null) store.setAnnotationGroupRotation(id, value);
}

useShortcutCommands({
  "object.importAnnotationAsset": () => input.value?.click(),
  "object.createAnnotationGroup": startCreateGroup,
  "object.expandAnnotations": expandAll,
  "object.collapseAnnotations": collapseAll
});


function mergeIntoMap(ids?: readonly string[]): void {
  const selected = store.selectedAnnotationIds;
  store.mergeAnnotationsIntoPaint(ids ?? (selected.length ? [...selected] : undefined));
}
</script>

<template>
  <div class="property-scroll object-panel">
    <section class="property-section annotation-library-section">
      <header class="section-header"><div class="section-title">内置城市图标</div></header>
      <p class="inspector-meta">选择后单击地图放置，也可直接拖入地图。图标仅改变外观；城市类型在“地块”页设置。</p>
      <div class="annotation-library" role="group" aria-label="内置城市图标">
        <div v-for="asset in builtins" :key="asset.id" class="annotation-asset"
          :class="{ active: builtinSelected(asset) }"
          draggable="true" @dragstart="dragBuiltin($event, asset)" @dragend="endAnnotationAssetDrag">
          <button class="annotation-select" type="button" :aria-label="asset.name" :title="asset.name" :aria-pressed="builtinSelected(asset)" @click="chooseBuiltin(asset)">
            <img class="builtin-city-icon" :src="asset.dataUrl" alt="" draggable="false" /><span>{{ asset.name }}</span>
          </button>
        </div>
      </div>
      <p v-if="builtinError" role="alert">{{ builtinError }} <button type="button" @click="prepareBuiltins">重试</button></p>
    </section>
    <section class="property-section annotation-library-section">
      <header class="section-header">
        <div class="section-title"><ImageIcon :size="16" />{{ t('annotation.library') }}</div>
        <button class="icon-button" type="button" :disabled="busy" :title="withShortcut(t('annotation.import'), 'object.importAnnotationAsset')" :aria-label="t('annotation.import')" @click="input?.click()"><ImagePlus :size="17" /></button>
      </header>
      <input ref="input" class="visually-hidden" type="file" multiple accept="image/png,image/svg+xml,image/jpeg,image/webp,.png,.svg,.jpg,.jpeg,.webp" @change="importFiles" />
      <div class="annotation-library" role="listbox" :aria-label="t('annotation.library')">
        <div
          v-for="asset in customAssets"
          :key="asset.id"
          :class="['annotation-asset', { active: store.activeAnnotationAssetId === asset.id }]"
          role="option"
          :aria-selected="store.activeAnnotationAssetId === asset.id"
          draggable="true"
          @dragstart="beginAssetDrag($event, asset.id)"
          @dragend="endAnnotationAssetDrag"
        >
          <button class="annotation-select" type="button" :title="asset.name" :aria-label="asset.name" @click="store.activeAnnotationAssetId = asset.id">
            <img :src="asset.dataUrl" alt="" draggable="false" />
            <span>{{ asset.name }}</span>
          </button>
          <button class="annotation-delete" type="button" :title="t('annotation.deleteAsset')" :aria-label="t('annotation.deleteAsset')" @click.stop="removeAsset(asset.id)"><Trash2 :size="13" /></button>
        </div>
      </div>
      <div v-if="!customAssets.length" class="empty-state">{{ t('annotation.emptyLibrary') }}</div>
    </section>

    <section class="property-section object-panel-toolbar">
      <header class="section-header">
        <div class="section-title">{{ t('annotation.placed') }}</div>
        <div class="section-header-actions">
          <button class="icon-button" type="button" :disabled="!store.activeMap.annotations.length" :title="withShortcut(t('common.expandAll'), 'object.expandAnnotations')" :aria-label="t('common.expandAll')" @click="expandAll"><ChevronsDown :size="17" /></button>
          <button class="icon-button" type="button" :disabled="!store.activeMap.annotations.length && !store.activeMap.annotationGroups.length" :title="withShortcut(t('common.collapseAll'), 'object.collapseAnnotations')" :aria-label="t('common.collapseAll')" @click="collapseAll"><ChevronsUp :size="17" /></button>
          <button class="icon-button" type="button" :disabled="!store.activeMap.annotations.length" :title="t(anyAnnotationVisible ? 'common.hideAll' : 'common.showAll')" :aria-label="t(anyAnnotationVisible ? 'common.hideAll' : 'common.showAll')" @click="toggleAllVisibility"><component :is="anyAnnotationVisible ? EyeOff : Eye" :size="16" /></button>
          <button class="icon-button" type="button" :title="withShortcut(t('group.create'), 'object.createAnnotationGroup')" :aria-label="t('group.create')" @click="startCreateGroup"><FolderPlus :size="17" /></button>
          <button class="icon-button" type="button" :disabled="!store.activeMap.annotations.length" :title="`${t(store.selectedAnnotationIds.length ? 'object.mergeIntoMapSelected' : 'object.mergeIntoMap')}：${t('object.mergeIntoMapHint')}`" :aria-label="t(store.selectedAnnotationIds.length ? 'object.mergeIntoMapSelected' : 'object.mergeIntoMap')" @click="mergeIntoMap()"><Merge :size="16" /></button>
        </div>
      </header>
      <div v-if="creatingGroup" class="object-group-create">
        <input ref="newGroupInput" v-model="newGroupName" class="text-input" :placeholder="t('group.namePlaceholder')" maxlength="200" @keydown.enter.prevent="submitGroup" @keydown.esc.prevent="creatingGroup = false" />
        <button class="icon-button" type="button" :title="t('common.confirm')" :aria-label="t('common.confirm')" @click="submitGroup"><Check :size="15" /></button>
        <button class="icon-button" type="button" :title="t('common.cancel')" :aria-label="t('common.cancel')" @click="creatingGroup = false"><X :size="15" /></button>
      </div>
      <div class="style-mode-field object-boundary-mode">
        <span>{{ t('object.globalBoundaryOrder') }}</span>
        <div class="style-mode-control" role="group" :aria-label="t('object.globalBoundaryOrder')">
          <button
            v-for="option in globalBoundaryPlacementOptions"
            :key="option.value"
            type="button"
            :class="{ active: store.activeMap.style.objectBoundaryPlacement === option.value }"
            :aria-pressed="store.activeMap.style.objectBoundaryPlacement === option.value"
            @click="store.patchMapStyle({ objectBoundaryPlacement: option.value })"
          >{{ t(option.labelKey) }}</button>
        </div>
      </div>
    </section>

    <section
      v-for="section in sections"
      :key="groupKey(section.id)"
      :class="[
        'object-group-section',
        {
          'object-group-section-root': !section.managed,
          'drop-target': dragOverGroupKey === groupKey(section.id)
        }
      ]"
      @dragenter="onGroupDragOver($event, section.id)"
      @dragover="onGroupDragOver($event, section.id)"
      @dragleave="onGroupDragLeave($event, section.id)"
      @drop="onGroupDrop($event, section.id)"
    >
      <header
        v-if="section.managed"
        :class="['object-group-header', { active: store.movingAnnotationGroupId === section.id }]"
        draggable="true"
        :title="t('group.dragToMap')"
        @dragstart="section.id && beginPlacedGroupDrag($event, section.id)"
        @dragend="endPlacedGroupDrag"
      >
        <span class="object-group-drag-handle" :title="t('group.dragToMap')" aria-hidden="true"><GripVertical :size="14" /></span>
        <button class="object-group-toggle" type="button" draggable="false" :aria-expanded="!isGroupCollapsed(section.id)" @click="toggleGroup(section.id)">
          <component :is="isGroupCollapsed(section.id) ? ChevronRight : ChevronDown" :size="15" />
          <Folder :size="15" />
        </button>
        <div class="object-group-title">
          <span
            v-if="editingGroupId !== section.id"
            :class="['object-group-name', { renamable: section.managed }]"
            :title="section.managed ? t('group.rename') : section.name"
            :role="section.managed ? 'button' : undefined"
            :tabindex="section.managed ? 0 : -1"
            @dblclick.stop="section.id && startRenameGroup(section.id, section.name)"
            @keydown.enter.prevent="section.id && startRenameGroup(section.id, section.name)"
            @keydown.f2.prevent="section.id && startRenameGroup(section.id, section.name)"
          >{{ section.name }}</span>
          <input v-else v-model="editingGroupName" class="object-group-name-input" maxlength="200" @click.stop @keydown.enter.prevent="submitRename" @keydown.esc.prevent="editingGroupId = null" @blur="submitRename" />
          <span class="object-group-count">{{ section.items.length }}</span>
        </div>
        <div v-if="section.managed" class="object-group-actions">
          <button class="icon-button" type="button" draggable="false" :disabled="!section.items.length" :title="`${t('object.mergeIntoMap')}：${t('object.mergeIntoMapHint')}`" :aria-label="t('object.mergeIntoMap')" @click.stop="mergeIntoMap(section.items.map(item => item.id))"><Merge :size="13" /></button>
          <button class="icon-button danger" type="button" draggable="false" :title="t('group.delete')" :aria-label="t('group.delete')" @click="store.removeAnnotationGroup(section.id!)"><Trash2 :size="13" /></button>
        </div>
      </header>

      <div v-if="section.managed && !isGroupCollapsed(section.id)" class="object-group-transform-controls">
        <label>
          <span>{{ t('group.opacity') }}</span>
          <input type="range" min="0" max="100" step="1" :disabled="!section.items.length" :value="groupOpacityPercent(section.id!)" @input="patchGroupOpacity(section.id!, $event)" />
          <output>{{ groupOpacityPercent(section.id!) }}%</output>
        </label>
        <label>
          <span>{{ t('group.rotation') }}</span>
          <input class="number-input" type="number" min="-180" max="180" step="1" :disabled="!section.items.length" :value="Math.round(store.annotationGroupRotation(section.id!))" @change="patchGroupRotation(section.id!, $event)" />
          <output>°</output>
        </label>
      </div>

      <div
        v-if="!section.managed || !isGroupCollapsed(section.id)"
        :class="['object-group-items', { 'object-group-items-root': !section.managed }]"
      >
        <article v-for="annotation in section.items" :key="annotation.id" :class="['object-editor', { selected: store.selectedAnnotationIds.includes(annotation.id), 'is-hidden': !annotation.visible }]">
          <header class="object-editor-summary" draggable="true" @dragstart="beginPlacedIconDrag($event, annotation.id)" @dragend="endPlacedIconDrag">
            <button class="object-drag-handle" type="button" :title="t('group.dragToGroup')" :aria-label="t('group.dragToGroup')"><GripVertical :size="14" /></button>
            <button class="object-editor-toggle object-editor-disclosure" type="button" :title="isItemExpanded(annotation.id) ? t('common.collapse') : t('common.expand')" :aria-label="isItemExpanded(annotation.id) ? t('common.collapse') : t('common.expand')" :aria-expanded="isItemExpanded(annotation.id)" @click.stop="toggleItem(annotation.id)">
              <component :is="isItemExpanded(annotation.id) ? ChevronDown : ChevronRight" :size="14" />
            </button>
            <button
              v-if="editingAnnotationId !== annotation.id"
              class="object-editor-name"
              type="button"
              :title="t('annotation.name')"
              @click.stop="selectAnnotation($event, annotation)"
              @dblclick.stop="startRenameAnnotation(annotation)"
            ><ImageIcon :size="14" /><span>{{ annotation.name || t('annotation.defaultName') }}</span></button>
            <input v-else v-model="editingAnnotationName" class="object-editor-name-input" maxlength="200" @click.stop @keydown.enter.prevent="submitAnnotationRename" @keydown.esc.prevent="editingAnnotationId = null" @blur="submitAnnotationRename" />
            <div class="object-editor-actions">
              <button class="icon-button" type="button" :title="t(annotation.visible ? 'common.hide' : 'common.show')" :aria-label="t(annotation.visible ? 'common.hide' : 'common.show')" @click.stop="store.patchAnnotation(annotation.id, { visible: !annotation.visible })"><component :is="annotation.visible ? Eye : EyeOff" :size="14" /></button>
              <button class="icon-button" type="button" :title="t('annotation.duplicate')" :aria-label="t('annotation.duplicate')" @click.stop="store.duplicateAnnotation(annotation.id)"><Copy :size="14" /></button>
              <button class="icon-button danger" type="button" :title="t('annotation.delete')" :aria-label="t('annotation.delete')" @click.stop="store.removeAnnotation(annotation.id)"><Trash2 :size="14" /></button>
            </div>
          </header>

          <div v-if="isItemExpanded(annotation.id)" class="object-editor-body">
            <input class="text-input" required :value="annotation.name" :aria-label="t('annotation.name')" @focus="store.selectAnnotation(annotation.id)" @change="patchName(annotation, $event)" />
            <div class="style-mode-field object-boundary-mode">
              <span>{{ t('object.boundaryOrder') }}</span>
              <div class="style-mode-control three-options" role="group" :aria-label="t('object.boundaryOrder')">
                <button
                  v-for="option in boundaryPlacementOptions"
                  :key="option.value"
                  type="button"
                  :class="{ active: annotation.boundaryPlacement === option.value }"
                  :aria-pressed="annotation.boundaryPlacement === option.value"
                  @click="store.patchAnnotation(annotation.id, { boundaryPlacement: option.value })"
                >{{ t(option.labelKey) }}</button>
              </div>
            </div>
            <label class="field-stack"><span>{{ t('group.belongsTo') }}</span><select :value="annotation.groupId ?? ''" @change="store.patchAnnotation(annotation.id, { groupId: ($event.target as HTMLSelectElement).value || null })"><option value="">{{ t('group.ungrouped') }}</option><option v-for="group in store.activeMap.annotationGroups" :key="group.id" :value="group.id">{{ group.name }}</option></select></label>
            <div class="three-column-fields">
              <label><span>{{ t('common.xShort') }}</span><input type="number" required step="any" :value="annotation.position.x" @change="patchPosition(annotation, 'x', $event)" /></label>
              <label><span>{{ t('common.yShort') }}</span><input type="number" required step="any" :value="annotation.position.y" @change="patchPosition(annotation, 'y', $event)" /></label>
              <label><span>{{ t('common.size') }}</span><input type="number" required step="any" min="8" max="256" :value="annotation.size" @change="patchNumber(annotation, 'size', $event)" /></label>
            </div>
            <div class="two-column-fields annotation-values">
              <label class="field-stack"><span>{{ t('common.rotation') }}</span><input class="number-input" type="number" required step="any" min="-180" max="180" :value="annotation.rotation" @change="patchNumber(annotation, 'rotation', $event)" /></label>
              <label class="checkbox-row"><input type="checkbox" :checked="annotation.visible" @change="store.patchAnnotation(annotation.id, { visible: ($event.target as HTMLInputElement).checked })" />{{ t('common.show') }}</label>
            </div>
            <ObjectTransformControls :value="annotation" :title="t('annotation.transform')" @patch="store.patchAnnotation(annotation.id, $event)" />
          </div>
        </article>
        <div v-if="section.managed && !section.items.length" class="empty-compact">{{ t('group.empty') }}</div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.builtin-city-icon { background: #e8dfcb; border-radius: 3px; }
</style>
