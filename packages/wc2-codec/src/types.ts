import type { MapDocument } from "@wc2/domain";

export interface NativeFile {
  name: string;
  data: Uint8Array | string;
  mimeType: string;
}

export interface NativeMapExport {
  mapId: number;
  files: NativeFile[];
  areaCount: number;
  width: number;
  height: number;
}

export interface NativeMapFiles {
  mapId: number;
  name?: string;
  areaData: Uint8Array;
  areaMark: Uint8Array;
  adjacency?: Uint8Array;
  economyXml?: string;
  reportNonContactWarnings?: boolean;
}

export interface NativeMapImport {
  map: MapDocument;
  warnings: string[];
}
