import type { MapDocument, TerrainType, TopologyPattern } from "@wc2/domain";
import { getLocale, t } from "@wc2/i18n";

export interface TopologyGenerationResult {
  map: MapDocument;
  generatedAreaIds: number[];
}

export interface TopologyGenerationTarget {
  sourceAreaId?: number;
  terrain?: TerrainType;
}

type TopologyResponse = { ok: true; result: TopologyGenerationResult } | { ok: false; message: string };

export function generateTopologyInWorker(
  map: MapDocument,
  pattern: TopologyPattern,
  areaCount: number,
  seed: number,
  target: TopologyGenerationTarget = {}
): Promise<TopologyGenerationResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("../workers/topology.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<TopologyResponse>) => {
      worker.terminate();
      if (!event.data.ok) {
        reject(new Error(event.data.message));
        return;
      }
      const result = event.data.result;
      if (target.sourceAreaId !== undefined || target.terrain !== undefined) {
        const generatedLayers = result.map.visualLayers;
        result.map.visualLayers = map.visualLayers.map((layer) => layer.kind === "map"
          ? generatedLayers.find((candidate) => candidate.id === layer.id) ?? layer
          : structuredClone(layer));
      }
      resolve(result);
    };
    worker.onerror = (event) => {
      worker.terminate();
      reject(new Error(event.message || t("error.workerTopologyThread")));
    };
    const targetedAreaIds = target.sourceAreaId === undefined && target.terrain === undefined
      ? undefined
      : map.areaIds.slice();
    const request = {
      mapId: map.mapId,
      name: map.name,
      width: map.width,
      height: map.height,
      wrapX: map.wrapX,
      pattern,
      areaCount,
      seed,
      locale: getLocale(),
      ...(targetedAreaIds === undefined ? {} : {
        ...target,
        areaIds: targetedAreaIds,
        areas: map.areas,
        blockedEdges: map.blockedEdges,
        adjacency: map.adjacency,
        oneWayEdges: map.oneWayEdges,
        visualLayers: map.visualLayers.filter((layer) => layer.kind === "map")
      })
    };
    worker.postMessage(request, targetedAreaIds ? [targetedAreaIds.buffer] : []);
  });
}
