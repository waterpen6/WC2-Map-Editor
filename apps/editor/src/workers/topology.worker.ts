import {
  createMapDocument,
  generateMapTopology,
  generateRegionTopology,
  generateTerrainTopology,
  type MapArea,
  type MapVisualLayer,
  type TerrainType,
  type TopologyPattern
} from "@wc2/domain";
import { setLocale, t, type Locale } from "@wc2/i18n";
import { finalizeGeneratedAreaTopology } from '@wc2/render-primitives';

interface TopologyRequest {
  mapId: number;
  name: string;
  width: number;
  height: number;
  wrapX: boolean;
  pattern: TopologyPattern;
  areaCount: number;
  seed: number;
  locale: Locale;
  sourceAreaId?: number;
  terrain?: TerrainType;
  areaIds?: Int16Array;
  areas?: Record<number, MapArea>;
  adjacency?: Record<number, number[]>;
  blockedEdges?: string[];
  oneWayEdges?: Array<{ from: number; to: number }>;
  visualLayers?: MapVisualLayer[];
}

type TopologyResult = { map: ReturnType<typeof generateMapTopology>; generatedAreaIds: number[] };
type TopologyResponse = { ok: true; result: TopologyResult } | { ok: false; message: string };

interface WorkerContext {
  onmessage: ((event: MessageEvent<TopologyRequest>) => void) | null;
  postMessage(message: TopologyResponse, transfer?: Transferable[]): void;
}

const context = self as unknown as WorkerContext;

context.onmessage = (event) => {
  try {
    const request = event.data;
    setLocale(request.locale);
    const source = createMapDocument(request.mapId, request.name, request.width, request.height);
    source.wrapX = request.wrapX;
    let result: TopologyResult;
    if (request.sourceAreaId !== undefined || request.terrain !== undefined) {
      if (!request.areaIds || !request.areas || !request.adjacency) throw new Error(t("error.topologySelectionMissing"));
      source.areaIds = request.areaIds;
      source.areas = request.areas;
      source.adjacency = request.adjacency;
      source.blockedEdges = request.blockedEdges ?? [];
      source.oneWayEdges = request.oneWayEdges ?? [];
      source.visualLayers = request.visualLayers ?? source.visualLayers;
      result = request.sourceAreaId !== undefined
        ? generateRegionTopology(source, request.sourceAreaId, request.pattern, request.areaCount, request.seed)
        : generateTerrainTopology(source, request.terrain!, request.pattern, request.areaCount, request.seed);
    } else {
      const map = generateMapTopology(source, request.pattern, request.areaCount, request.seed);
      result = { map, generatedAreaIds: Object.keys(map.areas).map(Number).sort((a, b) => a - b) };
    }
    result.generatedAreaIds = finalizeGeneratedAreaTopology(result.map, result.generatedAreaIds);
    context.postMessage({ ok: true, result }, [result.map.areaIds.buffer]);
  } catch (error) {
    context.postMessage({ ok: false, message: error instanceof Error ? error.message : t("error.topologyGenerate") });
  }
};
