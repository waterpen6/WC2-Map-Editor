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
  Plus,
  Search,
  Trash2,
  Type,
  X
} from "@lucide/vue";
import { computed, nextTick, ref } from "vue";
import type { MapLabel } from "@wc2/domain";
import { useI18n } from "@/composables/use-i18n";
import { useLocalFonts } from "@/composables/use-local-fonts";
import { useShortcutCommands } from "@/composables/use-shortcut-commands";
import {
  formatShortcut,
  shortcutBindings,
  type ShortcutCommandId
} from "@/services/keyboard-shortcuts";
import {
  beginLabelGroupDrag,
  beginMapObjectDrag,
  endLabelGroupDrag,
  endMapObjectDrag,
  hasMapObjectDrag,
  mapObjectIdFromDrop
} from "@/composables/object-group-drag";
import { useEditorStore } from "@/stores/editor";
import ObjectTransformControls from "@/components/properties/ObjectTransformControls.vue";
import { readObjectNumber } from "@/services/object-property-input";

const store = useEditorStore();
const { t } = useI18n();
const localFonts = useLocalFonts();
const collapsedGroups = ref(new Set<string>());
const expandedItems = ref(new Set<string>());
const creatingGroup = ref(false);
const newGroupName = ref("");
const newGroupInput = ref<HTMLInputElement | null>(null);
const editingGroupId = ref<string | null>(null);
const editingGroupName = ref("");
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

const fontOptions = computed(() => [
  { value: "Microsoft YaHei, sans-serif", label: t("label.fontMicrosoftYaHei") },
  { value: "SimSun, serif", label: t("label.fontSimSun") },
  { value: "KaiTi, serif", label: t("label.fontKaiTi") },
  { value: "Arial, sans-serif", label: t("common.fontArial") },
  { value: "Georgia, serif", label: t("common.fontGeorgia") },
  ...localFonts.families.value.map((family) => ({ value: fontStack(family), label: family }))
].filter((option, index, options) => options.findIndex((candidate) => candidate.value === option.value) === index));

const sections = computed(() => [
  {
    id: null,
    name: t("group.ungrouped"),
    managed: false,
    items: store.activeMap.labels.filter((label) => label.groupId === null)
  },
  ...store.activeMap.labelGroups.map((group) => ({
    id: group.id,
    name: group.name,
    managed: true,
    items: store.activeMap.labels.filter((label) => label.groupId === group.id)
  }))
]);
const anyLabelVisible = computed(() => store.activeMap.labels.some((label) => label.visible));

function fontOptionsFor(current: string): Array<{ value: string; label: string }> {
  return fontOptions.value.some((option) => option.value === current)
    ? fontOptions.value
    : [{ value: current, label: current }, ...fontOptions.value];
}

function patchNumber(label: MapLabel, key: "fontSize" | "strokeWidth" | "rotation", event: Event): void {
  const value = readObjectNumber(event);
  if (value !== null) store.patchLabel(label.id, { [key]: value });
}

function patchPosition(label: MapLabel, axis: "x" | "y", event: Event): void {
  const value = readObjectNumber(event);
  if (value !== null) store.patchLabel(label.id, { position: { ...label.position, [axis]: value } });
}

function fontStack(family: string): string {
  return `"${family.replace(/["\\]/g, "")}", Georgia, serif`;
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

function selectLabel(event: MouseEvent, label: MapLabel): void {
  store.selectLabel(label.id, event.shiftKey);
}

function expandAll(): void {
  collapsedGroups.value = new Set();
  expandedItems.value = new Set(store.activeMap.labels.map((label) => label.id));
}

function collapseAll(): void {
  expandedItems.value = new Set();
  collapsedGroups.value = new Set(store.activeMap.labelGroups.map((group) => groupKey(group.id)));
}

function toggleAllVisibility(): void {
  store.setAllLabelsVisible(!anyLabelVisible.value);
}

function startPlacement(): void {
  store.activeTool = "label";
  store.propertyTab = "labels";
  store.status = t("status.labelPlacementReady");
}

async function startCreateGroup(): Promise<void> {
  creatingGroup.value = true;
  newGroupName.value = "";
  await nextTick();
  newGroupInput.value?.focus();
}

function submitGroup(): void {
  if (!newGroupName.value.trim()) return;
  store.createLabelGroup(newGroupName.value);
  creatingGroup.value = false;
  newGroupName.value = "";
}

async function startRenameGroup(id: string, name: string): Promise<void> {
  editingGroupId.value = id;
  editingGroupName.value = name;
  await nextTick();
  const input = document.querySelector<HTMLInputElement>(".object-group-name-input");
  input?.focus();
  input?.select();
}

function submitRename(): void {
  const id = editingGroupId.value;
  if (id && editingGroupName.value.trim()) store.renameLabelGroup(id, editingGroupName.value);
  editingGroupId.value = null;
}

function beginLabelDrag(event: DragEvent, id: string): void {
  if (!store.selectedLabelIds.includes(id)) store.selectLabel(id);
  beginMapObjectDrag(event, "label", id);
}

function beginPlacedGroupDrag(event: DragEvent, id: string): void {
  beginLabelGroupDrag(event, id);
}

function endPlacedGroupDrag(): void {
  endLabelGroupDrag();
}

function onGroupDragOver(event: DragEvent, id: string | null): void {
  if (!hasMapObjectDrag(event, "label")) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  dragOverGroupKey.value = groupKey(id);
}

function onGroupDragLeave(event: DragEvent, id: string | null): void {
  const current = event.currentTarget as HTMLElement | null;
  if (current && event.relatedTarget instanceof Node && current.contains(event.relatedTarget)) return;
  if (dragOverGroupKey.value === groupKey(id)) dragOverGroupKey.value = null;
}

function onGroupDrop(event: DragEvent, groupId: string | null): void {
  const id = mapObjectIdFromDrop(event, "label");
  if (!id) return;
  event.preventDefault();
  endMapObjectDrag();
  dragOverGroupKey.value = null;
  const label = store.activeMap.labels.find((item) => item.id === id);
  if (!label) return;
  const movingIds = store.selectedLabelIds.includes(id)
    ? store.selectedLabelIds
    : [id];
  store.moveLabelsToGroup(movingIds, groupId);
  if (!store.selectedLabelIds.includes(id)) store.selectLabel(id);
  const next = new Set(collapsedGroups.value);
  next.delete(groupKey(groupId));
  collapsedGroups.value = next;
}

function endLabelDrag(): void {
  endMapObjectDrag();
  dragOverGroupKey.value = null;
}

function groupOpacityPercent(id: string): number {
  return Math.round(store.labelGroupOpacity(id) * 100);
}

function patchGroupOpacity(id: string, event: Event): void {
  const value = readObjectNumber(event);
  if (value !== null) store.setLabelGroupOpacity(id, value / 100);
}

function patchGroupRotation(id: string, event: Event): void {
  const value = readObjectNumber(event);
  if (value !== null) store.setLabelGroupRotation(id, value);
}

async function loadLocalFonts(): Promise<void> {
  if (!localFonts.supported.value) {
    store.status = t("label.localFontsUnavailable");
    return;
  }
  try {
    const families = await localFonts.load();
    store.status = t("status.localFontsLoaded", { count: families.length });
  } catch {
    store.status = t("error.localFontsPermission");
  }
}

useShortcutCommands({
  "object.createLabelGroup": startCreateGroup,
  "object.expandLabels": expandAll,
  "object.collapseLabels": collapseAll
});

</script>

<template>
  <div class="property-scroll object-panel">
    <section class="property-section object-panel-toolbar">
      <header class="section-header">
        <div class="section-title"><Type :size="16" />{{ t('label.section') }}</div>
        <div class="section-header-actions">
          <button class="icon-button" type="button" :disabled="localFonts.loading.value" :title="localFonts.supported.value ? t('label.loadLocalFonts') : t('label.localFontsUnavailable')" :aria-label="t('label.loadLocalFonts')" @click="loadLocalFonts"><Search :size="16" /></button>
          <button class="icon-button" type="button" :disabled="!store.activeMap.labels.length" :title="withShortcut(t('common.expandAll'), 'object.expandLabels')" :aria-label="t('common.expandAll')" @click="expandAll"><ChevronsDown :size="17" /></button>
          <button class="icon-button" type="button" :disabled="!store.activeMap.labels.length && !store.activeMap.labelGroups.length" :title="withShortcut(t('common.collapseAll'), 'object.collapseLabels')" :aria-label="t('common.collapseAll')" @click="collapseAll"><ChevronsUp :size="17" /></button>
          <button class="icon-button" type="button" :disabled="!store.activeMap.labels.length" :title="t(anyLabelVisible ? 'common.hideAll' : 'common.showAll')" :aria-label="t(anyLabelVisible ? 'common.hideAll' : 'common.showAll')" @click="toggleAllVisibility"><component :is="anyLabelVisible ? EyeOff : Eye" :size="16" /></button>
          <button class="icon-button" type="button" :title="withShortcut(t('group.create'), 'object.createLabelGroup')" :aria-label="t('group.create')" @click="startCreateGroup"><FolderPlus :size="17" /></button>
          <button class="icon-button" type="button" :title="withShortcut(t('label.add'), 'tool.label')" :aria-label="t('label.add')" @click="startPlacement"><Plus :size="17" /></button>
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
        class="object-group-header"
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
          <button class="icon-button danger" type="button" draggable="false" :title="t('group.delete')" :aria-label="t('group.delete')" @click="store.removeLabelGroup(section.id!)"><Trash2 :size="13" /></button>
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
          <input class="number-input" type="number" min="-180" max="180" step="1" :disabled="!section.items.length" :value="Math.round(store.labelGroupRotation(section.id!))" @change="patchGroupRotation(section.id!, $event)" />
          <output>°</output>
        </label>
      </div>

      <div
        v-if="!section.managed || !isGroupCollapsed(section.id)"
        :class="['object-group-items', { 'object-group-items-root': !section.managed }]"
      >
        <article v-for="label in section.items" :key="label.id" :class="['object-editor', { selected: store.selectedLabelIds.includes(label.id), 'is-hidden': !label.visible }]">
          <header class="object-editor-summary" draggable="true" @dragstart="beginLabelDrag($event, label.id)" @dragend="endLabelDrag">
            <button class="object-drag-handle" type="button" :title="t('group.dragToGroup')" :aria-label="t('group.dragToGroup')"><GripVertical :size="14" /></button>
            <button class="object-editor-toggle object-editor-disclosure" type="button" :title="isItemExpanded(label.id) ? t('common.collapse') : t('common.expand')" :aria-label="isItemExpanded(label.id) ? t('common.collapse') : t('common.expand')" :aria-expanded="isItemExpanded(label.id)" @click.stop="toggleItem(label.id)">
              <component :is="isItemExpanded(label.id) ? ChevronDown : ChevronRight" :size="14" />
            </button>
            <button class="object-editor-name" type="button" :title="t('label.text')" @click.stop="selectLabel($event, label)"><Type :size="14" /><span>{{ label.text || t('label.untitled') }}</span></button>
            <div class="object-editor-actions">
              <button class="icon-button" type="button" :title="t(label.visible ? 'common.hide' : 'common.show')" :aria-label="t(label.visible ? 'common.hide' : 'common.show')" @click.stop="store.patchLabel(label.id, { visible: !label.visible })"><component :is="label.visible ? Eye : EyeOff" :size="14" /></button>
              <button class="icon-button" type="button" :title="t('label.duplicate')" :aria-label="t('label.duplicate')" @click.stop="store.duplicateLabel(label.id)"><Copy :size="14" /></button>
              <button class="icon-button danger" type="button" :title="t('label.delete')" :aria-label="t('label.delete')" @click.stop="store.removeLabel(label.id)"><Trash2 :size="14" /></button>
            </div>
          </header>

          <div v-if="isItemExpanded(label.id)" class="object-editor-body">
            <input class="text-input" :value="label.text" :aria-label="t('label.text')" @focus="store.selectLabel(label.id)" @input="store.patchLabel(label.id, { text: ($event.target as HTMLInputElement).value })" />
            <div class="style-mode-field object-boundary-mode">
              <span>{{ t('object.boundaryOrder') }}</span>
              <div class="style-mode-control three-options" role="group" :aria-label="t('object.boundaryOrder')">
                <button
                  v-for="option in boundaryPlacementOptions"
                  :key="option.value"
                  type="button"
                  :class="{ active: label.boundaryPlacement === option.value }"
                  :aria-pressed="label.boundaryPlacement === option.value"
                  @click="store.patchLabel(label.id, { boundaryPlacement: option.value })"
                >{{ t(option.labelKey) }}</button>
              </div>
            </div>
            <label class="field-stack"><span>{{ t('group.belongsTo') }}</span><select :value="label.groupId ?? ''" @change="store.patchLabel(label.id, { groupId: ($event.target as HTMLSelectElement).value || null })"><option value="">{{ t('group.ungrouped') }}</option><option v-for="group in store.activeMap.labelGroups" :key="group.id" :value="group.id">{{ group.name }}</option></select></label>
            <div class="three-column-fields">
              <label><span>{{ t('common.xShort') }}</span><input type="number" required step="any" :value="label.position.x" @change="patchPosition(label, 'x', $event)" /></label>
              <label><span>{{ t('common.yShort') }}</span><input type="number" required step="any" :value="label.position.y" @change="patchPosition(label, 'y', $event)" /></label>
              <label><span>{{ t('label.fontSize') }}</span><input type="number" required step="any" min="8" max="160" :value="label.fontSize" @change="patchNumber(label, 'fontSize', $event)" /></label>
            </div>
            <label class="field-stack"><span>{{ t('common.font') }}</span><select :value="label.fontFamily" @change="store.patchLabel(label.id, { fontFamily: ($event.target as HTMLSelectElement).value })"><option v-for="font in fontOptionsFor(label.fontFamily)" :key="font.value" :value="font.value">{{ font.label }}</option></select></label>
            <div class="three-column-fields">
              <label><span>{{ t('common.stroke') }}</span><input type="number" required step="any" min="0" max="20" :value="label.strokeWidth" @change="patchNumber(label, 'strokeWidth', $event)" /></label>
              <label><span>{{ t('common.rotation') }}</span><input type="number" required step="any" min="-180" max="180" :value="label.rotation" @change="patchNumber(label, 'rotation', $event)" /></label>
              <label><span>{{ t('common.align') }}</span><select :value="label.align" @change="store.patchLabel(label.id, { align: ($event.target as HTMLSelectElement).value as 'left' | 'center' | 'right' })"><option value="left">{{ t('label.alignLeft') }}</option><option value="center">{{ t('label.alignCenter') }}</option><option value="right">{{ t('label.alignRight') }}</option></select></label>
            </div>
            <div class="label-style-row">
              <input type="color" :value="label.color" :aria-label="t('label.textColor')" @change="store.patchLabel(label.id, { color: ($event.target as HTMLInputElement).value })" />
              <input type="color" :value="label.strokeColor" :aria-label="t('label.strokeColor')" @change="store.patchLabel(label.id, { strokeColor: ($event.target as HTMLInputElement).value })" />
              <label class="checkbox-row"><input type="checkbox" :checked="label.visible" @change="store.patchLabel(label.id, { visible: ($event.target as HTMLInputElement).checked })" />{{ t('common.show') }}</label>
            </div>
            <ObjectTransformControls :value="label" :title="t('label.transform')" @patch="store.patchLabel(label.id, $event)" />
          </div>
        </article>
        <div v-if="section.managed && !section.items.length" class="empty-compact">{{ t('group.empty') }}</div>
      </div>
    </section>
  </div>
</template>
