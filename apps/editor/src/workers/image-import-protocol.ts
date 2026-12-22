import type { ImageImportOptions, ImageImportProgress, ImageImportResult } from "@wc2/image-import";
import type { Locale } from "@wc2/i18n";
import type { PackedImageGeometry } from './image-import-geometry';

export interface ImageImportRequest {
  width: number;
  height: number;
  pixels?: ArrayBuffer;
  requestId?: number;
  sourceId?: number;
  compactPreview?: boolean;
  nativeContours?: boolean;
  previewRegionsOnly?: boolean;
  terrain?: { width: number; height: number; pixels: ArrayBuffer } | undefined;
  options: ImageImportOptions;
  locale: Locale;
}

export type ImageImportResponse = (
  | { type: "progress"; progress: ImageImportProgress }
  | { type: 'regions'; preview: ImageRegionPreview }
  | { type: 'ready' }
  | { type: 'native-contours'; data: ArrayBuffer }
  | { ok: true; result: ImageImportResult; geometry?: PackedImageGeometry | 'retained'; nativeGeometry?: ArrayBuffer }
  | { ok: false; message: string }) & { requestId?: number };

export type ImageImportControl = { type: 'publish' | 'discard'; requestId: number }
  | { type: 'native-result'; requestId: number; data?: ArrayBuffer; error?: string };

export interface ImageRegionPreview {
  width: number;
  height: number;
  columns: number;
  rows: number;
  areaIds: Int16Array;
  terrain: Uint8Array;
  minimum: number;
  tolerance: number;
}
