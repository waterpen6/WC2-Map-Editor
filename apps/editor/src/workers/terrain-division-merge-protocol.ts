import type {
  MapArea,
  AreaGeometrySnapshot,
  MapContentVisualLayer,
  TerrainDivisionMergePlan,
  TerrainDivisionMergeState,
  SmallAreaMergeAnalysis,
  TerrainType
} from "@wc2/domain";
import type { Locale } from "@wc2/i18n";
import type { TransferableMapContentVisualLayer } from '../services/project-worker-snapshot';
import type { MapLayerDelta } from './map-layer-delta';
import type { PackedTopology } from './topology-transfer';

interface TerrainDivisionMergeRequestBase {
  mapUid: string;
  mapRevision: number;
  geometryRevision: number;
  width: number;
  height: number;
  gridSize: number;
  wrapX: boolean;
  locale: Locale;
  areaIds: Int16Array;
  geometryCache?: AreaGeometrySnapshot | null;
  areas: Record<number, MapArea>;
  adjacency: Record<number, number[]>;
  blockedEdges: string[];
  oneWayEdges?: Array<{ from: number; to: number }> | undefined;
  mapLayer: MapContentVisualLayer | null;
  packedMapLayer?: TransferableMapContentVisualLayer;
  packedTopology?: PackedTopology;
  deferVisuals?: boolean;
  preservedVectorAreaIds?: number[];
}

export type TerrainDivisionMergeRequest = TerrainDivisionMergeRequestBase & (
  | { terrain: TerrainType; plan?: never; maxAreaCells?: never }
  | { terrain?: never; plan: TerrainDivisionMergePlan; multipartSource?: number; maxAreaCells?: never }
  | { terrain?: never; plan?: never; maxAreaCells: number }
);

export interface PreparedTerrainDivisionMerge {
  mapUid: string;
  mapRevision: number;
  geometryRevision: number;
  plan: TerrainDivisionMergePlan;
  repairedFragments?: number;
  rasterBounds?: import('@wc2/domain').Rect;
  affectedAreaIds?: number[];
  state: TerrainDivisionMergeState;
  mapLayer: MapContentVisualLayer | null;
  mapLayerDelta?: MapLayerDelta;
  packedMapLayer?: TransferableMapContentVisualLayer;
  packedTopology?: PackedTopology;
  visualEdit?: { before: number[]; plan: TerrainDivisionMergePlan; after: number[] };
}

export type TerrainDivisionMergeResponse =
  | { analysis: SmallAreaMergeAnalysis }
  | { ok: true; result: PreparedTerrainDivisionMerge | null }
  | { ok: false; message: string };
