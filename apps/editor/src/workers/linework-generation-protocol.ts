import type {
  AreaGeometrySnapshot,
  LineworkStroke,
  MapArea,
  MapContentVisualLayer,
  Rect,
  SplitFailureReason
} from "@wc2/domain";
import type { Locale } from "@wc2/i18n";
import type { PreparedAreaSplitState } from "./area-split-protocol";
import type { TransferableMapContentVisualLayer } from '../services/project-worker-snapshot';
import type { PackedTopology } from './topology-transfer';
import type { MapLayerDelta } from './map-layer-delta';
import type { BoundaryPolyline } from '@wc2/render-primitives';

export interface LineworkGenerationRequest {
  requestId: number;
  mapUid: string;
  mapRevision: number;
  geometryRevision: number;
  width: number;
  height: number;
  gridSize: number;
  wrapX: boolean;
  nativeArtwork?: boolean;
  landColor: string;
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
  lineworkLayerId: string;
  strokes: LineworkStroke[];
  coastline?: readonly BoundaryPolyline[];
}

interface PreparedLineworkGenerationBase {
  mapUid: string;
  mapRevision: number;
  geometryRevision: number;
  lineworkLayerId: string;
}

export interface PreparedLineworkGenerationSuccess extends PreparedLineworkGenerationBase {
  ok: true;
  state: PreparedAreaSplitState;
  mapLayer: MapContentVisualLayer;
  packedMapLayer?: TransferableMapContentVisualLayer;
  packedTopology?: PackedTopology;
  mapLayerDelta?: MapLayerDelta;
  forwardAreaIds: Int16Array;
  undoAreaIds: Int16Array;
  selectedAreaIds: number[];
  consumedStrokeIds: string[];
  pathCount: number;
  autoClosedCount: number;
  terrainChanged: boolean;
  dirtyBounds?: Rect;
}

export interface PreparedLineworkGenerationFailure extends PreparedLineworkGenerationBase {
  ok: false;
  reason: "no-linework" | SplitFailureReason;
  requiredAreaIds?: number;
  availableAreaIds?: number;
}

export type PreparedLineworkGeneration =
  | PreparedLineworkGenerationSuccess
  | PreparedLineworkGenerationFailure;

export type LineworkGenerationResponse =
  | { requestId: number; type: "progress"; completed: number; total: number }
  | { requestId: number; type: "result"; ok: true; result: PreparedLineworkGeneration }
  | { requestId: number; type: "result"; ok: false; message: string };
