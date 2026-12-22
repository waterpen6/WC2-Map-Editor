import type {
  AreaGeometrySnapshot,
  MapArea,
  MapContentVisualLayer,
  Point,
  Rect,
  SplitFailureReason
} from "@wc2/domain";
import type { Locale } from "@wc2/i18n";
import type { TransferableMapContentVisualLayer } from '../services/project-worker-snapshot';
import type { MapLayerDelta } from './map-layer-delta';
import type { PackedTopology } from './topology-transfer';
import type { MapEditChunk } from './map-edit-transfer';

export interface AreaSplitRequest {
  requestId: number;
  mapUid: string;
  mapRevision: number;
  geometryRevision: number;
  width: number;
  height: number;
  gridSize: number;
  wrapX: boolean;
  nativeArtwork?: boolean;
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
  geometryPoints?: Float64Array;
  points: Point[];
  boundaryStrokeId: string;
}

export interface PreparedAreaSplitState {
  areaIds: Int16Array;
  geometryCache?: AreaGeometrySnapshot | null;
  areas: Record<number, MapArea>;
  adjacency: Record<number, number[]>;
  blockedEdges: string[];
  oneWayEdges?: Array<{ from: number; to: number }> | undefined;
}

export interface AreaSplitAppliedMessage {
  type: "applied";
  requestId: number;
  mapUid: string;
  geometryRevision: number;
}

export type AreaSplitWorkerMessage = AreaSplitRequest | AreaSplitAppliedMessage | MapEditChunk;

interface PreparedAreaSplitBase {
  mapUid: string;
  mapRevision: number;
  geometryRevision: number;
}

export interface PreparedAreaSplitSuccess extends PreparedAreaSplitBase {
  ok: true;
  state: PreparedAreaSplitState;
  mapLayer: MapContentVisualLayer;
  mapLayerDelta?: MapLayerDelta;
  packedTopology?: PackedTopology;
  forwardAreaIds: Int16Array;
  undoAreaIds: Int16Array;
  selectedAreaId: number;
  topologyAreaIds?: number[];
  dirtyBounds?: Rect;
  rasterBounds?: Rect;
}

export interface PreparedAreaSplitFailure extends PreparedAreaSplitBase {
  ok: false;
  reason: SplitFailureReason;
  fused?: true;
  requiredAreaIds?: number;
  availableAreaIds?: number;
}

export type PreparedAreaSplit = PreparedAreaSplitSuccess | PreparedAreaSplitFailure;

export type AreaSplitResponse =
  | { requestId: number; ok: true; result: PreparedAreaSplit }
  | { requestId: number; ok: false; message: string };
