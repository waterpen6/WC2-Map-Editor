<script setup lang="ts">
import {
  Brush,
  BadgeDollarSign,
  SlidersHorizontal,
  Circle,
  Eraser,
  FileArchive,
  FolderClock,
  FolderOpen,
  Hand,
  Hash,
  House,
  Image as ImageIcon,
  Magnet,
  MapPin,
  Maximize2,
  Crop,
  MousePointer2,
  Mountain,
  Diamond,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  PaintBucket,
  Paintbrush,
  PenLine,
  Redo2,
  Save,
  ShieldCheck,
  Scan,
  Square,
  Type,
  Undo2,
  WandSparkles,
  Waves
} from "@lucide/vue";
import { computed } from "vue";
import { storeToRefs } from "pinia";
import type { TerrainType, ToolMode } from "@wc2/domain";
import ToolbarButton from "@/components/ToolbarButton.vue";
import PaintBrushControls from "@/components/PaintBrushControls.vue";
import EditableStyleRange from "@/components/properties/EditableStyleRange.vue";
import { useI18n } from "@/composables/use-i18n";
import {
  formatShortcut,
  shortcutBindings,
  type ShortcutCommandId
} from "@/services/keyboard-shortcuts";
import { useEditorStore } from "@/stores/editor";

defineProps<{
  busy?: boolean;
  sourceBound?: boolean;
  upgradeBusy?: boolean;
}>();
defineEmits<{
  home: [];
  history: [];
  open: [];
  save: [];
  upgradeProject: [];
  overwriteSource: [];
  replaceMap: [];
  exportNative: [];
  generateLinework: [];
  resizeMap: [];
}>();
const store = useEditorStore();
const { t } = useI18n();
const {
  activeTool,
  activeVisualLayer,
  brushSize,
  brushSizeMaximum,
  brushShape,
  brushTerrain,
  eraseMode,
  lineworkSnapMode,
  showAllAreaIds
} = storeToRefs(store);
const lineworkStrokeCount = computed(() => {
  
  store.revision;
  return activeVisualLayer.value?.kind === "linework" ? activeVisualLayer.value.strokes.length : 0;
});

const brushShapes = computed(() => [
  { id: "circle", label: t("brush.circle"), icon: Circle, shortcutId: "brush.circle" },
  { id: "square", label: t("brush.square"), icon: Square, shortcutId: "brush.square" },
  { id: "diamond", label: t("brush.diamond"), icon: Diamond, shortcutId: "brush.diamond" }
] as const);

const brushTerrains = computed(() => [
  { id: "land", label: t("area.land"), icon: Mountain, shortcutId: "brush.land" },
  { id: "sea", label: t("area.sea"), icon: Waves, shortcutId: "brush.sea" }
] as const);

function shortcutLabel(id: ShortcutCommandId): string {
  return formatShortcut(shortcutBindings.value[id]);
}

function withShortcut(description: string, id: ShortcutCommandId): string {
  const binding = shortcutLabel(id);
  return binding ? t("shortcut.withBinding", { description, binding }) : description;
}

function brushResizeHint(): string {
  const decrease = shortcutLabel("brush.decrease") || t("shortcut.unassigned");
  const increase = shortcutLabel("brush.increase") || t("shortcut.unassigned");
  return t("shortcut.brushResizeHint", { decrease, increase });
}

function chooseTool(tool: ToolMode): void {
  store.regionSelectionActive = false;
  activeTool.value = tool;
  if (tool === "tax") {
    store.propertyTab = "area";
    store.rightPanelOpen = true;
    store.status = t("status.taxModeReady");
  } else if (tool === "label") {
    store.propertyTab = "labels";
    store.rightPanelOpen = true;
    store.status = t("status.labelPlacementReady");
  } else if (tool === "annotation") {
    store.propertyTab = "annotations";
    store.rightPanelOpen = true;
  }
}

function chooseTerrain(terrain: TerrainType): void {
  brushTerrain.value = terrain;
  if (store.selection.length) store.setSelectedAreaTerrain(terrain);
}

const tools = computed(() => [
  { id: "select", label: t("tool.selectAndPan"), description: withShortcut(t("tool.selectAndPan"), "tool.select"), icon: Hand },
  { id: "tax", label: t("tool.tax"), description: withShortcut(t("tool.taxHint"), "tool.tax"), icon: BadgeDollarSign },
  { id: "economy", label: "自动赋值金钱与工业", description: "设置范围并批量赋值，单击地块选择参与范围", icon: SlidersHorizontal },
  { id: "brush", label: t("tool.brush"), description: `${withShortcut(t("tool.brush"), "tool.brush")} · ${brushResizeHint()}`, icon: Brush },
  { id: "paint", label: t("tool.paint"), description: `${withShortcut(t("tool.paintHint"), "tool.paint")} · ${brushResizeHint()}`, icon: Paintbrush },
  { id: "linework", label: t("tool.linework"), description: withShortcut(t("tool.lineworkHint"), "tool.linework"), icon: PenLine },
  { id: "fill", label: t("tool.fill"), description: withShortcut(t("tool.fillHint"), "tool.fill"), icon: PaintBucket },
  { id: "erase", label: t("tool.erase"), description: `${withShortcut(t("tool.eraseHint"), "tool.erase")} · ${brushResizeHint()}`, icon: Eraser },
  { id: "label", label: t("tool.label"), description: withShortcut(t("label.placementHint"), "tool.label"), icon: Type },
  { id: "annotation", label: t("tool.annotation"), description: withShortcut(t("tool.annotation"), "tool.annotation"), icon: MapPin }
] as const);

</script>

<template>
  <header class="toolbar">
    <div class="toolbar-group global-navigation-tools">
      <ToolbarButton class="icon-button toolbar-navigation-button home-navigation-button" :label="t('toolbar.home')" :description="withShortcut(t('toolbar.homeHint'), 'application.home')" :disabled="busy" @click="$emit('home')">
        <House :size="18" />
      </ToolbarButton>
      <ToolbarButton class="icon-button toolbar-navigation-button" :label="t('toolbar.recentProjects')" :description="withShortcut(t('toolbar.recentProjectsHint'), 'application.recentProjects')" :disabled="busy" @click="$emit('history')">
        <FolderClock :size="18" />
      </ToolbarButton>
    </div>

    <div class="toolbar-separator" />

    <div class="toolbar-group file-tools">
      <ToolbarButton class="icon-button" :label="t('toolbar.openProject')" :description="withShortcut(t('toolbar.openProjectHint'), 'file.open')" :disabled="busy" @click="$emit('open')">
        <FolderOpen :size="18" />
      </ToolbarButton>
      <ToolbarButton class="icon-button" :label="t('toolbar.saveProject')" :description="withShortcut(t('toolbar.saveProjectHint'), 'file.save')" :disabled="busy" @click="$emit('save')">
        <Save :size="18" />
      </ToolbarButton>
      <ToolbarButton class="icon-button" :label="t('toolbar.replaceMap')" :description="withShortcut(t('toolbar.replaceMapHint'), 'file.replaceMap')" :disabled="busy" @click="$emit('replaceMap')">
        <ImageIcon :size="18" />
      </ToolbarButton>
      <ToolbarButton v-if="sourceBound" class="command-button source-overwrite-command" :label="t('toolbar.overwriteSource')" :description="t('toolbar.overwriteSourceHint')" :disabled="busy" @click="$emit('overwriteSource')">
        <Save :size="17" /><span>{{ t('toolbar.overwriteSource') }}</span>
      </ToolbarButton>
      <ToolbarButton class="command-button" :label="upgradeBusy ? '升级中…' : '无损升级'"
        description="将当前工程的旧地图转换为最新兼容格式，保留原有贴图、编号和属性"
        :disabled="busy || upgradeBusy || Boolean(store.mapTransformTask)" :aria-busy="upgradeBusy"
        @click="$emit('upgradeProject')">
        <ShieldCheck :size="17" /><span>{{ upgradeBusy ? '升级中…' : '无损升级' }}</span>
      </ToolbarButton>
      <ToolbarButton class="command-button primary" :label="t('toolbar.exportPackage')" :description="withShortcut(t('toolbar.exportPackageHint'), 'file.exportPackage')" :disabled="busy" @click="$emit('exportNative')">
        <FileArchive :size="17" /><span>{{ t('toolbar.exportPackage') }}</span>
      </ToolbarButton>
    </div>

    <div class="toolbar-separator" />

    <div class="toolbar-group history-tools">
      <ToolbarButton class="icon-button" :label="t('toolbar.undo')" :description="withShortcut(t('toolbar.undoHint'), 'edit.undo')" :disabled="!store.canUndo" @click="store.undo">
        <Undo2 :size="18" />
      </ToolbarButton>
      <ToolbarButton class="icon-button" :label="t('toolbar.redo')" :description="withShortcut(t('toolbar.redoHint'), 'edit.redo')" :disabled="!store.canRedo" @click="store.redo">
        <Redo2 :size="18" />
      </ToolbarButton>
      <ToolbarButton class="icon-button" :label="t('toolbar.fitMap')" :description="withShortcut(t('toolbar.fitMapHint'), 'view.fitMap')" @click="store.requestFit">
        <Scan :size="18" />
      </ToolbarButton>
      <ToolbarButton class="icon-button" label="调整地图尺寸" description="修改当前地图宽高，同步缩放地图内容" :disabled="busy || Boolean(store.mapTransformTask)" @click="$emit('resizeMap')">
        <Maximize2 :size="18" />
      </ToolbarButton>
      <ToolbarButton class="icon-button" :label="t('map.crop')" :description="withShortcut(t('map.crop'), 'tool.crop')"
        :disabled="busy || Boolean(store.mapTransformTask)" @click="store.beginMapCrop"><Crop :size="18" /></ToolbarButton>
      <ToolbarButton
        class="icon-button"
        :class="{ active: showAllAreaIds }"
        :label="t(showAllAreaIds ? 'toolbar.hideAreaIds' : 'toolbar.showAreaIds')"
        :description="withShortcut(t('toolbar.areaIdsHint'), 'view.toggleAreaIds')"
        :aria-pressed="showAllAreaIds"
        @click="showAllAreaIds = !showAllAreaIds"
      >
        <Hash :size="18" />
      </ToolbarButton>
    </div>

    <Teleport to="#map-tool-rail-target" defer>
      <div class="map-tool-rail" role="toolbar" :aria-label="t('toolbar.mapTools')" aria-orientation="vertical">
        <div class="tool-segment" :aria-label="t('toolbar.mapTools')">
          <ToolbarButton label="套索划选区域重新生成地块" description="左键自由划选，松开自动闭合；单击增减地块，在底部调整生成数量" :class="{ active: store.regionSelectionActive }" :aria-pressed="store.regionSelectionActive" @click="store.beginRegionSelection">
            <WandSparkles :size="18" />
          </ToolbarButton>
          <ToolbarButton
            v-for="tool in tools"
            :key="tool.id"
            :label="tool.label"
            :description="'description' in tool ? tool.description : undefined"
            :class="{ active: activeTool === tool.id }"
            @click="chooseTool(tool.id)"
          >
            <component :is="tool.icon" :size="18" />
          </ToolbarButton>
        </div>

        <ToolbarButton
          v-if="activeVisualLayer?.kind === 'linework'"
          class="command-button quick-linework-command"
          data-action="generate-linework-areas"
          :label="t('toolbar.generateFromLinework')"
          :description="withShortcut(t('toolbar.generateFromLineworkHint'), 'tool.generateLinework')"
          :disabled="busy || lineworkStrokeCount === 0"
          @click="$emit('generateLinework')"
        >
          <WandSparkles :size="17" /><span>{{ t('toolbar.generateFromLinework') }}</span>
        </ToolbarButton>
      </div>
      <div v-show="['brush', 'fill', 'erase', 'paint', 'linework'].includes(activeTool) && !store.regionSelectionActive && !store.mapTransformTask"
        class="map-tool-options" role="toolbar" :aria-label="t('toolbar.mapTools')" aria-orientation="horizontal">
        <div v-if="activeTool === 'fill' || activeTool === 'brush'" class="tool-segment brush-terrain-segment" :aria-label="t('toolbar.brushTerrain')">
          <ToolbarButton
            v-for="terrain in brushTerrains"
            :key="terrain.id"
            :label="terrain.label"
            :description="withShortcut(terrain.label, terrain.shortcutId)"
            :class="{ active: brushTerrain === terrain.id }"
            :aria-pressed="brushTerrain === terrain.id"
            @click="chooseTerrain(terrain.id)"
          ><component :is="terrain.icon" :size="15" /><span>{{ terrain.label }}</span></ToolbarButton>
        </div>

        <div v-if="activeTool === 'brush'" class="tool-segment brush-shape-segment" :aria-label="t('toolbar.brushShapes')">
          <ToolbarButton
            v-for="shape in brushShapes"
            :key="shape.id"
            :label="shape.label"
            :description="withShortcut(shape.label, shape.shortcutId)"
            :class="{ active: brushShape === shape.id }"
            :aria-pressed="brushShape === shape.id"
            @click="brushShape = shape.id"
          ><component :is="shape.icon" :size="15" /></ToolbarButton>
        </div>
        <div v-if="activeTool === 'linework'" class="tool-segment linework-snap-segment" :aria-label="t('toolbar.lineworkSnapMode')">
          <ToolbarButton
            :label="t('linework.snapFree')"
            :description="withShortcut(t('linework.snapFreeHint'), 'brush.snapFree')"
            :class="{ active: lineworkSnapMode === 'free' }"
            @click="lineworkSnapMode = 'free'"
          ><MousePointer2 :size="15" /><span>{{ t('linework.snapFree') }}</span></ToolbarButton>
          <ToolbarButton
            :label="t('linework.snapMagnetic')"
            :description="withShortcut(t('linework.snapMagneticHint'), 'brush.snapMagnetic')"
            :class="{ active: lineworkSnapMode === 'magnetic' }"
            @click="lineworkSnapMode = 'magnetic'"
          ><Magnet :size="15" /><span>{{ t('linework.snapMagnetic') }}</span></ToolbarButton>
        </div>
        <div v-if="activeTool === 'erase' && activeVisualLayer?.kind === 'map'" class="tool-segment erase-mode-segment" :aria-label="t('toolbar.eraseMode')">
          <ToolbarButton
            :label="t('erase.modeBoundary')"
            :description="withShortcut(t('erase.modeBoundaryHint'), 'brush.eraseBoundary')"
            :class="{ active: eraseMode === 'boundary' }"
            @click="eraseMode = 'boundary'"
          ><MousePointer2 :size="15" /><span>{{ t('erase.modeBoundary') }}</span></ToolbarButton>
          <ToolbarButton
            :label="t('erase.modeFree')"
            :description="withShortcut(t('erase.modeFreeHint'), 'brush.eraseFree')"
            :class="{ active: eraseMode === 'free' }"
            @click="eraseMode = 'free'"
          ><Eraser :size="15" /><span>{{ t('erase.modeFree') }}</span></ToolbarButton>
        </div>
        <EditableStyleRange v-if="activeTool === 'brush' || activeTool === 'erase'" v-model="brushSize"
          class="tool-size-control" :label="activeTool === 'erase' ? t('toolbar.eraserSize') : t('toolbar.brushSize')"
          :min="8" :max="brushSizeMaximum" :step="1" :digits="0" :edit-hint="t('style.editValueHint')" />
        <PaintBrushControls />
      </div>
    </Teleport>

    <div class="toolbar-spacer" />
    <div class="toolbar-utilities">
      <div class="toolbar-separator" aria-hidden="true" />
      <div class="toolbar-preferences">
        <slot name="preferences" />
      </div>
      <div class="toolbar-separator" aria-hidden="true" />
      <div class="toolbar-group panel-tools">
        <ToolbarButton
          class="icon-button"
          :label="t(store.leftPanelOpen ? 'toolbar.collapseLeft' : 'toolbar.expandLeft')"
          :description="withShortcut(t(store.leftPanelOpen ? 'toolbar.collapseLeft' : 'toolbar.expandLeft'), 'view.toggleLeftPanel')"
          @click="store.leftPanelOpen = !store.leftPanelOpen"
        >
          <component :is="store.leftPanelOpen ? PanelLeftClose : PanelLeftOpen" :size="18" />
        </ToolbarButton>
        <ToolbarButton
          class="icon-button"
          :label="t(store.rightPanelOpen ? 'toolbar.collapseRight' : 'toolbar.expandRight')"
          :description="withShortcut(t(store.rightPanelOpen ? 'toolbar.collapseRight' : 'toolbar.expandRight'), 'view.toggleRightPanel')"
          @click="store.rightPanelOpen = !store.rightPanelOpen"
        >
          <component :is="store.rightPanelOpen ? PanelRightClose : PanelRightOpen" :size="18" />
        </ToolbarButton>
      </div>
    </div>
  </header>
</template>
