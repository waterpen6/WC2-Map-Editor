<script setup lang="ts">
import { computed, ref } from "vue";
import { Keyboard, RotateCcw, Search, Trash2, X } from "@lucide/vue";
import type { MessageKey } from "@wc2/i18n";
import { useI18n } from "@/composables/use-i18n";
import {
  SHORTCUT_CATEGORIES,
  SHORTCUT_DEFINITIONS,
  assignShortcut,
  formatShortcut,
  isShortcutModifierEvent,
  resetAllShortcuts,
  resetShortcut,
  normalizeShortcutSearch,
  shortcutBindings,
  shortcutDefinition,
  shortcutFromKeyboardEvent,
  shortcutSearchQueryFromKeyboardEvent,
  shortcutSearchScore,
  type ShortcutAssignmentResult,
  type ShortcutCommandId,
  type ShortcutDefinition
} from "@/services/keyboard-shortcuts";

const { t } = useI18n();
const dialog = ref<HTMLDialogElement | null>(null);
const query = ref("");
const recordingId = ref<ShortcutCommandId | null>(null);
const errorId = ref<ShortcutCommandId | null>(null);
const errorMessage = ref("");
const shortcutSearchMode = ref(false);
const SEARCH_NAVIGATION_CODES = new Set([
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "End",
  "Enter",
  "Escape",
  "Home",
  "PageDown",
  "PageUp",
  "Tab"
]);

type RankedShortcut = ShortcutDefinition & {
  searchScore: number;
  currentBindingSearchScore: number;
  defaultBindingSearchScore: number;
  order: number;
};

type ShortcutDisplayGroup = {
  id: string;
  labelKey: MessageKey;
  commands: RankedShortcut[];
  searchScore: number;
  categoryIndex: number;
};

function textSearchScore(text: string, needle: string): number {
  const normalizedText = normalizeShortcutSearch(text);
  if (!needle || !normalizedText) return 0;
  if (normalizedText === needle) return 340;
  if (normalizedText.startsWith(needle)) return 300;
  if (normalizedText.includes(needle)) return 240;
  const needleTokens = needle.split(" ").filter(Boolean);
  const textTokens = normalizedText.split(" ").filter(Boolean);
  return needleTokens.length > 1 && needleTokens.every((token) => textTokens.includes(token)) ? 200 : 0;
}

function rankShortcut(definition: ShortcutDefinition, categoryText: string, rawQuery: string, needle: string): Omit<RankedShortcut, keyof ShortcutDefinition | "order"> {
  const currentBinding = shortcutBindings.value[definition.id];
  const currentBindingSearchScore = shortcutSearchScore(currentBinding, rawQuery);
  const defaultBindingSearchScore = currentBinding === definition.defaultBinding
    ? 0
    : shortcutSearchScore(definition.defaultBinding, rawQuery);
  const textScore = textSearchScore([
    t(definition.labelKey),
    categoryText,
    definition.id.replace(/[._-]+/g, " ")
  ].join(" "), needle);
  const unassignedScore = !currentBinding ? textSearchScore(t("shortcut.unassigned"), needle) : 0;
  const bindingScore = currentBindingSearchScore > 0
    ? 10000 + currentBindingSearchScore
    : defaultBindingSearchScore > 0
      ? 7000 + defaultBindingSearchScore
      : 0;
  return {
    searchScore: Math.max(bindingScore, textScore, unassignedScore),
    currentBindingSearchScore,
    defaultBindingSearchScore
  };
}

function compareRankedShortcuts(left: RankedShortcut, right: RankedShortcut): number {
  return right.searchScore - left.searchScore
    || right.currentBindingSearchScore - left.currentBindingSearchScore
    || left.order - right.order;
}

function hasExplicitShortcutModifier(value: string): boolean {
  return normalizeShortcutSearch(value)
    .split(" ")
    .some((token) => token === "mod" || token === "alt" || token === "shift");
}

const groups = computed<ShortcutDisplayGroup[]>(() => {
  const rawQuery = query.value;
  const needle = normalizeShortcutSearch(rawQuery);
  const rankedGroups = SHORTCUT_CATEGORIES.map((category, categoryIndex): ShortcutDisplayGroup => {
    const commands: RankedShortcut[] = [];
    const categoryText = t(category.labelKey);
    SHORTCUT_DEFINITIONS.forEach((definition, order) => {
      if (definition.category !== category.id) return;
      const rank = rankShortcut(definition, categoryText, rawQuery, needle);
      if (needle && rank.searchScore === 0) return;
      commands.push({ ...(definition as ShortcutDefinition), ...rank, order });
    });
    if (needle) commands.sort(compareRankedShortcuts);
    return {
      ...category,
      commands,
      searchScore: commands[0]?.searchScore ?? 0,
      categoryIndex
    };
  }).filter((group) => group.commands.length > 0);
  if (needle) {
    rankedGroups.sort((left, right) => right.searchScore - left.searchScore || left.categoryIndex - right.categoryIndex);
  }
  if (!needle) return rankedGroups;

  const bindingMatches = rankedGroups
    .flatMap((group) => group.commands)
    .filter((command) => command.currentBindingSearchScore > 0)
    .sort(compareRankedShortcuts);
  if (!bindingMatches.length) return rankedGroups;

  const matchedIds = new Set(bindingMatches.map((command) => command.id));
  const remainingGroups = rankedGroups
    .map((group) => {
      const commands = group.commands.filter((command) => !matchedIds.has(command.id));
      return { ...group, commands, searchScore: commands[0]?.searchScore ?? 0 };
    })
    .filter((group) => group.commands.length > 0);
  remainingGroups.sort((left, right) => right.searchScore - left.searchScore || left.categoryIndex - right.categoryIndex);
  return [
    {
      id: "binding-matches",
      labelKey: "shortcut.matchingBindings",
      commands: bindingMatches,
      searchScore: bindingMatches[0]?.searchScore ?? 0,
      categoryIndex: -1
    },
    ...remainingGroups
  ];
});

function open(): void {
  query.value = "";
  shortcutSearchMode.value = false;
  recordingId.value = null;
  clearError();
  if (dialog.value && !dialog.value.open) dialog.value.showModal();
}

function close(): void {
  recordingId.value = null;
  shortcutSearchMode.value = false;
  clearError();
  dialog.value?.close();
}

function clearError(): void {
  errorId.value = null;
  errorMessage.value = "";
}

function beginRecording(id: ShortcutCommandId): void {
  recordingId.value = id;
  clearError();
}

function assignmentMessage(result: ShortcutAssignmentResult): string {
  if (result.conflictId) {
    return t("shortcut.conflict", { command: t(shortcutDefinition(result.conflictId).labelKey) });
  }
  if (result.restriction === "reserved") return t("shortcut.reserved");
  return t("shortcut.invalid");
}

function applyResult(id: ShortcutCommandId, result: ShortcutAssignmentResult): void {
  if (result.ok) {
    recordingId.value = null;
    clearError();
    return;
  }
  errorId.value = id;
  errorMessage.value = assignmentMessage(result);
}

function capture(event: KeyboardEvent, id: ShortcutCommandId): void {
  if (recordingId.value !== id) return;
  if (event.code === "Tab") {
    recordingId.value = null;
    clearError();
    return;
  }
  event.preventDefault();
  event.stopPropagation();
  if (event.code === "Escape") {
    recordingId.value = null;
    clearError();
    return;
  }
  if (event.repeat || isShortcutModifierEvent(event)) return;
  const binding = shortcutFromKeyboardEvent(event);
  applyResult(id, binding ? assignShortcut(id, binding) : {
    ok: false,
    binding: null,
    restriction: "invalid"
  });
}

function handleSearchInput(): void {
  shortcutSearchMode.value = false;
}

function handleSearchKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return;
  if (SEARCH_NAVIGATION_CODES.has(event.code)) return;
  const nextQuery = shortcutSearchQueryFromKeyboardEvent(event);
  if (!nextQuery) return;
  const queryIsEmpty = !query.value.trim();
  const hasModifier = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey;
  const modifierOnly = isShortcutModifierEvent(event);
  const printableKey = /^(Key[A-Z]|Digit[0-9])$/.test(event.code);
  const namedKey = !printableKey && !SEARCH_NAVIGATION_CODES.has(event.code);
  const canCaptureShortcut = queryIsEmpty || shortcutSearchMode.value || hasExplicitShortcutModifier(query.value);
  if (!canCaptureShortcut && (modifierOnly || hasModifier)) return;
  if (!modifierOnly && !hasModifier && !(queryIsEmpty && namedKey)) return;
  event.preventDefault();
  event.stopPropagation();
  query.value = nextQuery;
  shortcutSearchMode.value = true;
}

function clearBinding(id: ShortcutCommandId): void {
  applyResult(id, assignShortcut(id, null));
}

function restoreBinding(id: ShortcutCommandId): void {
  applyResult(id, resetShortcut(id));
}

function restoreAll(): void {
  resetAllShortcuts();
  recordingId.value = null;
  clearError();
}

defineExpose({ open });
</script>

<template>
  <dialog
    ref="dialog"
    class="editor-dialog keyboard-shortcuts-dialog"
    aria-labelledby="keyboard-shortcuts-title"
    @cancel.prevent="close"
  >
    <section class="dialog-panel keyboard-shortcuts-panel">
      <header class="dialog-header">
        <div>
          <span class="eyebrow"><Keyboard :size="13" />{{ t('shortcut.eyebrow') }}</span>
          <h2 id="keyboard-shortcuts-title">{{ t('shortcut.title') }}</h2>
        </div>
        <button class="icon-button" type="button" :title="t('common.close')" :aria-label="t('common.close')" @click="close"><X :size="18" /></button>
      </header>

      <label class="shortcut-search">
        <Search :size="15" aria-hidden="true" />
        <input v-model="query" class="text-input" type="search" autofocus :placeholder="t('shortcut.search')" :aria-label="t('shortcut.search')" @input="handleSearchInput" @keydown="handleSearchKeydown" />
      </label>

      <div class="shortcut-groups">
        <section v-for="group in groups" :key="group.id" :class="['shortcut-group', { 'shortcut-binding-match-group': group.id === 'binding-matches' }]" :aria-labelledby="`shortcut-category-${group.id}`">
          <h3 :id="`shortcut-category-${group.id}`">{{ t(group.labelKey) }}</h3>
          <div v-for="command in group.commands" :key="command.id" :class="['shortcut-row', { 'shortcut-row-binding-match': command.currentBindingSearchScore > 0 }]">
            <span class="shortcut-command-name">{{ t(command.labelKey) }}</span>
            <div class="shortcut-controls">
              <button
                type="button"
                :class="['shortcut-binding-button', { recording: recordingId === command.id }]"
                :aria-pressed="recordingId === command.id"
                :aria-label="t('shortcut.change', { command: t(command.labelKey) })"
                @click="beginRecording(command.id)"
                @keydown="capture($event, command.id)"
              >
                <kbd>{{ recordingId === command.id
                  ? t('shortcut.recording')
                  : formatShortcut(shortcutBindings[command.id]) || t('shortcut.unassigned') }}</kbd>
              </button>
              <button class="shortcut-icon-button" type="button" :title="t('shortcut.restoreDefault')" :aria-label="t('shortcut.restoreCommand', { command: t(command.labelKey) })" :disabled="shortcutBindings[command.id] === command.defaultBinding" @click="restoreBinding(command.id)"><RotateCcw :size="14" /></button>
              <button class="shortcut-icon-button" type="button" :title="t('shortcut.clear')" :aria-label="t('shortcut.clearCommand', { command: t(command.labelKey) })" :disabled="shortcutBindings[command.id] === null" @click="clearBinding(command.id)"><Trash2 :size="14" /></button>
            </div>
            <span v-if="errorId === command.id" class="shortcut-row-error" role="alert">{{ errorMessage }}</span>
          </div>
        </section>
        <p v-if="groups.length === 0" class="shortcut-empty">{{ t('shortcut.noResults') }}</p>
      </div>

      <footer class="dialog-actions keyboard-shortcuts-actions">
        <button class="command-button" type="button" @click="restoreAll"><RotateCcw :size="15" />{{ t('shortcut.restoreAll') }}</button>
        <button class="command-button primary" type="button" @click="close">{{ t('common.close') }}</button>
      </footer>
    </section>
  </dialog>
</template>
