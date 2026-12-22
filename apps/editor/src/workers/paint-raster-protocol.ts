import type { PaintStroke } from "@wc2/domain";
import type { Locale } from "@wc2/i18n";
import type { PaintBoundaryGeometry, PaintBoundaryMask } from "@wc2/render-primitives";
import type { PaintTileAddress } from "../render/paint-tile-layout";
import type { PaintScenePatch } from "../render/paint-scene-patch";

export interface PaintRasterScene {
  version: number;
  width: number;
  height: number;
  strokes: PaintStroke[];
  boundaryGeometry: PaintBoundaryGeometry | null;
  boundaryStyle: PaintBoundaryMask["style"];
}

export interface PaintIconTileBatch {
  assetId: string;
  color: string;
  tintMode: PaintStroke["iconTintMode"];
  opacity: number;
  
  instances: Float32Array;
}

export type PaintTileContent =
  | { kind: "raster"; bitmap: ImageBitmap }
  | { kind: "icons"; batches: PaintIconTileBatch[] };

export type PaintRasterRequest = { locale: Locale } & (
  | { type: "interaction"; requestId: number; active: boolean }
  | { type: "scene"; requestId: number; patch: PaintScenePatch; images: Array<[string, ImageBitmap]>; removedImages: string[] }
  | { type: "tile"; requestId: number; version: number; tile: PaintTileAddress; backdrop: ImageBitmap | null; visibleKeys: string[] });

export type PaintRasterResponse =
  | { requestId: number; ok: true; content: PaintTileContent | null }
  | { requestId: number; ok: false; message: string };
