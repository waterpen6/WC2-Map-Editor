<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AlertCircle, CheckCircle2, Combine, Link2, Link2Off, Unlink, WandSparkles } from "@lucide/vue";
import TopologyGeneratorDialog from "@/components/dialogs/TopologyGeneratorDialog.vue";
import SmallAreaMergeControl from "./SmallAreaMergeControl.vue";
import PagedAreaConnections from "./PagedAreaConnections.vue";
import { edgeKey, type MapArea } from "@wc2/domain";
import { message } from "@wc2/i18n";
import { prepareTerrainDivisionMergeInWorker } from "@/composables/terrain-division-merge-client";
import { useI18n } from "@/composables/use-i18n";
import { useEditorStore } from "@/stores/editor";
import { useLongTaskStore } from "@/stores/long-task";

const store = useEditorStore();
const longTasks = useLongTaskStore();
const { t } = useI18n();
const current = computed<MapArea | null>(() => store.selectedAreas.length === 1 ? store.selectedAreas[0]! : null);
const selectionTitle = computed(() => store.selection.length === 1
  ? t("common.area", { id: store.selection[0]! })
  : t("common.areaCount", { count: store.selection.length }));
const neighbors = computed(() => {
  void store.revision;
  return current.value ? store.activeMap.adjacency[current.value.id] ?? [] : [];
});
const blockedEdges = computed(() => { void store.revision; return new Set(store.activeMap.blockedEdges); });
const landAreaCount = computed(() => Object.values(store.activeMap.areas)
  .filter((area) => area.terrain === "land").length);
const seaAreaCount = computed(() => Object.values(store.activeMap.areas)
  .filter((area) => area.terrain === "sea").length);
const generator = ref<{ open(terrain: "land" | "sea"): void } | null>(null);
const removingTerrain = ref<"land" | "sea" | null>(null);
const connectionError = ref("");
watch(() => [store.activeMap.uid, current.value?.id], () => { connectionError.value = ""; });

function disconnect(neighbor: number): void {
  const from = current.value?.id;
  if (from === undefined) return;
  connectionError.value = "";
  try { store.setAreaLink(from, neighbor, null); }
  catch (error) { connectionError.value = error instanceof Error ? error.message : t("topology.disconnectFailed"); }
}

async function removeTerrainDivisions(terrain: "land" | "sea"): Promise<void> {
  if (removingTerrain.value || longTasks.isActive) return;
  const map = store.activeMap;
  const mapRevision = store.revision;
  const geometryRevision = store.geometryRevision;
  removingTerrain.value = terrain;
  try {
    await longTasks.run({
      label: message(terrain === "land"
        ? "operation.removeLandDivisions"
        : "operation.removeSeaDivisions"),
      detail: message("operation.mergingDivisions"),
      percent: 8
    }, async ({ signal, update }) => {
      const prepared = await prepareTerrainDivisionMergeInWorker(
        map,
        terrain,
        mapRevision,
        geometryRevision,
        signal
      );
      if (signal.aborted) throw abortError();
      if (store.activeMap !== map) return;
      update({
        detail: message("operation.applyingDivisionMerge"),
        percent: 72
      });
      const applied = store.removeTerrainDivisions(terrain, prepared);
      if (!applied) return;
      update({
        detail: message("operation.refreshingMapDisplay"),
        percent: 88
      });
      await store.waitForGeometryDisplayReady(map.uid, store.geometryRevision, signal);
      update({ percent: 100 });
    });
  } catch (error) {
    if (!(error instanceof Error) || error.name !== "AbortError") {
      store.status = error instanceof Error ? error.message : t("error.workerTerrainMergeThread");
    }
  } finally {
    removingTerrain.value = null;
  }
}

function abortError(): Error {
  const error = new Error(t("error.operationCanceled"));
  error.name = "AbortError";
  return error;
}
</script>

<template>
  <div class="property-scroll">
    <SmallAreaMergeControl />
    <section class="property-section">
      <header class="section-header">
        <div class="section-title">{{ t('topology.landSeaDivisions') }}</div>
      </header>
      <div class="topology-batch-actions">
        <button
          class="command-button primary"
          type="button"
          :disabled="removingTerrain !== null || longTasks.isActive"
          :title="t('topology.rebuildLandTitle')"
          @click="generator?.open('land')"
        ><WandSparkles :size="15" />{{ t('topology.rebuildLand') }}</button>
        <button
          class="command-button primary"
          type="button"
          :disabled="removingTerrain !== null || longTasks.isActive"
          :title="t('topology.rebuildSeaTitle')"
          @click="generator?.open('sea')"
        ><WandSparkles :size="15" />{{ t('topology.rebuildSea') }}</button>
        <button
          class="command-button"
          type="button"
          :disabled="landAreaCount < 2 || removingTerrain !== null"
          :title="t('topology.removeLandDivisionsTitle')"
          @click="removeTerrainDivisions('land')"
        ><Combine :size="15" />{{ t('topology.removeLandDivisions') }}</button>
        <button
          class="command-button"
          type="button"
          :disabled="seaAreaCount < 2 || removingTerrain !== null"
          :title="t('topology.removeSeaDivisionsTitle')"
          @click="removeTerrainDivisions('sea')"
        ><Combine :size="15" />{{ t('topology.removeSeaDivisions') }}</button>
      </div>
    </section>
    <section class="property-section">
      <header class="inspector-heading"><div><span class="eyebrow">{{ t('topology.adjacency') }}</span><h2>{{ selectionTitle }}</h2></div></header>
      <PagedAreaConnections v-if="current" :key="`${store.activeMap.uid}:${current.id}`" :ids="neighbors" v-slot="{ ids }">
      <div class="compact-list">
        <div v-for="neighbor in ids" :key="neighbor" class="compact-row adjacency-row">
          <span>{{ t('common.area', { id: neighbor }) }}</span>
          <button
            type="button"
            :class="['edge-toggle', { blocked: blockedEdges.has(edgeKey(current.id, neighbor)) }]"
            @click="store.setBlockedEdge(current.id, neighbor, !blockedEdges.has(edgeKey(current.id, neighbor)))"
          ><Link2Off :size="15" />{{ t(blockedEdges.has(edgeKey(current.id, neighbor)) ? 'topology.blocked' : 'topology.passable') }}</button>
          <button class="edge-toggle" type="button" :title="t('topology.disconnectTitle')"
            :aria-label="t('topology.disconnectPair', { from: current.id, to: neighbor })"
            @click="disconnect(neighbor)"><Unlink :size="15" />{{ t('topology.disconnect') }}</button>
        </div>
      </div>
      </PagedAreaConnections>
      <div v-else class="empty-state">{{ t('topology.selectOne') }}</div>
      <p v-if="current" class="field-note">{{ t('topology.disconnectTitle') }}</p>
      <div v-if="connectionError" class="diagnostic-item error" role="alert">
        <AlertCircle :size="15" aria-hidden="true" /><span>{{ connectionError }}</span>
      </div>
      <div v-if="store.selection.length" class="topology-batch-actions">
        <button class="command-button" type="button" @click="store.setSelectionEdgesBlocked(true)"><Link2Off :size="15" />{{ t('topology.blockBatch') }}</button>
        <button class="command-button" type="button" @click="store.setSelectionEdgesBlocked(false)"><Link2 :size="15" />{{ t('topology.unblockBatch') }}</button>
      </div>
    </section>
    <TopologyGeneratorDialog ref="generator" />
    <section class="property-section diagnostics-section">
      <header class="section-header"><div class="section-title">{{ t('topology.validation') }}</div></header>
      <div class="diagnostic-list">
        <div v-for="issue in store.issues" :key="`${issue.code}-${issue.mapId}-${issue.areaId}`" :class="['diagnostic-item', issue.level]" :role="issue.level === 'error' ? 'alert' : undefined">
          <component :is="issue.level === 'error' ? AlertCircle : CheckCircle2" :size="15" /><span>{{ t(issue.messageKey, issue.params) }}</span>
        </div>
        <div v-if="!store.issues.length" class="diagnostic-item ok"><CheckCircle2 :size="15" /><span>{{ t('topology.valid') }}</span></div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.adjacency-row { flex-wrap: wrap; }
.adjacency-row > span:first-child { flex: 1 1 70px; }
.adjacency-row .edge-toggle { flex: 0 0 auto; }
</style>
