import type { ImageImportResult } from "@wc2/image-import";
import { MAX_IMAGE_MINIMUM_CELLS, MAX_IMAGE_COLOR_TOLERANCE } from '@wc2/domain';
import { cloneMapState, mapContentLayer, remapMapPassages, projectAreaIncomeSteps, nonContactAdjacencySteps, restoreNonContactPassages, type MapArea, type MapDocument, type TerrainColorMode, type SourceAsset } from "@wc2/domain";
import { cloneImagePreviewMapState, imagePreviewGeometry } from '../render/image-preview-geometry';
import { t } from "@wc2/i18n";
import { importImageInWorker } from "./image-import-client";
import type { ImageImportPreviewSession } from "./image-import-preview-session";
import { consumeInSlices, yieldToMainThread } from "../services/cooperative-work";
import { fileToImageData, rasterizeImage } from './files';
import { assertSafeImageFile } from './image-file-policy';
import { generateLargePngMap, largePreviewInput } from './large-image-import';
import { STREAM_IMAGE_PIXELS } from '../services/png-stream';

export interface ImageImportRefinement {
  terrainColorMode: TerrainColorMode;
  reuseExistingAreas: boolean;
  strictSourceRegions?: boolean;
  strictSubdivision?: boolean;
  strictMinRegionPixels?: number;
  clusterCount: number;
  minComponentCells: number;
  colorTolerance: number;
  targetAreaCount?: number;
  landAreaCountRatio?: number;
}

export async function snapshotImageRefinementSource(map: MapDocument, signal?: AbortSignal): Promise<MapDocument> {
  throwIfAborted(signal);
  if (map.imageImport?.mode !== 'smart' || map.imageImport.subdivideAreas === false) return cloneImagePreviewMapState(map);
  
  
  const snapshot = cloneMapState({ ...map, areas: {}, areaIds: new Int16Array(0),
    visualLayers: map.visualLayers.map(layer => layer.kind === 'map'
      ? { ...layer, vectorBoundaries: [], vectorAreaShapes: [] } : layer) });
  
  
  const entries = Object.entries(map.areas);
  for (let index = 0; index < entries.length; index += 512) {
    Object.assign(snapshot.areas, structuredClone(Object.fromEntries(entries.slice(index, index + 512))));
    await yieldRefinement(signal);
  }
  snapshot.areaIds = map.areaIds.slice();
  return snapshot;
}

export async function refineImportedMap(
  map: MapDocument,
  refinement: ImageImportRefinement,
  signal?: AbortSignal,
  session?: ImageImportPreviewSession,
  previousSnapshot?: Promise<MapDocument>
): Promise<ImageImportResult> {
  const normalized = normalizeRefinement(refinement);
  const [result, previous] = await Promise.all([
    generateRefinedMap(map, normalized, signal, session), previousSnapshot ?? map
  ]);
  await preserveMapMetadata(previous, result.map, normalized, signal);
  return result;
}

async function generateRefinedMap(
  map: MapDocument, normalized: ImageImportRefinement,
  signal?: AbortSignal, session?: ImageImportPreviewSession
): Promise<ImageImportResult> {
  throwIfAborted(signal);
  if (!map.sourceColorGrid || !map.imageImport) throw new Error(t("error.sourceColorGridMissing"));
  const recipe = map.imageImport;
  const sourceAsset = recipe.mode === "mask" ? map.sourceMask ?? map.sourceColorGrid
    : normalized.strictSourceRegions ? map.background ?? map.sourceColorGrid : map.sourceColorGrid;
  if (recipe.mode === 'smart' && !sourceAsset.bounds && window.wc2Desktop?.decodeImagePixels) {
    const response = sourceAsset.blob ? null : await fetch(sourceAsset.dataUrl, { ...(signal ? { signal } : {}) });
    if (response && !response.ok) throw new Error(t('error.imagePreviewRequest', { status: response.status }));
    const file = new File([sourceAsset.blob ?? await response!.blob()], sourceAsset.name, { type: sourceAsset.mimeType });
    const dimensions = await assertSafeImageFile(file);
    const input = dimensions && dimensions.width * dimensions.height > STREAM_IMAGE_PIXELS
      ? await largePreviewInput(file, signal) : null;
    if (dimensions && input) {
      return generateLargePngMap(file, dimensions, map, { ...normalized, mode: 'smart',
        outputSize: { width: map.width, height: map.height, gridSize: 8 }, subdivideAreas: recipe.subdivideAreas !== false,
        topologyOnly: true, ...(signal ? { signal } : {}) }, [], input);
    }
  }
  const readSource = (asset: SourceAsset, role: "source" | "terrain") => {
    const decode = (_url: string, decodeSignal: AbortSignal | undefined) => dataUrlToImageData(asset.dataUrl, asset.bounds, map, decodeSignal);
    const key = asset.bounds ? `${asset.dataUrl}#${JSON.stringify([asset.bounds, map.width, map.height])}` : asset.dataUrl;
    return session ? session.readUrl(role, key, decode) : decode(key, signal);
  };
  const source = await readSource(sourceAsset, "source");
  throwIfAborted(signal);
  const terrainAsset = recipe.mode === "mask" && map.sourceMask
    ? map.sourceColorGrid.name.endsWith("-terrain-grid.png")
      ? map.sourceColorGrid
      : map.background
    : undefined;
  const terrainImage = terrainAsset ? await readSource(terrainAsset, "terrain") : undefined;
  throwIfAborted(signal);
  const generate = session ? session.run.bind(session) : importImageInWorker;
  const result = await generate(source, {
    mapId: map.mapId,
    name: map.name,
    mode: recipe.mode,
    terrainColorMode: normalized.terrainColorMode,
    mapWidth: map.width,
    mapHeight: map.height,
    clusterCount: normalized.clusterCount,
    minComponentCells: normalized.minComponentCells,
    transparentThreshold: recipe.transparentThreshold,
    colorTolerance: normalized.colorTolerance,
    wrapX: map.wrapX,
    ...((normalized.landAreaCountRatio ?? recipe.landAreaCountRatio) === undefined ? {} : { landAreaCountRatio: normalized.landAreaCountRatio ?? recipe.landAreaCountRatio }),
    ...(recipe.areaLimitMergePriority === undefined ? {} : { areaLimitMergePriority: recipe.areaLimitMergePriority }),
    ...((normalized.targetAreaCount ?? recipe.targetAreaCount) === undefined ? {} : { targetAreaCount: normalized.targetAreaCount ?? recipe.targetAreaCount }),
    subdivideAreas: recipe.subdivideAreas !== false,
    reuseExistingAreas: normalized.reuseExistingAreas,
    strictSourceRegions: normalized.strictSourceRegions === true,
    strictSubdivision: normalized.strictSubdivision === true,
    strictMinRegionPixels: normalized.strictMinRegionPixels ?? 16
  }, terrainImage, signal);
  return result;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error(t("error.operationCanceled"));
  error.name = "AbortError";
  throw error;
}

function normalizeRefinement(refinement: ImageImportRefinement): ImageImportRefinement {
  return {
    terrainColorMode: refinement.terrainColorMode,
    reuseExistingAreas: refinement.reuseExistingAreas,
    strictSourceRegions: refinement.strictSourceRegions === true,
    strictSubdivision: refinement.strictSubdivision === true,
    strictMinRegionPixels: refinement.strictMinRegionPixels ?? 16,
    clusterCount: Math.max(2, Math.min(64, Math.round(refinement.clusterCount))),
    minComponentCells: Math.max(1, Math.min(MAX_IMAGE_MINIMUM_CELLS, Math.round(refinement.minComponentCells))),
    colorTolerance: Math.max(0, Math.min(MAX_IMAGE_COLOR_TOLERANCE, refinement.colorTolerance)),
    ...(refinement.targetAreaCount === undefined ? {} : { targetAreaCount: Math.max(1, Math.min(32768, Math.round(refinement.targetAreaCount))) }),
    ...(refinement.landAreaCountRatio === undefined ? {} : { landAreaCountRatio: Math.max(1, Math.min(99, Math.round(refinement.landAreaCountRatio))) })
  };
}

async function preserveMapMetadata(
  previous: MapDocument,
  next: MapDocument,
  refinement: ImageImportRefinement,
  signal?: AbortSignal
): Promise<void> {
  next.uid = previous.uid;
  if (previous.roundtrip) next.roundtrip = { ...previous.roundtrip, transform: { ...previous.roundtrip.transform } };
  next.style = structuredClone(previous.style);
  next.layers = structuredClone(previous.layers);
  next.labels = structuredClone(previous.labels);
  next.annotations = structuredClone(previous.annotations);
  next.annotationAssets = structuredClone(previous.annotationAssets);
  copyAsset(previous, next, "background");
  copyAsset(previous, next, "sourceMask");
  copyAsset(previous, next, "sourceColorGrid");
  copyAsset(previous, next, "areaTexture");
  copyAsset(previous, next, "oceanTexture");
  if (previous.textureLibrary) next.textureLibrary = previous.textureLibrary.map(asset => ({ ...asset }));
  next.imageImport = { ...previous.imageImport!, ...refinement };

  const mapping = await mapAreaMetadata(previous, next, signal);
  const generatedGeometry = mapContentLayer(next);
  
  
  next.visualLayers = previous.visualLayers.map(layer => {
    if (layer.kind !== 'map') return layer;
    const { sourceCoastVersion: _oldCoastVersion, ...metadata } = layer;
    return { ...metadata, vectorBoundaries: generatedGeometry?.vectorBoundaries ?? [],
      vectorAreaShapes: generatedGeometry?.vectorAreaShapes ?? [],
      ...(generatedGeometry?.sourceCoastVersion === undefined ? {} : { sourceCoastVersion: generatedGeometry.sourceCoastVersion }) };
  });
  let processed = 0;
  for (const [nextId, previousId] of mapping.nextToPrevious) {
    const source = previous.areas[previousId];
    const target = next.areas[nextId];
    if (!source || !target) continue;
    applyEditableProperties(target, source);
    if (refinement.strictSourceRegions || (previous.imageImport?.terrainColorMode ?? "auto") !== refinement.terrainColorMode) {
      delete target.visualTerrain;
    }
    if (target.visualTerrain !== undefined && target.visualTerrain !== target.terrain) imagePreviewGeometry.delete(next);
    if (++processed % 512 === 0) await yieldRefinement(signal);
  }
  const incomeRelations = new Map<number, Map<number, number>>();
  for (const [target, sources] of mapping.overlaps) {
    const origins = new Set<number>();
    const xmlOrigins = new Set<number>();
    for (const [source, count] of sources) {
      const weights = incomeRelations.get(source) ?? new Map<number, number>();
      weights.set(target, count);
      incomeRelations.set(source, weights);
      for (const origin of previous.areas[source]?.sourceAreaIds ?? []) origins.add(origin);
      for (const origin of previous.areas[source]?.sourceXmlIds ?? []) xmlOrigins.add(origin);
    }
    if (next.areas[target]) next.areas[target]!.sourceAreaIds = [...origins].sort((a, b) => a - b);
    if (next.areas[target]) next.areas[target]!.sourceXmlIds = [...xmlOrigins].sort((a, b) => a - b);
    if (++processed % 512 === 0) await yieldRefinement(signal);
  }
  await yieldRefinement(signal);
  await consumeInSlices(projectAreaIncomeSteps(next, new Map(Object.values(previous.areas).map(area => [area.id, area])), incomeRelations), () => !signal?.aborted);
  await yieldRefinement(signal);
  for (const area of Object.values(next.areas)) {
    if (!area.usesGlobalColor) continue;
    area.color = area.terrain === "sea" ? next.style.oceanColor : next.style.landColor;
  }
  const passages = previous.blockedEdges.length || previous.oneWayEdges?.length
    ? remapMapPassages(previous, id => mapping.previousToNext.get(id))
    : { blockedEdges: [], oneWayEdges: [] };
  const remoteAdjacency = await consumeInSlices(nonContactAdjacencySteps(previous), () => !signal?.aborted);
  const remote = remapMapPassages({ ...previous, adjacency: remoteAdjacency }, id => mapping.previousToNext.get(id));
  await yieldRefinement(signal);
  restoreNonContactPassages(next, remote.adjacency, passages);
  applyMapEntryCosts(next, mapEntryCosts(previous, id => mapping.previousToNext.get(id)));
  for (const area of Object.values(next.areas)) {
    for (const from of Object.keys(area.entryCosts ?? {})) {
      if (!next.adjacency[Number(from)]?.includes(area.id)) delete area.entryCosts![Number(from)];
    }
  }
}

async function mapAreaMetadata(previous: MapDocument, next: MapDocument, signal?: AbortSignal): Promise<{
  nextToPrevious: Map<number, number>;
  previousToNext: Map<number, number>;
  overlaps: Map<number, Map<number, number>>;
}> {
  const counts = new Map<number, Map<number, number>>();
  const add = (previousId: number, nextId: number, count: number) => {
    if (previousId < 0 || nextId < 0) return;
    const targets = counts.get(nextId) ?? new Map<number, number>();
    targets.set(previousId, (targets.get(previousId) ?? 0) + count);
    counts.set(nextId, targets);
  };
  if (previous.width === next.width && previous.height === next.height && previous.gridSize === next.gridSize) {
    let nextYield = 131072;
    for (let cell = 0; cell < previous.areaIds.length;) {
      const start = cell, previousId = previous.areaIds[cell]!, nextId = next.areaIds[cell]!;
      while (++cell < previous.areaIds.length && previous.areaIds[cell] === previousId && next.areaIds[cell] === nextId) {   }
      add(previousId, nextId, cell - start);
      if (cell >= nextYield) { await yieldRefinement(signal); nextYield = cell + 131072; }
    }
  } else {
  const step = Math.min(previous.gridSize, next.gridSize);
  const columns = Math.min(previous.width, next.width) / step, rows = Math.min(previous.height, next.height) / step;
  const previousColumns = previous.width / previous.gridSize, nextColumns = next.width / next.gridSize;
  for (let y = 0; y < rows; y++) {
    const previousRow = Math.floor(y * step / previous.gridSize) * previousColumns;
    const nextRow = Math.floor(y * step / next.gridSize) * nextColumns;
    for (let x = 0; x < columns;) {
      const start = x, previousId = previous.areaIds[previousRow + Math.floor(x * step / previous.gridSize)]!;
      const nextId = next.areaIds[nextRow + Math.floor(x * step / next.gridSize)]!;
      while (++x < columns && previous.areaIds[previousRow + Math.floor(x * step / previous.gridSize)] === previousId
        && next.areaIds[nextRow + Math.floor(x * step / next.gridSize)] === nextId) {   }
      add(previousId, nextId, x - start);
    }
    if (y % 32 === 31) await yieldRefinement(signal);
  }
  }
  const nextToPrevious = new Map<number, number>();
  const previousCandidates = new Map<number, Array<{ nextId: number; count: number }>>();
  for (const [nextId, candidates] of counts) {
    const best = [...candidates].sort((left, right) => right[1] - left[1] || left[0] - right[0])[0];
    if (!best) continue;
    nextToPrevious.set(nextId, best[0]);
    const list = previousCandidates.get(best[0]) ?? [];
    list.push({ nextId, count: best[1] });
    previousCandidates.set(best[0], list);
  }
  const previousToNext = new Map<number, number>();
  for (const [previousId, candidates] of previousCandidates) {
    previousToNext.set(previousId, candidates.sort((left, right) => right.count - left.count || left.nextId - right.nextId)[0]!.nextId);
  }
  return { nextToPrevious, previousToNext, overlaps: counts };
}

async function yieldRefinement(signal?: AbortSignal): Promise<void> {
  await yieldToMainThread(signal);
}

function applyEditableProperties(target: MapArea, source: MapArea): void {
  target.name = source.name;
  target.color = source.color;
  target.usesGlobalColor = source.usesGlobalColor;
  target.type = source.type;
  target.tax = source.tax;
  target.industry = source.industry;
  target.movementCost = source.movementCost ?? 1;
  target.unitCapacity = source.unitCapacity ?? 4;
  for (const key of ["attackBonus", "defenseBonus"] as const) {
    if (source[key] === undefined) delete target[key];
    else target[key] = source[key];
  }
  if (source.visualTerrain !== undefined) target.visualTerrain = source.visualTerrain;
  target.tags = [...source.tags];
  target.effects = { ...source.effects };
}

function copyAsset(
  previous: MapDocument,
  next: MapDocument,
  role: "background" | "sourceMask" | "sourceColorGrid" | "areaTexture" | "oceanTexture"
): void {
  const asset = previous[role];
  if (asset) next[role] = { ...asset };
}

async function dataUrlToImageData(source: string, bounds?: SourceAsset['bounds'], map?: Pick<MapDocument, 'width' | 'height'>,
  signal?: AbortSignal): Promise<ImageData> {
  signal?.throwIfAborted();
  if (!bounds) {
    const response = await fetch(source, signal ? { signal } : {});
    if (!response.ok) throw new Error(t('error.sourceGridDecode'));
    const blob = await response.blob();
    if (/^image\/(png|jpeg|webp)$/i.test(blob.type)) {
      const decoded = await fileToImageData(new File([blob], 'source-grid', { type: blob.type }), undefined, signal);
      URL.revokeObjectURL(decoded.dataUrl);
      return decoded.imageData;
    }
  }
  return new Promise((resolve, reject) => {
    const image = new Image();
    const abort = () => { cleanup(); reject(signal!.reason); };
    const cleanup = () => {
      signal?.removeEventListener('abort', abort);
      image.onload = image.onerror = null;
      image.src = '';
    };
    if (signal?.aborted) { reject(signal.reason); return; }
    signal?.addEventListener('abort', abort, { once: true });
    image.onload = async () => {
      try {
        const sx = bounds ? image.naturalWidth / bounds.width : 1;
        const sy = bounds ? image.naturalHeight / bounds.height : 1;
        const width = bounds && map ? Math.max(1, Math.round(map.width * sx)) : image.naturalWidth;
        const height = bounds && map ? Math.max(1, Math.round(map.height * sy)) : image.naturalHeight;
        resolve(await rasterizeImage(image, width, height, true, signal,
          { x: (bounds?.x ?? 0) * sx, y: (bounds?.y ?? 0) * sy, width: image.naturalWidth, height: image.naturalHeight }));
      } catch (error) { reject(error); }
      finally {
        cleanup();
      }
    };
    image.onerror = () => { cleanup(); reject(new Error(t("error.sourceGridDecode"))); };
    image.src = source;
  });
}
import { mapEntryCosts, applyMapEntryCosts } from "@wc2/domain";
