import type { MapVectorBoundary, MapVectorAreaShape, ImageImportRecipe, Rect } from "@wc2/domain";
import type { Locale } from "@wc2/i18n";
import type { BoundaryPolyline } from "@wc2/render-primitives";
import type { BoundaryDistanceFields } from "@/render/boundary-distance-field";
import type { BoundaryInstanceGeometry } from "@/render/boundary-instance-geometry";
import type { PackedCoastline } from './coastline-transfer';
import type { PackedAreaFills } from './area-fill-transfer';
import type { TransferableMapContentVisualLayer } from '../services/project-worker-snapshot';

export const BOUNDARY_GEOMETRY_IDLE_DELAY_MS = 120;
export const BOUNDARY_GEOMETRY_DISPATCH_DELAY_MS = 0;

interface BoundaryGeometryRequestMetadata {
  dirtyBounds?: Rect;
  packedVectorLayer?: TransferableMapContentVisualLayer;
  vectorBoundaries?: MapVectorBoundary[];
  vectorAreaShapes?: MapVectorAreaShape[];
  vectorUpdate?: { baseRevision: number; removedBoundaryIds: string[]; removedShapeIds: number[];
    shapeRemaps?: Array<{ from: number; to: number }>;
    boundaryRemaps?: Array<{ id: string; areaA: number; areaB: number }> };
  sourceCoastVersion?: number;
  imageImport?: ImageImportRecipe;
  fieldPixelBudget?: number;
  rasterUpdate?: { x: number; y: number; width: number; height: number; baseRevision: number };
  canonicalVectors?: boolean;
  requestId: number;
  locale: Locale;
  mapUid: string;
  revision: number;
  terrainRevision: number;
  width: number;
  height: number;
}

export interface BoundaryGeometryBuildRequest extends BoundaryGeometryRequestMetadata {
  mode: "build";
  dirtyBounds?: Rect;
  gridSize: number;
  wrapX: boolean;
  areaIds: Int16Array;
  terrainByAreaId: Uint8Array;
  vectorBoundaries: MapVectorBoundary[];
}

export interface BoundaryGeometryFieldsRequest extends BoundaryGeometryRequestMetadata {
  mode: "fields";
  terrainCoast: Float32Array;
  gridSize: number;
  wrapX: boolean;
  areaIds: Int16Array;
  terrainByAreaId: Uint8Array;
  geometry: BoundaryInstanceGeometry;
}

export interface BoundaryGeometryTerrainFieldsRequest extends BoundaryGeometryRequestMetadata {
  mode: "terrain-fields";
  gridSize: number;
  wrapX: boolean;
  areaIds: Int16Array;
  terrainByAreaId: Uint8Array;
  geometry: BoundaryInstanceGeometry;
}

export type BoundaryGeometryRequest =
  | BoundaryGeometryBuildRequest
  | BoundaryGeometryFieldsRequest
  | BoundaryGeometryTerrainFieldsRequest;

interface BoundaryGeometryMetadata {
  mapUid: string;
  revision: number;
}

export type BoundaryGeometryResponse =
  | {
      ok: true;
      phase: "geometry";
      requestId: number;
      result: BoundaryGeometryMetadata & {
        geometry: BoundaryInstanceGeometry;
        terrainCoast: Float32Array;
        terrainCoastline: readonly BoundaryPolyline[];
        packedCoastline?: PackedCoastline;
        packedTerrainCoastline?: PackedCoastline;
        packedAreaFills?: PackedAreaFills;
      };
    }
  | {
      ok: true;
      phase: "terrain";
      requestId: number;
      result: BoundaryGeometryMetadata & {
        terrainCoast: Float32Array;
      };
    }
  | {
      ok: true;
      phase: "fields";
      requestId: number;
      result: BoundaryGeometryMetadata & {
        fields: BoundaryDistanceFields;
      };
    }
  | {
      ok: false;
      requestId: number;
      message: string;
    };
