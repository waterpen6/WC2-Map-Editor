<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import { storeToRefs } from "pinia";
import { MemoryStick } from "@lucide/vue";
import {
  createMapDocument,
  createProject,
  type MapSizePreset,
  type MapSizePresetId,
  type SourceAsset
} from "@wc2/domain";
import { getLocale, message, type MessageDescriptor } from "@wc2/i18n";
import { PROJECT_ARCHIVE_LIMITS, readProjectArchive } from "@wc2/project";
import type { MapProject } from '@wc2/domain';
import { NativeArtworkRecoveryRequiredError } from './services/project-native-artwork-upgrade';
import { exportMemoryBudget } from "@wc2/runtime-assets";
import { readExportMemory } from "@/composables/export-memory";
import appLogoUrl from "@/assets/app-logo.svg";
import AppVersionBadge from "@/components/AppVersionBadge.vue";
import { version as packageVersion } from "../../../package.json";
import {
  DEFAULT_NATIVE_IMPORT_LIMITS,
  initializeNativeImportRoundtrip,
  readNativeArchive,
  readNativeFileSet
} from "@wc2/native-import";
import EditorToolbar from "@/components/EditorToolbar.vue";
import AppPreferences from "@/components/AppPreferences.vue";
import MapCanvas from "@/components/MapCanvas.vue";
import MapGeometryControls from "@/components/MapGeometryControls.vue";
import MapSidebar from "@/components/MapSidebar.vue";
import LongTaskOverlay from "@/components/LongTaskOverlay.vue";
import PropertiesPanel from "@/components/PropertiesPanel.vue";
import SidebarResizeHandle from "@/components/SidebarResizeHandle.vue";
import AreaRemovalDialog from "@/components/dialogs/AreaRemovalDialog.vue";
import MapRemovalDialog from "@/components/dialogs/MapRemovalDialog.vue";
import MapExportSelectionDialog from "@/components/dialogs/MapExportSelectionDialog.vue";
import ExportResultDialog from "@/components/dialogs/ExportResultDialog.vue";
import OpenProjectDialog from "@/components/dialogs/OpenProjectDialog.vue";
import EditableMapOverwriteDialog from "@/components/dialogs/EditableMapOverwriteDialog.vue";
import EditableMapWriteResultDialog from "@/components/dialogs/EditableMapWriteResultDialog.vue";
import ImageImportDialog from "@/components/dialogs/ImageImportDialog.vue";
import StartGuideDialog from "@/components/dialogs/StartGuideDialog.vue";
import {
  chooseProjectSaveTarget,
  chooseSaveTarget,
  chooseOpenMapProject,
  createNativeMapResourcePackage,
  createNativePackage,
  discardSaveTarget,
  editableMapSourceSupported,
  releaseEditableMapSource,
  saveProject,
  writeEditableMapSource,
  type EditableMapSource,
  type EditableMapWriteResult,
  type NativePackageOptions,
  type OpenProjectSelectionKind,
  type SaveTarget,
  writeSaveTarget,
  writeGeneratedSaveTarget
} from "@/composables/files";
import { LineworkGenerationWorkerClient } from "@/composables/linework-generation-client";
import { useAppMemoryUsage } from "@/composables/use-app-memory-usage";
import { useI18n } from "@/composables/use-i18n";
import { useEditorShortcuts } from "@/composables/use-editor-shortcuts";
import { useProjectAutosave } from "@/composables/use-project-autosave";
import { DEFAULT_GENERATED_MAP_STYLE } from "@/composables/default-map-textures";
import {
  requestRenderMemoryRelease,
  requestRenderMemoryRestore
} from "@/services/app-memory-pressure";
import { useResizableSidebars } from "@/composables/use-resizable-sidebars";
import type { ProjectAutosaveSummary } from "@/services/project-autosave";
import { useEditorStore } from "@/stores/editor";
import { useLongTaskStore } from "@/stores/long-task";

interface ImageImportDialogApi {
  open(file?: File, presetId?: MapSizePresetId): void;
}

type StartGuidePurpose = "startup" | "add";

interface StartGuideApi {
  close(): void;
  open(purpose?: StartGuidePurpose): void;
  openHome(): void;
  openRecentProjects(): void;
}

type ExportResultKind = "native-package" | "map-resource";
type ExportResultPayload =
  | { kind: ExportResultKind; status: "success"; filePath: string; revealToken: string | null }
  | { kind: ExportResultKind; status: "failure"; message: string };

interface NativeArchiveExportSpec {
  kind: ExportResultKind;
  fileName: string;
  title: string;
  operationLabel: MessageDescriptor | string;
  operationDetail: MessageDescriptor | string;
  successStatus: string;
  create(options: NativePackageOptions): Promise<Blob>;
}

interface ExportResultDialogApi {
  open(payload: ExportResultPayload): Promise<void>;
}


interface AreaRemovalDialogApi {
  open(id: number): void;
}

interface MapRemovalDialogApi {
  open(mapId: number): void;
}

interface MapExportSelectionDialogApi {
  open(mapId?: number): Promise<number[] | null>;
  textureSize: 512 | 1024 | "source";
}

interface OpenProjectDialogApi {
  open(): Promise<OpenProjectSelectionKind | null>;
}

interface EditableMapOverwriteDialogApi {
  open(source: EditableMapSource, summary: { mapCount: number; areaCount: number }): Promise<boolean>;
}

interface EditableMapWriteResultDialogApi {
  open(result: EditableMapWriteResult): Promise<void>;
}

const store = useEditorStore();
const mapGeometryControls = ref<InstanceType<typeof MapGeometryControls> | null>(null);
const longTasks = useLongTaskStore();
const { locale, t, number } = useI18n();
const { activeMap, leftPanelOpen, rightPanelOpen, status } = storeToRefs(store);
const compactPanelLayout = ref(false);
let compactPanelQuery: MediaQueryList | null = null;
let desktopPanelState: { left: boolean; right: boolean } | null = null;
const { activeTask } = storeToRefs(longTasks);
const projectInput = ref<HTMLInputElement | null>(null);
const artworkOriginalInput = ref<HTMLInputElement | null>(null);
const artworkRecoveryProject = ref<string | null>(null);
const imageImportDialog = ref<ImageImportDialogApi | null>(null);
const startGuideDialog = ref<StartGuideApi | null>(null);
const exportResultDialog = ref<ExportResultDialogApi | null>(null);
const areaRemovalDialog = ref<AreaRemovalDialogApi | null>(null);
const mapRemovalDialog = ref<MapRemovalDialogApi | null>(null);
const mapExportSelectionDialog = ref<MapExportSelectionDialogApi | null>(null);
const openProjectDialog = ref<OpenProjectDialogApi | null>(null);
const editableMapOverwriteDialog = ref<EditableMapOverwriteDialogApi | null>(null);
const editableMapWriteResultDialog = ref<EditableMapWriteResultDialogApi | null>(null);
const editableSource = shallowRef<EditableMapSource | null>(null);
let editableSourceRevision = -1;
let sourcePollTimer: ReturnType<typeof setInterval> | undefined;
let sourcePollInFlight = false;
let sourceCandidate = "";
let sourceFailedFingerprint = "";
const editableSourceAvailable = editableMapSourceSupported();
const openProjectError = ref("");
const recoveries = shallowRef<ProjectAutosaveSummary[]>([]);
const appVersion = ref(packageVersion);
const installationId = ref("web");
const disclaimerScope = computed(() => `${appVersion.value}:${installationId.value}`);
const busy = computed(() => activeTask.value !== null);
const compatibilityRequestPending = ref(false);
const { supported: memorySupported, usage: memoryUsage } = useAppMemoryUsage();
const memoryValue = computed(() => formatMemoryBytes(memoryUsage.value?.workingSetBytes ?? null));
const memoryTitle = computed(() => memoryUsage.value
  ? t("status.memoryUsageDetail", {
      value: memoryValue.value,
      count: number(memoryUsage.value.processCount)
    })
  : t("status.memoryUsagePending"));
const areaCount = computed(() => {
  store.revision;
  return Object.keys(activeMap.value.areas).length;
});
const autosave = useProjectAutosave(store);
const { leftSidebarWidth, rightSidebarWidth, workspaceStyle } = useResizableSidebars();
let projectInputCloseGuide = false;
useEditorShortcuts(store, {
  returnHome: () => returnToHome(),
  openRecentProjects: () => openProjectHistory(),
  newMap: () => startGuideDialog.value?.open("add"),
  openProject: () => { void openProject(); },
  saveProject: () => saveCurrentProject(),
  replaceMap: () => imageImportDialog.value?.open(),
  exportPackage: () => exportPackage(),
  exportMapResources: () => exportCurrentMapResources(),
  generateLinework: () => generateLineworkAreas(),
  removeSelectedArea: () => {
    const id = store.selection.length === 1 ? store.selection[0] : undefined;
    if (id !== undefined) areaRemovalDialog.value?.open(id);
  }
});

function formatMemoryBytes(bytes: number | null): string {
  if (bytes === null) return "--";
  const mebibytes = bytes / (1024 * 1024);
  if (mebibytes >= 1024) return `${number(Math.round(mebibytes / 10.24) / 100)} GB`;
  return `${number(Math.round(mebibytes))} MB`;
}

watch(locale, () => {
  status.value = t("status.ready");
  store.toolNotice = null;
});

watch(leftPanelOpen, (open) => {
  if (open && compactPanelLayout.value) rightPanelOpen.value = false;
}, { flush: "sync" });

watch(rightPanelOpen, (open) => {
  if (open && compactPanelLayout.value) leftPanelOpen.value = false;
}, { flush: "sync" });

function updateCompactPanelLayout(matches: boolean): void {
  if (matches === compactPanelLayout.value) return;
  if (matches) {
    desktopPanelState = {
      left: leftPanelOpen.value,
      right: rightPanelOpen.value
    };
  }
  compactPanelLayout.value = matches;
  if (matches) {
    if (leftPanelOpen.value && rightPanelOpen.value) rightPanelOpen.value = false;
    return;
  }
  if (desktopPanelState) {
    leftPanelOpen.value = desktopPanelState.left;
    rightPanelOpen.value = desktopPanelState.right;
    desktopPanelState = null;
  }
}

function handleCompactPanelChange(event: MediaQueryListEvent): void {
  updateCompactPanelLayout(event.matches);
}

onMounted(() => {
  compactPanelQuery = window.matchMedia("(max-width: 900px)");
  updateCompactPanelLayout(compactPanelQuery.matches);
  compactPanelQuery.addEventListener("change", handleCompactPanelChange);
});

onBeforeUnmount(() => {
  if (sourcePollTimer) clearInterval(sourcePollTimer);
  compactPanelQuery?.removeEventListener("change", handleCompactPanelChange);
  compactPanelQuery = null;
  const source = editableSource.value;
  editableSource.value = null;
  if (source) void releaseEditableMapSource(source.token);
});

function warningSuffix(warnings: string[]): string {
  if (!warnings.length) return "";
  const separator = t("common.listSeparator");
  return `${separator}${warnings.join(separator)}`;
}

async function importProject(file: File, closeGuide = false): Promise<void> {
  if (closeGuide) openProjectError.value = "";
  try {
    await autosave.flushLatest();
    await longTasks.run({
      label: message("operation.openProject"),
      detail: message("operation.readingProject")
    }, async ({ signal, update }) => {
      if (file.size > PROJECT_ARCHIVE_LIMITS.maxArchiveBytes) throw new Error(t("error.projectTooLarge"));
      const project = await readProjectArchive(await file.arrayBuffer());
      await replaceEditableSource(null);
      await store.setProject(project);
      status.value = t("status.projectOpened", { name: project.name });
      update({ detail: message("operation.refreshingMapDisplay") });
      await waitForCurrentMapDisplay(signal);
      if (closeGuide) {
        openProjectError.value = "";
        startGuideDialog.value?.close();
      }
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : t("error.projectRead");
    status.value = detail;
    if (closeGuide) openProjectError.value = detail;
  }
}

async function openProjectFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  const closeGuide = projectInputCloseGuide;
  projectInputCloseGuide = false;
  input.value = "";
  if (!file) return;
  if (file.name.toLowerCase().endsWith(".wc2map")) await importProject(file, closeGuide);
  else await importMapPackage(file, closeGuide);
}

async function importMapPackage(file: File, closeGuide = false): Promise<void> {
  if (closeGuide) openProjectError.value = "";
  try {
    await autosave.flushLatest();
    await longTasks.run({
      label: message("operation.openProject"),
      detail: message("operation.readingProject")
    }, async ({ signal, update }) => {
      if (file.size > DEFAULT_NATIVE_IMPORT_LIMITS.maxArchiveBytes) throw new Error(t("error.importTooLarge"));
      const projectName = file.name.replace(/\.zip$/i, "") || t("common.importedNativeProject");
      const result = await readNativeArchive(await file.arrayBuffer(), projectName);
      if (signal.aborted) throw abortError();
      await replaceEditableSource(null);
      await store.setProject(result.project);
      status.value = t("status.nativeImported", {
        count: result.project.maps.length,
        warnings: warningSuffix(result.warnings)
      });
      update({ detail: message("operation.refreshingMapDisplay") });
      await waitForCurrentMapDisplay(signal);
      if (closeGuide) {
        openProjectError.value = "";
        startGuideDialog.value?.close();
      }
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : t("error.editableSourceOpen");
    status.value = detail;
    if (closeGuide) openProjectError.value = detail;
  }
}

async function createBlankMap(preset: MapSizePreset, addToProject = false, textures: Partial<Record<"land" | "sea", SourceAsset>> = {}): Promise<void> {
  try {
    await autosave.flushLatest();
    if (addToProject) {
      const mapId = store.suggestMapId();
      store.addMap(mapId, t("common.mapPrefix", { id: mapId }), preset.width, preset.height);
      status.value = t("status.blankCreated", { preset: preset.label });
    } else {
      const current = store.activeMap;
      const blank = createMapDocument(current.mapId, current.name, preset.width, preset.height);
      blank.uid = current.uid;
      blank.style = { ...DEFAULT_GENERATED_MAP_STYLE };
      blank.layers = { ...current.layers };
      blank.annotationAssets = structuredClone(current.annotationAssets);
      if (current.areaTexture) blank.areaTexture = structuredClone(current.areaTexture);
      store.replaceActiveMap(blank);
      status.value = t("status.blankCreated", { preset: preset.label });
    }
    if (addToProject) store.patchMapStyle({ ...DEFAULT_GENERATED_MAP_STYLE });
    for (const [kind, asset] of Object.entries(textures)) {
      store.addTextureLibraryEntry(kind as "land" | "sea", asset, true);
    }
    await longTasks.run({
      label: message("operation.createBlankMap"),
      detail: message("operation.refreshingMapDisplay")
    }, async ({ signal }) => {
      await waitForCurrentMapDisplay(signal);
      startGuideDialog.value?.close();
    });
  } catch (error) {
    status.value = error instanceof Error ? error.message : t("error.mapDisplayTimeout");
  }
}

async function restoreAutosave(projectId: string): Promise<void> {
  try {
    await autosave.flushLatest();
    await longTasks.run({
      label: message("operation.restoreProject"),
      detail: message("operation.readingProject")
    }, async ({ signal, update }) => {
      const recovery = await autosave.loadHistoryProject(projectId);
      if (!recovery) throw new Error(t("error.autosaveMissing"));
      await replaceEditableSource(null);
      await store.setProject(recovery.project);
      update({ detail: message("operation.refreshingMapDisplay") });
      await waitForCurrentMapDisplay(signal);
      status.value = t("status.autosaveRestored", { name: recovery.project.name });
      openProjectError.value = "";
      startGuideDialog.value?.close();
    });
  } catch (error) {
    status.value = error instanceof Error ? error.message : t("error.autosaveRead");
    openProjectError.value = status.value;
    store.reportToolFailure(status.value);
  }
}

async function deleteRecentProject(projectId: string): Promise<boolean> {
  const project = recoveries.value.find((candidate) => candidate.projectId === projectId);
  try {
    await autosave.deleteHistoryProject(projectId);
    recoveries.value = recoveries.value.filter((candidate) => candidate.projectId !== projectId);
    status.value = t("status.recentProjectDeleted", { name: project?.name ?? projectId });
    return true;
  } catch (reason) {
    status.value = reason instanceof Error ? reason.message : t("error.autosaveDelete");
    return false;
  }
}

async function waitForCurrentMapDisplay(signal?: AbortSignal): Promise<void> {
  await nextTick();
  await store.waitForMapDisplayReady(store.captureMapDisplayTarget(), signal);
}

let historyRefreshId = 0;
async function refreshAutosaveHistory(openView: () => void): Promise<void> {
  if (busy.value) return;
  const requestId = ++historyRefreshId;
  openView();
  try {
    await nextTick();
    await new Promise<void>(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
    if (requestId !== historyRefreshId) return;
    await autosave.flush();
    const history = await autosave.loadHistory();
    if (requestId === historyRefreshId) recoveries.value = history;
  } catch (error) {
    status.value = error instanceof Error ? error.message : t("error.autosaveRead");
  }
}

async function returnToHome(): Promise<void> {
  openProjectError.value = "";
  await refreshAutosaveHistory(() => startGuideDialog.value?.openHome());
}

async function openProjectHistory(): Promise<void> {
  await refreshAutosaveHistory(() => startGuideDialog.value?.openRecentProjects());
}

function dismissGuide(): void {
  status.value = t("status.blankEntered");
}

async function beginNewProject(): Promise<void> {
  await autosave.flushLatest();
  openProjectError.value = "";
  await replaceEditableSource(null);
  await store.setProject(createProject());
}

async function replaceEditableSource(next: EditableMapSource | null): Promise<void> {
  const previous = editableSource.value;
  editableSource.value = next;
  editableSourceRevision = next ? store.revision : -1;
  sourceCandidate = "";
  sourceFailedFingerprint = "";
  if (previous && previous.token !== next?.token) await releaseEditableMapSource(previous.token);
}

async function pollEditableSource(): Promise<void> {
  const source = editableSource.value;
  const desktop = window.wc2Desktop;
  if (!source || sourcePollInFlight || busy.value || document.visibilityState !== "visible"
    || !desktop?.inspectEditableMapSource || !desktop.reloadEditableMapSource) return;
  sourcePollInFlight = true;
  let openedToken = "";
  let adopted = false;
  try {
    const state = await desktop.inspectEditableMapSource({ token: source.token, locale: getLocale() });
    if (editableSource.value?.token !== source.token || state.writing) return;
    if (!state.changed) { sourceCandidate = ""; sourceFailedFingerprint = ""; return; }
    if (sourceCandidate !== state.fingerprint) { sourceCandidate = state.fingerprint; return; }
    if (store.revision !== editableSourceRevision) {
      status.value = t("status.editableSourceConflict");
      return;
    }
    if (sourceFailedFingerprint === state.fingerprint) return;
    const revision = store.revision;
    const opened = await desktop.reloadEditableMapSource({ token: source.token, locale: getLocale() });
    openedToken = opened.source.token;
    if (!opened.archive) throw new Error(t("error.editableSourcePayload"));
    const loaded = await readNativeArchive(opened.archive, source.displayName);
    await autosave.flushLatest();
    if (editableSource.value?.token !== source.token || store.revision !== revision || busy.value) return;
    const activeMapId = store.project.activeMapId;
    if (loaded.project.maps.some(map => map.mapId === activeMapId)) loaded.project.activeMapId = activeMapId;
    await store.setProject(loaded.project);
    await replaceEditableSource(opened.source);
    adopted = true;
    status.value = t("status.editableSourceReloaded");
  } catch (error) {
    if (editableSource.value?.token === source.token) {
      sourceFailedFingerprint = sourceCandidate;
      status.value = error instanceof Error ? error.message : t("error.editableSourceOpen");
    }
  } finally {
    if (openedToken && !adopted) await releaseEditableMapSource(openedToken);
    sourcePollInFlight = false;
  }
}

onMounted(() => { sourcePollTimer = setInterval(() => void pollEditableSource(), 1_500); });

async function openProject(closeGuide = false): Promise<void> {
  if (busy.value) return;
  try { await autosave.flushLatest(); }
  catch (error) { store.reportToolFailure(error instanceof Error ? error.message : "当前工程保存失败。"); return; }
  openProjectError.value = "";
  if (!editableSourceAvailable) {
    projectInputCloseGuide = closeGuide;
    projectInput.value?.click();
    return;
  }
  const selectionKind = await openProjectDialog.value?.open();
  if (!selectionKind) return;
  let openedSourceToken = "";
  let adopted = false;
  try {
    await longTasks.run({
      label: message("operation.openProject"),
      detail: message("operation.readingProject")
    }, async ({ signal, update }) => {
      const selected = await chooseOpenMapProject(selectionKind);
      if (selected?.mode === "editable-source") openedSourceToken = selected.source.token;
      if (!selected) return;
      if (signal.aborted) throw abortError();

      if (selected.mode === "project") {
        if (!selected.archive) throw new Error(t("error.editableSourcePayload"));
        if (selected.archive.byteLength > PROJECT_ARCHIVE_LIMITS.maxArchiveBytes) {
          throw new Error(t("error.projectTooLarge"));
        }
        const project = await readProjectArchive(selected.archive);
        await replaceEditableSource(null);
        await store.setProject(project);
        status.value = t("status.projectOpened", { name: project.name });
      } else {
        const displayName = selected.source.displayName;
        const sourceName = displayName.replace(/\.(?:wc2map|zip)$/i, "") || t("common.importedNativeProject");
        const input = selected.archive ?? selected.files;
        if (!input) throw new Error(t("error.editableSourcePayload"));
        const result = Array.isArray(input)
          ? await initializeNativeImportRoundtrip(await readNativeFileSet(input, sourceName))
          : await readNativeArchive(input, sourceName);
        if (selected.source.kind === "game-project") {
          const unsupportedGridMap = result.project.maps.find((map) => map.gridSize !== 8);
          if (unsupportedGridMap) {
            throw new Error(t("error.editableGameGridUnsupported", {
              id: unsupportedGridMap.mapId,
              grid: unsupportedGridMap.gridSize
            }));
          }
        }
        if (signal.aborted) throw abortError();
        await store.setProject(result.project);
        selected.source.mapIds = result.project.maps.map((map) => map.mapId);
        await replaceEditableSource(selected.source);
        adopted = true;
        status.value = t("status.editableSourceOpened", {
          name: selected.source.displayName,
          count: result.project.maps.length,
          warnings: warningSuffix(result.warnings)
        });
      }

      update({ detail: message("operation.refreshingMapDisplay") });
      await waitForCurrentMapDisplay(signal);
      openProjectError.value = "";
      if (closeGuide) startGuideDialog.value?.close();
    });
  } catch (error) {
    if (openedSourceToken && !adopted) {
      await releaseEditableMapSource(openedSourceToken);
    }
    const detail = error instanceof Error ? error.message : t("error.editableSourceOpen");
    status.value = detail;
    if (closeGuide) openProjectError.value = detail;
  }
}

async function overwriteEditableSource(): Promise<void> {
  try { await store.waitForMapTransform(); }
  catch { return; }
  const source = editableSource.value;
  if (!source || busy.value) return;
  const summary = {
    mapCount: store.project.maps.length,
    areaCount: store.project.maps.reduce((count, map) => count + Object.keys(map.areas).length, 0)
  };
  if (!await editableMapOverwriteDialog.value?.open(source, summary)) return;
  const writtenRevision = store.revision;

  try {
    const result = await longTasks.run({
      label: message("operation.prepareSourceWrite"),
      detail: message("operation.preparingMap"),
      percent: 0,
      cancellable: true
    }, async ({ signal, update }) => {
      let renderingReleased = false;
      const releaseRendering = (): void => {
        if (renderingReleased) return;
        requestRenderMemoryRelease();
        renderingReleased = true;
      };
      try {
        const memory = await readExportMemory();
        if (!memory || memory.systemFreeBytes < exportMemoryBudget(memory).recoveryFreeBytes) releaseRendering();
        await nextTick();
        return await writeEditableMapSource(writeChunk => createNativePackage(store.project, {
          signal, writeChunk, onMemoryPressure: releaseRendering,
          onProgress: (progress) => update({ detail: progress.message, percent: progress.percent })
        }), source.token, signal, () => update({
          label: message("operation.writeSource"),
          detail: message(source.kind === "game-project" ? "operation.writingGameProject" : "operation.overwritingPackage"),
          cancellable: false
        }));
      } finally {
        if (renderingReleased) requestRenderMemoryRestore();
      }
    });
    editableSource.value = {
      ...source,
      filePath: result.filePath,
      mapIds: [...result.mapIds]
    };
    editableSourceRevision = writtenRevision;
    sourceCandidate = "";
    sourceFailedFingerprint = "";
    status.value = t(source.kind === "game-project"
      ? "status.gameProjectWritten"
      : "status.mapPackageOverwritten", {
      count: result.mapIds.length,
      path: result.backupPath
    });
    await nextTick();
    await editableMapWriteResultDialog.value?.open(result);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      status.value = t("status.sourceWriteCanceled");
    } else {
      status.value = error instanceof Error ? error.message : t("error.editableSourceWrite");
    }
  }
}


onMounted(async () => {
  try {
    const info = await window.wc2Desktop?.getAppInfo?.();
    if (info) {
      appVersion.value = info.semanticVersion;
      installationId.value = String(info.installationId || "desktop").slice(0, 64);
    }
  } catch {
    installationId.value = "desktop";
  }
  await nextTick();
  startGuideDialog.value?.open();
  recoveries.value = await autosave.loadHistory();
});

async function saveCurrentProject(): Promise<void> {
  let target: SaveTarget | null = null;
  try {
    await autosave.prepareForSave();
    target = await chooseProjectSaveTarget(store.project);
    if (!target) {
      status.value = t("status.projectSaveCanceled");
      return;
    }
    const selectedTarget = target;
    await longTasks.run({
      label: message("operation.saveProject"),
      detail: message("operation.writingProject")
    }, async () => {
      requestRenderMemoryRelease();
      await nextTick();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      try {
        await saveProject(store.project, selectedTarget);
        status.value = t("status.projectSaved");
      } finally {
        requestRenderMemoryRestore();
      }
    });
  } catch (error) {
    status.value = error instanceof Error ? error.message : t("error.projectSave");
  } finally {
    if (target) await discardSaveTarget(target);
  }
}

async function upgradeCurrentProject(selectedOriginal?: MapProject): Promise<void> {
  if (busy.value || compatibilityRequestPending.value) return;
  compatibilityRequestPending.value = true;
  const started = performance.now();
  try {
    await autosave.prepareForSave();
    const changed = await store.upgradeProjectCompatibility(selectedOriginal);
    artworkRecoveryProject.value = null;
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    status.value = changed
      ? `无损升级完成，用时 ${seconds} 秒；已修复可确认的兼容问题，原件已备份，地图属性已保留，可撤销。`
      : '当前工程已符合最新地图兼容规则，无需重复转换。';
  } catch (error) {
    if (error instanceof NativeArtworkRecoveryRequiredError) artworkRecoveryProject.value = store.project.id;
    store.reportToolFailure(error instanceof Error ? error.message : '地图升级未完成，原地图和草稿已保留。');
  } finally {
    compatibilityRequestPending.value = false;
  }
}

async function recoverArtworkFromOriginal(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement, file = input.files?.[0];
  input.value = '';
  if (!file || busy.value || compatibilityRequestPending.value || artworkRecoveryProject.value !== store.project.id) return;
  const project = store.project, revision = store.revision;
  try {
    if (file.size > PROJECT_ARCHIVE_LIMITS.maxArchiveBytes) throw new Error(t('error.projectTooLarge'));
    const original = await readProjectArchive(await file.arrayBuffer());
    if (store.project !== project || store.revision !== revision) throw new Error('读取原件期间地图已有修改，请重新选择原件；最新草稿已保留。');
    await upgradeCurrentProject(original);
  } catch (error) {
    store.reportToolFailure(error instanceof Error ? error.message : '原件读取失败，当前地图已保留。');
  }
}

async function exportNativeArchive(spec: NativeArchiveExportSpec): Promise<void> {
  let target: SaveTarget | null = null;
  let result: ExportResultPayload | null = null;
  try {
    const beijingTime = new Date(Date.now() + 8 * 60 * 60 * 1000);
    const timestamp = beijingTime.toISOString().replace("T", "_").replace(/[:.]/g, "-").replace("Z", "");
    const fileName = spec.fileName.replace(/\.zip$/i, `-${timestamp}.zip`);
    target = await chooseSaveTarget(fileName, spec.title, ["zip"]);
    if (!target) {
      status.value = t("status.packageCanceled");
      return;
    }
    const selectedTarget = target;
    const savedFile = await longTasks.run({
      label: spec.operationLabel,
      detail: spec.operationDetail,
      percent: 0,
      cancellable: true
    }, async ({ signal, update }) => {
      let renderingReleased = false;
      const releaseRendering = (): void => {
        if (renderingReleased) return;
        requestRenderMemoryRelease();
        renderingReleased = true;
      };
      try {
        const memory = await readExportMemory();
        if (!memory || memory.systemFreeBytes < exportMemoryBudget(memory).recoveryFreeBytes) releaseRendering();
        await nextTick();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        if (signal.aborted) throw abortError();
        
        
        await autosave.prepareForSave();
        if (signal.aborted) throw abortError();
        const savedResult = await writeGeneratedSaveTarget(selectedTarget, writeChunk => spec.create({
          signal,
          onMemoryPressure: releaseRendering,
          ...(writeChunk ? { writeChunk } : {}),
          onProgress: (progress) => update({
            detail: progress.message,
            percent: progress.percent
          })
        }), signal);
        status.value = spec.successStatus;
        return savedResult;
      } finally {
        if (renderingReleased) requestRenderMemoryRestore();
      }
    });
    result = {
      kind: spec.kind,
      status: "success",
      filePath: savedFile.filePath,
      revealToken: savedFile.revealToken
    };
  } catch (error) {
    if (error && typeof error === "object" && "name" in error && error.name === "AbortError") status.value = t("status.packageCanceled");
    else {
      const failureMessage = error instanceof Error ? error.message : t("error.packageExport");
      status.value = failureMessage;
      store.propertyTab = "topology";
      result = { kind: spec.kind, status: "failure", message: failureMessage };
    }
  } finally {
    if (target) await discardSaveTarget(target);
  }
  if (result) {
    await nextTick();
    await exportResultDialog.value?.open(result);
  }
}

function safeExportStem(value: string, fallback: string): string {
  const stem = value
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "")
    .slice(0, 120);
  if (!stem) return fallback;
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem) ? `map-${stem}` : stem;
}

async function exportPackage(): Promise<void> {
  try { await store.waitForMapTransform(); }
  catch { return; }
  const selectedMapIds = await mapExportSelectionDialog.value?.open();
  if (!selectedMapIds?.length) return;
  const backgroundTextureSize = mapExportSelectionDialog.value!.textureSize;
  const project = store.project;
  const selected = new Set(selectedMapIds);
  const maps = project.maps.filter((map) => selected.has(map.mapId));
  if (maps.length === 0) return;
  const exportProject = {
    ...project,
    activeMapId: maps.some((map) => map.mapId === project.activeMapId)
      ? project.activeMapId
      : maps[0]!.mapId,
    maps
  };
  await exportNativeArchive({
    kind: "native-package",
    fileName: `${safeExportStem(project.name, "wc2-maps")}.zip`,
    title: t("desktop.mapPackage"),
    operationLabel: message("operation.exportPackage"),
    operationDetail: message("operation.preparingMap"),
    successStatus: t("status.packageExported"),
    create: (options) => createNativePackage(exportProject, {
      ...options, ...(backgroundTextureSize === "source" ? {} : { backgroundTextureSize })
    })
  });
}

async function exportCurrentMapResources(): Promise<void> {
  try { await store.waitForMapTransform(); }
  catch { return; }
  const project = store.project;
  const map = store.activeMap;
  const selected = await mapExportSelectionDialog.value?.open(map.mapId);
  if (!selected?.length) return;
  const backgroundTextureSize = mapExportSelectionDialog.value!.textureSize;
  await exportNativeArchive({
    kind: "map-resource",
    fileName: `${safeExportStem(map.name, `map-${map.mapId}`)}-map-${map.mapId}-resources.zip`,
    title: t("desktop.mapResourcePackage"),
    operationLabel: message("operation.exportMapResources"),
    operationDetail: message("operation.preparingMapResources"),
    successStatus: t("status.mapResourcesExported", { id: map.mapId }),
    create: (options) => createNativeMapResourcePackage(project, map.mapId, {
      ...options, ...(backgroundTextureSize === "source" ? {} : { backgroundTextureSize })
    })
  });
}

async function generateLineworkAreas(): Promise<void> {
  const layer = store.activeVisualLayer;
  if (layer?.kind !== "linework" || layer.strokes.length === 0) {
    status.value = t("error.lineworkGenerationEmpty");
    return;
  }
  const map = store.activeMap;
  const mapRevision = store.revision;
  const geometryRevision = store.geometryRevision;
  const client = new LineworkGenerationWorkerClient();
  try {
    await longTasks.run({
      label: message("operation.generateFromLinework"),
      detail: message("operation.preparingLinework"),
      percent: 0,
      cancellable: true
    }, async ({ signal, update }) => {
      const cancel = (): void => client.cancel();
      signal.addEventListener("abort", cancel, { once: true });
      try {
        const result = await client.request(
          map,
          mapRevision,
          geometryRevision,
          layer,
          (completed, total) => update({
            detail: message("operation.generatingLineworkAreas", { current: completed, total }),
            percent: total > 0 ? completed / total * 100 : 100
          })
        );
        if (signal.aborted) throw abortError();
        store.applyLineworkGeneration(result);
      } finally {
        signal.removeEventListener("abort", cancel);
      }
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") status.value = t("status.lineworkGenerationCanceled");
    else status.value = error instanceof Error ? error.message : t("error.workerLineworkGenerationThread");
  } finally {
    client.dispose();
  }
}

function abortError(): Error {
  const error = new Error(t("error.operationCanceled"));
  error.name = "AbortError";
  return error;
}
</script>

<template>
  <div class="app-shell" :inert="busy" :aria-busy="busy">
    <div class="app-titlebar">
      <div class="app-brand">
        <img :src="appLogoUrl" :alt="t('app.officialName')" />
        <span class="app-brand-copy">
          <strong>{{ t('app.brandTitle') }}</strong>
          <small>{{ t('app.englishSubtitle') }}</small>
        </span>
        <AppVersionBadge :version="appVersion" />
      </div>
      <input
        class="project-name-input"
        :aria-label="t('sidebar.projectName')"
        :value="store.project.name"
        @change="store.setProjectName(($event.target as HTMLInputElement).value)"
        @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
      />
    </div>
    <EditorToolbar
      @resize-map="mapGeometryControls?.openResize()"
      :busy="busy"
      :source-bound="editableSource !== null"
      :upgrade-busy="compatibilityRequestPending"
      @home="returnToHome"
      @history="openProjectHistory"
      @open="openProject()"
      @save="saveCurrentProject"
      @upgrade-project="upgradeCurrentProject"
      @overwrite-source="overwriteEditableSource"
      @replace-map="imageImportDialog?.open()"
      @export-native="exportPackage"
      @generate-linework="generateLineworkAreas"
    >
      <template #preferences>
        <AppPreferences @status="status = $event" />
      </template>
    </EditorToolbar>
    <div :class="['workspace', { 'left-closed': !leftPanelOpen, 'right-closed': !rightPanelOpen }]" :style="workspaceStyle">
      <MapSidebar
        v-if="leftPanelOpen"
        @create="startGuideDialog?.open('add')"
        @remove="mapRemovalDialog?.open($event)"
      />
      <SidebarResizeHandle
        v-if="leftPanelOpen"
        v-model="leftSidebarWidth"
        side="left"
        :min="210"
        :max="420"
        :default-value="248"
        :label="t('sidebar.resizeLeft')"
      />
      <main class="canvas-workspace">
        <MapCanvas />
        <MapGeometryControls ref="mapGeometryControls" />
        <div id="map-tool-rail-target" class="map-tool-rail-target" />
      </main>
      <SidebarResizeHandle
        v-if="rightPanelOpen"
        v-model="rightSidebarWidth"
        side="right"
        :min="300"
        :max="540"
        :default-value="360"
        :label="t('sidebar.resizeRight')"
      />
      <PropertiesPanel v-if="rightPanelOpen" />
    </div>
    <footer class="statusbar">
      <span class="status-message" aria-live="polite">{{ status }}</span>
      <button v-if="artworkRecoveryProject === store.project.id" type="button" :disabled="busy || compatibilityRequestPending"
        @click="artworkOriginalInput?.click()">选择原件修复</button>
      <span :class="['autosave-status', { error: autosave.error.value }]" aria-live="polite">{{ autosave.label.value }}</span>
      <span class="map-id-status">{{ t('common.map') }} {{ activeMap.mapId }}</span>
      <span class="map-size-status">{{ activeMap.width }} × {{ activeMap.height }}</span>
      <span class="area-count-status">{{ t('common.areaCount', { count: areaCount }) }}</span>
      <span class="selection-count-status">{{ t('common.selectedCount', { count: store.selection.length }) }}</span>
      <span v-if="memorySupported" class="memory-status" :title="memoryTitle" :aria-label="memoryTitle"><MemoryStick :size="13" aria-hidden="true" />{{ t('status.memoryUsage', { value: memoryValue }) }}</span>
    </footer>
    <input
      ref="projectInput"
      class="visually-hidden"
      type="file"
      accept=".wc2map,.zip"
      @change="openProjectFile"
      @cancel="projectInputCloseGuide = false"
    />
    <ImageImportDialog ref="imageImportDialog" />
    <input ref="artworkOriginalInput" class="visually-hidden" type="file" accept=".wc2map"
      aria-label="选择同一地图工程的修改前原件" @change="recoverArtworkFromOriginal" />
    <StartGuideDialog
      ref="startGuideDialog"
      :busy="busy"
      :open-error="openProjectError"
      :app-version="appVersion"
      :disclaimer-scope="disclaimerScope"
      :recoveries="recoveries"
      :delete-project="deleteRecentProject"
      @dismiss="dismissGuide"
      :prepare-new-project="beginNewProject"
      @create-blank="createBlankMap"
      @open-project="openProject(true)"
      @recover="restoreAutosave"
    />
  </div>
  <AreaRemovalDialog ref="areaRemovalDialog" />
  <MapRemovalDialog ref="mapRemovalDialog" />
  <MapExportSelectionDialog ref="mapExportSelectionDialog" />
  <OpenProjectDialog ref="openProjectDialog" />
  <EditableMapOverwriteDialog ref="editableMapOverwriteDialog" />
  <EditableMapWriteResultDialog ref="editableMapWriteResultDialog" />
  <ExportResultDialog ref="exportResultDialog" />
  <LongTaskOverlay />
</template>
