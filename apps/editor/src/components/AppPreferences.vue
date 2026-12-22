<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { FolderCog, Keyboard, Languages, Logs, Moon, Sun } from "@lucide/vue";
import KeyboardShortcutsDialog from "@/components/dialogs/KeyboardShortcutsDialog.vue";
import LogManagementDialog from "@/components/dialogs/LogManagementDialog.vue";
import { chooseDefaultExportDirectory, getDefaultExportDirectory } from "@/composables/files";
import { useI18n } from "@/composables/use-i18n";
import { usePreferences } from "@/composables/use-preferences";
import { useShortcutCommands } from "@/composables/use-shortcut-commands";
import {
  formatShortcut,
  shortcutBindings,
  type ShortcutCommandId
} from "@/services/keyboard-shortcuts";

const emit = defineEmits<{ status: [message: string] }>();
const shortcutsDialog = ref<{ open(): void } | null>(null);
const logsDialog = ref<{ open(): void } | null>(null);
const { t } = useI18n();
const { locale, theme, toggleLocale, toggleTheme } = usePreferences();
const desktopAvailable = Boolean(window.wc2Desktop);
const exportDirectory = ref<string | null>(null);
const choosingDirectory = ref(false);
const exportDirectoryTitle = computed(() => exportDirectory.value
  ? t("preferences.exportDirectoryCurrent", { path: exportDirectory.value })
  : t("preferences.setExportDirectory"));

function withShortcut(description: string, id: ShortcutCommandId): string {
  const binding = formatShortcut(shortcutBindings.value[id]);
  return binding ? t("shortcut.withBinding", { description, binding }) : description;
}

onMounted(async () => {
  if (!desktopAvailable) return;
  exportDirectory.value = await getDefaultExportDirectory().catch(() => null);
});

async function chooseExportDirectory(): Promise<void> {
  if (choosingDirectory.value) return;
  choosingDirectory.value = true;
  try {
    const selected = await chooseDefaultExportDirectory();
    if (!selected) return;
    exportDirectory.value = selected;
    emit("status", t("status.exportDirectorySaved", { path: selected }));
  } catch (error) {
    emit("status", error instanceof Error ? error.message : t("error.exportDirectorySetting"));
  } finally {
    choosingDirectory.value = false;
  }
}

useShortcutCommands({
  "application.openShortcuts": () => shortcutsDialog.value?.open(),
  "application.openLogs": () => logsDialog.value?.open(),
  "application.setExportDirectory": chooseExportDirectory
});
</script>

<template>
  <div class="app-preferences" role="group" :aria-label="t('preferences.group')">
    <button
      class="preference-button"
      type="button"
      :title="withShortcut(t(theme === 'dark' ? 'preferences.switchToLight' : 'preferences.switchToDark'), 'application.toggleTheme')"
      :aria-label="t(theme === 'dark' ? 'preferences.switchToLight' : 'preferences.switchToDark')"
      @click="toggleTheme"
    >
      <Sun v-if="theme === 'dark'" :size="17" />
      <Moon v-else :size="17" />
    </button>
    <button
      class="preference-button language-button"
      type="button"
      :title="withShortcut(t(locale === 'zh-CN' ? 'preferences.switchToEnglish' : 'preferences.switchToChinese'), 'application.toggleLocale')"
      :aria-label="t(locale === 'zh-CN' ? 'preferences.switchToEnglish' : 'preferences.switchToChinese')"
      @click="toggleLocale"
    >
      <Languages :size="17" />
      <span>{{ locale === 'zh-CN' ? 'EN' : t('common.locale.shortZh') }}</span>
    </button>
    <button
      class="preference-button"
      type="button"
      :title="withShortcut(t('preferences.shortcuts'), 'application.openShortcuts')"
      :aria-label="t('preferences.shortcuts')"
      @click="shortcutsDialog?.open()"
    >
      <Keyboard :size="17" />
    </button>
    <button
      v-if="desktopAvailable"
      class="preference-button export-directory-button"
      type="button"
      :title="withShortcut(exportDirectoryTitle, 'application.setExportDirectory')"
      :aria-label="exportDirectoryTitle"
      :disabled="choosingDirectory"
      @click="chooseExportDirectory"
    >
      <FolderCog :size="17" />
    </button>
    <button
      v-if="desktopAvailable"
      class="preference-button"
      type="button"
      :title="withShortcut(t('preferences.logs'), 'application.openLogs')"
      :aria-label="t('preferences.logs')"
      @click="logsDialog?.open()"
    >
      <Logs :size="17" />
    </button>
    <Teleport to="body"><KeyboardShortcutsDialog ref="shortcutsDialog" /></Teleport>
    <Teleport v-if="desktopAvailable" to="body"><LogManagementDialog ref="logsDialog" @status="emit('status', $event)" /></Teleport>
  </div>
</template>
