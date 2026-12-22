<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from "vue";
import { ArrowRight, Check, FilePlus2, FolderOpen, History, ImagePlus, Languages, Moon, ShieldAlert, Sun } from "@lucide/vue";
import { DEFAULT_MAP_SIZE_PRESET_ID, type MapSizePresetId, type MapSizePreset, type SourceAsset } from "@wc2/domain";
import appLogoUrl from "@/assets/app-logo.svg";
import AppVersionBadge from "@/components/AppVersionBadge.vue";
import ImageImportDialog from "@/components/dialogs/ImageImportDialog.vue";
import RecentProjectsDialog from "@/components/dialogs/RecentProjectsDialog.vue";
import { useI18n } from "@/composables/use-i18n";
import { usePreferences } from "@/composables/use-preferences";
import type { ProjectAutosaveSummary } from "@/services/project-autosave";

type StartupMode = "smart" | "blank";
type GuidePurpose = "startup" | "add";
type GuideView = "disclaimer" | "home" | "create";

const DISCLAIMER_WAIT_SECONDS = 5;
const DISCLAIMER_REMEMBER_MS = 30 * 24 * 60 * 60 * 1000;
const DISCLAIMER_ACCEPTANCE_KEY = "wc2-map-editor:disclaimer-acceptance";

interface ImageImportApi {
  open(file?: File, presetId?: MapSizePresetId): void;
}

interface RecentProjectsApi {
  open(): void;
}

const props = defineProps<{
  appVersion: string;
  disclaimerScope?: string;
  busy?: boolean;
  openError?: string;
  recoveries: readonly ProjectAutosaveSummary[];
  prepareNewProject: () => Promise<void>;
  deleteProject?: (projectId: string) => Promise<boolean>;
}>();
const { t, dateTime } = useI18n();
const { locale, theme, toggleLocale, toggleTheme } = usePreferences();
const emit = defineEmits<{
  dismiss: [];
  createBlank: [preset: MapSizePreset, addToProject: boolean, textures: Partial<Record<"land" | "sea", SourceAsset>>];
  openProject: [];
  recover: [projectId: string];
}>();
const dialog = ref<HTMLDialogElement | null>(null);
const imageImport = ref<ImageImportApi | null>(null);
const newProjectOption = ref<HTMLButtonElement | null>(null);
const disclaimerTitle = ref<HTMLElement | null>(null);
const recentProjectsDialog = ref<RecentProjectsApi | null>(null);
const disclaimerAccepted = ref(false);
const rememberDisclaimer = ref(false);
const disclaimerCountdown = ref(DISCLAIMER_WAIT_SECONDS);
const startupMode = ref<StartupMode>("smart");
const purpose = ref<GuidePurpose>("startup");
const view = ref<GuideView>("disclaimer");
const returnedHome = ref(false);
const preparingCreation = ref(false);
const addMode = computed(() => purpose.value === "add");
const recentRecoveries = computed(() => props.recoveries.slice(0, 3));
const canAcceptDisclaimer = computed(() => disclaimerAccepted.value && disclaimerCountdown.value === 0);
let disclaimerTimer: number | null = null;

function clearDisclaimerCountdown(): void {
  if (disclaimerTimer !== null) window.clearInterval(disclaimerTimer);
  disclaimerTimer = null;
}

function startDisclaimerCountdown(): void {
  clearDisclaimerCountdown();
  disclaimerCountdown.value = DISCLAIMER_WAIT_SECONDS;
  disclaimerTimer = window.setInterval(() => {
    disclaimerCountdown.value = Math.max(0, disclaimerCountdown.value - 1);
    if (disclaimerCountdown.value === 0) clearDisclaimerCountdown();
  }, 1000);
}

function disclaimerAcceptanceScope(): string {
  return props.disclaimerScope?.trim() || `${props.appVersion}:web`;
}

function disclaimerPreviouslyAccepted(): boolean {
  try {
    const raw = window.localStorage.getItem(DISCLAIMER_ACCEPTANCE_KEY);
    if (!raw) return false;
    const record = JSON.parse(raw) as { scope?: unknown; expiresAt?: unknown };
    return record.scope === disclaimerAcceptanceScope()
      && typeof record.expiresAt === "number" && Number.isFinite(record.expiresAt)
      && record.expiresAt > Date.now();
  } catch {
    return false;
  }
}

function rememberDisclaimerAcceptance(): void {
  try {
    if (!rememberDisclaimer.value) {
      window.localStorage.removeItem(DISCLAIMER_ACCEPTANCE_KEY);
      return;
    }
    window.localStorage.setItem(DISCLAIMER_ACCEPTANCE_KEY, JSON.stringify({
      scope: disclaimerAcceptanceScope(),
      acceptedAt: new Date().toISOString(),
      expiresAt: Date.now() + DISCLAIMER_REMEMBER_MS
    }));
  } catch {
    
  }
}

function open(nextPurpose: GuidePurpose = "startup"): void {
  clearDisclaimerCountdown();
  purpose.value = nextPurpose;
  startupMode.value = "smart";
  disclaimerAccepted.value = false;
  rememberDisclaimer.value = false;
  view.value = nextPurpose === "startup"
    ? disclaimerPreviouslyAccepted() ? "home" : "disclaimer"
    : "create";
  returnedHome.value = false;
  if (view.value === "disclaimer") startDisclaimerCountdown();
  if (!dialog.value?.open) dialog.value?.showModal();
  void nextTick(() => {
    if (view.value === "create") imageImport.value?.open(undefined, DEFAULT_MAP_SIZE_PRESET_ID);
    else if (view.value === "disclaimer") disclaimerTitle.value?.focus({ preventScroll: true });
    else newProjectOption.value?.focus();
  });
}

function openHome(): void {
  clearDisclaimerCountdown();
  purpose.value = "startup";
  startupMode.value = "smart";
  view.value = "home";
  returnedHome.value = true;
  if (!dialog.value?.open) dialog.value?.showModal();
  void nextTick(() => newProjectOption.value?.focus());
}

function openRecentProjects(): void {
  void nextTick(() => recentProjectsDialog.value?.open());
}

function close(): void {
  clearDisclaimerCountdown();
  dialog.value?.close();
}

function beginCreate(): void {
  if (props.busy) return;
  startupMode.value = "smart";
  view.value = "create";
  void nextTick(() => imageImport.value?.open(undefined, DEFAULT_MAP_SIZE_PRESET_ID));
}

async function prepareCreation(): Promise<void> {
  if (!returnedHome.value) return;
  preparingCreation.value = true;
  try {
    await props.prepareNewProject();
    returnedHome.value = false;
  } finally {
    preparingCreation.value = false;
  }
}

function acceptDisclaimer(): void {
  if (!canAcceptDisclaimer.value) return;
  rememberDisclaimerAcceptance();
  clearDisclaimerCountdown();
  view.value = "home";
  void nextTick(() => newProjectOption.value?.focus());
}

function leaveCreate(): void {
  if (props.busy || preparingCreation.value) return;
  if (addMode.value) {
    dismiss();
    return;
  }
  view.value = "home";
  void nextTick(() => newProjectOption.value?.focus());
}

function createBlank(preset: MapSizePreset, textures: Partial<Record<"land" | "sea", SourceAsset>>): void {
  if (props.busy) return;
  emit("createBlank", preset, addMode.value, textures);
}

function dismiss(): void {
  if (props.busy || preparingCreation.value) return;
  const wasStartup = purpose.value === "startup";
  close();
  if (wasStartup) emit("dismiss");
}

function handleDialogCancel(): void {
  if (view.value === "disclaimer" || view.value === "home") return;
  if (view.value === "create" && !addMode.value) leaveCreate();
  else dismiss();
}

function recoveryTime(savedAt: string): string {
  return dateTime(savedAt, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

onBeforeUnmount(clearDisclaimerCountdown);

defineExpose({ close, open, openHome, openRecentProjects });
</script>

<template>
  <dialog ref="dialog" class="editor-dialog start-guide-dialog" @cancel.self.prevent="handleDialogCancel">
    <div
      v-if="!addMode && view !== 'create'"
      :class="['start-home-utility', { 'disclaimer-utility': view === 'disclaimer' }]"
      role="group"
      :aria-label="t('startHome.utilities')"
    >
      <button
        class="start-home-icon-button"
        type="button"
        :title="t(theme === 'dark' ? 'preferences.switchToLight' : 'preferences.switchToDark')"
        :aria-label="t(theme === 'dark' ? 'preferences.switchToLight' : 'preferences.switchToDark')"
        @click="toggleTheme"
      >
        <Sun v-if="theme === 'dark'" :size="18" />
        <Moon v-else :size="18" />
      </button>
      <button
        class="start-home-icon-button start-home-language"
        type="button"
        :title="t(locale === 'zh-CN' ? 'preferences.switchToEnglish' : 'preferences.switchToChinese')"
        :aria-label="t(locale === 'zh-CN' ? 'preferences.switchToEnglish' : 'preferences.switchToChinese')"
        @click="toggleLocale"
      >
        <Languages :size="17" />
        <span>{{ locale === 'zh-CN' ? 'EN' : t('common.locale.shortZh') }}</span>
      </button>
    </div>

    <section v-if="view === 'disclaimer' && !addMode" class="start-disclaimer-view" aria-labelledby="start-disclaimer-title">
      <form class="start-disclaimer-panel" @submit.prevent="acceptDisclaimer">
        <header class="start-disclaimer-header">
          <span class="start-disclaimer-warning-icon" aria-hidden="true"><ShieldAlert :size="28" /></span>
          <h1 id="start-disclaimer-title" ref="disclaimerTitle" tabindex="-1">{{ t('disclaimer.title') }}</h1>
        </header>

        <div class="start-disclaimer-content" tabindex="0" :aria-label="t('disclaimer.documentLabel')">
          <section class="disclaimer-legal-section disclaimer-important-notice" aria-labelledby="disclaimer-important-title">
            <p><strong id="disclaimer-important-title" class="disclaimer-important-label">{{ t('disclaimer.importantTitle') }}</strong> {{ t('disclaimer.importantLead') }} <strong class="disclaimer-danger-emphasis">{{ t('disclaimer.importantAgreement') }}</strong></p>
          </section>

          <section class="disclaimer-legal-section" aria-labelledby="disclaimer-identity-title">
            <header class="disclaimer-legal-heading">
              <h2 id="disclaimer-identity-title">{{ t('disclaimer.identityTitle') }}</h2>
            </header>
            <ol>
              <li>{{ t('disclaimer.identity1') }}</li>
              <li>{{ t('disclaimer.identity2') }}</li>
            </ol>
          </section>

          <section class="disclaimer-legal-section" aria-labelledby="disclaimer-risk-title">
            <header class="disclaimer-legal-heading">
              <h2 id="disclaimer-risk-title">{{ t('disclaimer.riskTitle') }}</h2>
            </header>
            <ol>
              <li>{{ t('disclaimer.risk1Prefix') }}<strong class="disclaimer-danger-emphasis">{{ t('disclaimer.risk1Strong') }}</strong>{{ t('disclaimer.risk1Suffix') }}</li>
              <li>{{ t('disclaimer.risk2Prefix') }}<strong class="disclaimer-danger-emphasis">{{ t('disclaimer.risk2Examples') }}</strong>{{ t('disclaimer.risk2Suffix') }}</li>
              <li>{{ t('disclaimer.risk3Prefix') }}<strong class="disclaimer-danger-emphasis">{{ t('disclaimer.risk3Backup') }}</strong>{{ t('disclaimer.risk3Suffix') }}</li>
            </ol>
          </section>

          <section class="disclaimer-legal-section" aria-labelledby="disclaimer-conduct-title">
            <header class="disclaimer-legal-heading">
              <h2 id="disclaimer-conduct-title">{{ t('disclaimer.conductTitle') }}</h2>
            </header>
            <ol>
              <li>{{ t('disclaimer.conduct1Prefix') }}<strong class="disclaimer-danger-emphasis">{{ t('disclaimer.conduct1Strong') }}</strong>{{ t('disclaimer.conduct1Suffix') }}</li>
              <li>
                {{ t('disclaimer.conduct2') }}
                <ul>
                  <li>{{ t('disclaimer.prohibited1') }}</li>
                  <li>{{ t('disclaimer.prohibited2') }}</li>
                  <li>{{ t('disclaimer.prohibited3') }}</li>
                  <li>{{ t('disclaimer.prohibited4') }}</li>
                  <li>{{ t('disclaimer.prohibited5') }}</li>
                </ul>
              </li>
              <li>{{ t('disclaimer.conduct3Prefix') }}<strong class="disclaimer-danger-emphasis">{{ t('disclaimer.conduct3Strong') }}</strong>{{ t('disclaimer.conduct3Suffix') }}</li>
            </ol>
          </section>

          <section class="disclaimer-legal-section" aria-labelledby="disclaimer-commercial-title">
            <header class="disclaimer-legal-heading">
              <h2 id="disclaimer-commercial-title">{{ t('disclaimer.commercialTitle') }}</h2>
            </header>
            <ol>
              <li>{{ t('disclaimer.commercial1') }}</li>
              <li><strong class="disclaimer-danger-emphasis">{{ t('disclaimer.commercial2') }}</strong></li>
            </ol>
          </section>

          <section class="disclaimer-legal-section" aria-labelledby="disclaimer-change-title">
            <header class="disclaimer-legal-heading">
              <h2 id="disclaimer-change-title">{{ t('disclaimer.changeTitle') }}</h2>
            </header>
            <ol>
              <li>{{ t('disclaimer.change1') }}</li>
              <li>{{ t('disclaimer.change2') }}</li>
            </ol>
          </section>
        </div>

        <footer class="start-disclaimer-footer">
          <div class="start-disclaimer-options">
          <label class="start-disclaimer-consent">
            <input v-model="disclaimerAccepted" type="checkbox" />
            <span><strong>{{ t('disclaimer.consent') }}</strong></span>
          </label>
          <label class="start-disclaimer-consent">
            <input v-model="rememberDisclaimer" type="checkbox" />
            <span><strong>{{ t('disclaimer.rememberThirtyDays') }}</strong></span>
          </label>
          </div>
          <div class="start-disclaimer-actions">
            <button class="command-button primary" type="submit" :disabled="!canAcceptDisclaimer">
              <Check :size="17" />
              <span aria-live="polite">{{ disclaimerCountdown > 0
                ? t('disclaimer.waitToEnter', { seconds: disclaimerCountdown })
                : t('disclaimer.enter') }}</span>
            </button>
          </div>
        </footer>
      </form>
    </section>

    <section v-else-if="view === 'home' && !addMode" class="start-home-view" aria-labelledby="start-home-title">

      <div class="start-home-layout">
        <header class="start-home-brand">
          <div class="start-home-logo-lockup">
            <img class="start-home-logo" :src="appLogoUrl" :alt="t('app.officialName')" />
          </div>
          <h1 id="start-home-title">{{ t('app.brandTitle') }}</h1>
          <AppVersionBadge :version="appVersion" />
          <p class="start-home-product-code">{{ t('app.englishSubtitle') }}</p>
          <p class="start-home-slogan"><span>{{ t('app.brandTaglineLead') }}</span><span>{{ t('app.brandTaglineTail') }}</span></p>
        </header>

        <main class="start-home-main">
          <header class="start-home-intro">
            <span class="eyebrow">{{ t('startHome.eyebrow') }}</span>
            <h2>{{ t('startHome.heading') }}</h2>
            <p>{{ t('startHome.description') }}</p>
          </header>

          <div class="start-home-actions">
            <button v-if="returnedHome" class="command-button" type="button" :disabled="busy" @click="dismiss">
              <ArrowRight :size="17" />{{ t('startHome.resumeCurrentMap') }}
            </button>
            <button ref="newProjectOption" class="start-home-action primary" type="button" :disabled="busy" @click="beginCreate">
              <span class="start-home-action-icon"><FilePlus2 :size="24" /></span>
              <span class="start-home-action-copy"><strong>{{ t('startHome.newProject') }}</strong><small>{{ t('startHome.newProjectDetail') }}</small></span>
              <ArrowRight class="start-home-action-arrow" :size="19" />
            </button>
            <button class="start-home-action" type="button" :disabled="busy" @click="emit('openProject')">
              <span class="start-home-action-icon"><FolderOpen :size="24" /></span>
              <span class="start-home-action-copy"><strong>{{ t('startHome.openProject') }}</strong><small>{{ t('startHome.openProjectDetail') }}</small></span>
              <ArrowRight class="start-home-action-arrow" :size="19" />
            </button>
          </div>

          <div v-if="openError" class="diagnostic-item error start-home-open-error" role="alert">
            <ShieldAlert :size="17" aria-hidden="true" />
            <span>{{ openError }}</span>
          </div>

          <section class="start-home-recent" aria-labelledby="start-home-recent-title">
            <header class="start-home-section-header">
              <History :size="17" />
              <h3 id="start-home-recent-title">{{ t('startHome.recent') }}</h3>
            </header>
            <div v-if="recentRecoveries.length" class="start-home-recovery-list">
              <button
                v-for="recovery in recentRecoveries"
                :key="recovery.projectId"
                class="start-home-recovery"
                type="button"
                :disabled="busy"
                @click="emit('recover', recovery.projectId)"
              >
                <span class="start-home-recovery-mark"><History :size="19" /></span>
                <span class="start-home-recovery-copy">
                  <strong>{{ recovery.name }}</strong>
                  <small>{{ t('startHome.recoveryMeta', { date: recoveryTime(recovery.savedAt), count: recovery.mapCount }) }}</small>
                </span>
                <span class="start-home-autosave-badge">{{ t('startHome.autosaveBadge') }}</span>
                <ArrowRight class="start-home-action-arrow" :size="18" />
              </button>
            </div>
            <div v-else class="start-home-empty">
              <History :size="19" />
              <span><strong>{{ t('startHome.emptyTitle') }}</strong><small>{{ t('startHome.emptyDetail') }}</small></span>
            </div>
            <button v-if="recoveries.length > 3" class="start-home-show-all" type="button" :disabled="busy" @click="recentProjectsDialog?.open()">
              <History :size="15" />{{ t('startHome.showAllProjects', { count: recoveries.length }) }}
            </button>
          </section>
        </main>
      </div>
    </section>

    <section v-else class="start-guide-create-view" :aria-label="t(addMode ? 'dialog.newMap' : 'startHome.createHeading')">
      <ImageImportDialog
        ref="imageImport"
        embedded
        startup
        :add-mode="addMode"
        :startup-mode="startupMode"
        :prepare="prepareCreation"
        @cancel="leaveCreate"
        @completed="close"
        @create-blank="createBlank"
      >
        <template #startup-mode-selector>
          <div :class="['start-guide-mode-selector', { 'add-mode': addMode }]" role="group" :aria-label="t(addMode ? 'dialog.newMap' : 'dialog.startMode')">
            <button
              :class="['start-guide-mode', { active: startupMode === 'smart' }]"
              type="button"
              :aria-pressed="startupMode === 'smart'"
              :disabled="busy || preparingCreation"
              @click="startupMode = 'smart'"
            >
              <span class="guide-option-icon"><ImagePlus :size="18" /></span>
              <span><strong>{{ t('dialog.smartGenerate') }}</strong><small>{{ t('dialog.smartGenerateDetail') }}</small></span>
            </button>
            <button
              :class="['start-guide-mode', { active: startupMode === 'blank' }]"
              type="button"
              :aria-pressed="startupMode === 'blank'"
              :disabled="busy || preparingCreation"
              @click="startupMode = 'blank'"
            >
              <span class="guide-option-icon"><FilePlus2 :size="18" /></span>
              <span><strong>{{ t('dialog.createBlank') }}</strong><small>{{ t('dialog.createBlankDetail') }}</small></span>
            </button>
          </div>
        </template>
      </ImageImportDialog>
    </section>
    <RecentProjectsDialog
      ref="recentProjectsDialog"
      :projects="recoveries"
      :busy="busy"
      :delete-project="props.deleteProject"
      @recover="emit('recover', $event)"
    />
  </dialog>
</template>
