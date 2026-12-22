<script setup lang="ts">
import { computed, nextTick, ref, watch, type ComponentPublicInstance } from "vue";
import { ChevronLeft, ChevronRight, Clock3, FolderClock, Map, Trash2, TriangleAlert, X } from "@lucide/vue";
import type { ProjectAutosaveSummary } from "@/services/project-autosave";
import { useI18n } from "@/composables/use-i18n";

const PAGE_SIZE = 6;

const props = defineProps<{
  projects: readonly ProjectAutosaveSummary[];
  busy?: boolean | undefined;
  deleteProject?: ((projectId: string) => Promise<boolean>) | undefined;
}>();
const emit = defineEmits<{ recover: [projectId: string] }>();
const { dateTime, t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const firstProject = ref<HTMLButtonElement | null>(null);
const deleteDialog = ref<HTMLDialogElement | null>(null);
const cancelDeleteButton = ref<HTMLButtonElement | null>(null);
const page = ref(1);
const pendingDeleteId = ref<string | null>(null);
const deletingProjectId = ref<string | null>(null);
const deleteError = ref<string | null>(null);
const totalPages = computed(() => Math.max(1, Math.ceil(props.projects.length / PAGE_SIZE)));
const pageProjects = computed(() => {
  const start = (page.value - 1) * PAGE_SIZE;
  return props.projects.slice(start, start + PAGE_SIZE);
});
const pendingDeleteProject = computed(() => (
  props.projects.find((project) => project.projectId === pendingDeleteId.value) ?? null
));
const operationBusy = computed(() => Boolean(props.busy) || deletingProjectId.value !== null);

watch(pendingDeleteProject, (project) => {
  if (project) {
    if (!deleteDialog.value?.open) deleteDialog.value?.showModal();
    cancelDeleteButton.value?.focus();
  } else {
    deleteDialog.value?.close();
  }
}, { flush: "post" });

function focusFirstProject(): void {
  firstProject.value?.focus();
}

watch(() => props.projects.map((project) => project.projectId).join("\u0000"), () => {
  page.value = Math.min(page.value, totalPages.value);
  if (pendingDeleteId.value && !pendingDeleteProject.value) pendingDeleteId.value = null;
});

function open(): void {
  page.value = 1;
  pendingDeleteId.value = null;
  deletingProjectId.value = null;
  deleteError.value = null;
  if (!dialog.value?.open) dialog.value?.showModal();
  void nextTick(() => firstProject.value?.focus());
}

function close(): void {
  if (operationBusy.value) return;
  pendingDeleteId.value = null;
  deleteError.value = null;
  dialog.value?.close();
}

function recover(projectId: string): void {
  if (operationBusy.value) return;
  close();
  emit("recover", projectId);
}

async function goToPage(nextPage: number): Promise<void> {
  if (operationBusy.value) return;
  page.value = Math.max(1, Math.min(totalPages.value, nextPage));
  pendingDeleteId.value = null;
  deleteError.value = null;
  firstProject.value = null;
  await nextTick();
  focusFirstProject();
}

function requestDelete(projectId: string): void {
  if (operationBusy.value) return;
  pendingDeleteId.value = projectId;
  deleteError.value = null;
}

function cancelDelete(): void {
  if (operationBusy.value) return;
  pendingDeleteId.value = null;
  deleteError.value = null;
}

async function confirmDelete(): Promise<void> {
  const project = pendingDeleteProject.value;
  if (!project || !props.deleteProject || operationBusy.value) return;
  deletingProjectId.value = project.projectId;
  deleteError.value = null;
  let deleted = false;
  try {
    deleted = await props.deleteProject(project.projectId);
    if (deleted) pendingDeleteId.value = null;
    else deleteError.value = t("error.autosaveDelete");
  } catch (reason) {
    deleteError.value = reason instanceof Error ? reason.message : t("error.autosaveDelete");
  } finally {
    deletingProjectId.value = null;
  }
  if (deleted) {
    await nextTick();
    focusFirstProject();
  }
}

function savedAt(value: string): string {
  return dateTime(value, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
}

function captureFirstProject(element: Element | ComponentPublicInstance | null, index: number): void {
  if (index !== 0) return;
  firstProject.value = element instanceof HTMLButtonElement ? element : null;
}

defineExpose({ open });
</script>

<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="editor-dialog recent-projects-dialog"
      aria-labelledby="recent-projects-title"
      @cancel.prevent="close"
    >
      <section class="dialog-panel recent-projects-panel">
        <header class="dialog-header">
          <div>
            <span class="eyebrow"><FolderClock :size="13" />{{ t('startHome.allProjectsEyebrow') }}</span>
            <h2 id="recent-projects-title">{{ t('startHome.allProjects') }}</h2>
          </div>
          <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" :disabled="operationBusy" @click="close"><X :size="18" /></button>
        </header>

        <div v-if="projects.length" class="recent-projects-list">
          <article
            v-for="(project, index) in pageProjects"
            :key="project.projectId"
            :class="['recent-projects-entry', { deleting: deletingProjectId === project.projectId }]"
          >
            <button
              :ref="(element) => captureFirstProject(element, index)"
              class="recent-projects-open"
              type="button"
              :disabled="operationBusy"
              @click="recover(project.projectId)"
            >
              <span class="recent-projects-entry-mark"><FolderClock :size="18" /></span>
              <span class="recent-projects-entry-copy">
                <strong>{{ project.name }}</strong>
                <small><Clock3 :size="12" />{{ savedAt(project.savedAt) }}</small>
              </span>
              <span class="recent-projects-map-count"><Map :size="13" />{{ t('startHome.mapCount', { count: project.mapCount }) }}</span>
            </button>
            <button
              v-if="props.deleteProject"
              class="recent-projects-delete icon-button danger"
              type="button"
              :title="t('startHome.deleteProject', { name: project.name })"
              :aria-label="t('startHome.deleteProject', { name: project.name })"
              :disabled="operationBusy"
              @click="requestDelete(project.projectId)"
            ><Trash2 :size="16" /></button>
          </article>
        </div>
        <div v-else class="recent-projects-empty">
          <FolderClock :size="24" />
          <span><strong>{{ t('startHome.emptyTitle') }}</strong><small>{{ t('startHome.emptyDetail') }}</small></span>
        </div>

        <Teleport to="body">
        <dialog ref="deleteDialog" class="editor-dialog" aria-labelledby="recent-projects-delete-title" aria-describedby="recent-projects-delete-warning" @cancel.prevent="cancelDelete">
        <section v-if="pendingDeleteProject" class="dialog-panel recent-projects-delete-confirmation">
          <div class="recent-projects-delete-copy">
            <TriangleAlert :size="18" aria-hidden="true" />
            <span>
              <strong id="recent-projects-delete-title">{{ t('startHome.deleteProjectConfirm', { name: pendingDeleteProject.name }) }}</strong>
              <small id="recent-projects-delete-warning">{{ t('startHome.deleteProjectWarning') }}</small>
            </span>
          </div>
          <div class="recent-projects-delete-actions">
            <button ref="cancelDeleteButton" class="command-button" type="button" autofocus :disabled="operationBusy" @click="cancelDelete">{{ t('common.cancel') }}</button>
            <button class="command-button recent-projects-confirm-delete" type="button" :disabled="operationBusy" @click="confirmDelete">
              <Trash2 :size="15" />{{ t('startHome.confirmDeleteProject') }}
            </button>
          </div>
          <p v-if="deleteError" class="recent-projects-delete-error" role="alert">{{ deleteError }}</p>
        </section>
        </dialog>
        </Teleport>

        <nav v-if="projects.length > PAGE_SIZE" class="recent-projects-pagination" :aria-label="t('startHome.paginationLabel')">
          <button class="icon-button" type="button" :title="t('startHome.previousPage')" :aria-label="t('startHome.previousPage')" :disabled="operationBusy || page <= 1" @click="goToPage(page - 1)"><ChevronLeft :size="17" /></button>
          <span aria-live="polite">{{ t('startHome.pageStatus', { current: page, total: totalPages }) }}</span>
          <button class="icon-button" type="button" :title="t('startHome.nextPage')" :aria-label="t('startHome.nextPage')" :disabled="operationBusy || page >= totalPages" @click="goToPage(page + 1)"><ChevronRight :size="17" /></button>
        </nav>
      </section>
    </dialog>
  </Teleport>
</template>
