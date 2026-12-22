<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { Check, Pencil, Scan, Image, Trash2 } from "@lucide/vue";
import type { ImageTextureTerrain, MapVisualLayer } from "@wc2/domain";
import { useEditorStore } from "@/stores/editor";
import { useI18n } from "@/composables/use-i18n";
import { formatShortcut, shortcutBindings } from "@/services/keyboard-shortcuts";

const emit = defineEmits<{ rename: [layer: MapVisualLayer] }>();
const store = useEditorStore();
const { t } = useI18n();
const menu = ref<HTMLDivElement | null>(null);
const target = ref<{ mapUid: string; id: string } | null>(null);
const position = ref({ left: "0px", top: "0px" });
const layer = computed(() => target.value?.mapUid === store.activeMap.uid
  ? store.activeMap.visualLayers.find(item => item.id === target.value?.id) : undefined);
const textureOptions = ["land", "sea", "both"] as const;

async function open(event: MouseEvent, item: MapVisualLayer): Promise<void> {
  store.selectVisualLayer(item.id);
  target.value = { mapUid: store.activeMap.uid, id: item.id };
  const anchor = (event.currentTarget as HTMLElement).getBoundingClientRect();
  const x = event.clientX || anchor.right, y = event.clientY || anchor.top;
  position.value = { left: `${x}px`, top: `${y}px` };
  menu.value?.showPopover();
  await nextTick();
  const bounds = menu.value?.getBoundingClientRect();
  if (bounds) position.value = { left: `${Math.max(6, Math.min(x, innerWidth - bounds.width - 6))}px`,
    top: `${Math.max(6, Math.min(y, innerHeight - bounds.height - 6))}px` };
  menu.value?.querySelector<HTMLButtonElement>("button")?.focus();
}

function run(action: "rename" | "transform" | "delete"): void {
  const selected = layer.value;
  menu.value?.hidePopover();
  if (!selected) return;
  if (action === "rename") emit("rename", selected);
  if (action === "transform") store.beginImageTransform();
  if (action === "delete") store.removeVisualLayer(selected.id);
}

function setTexture(terrain: ImageTextureTerrain | null): void {
  const selected = layer.value;
  menu.value?.hidePopover();
  if (selected?.kind === "image") store.setImageLayerTexture(selected.id, terrain);
}

function onKey(event: KeyboardEvent): void {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const buttons = [...menu.value!.querySelectorAll<HTMLButtonElement>("button")];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next]?.focus();
}
watch(() => store.activeMap.uid, () => menu.value?.hidePopover());
defineExpose({ open });
</script>

<template>
  <div ref="menu" popover="auto" class="layer-context-menu" role="menu" :aria-label="t('sidebar.visualLayers')"
    :style="position" @keydown="onKey">
    <button role="menuitem" type="button" @click="run('rename')"><Pencil :size="16" />{{ t('sidebar.renameLayer') }}</button>
    <template v-if="layer?.kind === 'image'">
      <div role="group" :aria-label="t('layer.setTexture')" class="texture-options">
        <span class="texture-heading"><Image :size="16" aria-hidden="true" />{{ t('layer.setTexture') }}</span>
        <button v-for="terrain in textureOptions" :key="terrain" role="menuitemradio" type="button"
          :aria-checked="layer.texture === true && (layer.textureTerrain ?? 'both') === terrain"
          @click="setTexture(terrain)">
          <Check :size="16" aria-hidden="true" :class="{ 'unchecked': !layer.texture || (layer.textureTerrain ?? 'both') !== terrain }" />
          {{ t(`layer.texture.${terrain}`) }}
        </button>
      </div>
      <button v-if="layer.texture" role="menuitem" type="button" @click="setTexture(null)"><Image :size="16" />{{ t('layer.unsetTexture') }}</button>
      <button role="menuitem" type="button" @click="run('transform')"><Scan :size="16" />{{ t('layer.freeTransform') }}<kbd>{{ formatShortcut(shortcutBindings['layer.freeTransform']) }}</kbd></button>
    </template>
    <button v-if="layer?.kind !== 'map'" role="menuitem" type="button" class="danger" @click="run('delete')"><Trash2 :size="16" />{{ t('sidebar.deleteVisualLayer') }}</button>
  </div>
</template>

<style scoped>
.layer-context-menu { position: fixed; inset: auto; margin: 0; padding: 5px; width: max-content; max-width: calc(100vw - 12px); border: 1px solid var(--line); border-radius: 8px; background: var(--bg-overlay); color: var(--text); box-shadow: 0 8px 28px var(--shadow-panel); }
button { display: flex; align-items: center; gap: 9px; width: 100%; padding: 9px 10px; border: 0; border-radius: 4px; background: transparent; color: inherit; text-align: left; cursor: pointer; }
button:hover, button:focus-visible { background: var(--bg-hover); }
kbd { margin-left: auto; color: var(--text-muted); }
.danger { color: var(--danger-text); }
.texture-options { margin-block: 4px; padding-block: 4px; border-block: 1px solid var(--line); }
.texture-heading { display: flex; align-items: center; gap: 9px; padding: 5px 10px; color: var(--text-muted); font-size: 12px; }
.unchecked { visibility: hidden; }
</style>
