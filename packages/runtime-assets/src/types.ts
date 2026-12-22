import type { WebpEncoder } from "./webp-encoder";
import type { ExportMemorySample, ExportSchedulerDiagnostics } from "./export-memory";
import type { MapDocument } from "@wc2/domain";
import type { NativeAreaFillGeometry, TerrainClipPaths, createAreaFillPathFactory } from "@wc2/render-primitives";

export interface RuntimeAssetFile {
  name: string;
  data: Blob | string | Uint8Array;
}

export interface RuntimeAssetBundle {
  files: RuntimeAssetFile[];
  bakedMap?: Blob;
}

export interface RuntimeAssetProgress {
  scheduler?: ExportSchedulerDiagnostics;
  renderMs?: number;
  recoveryCount?: number;
  recoveryError?: string;
  concurrency?: number;
  phase: "background" | "zones" | "source";
  completed: number;
  total: number;
  message: string;
}

export interface RuntimeAssetOptions {
  nativeArtworkRenderer?: {
    render(map: MapDocument, index: number, edge: number, signal: AbortSignal | undefined,
      geometry: (value: NativeAreaFillGeometry) => void): Promise<ImageBitmap>;
    setMemoryBudget(cacheBytes: number, workingBytes: number): void;
  };
  backgroundTextureSize?: 512 | 1024;
  reclaimMemory?: (pressure: boolean) => Promise<void>;
  onDiagnostics?: (diagnostics: ExportSchedulerDiagnostics) => void;
  readMemory?: () => Promise<ExportMemorySample | null>;
  webpEncoder?: WebpEncoder;
  mapPainter?: RuntimeMapPainter;
  signal?: AbortSignal;
  includeBakedSource?: boolean;
  retainFileData?: boolean;
  onProgress?: (progress: RuntimeAssetProgress) => void;
  onFile?: (file: RuntimeAssetFile) => void | Promise<void>;
  onOverview?: (image: Blob) => void | Promise<void>;
}

export async function publishRuntimeFile(file: RuntimeAssetFile, options: RuntimeAssetOptions): Promise<void> {
  if (!options.onFile) return;
  await options.onFile(file);
  
  if (options.retainFileData === false && !options.includeBakedSource && /\.(?:webp|png|jpe?g)$/i.test(file.name)) {
    file.data = new Blob([]);
  }
}

export interface RuntimeMapTileBounds {
  pixelRatio?: 1 | 2;
  x: number;
  y: number;
  width: number;
  height: number;
  inset: number;
}

 
export interface RuntimeMapPainter {
  prepare?(bounds: RuntimeMapTileBounds, scale?: number): Promise<void>;
  terrainPaths?: TerrainClipPaths;
  areaFillPath?: ReturnType<typeof createAreaFillPathFactory>;
  releaseMemory?(): void;
  releaseBoundaryCache?(): void;
  areaTerrain?(context: CanvasRenderingContext2D, bounds: RuntimeMapTileBounds): void;
   
  areaSprite?(context: CanvasRenderingContext2D, bounds: RuntimeMapTileBounds): boolean;
  setCacheBudget?(bytes: number): void;
  cacheStats?(): { bytes: number; hits: number; misses: number };
  terrain(context: CanvasRenderingContext2D, bounds: RuntimeMapTileBounds): void;
  boundaries(context: CanvasRenderingContext2D, bounds: RuntimeMapTileBounds): void;
  boundaryPaths(bounds: RuntimeMapTileBounds): { coast: Path2D; land: Path2D; sea: Path2D };
}
