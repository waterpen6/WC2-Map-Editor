import { createDefaultVisualLayers, createMapDocument, mapContentLayer, normalizeMapDimensions, SOURCE_COAST_COMPATIBILITY_VERSION, type MapDocument } from '@wc2/domain';
import { installNativeGenerationSteps, installNativeSourceContoursSteps, type ImageImportOptions, type ImageImportResult } from '@wc2/image-import';
import { message } from '@wc2/i18n';
import { consumeInSlices } from '../services/cooperative-work';
import { imagePreviewGeometry } from '../render/image-preview-geometry';
import { DEFAULT_GENERATED_MAP_STYLE } from './default-map-textures';
import type { ImageReplacementOptions } from './replace-map-from-image';
import { markFullSourceImagePreview } from './materialize-image-preview';
import { nativeImageError } from '../services/native-image-error';
import { fileToImageData, imageDataToPngAsset } from './files';
import { memoryTier } from '../services/memory-budget';
import type { ImageRegionPreview } from '../workers/image-import-protocol';

let lastEncoding: {source: WeakRef<File>; png: Blob} | undefined;

export async function largePreviewInput(file: File, signal?: AbortSignal): Promise<Blob | null> {
  if (memoryTier() !== 'normal') lastEncoding = undefined;
  if (lastEncoding?.source.deref() === file) return lastEncoding.png;
  const header = new Uint8Array(await file.slice(0, 29).arrayBuffer());
  if (header[0] === 137 && header[1] === 80 && header[28] === 0) return file;
  if (header[0] !== 255 || header[1] !== 216) return null;
  const decoded = await fileToImageData(file, undefined, signal);
  URL.revokeObjectURL(decoded.dataUrl);
  const png = await imageDataToPngAsset(decoded.imageData, signal);
  URL.revokeObjectURL(png.dataUrl);
  if (memoryTier() === 'normal') lastEncoding = {source:new WeakRef(file), png:png.blob};
  return png.blob;
}

export async function quickLargeRegions(file: File, options: ImageReplacementOptions,
    width: number, height: number, wrap: boolean, signal: AbortSignal): Promise<ImageRegionPreview> {
  const target=options.targetAreaCount ?? 256;
  const pixels=Math.min(1_500_000, Math.max(240_000,target*24));
  const columns=Math.max(1,Math.min(width/8,Math.round(Math.sqrt(pixels*width/height))));
  const rows=Math.max(1,Math.min(height/8,Math.round(pixels/columns)));
  const bitmap=await createImageBitmap(file,{resizeWidth:columns,resizeHeight:rows,resizeQuality:'medium'});
  const canvas=new OffscreenCanvas(columns,rows);
  let pixelsRgba: Uint8ClampedArray;
  try {
    signal.throwIfAborted();
    const ctx=canvas.getContext('2d',{willReadFrequently:true})!;
    ctx.drawImage(bitmap,0,0);
    pixelsRgba=ctx.getImageData(0,0,columns,rows).data;
  } finally {bitmap.close();}
  const data=new ArrayBuffer(52+pixelsRgba.byteLength), view=new DataView(data);
  const mode=options.subdivideAreas===false?3:options.strictSourceRegions?options.strictSubdivision?4:2:options.reuseExistingAreas?1:0;
  const minimum=options.strictSourceRegions?options.strictMinRegionPixels??16:options.minComponentCells??2;
  const tolerance=options.colorTolerance??18;
  [0x324c5057,columns*8,rows*8,mode,target].forEach((n,i)=>view.setUint32(4*i,n,true));
  view.setFloat64(20,options.landAreaCountRatio??50,true);
  view.setUint32(28,minimum,true);view.setFloat64(32,tolerance,true);
  view.setUint32(40,options.terrainColorMode==='dark-land'?2:options.terrainColorMode==='auto'?0:1,true);
  view.setUint32(44,Number(wrap),true);view.setUint32(48,pixelsRgba.byteLength,true);
  new Uint8Array(data,52).set(pixelsRgba);
  signal.throwIfAborted();
  const id=crypto.randomUUID(), bridge=window.wc2Desktop!;
  const cancel=()=>{void bridge.cancelImageDecode?.(id);};
  signal.addEventListener('abort',cancel,{once:true});
  try {
    const result=await bridge.decodeImagePixels!(id,data);
    signal.throwIfAborted();
    const header=new DataView(result), count=header.getUint32(8,true);
    if(header.getUint32(0,true)!==columns || header.getUint32(4,true)!==rows || !count || count>32768
      || result.byteLength!==12+columns*rows*2+count) throw new Error('Invalid raster preview');
    return {width,height,columns,rows,areaIds:new Int16Array(result,12,columns*rows),
      terrain:new Uint8Array(result,12+columns*rows*2),minimum,tolerance};
  } finally {signal.removeEventListener('abort',cancel);}
}

export async function generateLargePngMap(file: File, dimensions: { width: number; height: number },
  current: MapDocument, options: ImageReplacementOptions, ownedUrls: string[], input: Blob = file): Promise<ImageImportResult> {
  const signal = options.signal;
  const size = options.useSourceSize ? undefined : options.sizePreset ?? options.outputSize;
  const output = normalizeMapDimensions(size?.width ?? dimensions.width * 8, size?.height ?? dimensions.height * 8);
  const mode = options.subdivideAreas === false ? 3 : options.strictSourceRegions ? options.strictSubdivision ? 4 : 2
    : options.reuseExistingAreas ? 1 : 0;
  const recipe: ImageImportOptions = {
    mapId: current.mapId, name: current.name, mode: 'smart', ...{
      terrainColorMode: options.terrainColorMode ?? 'light-land', minComponentCells: options.minComponentCells ?? 2,
      colorTolerance: options.colorTolerance ?? 18, strictMinRegionPixels: options.strictMinRegionPixels ?? 16,
      targetAreaCount: options.targetAreaCount ?? 256, landAreaCountRatio: options.landAreaCountRatio ?? 50,
      reuseExistingAreas: options.reuseExistingAreas === true, strictSourceRegions: options.strictSourceRegions === true,
      strictSubdivision: options.strictSubdivision === true, subdivideAreas: options.subdivideAreas !== false,
      wrapX: current.wrapX, mapWidth: output.width, mapHeight: output.height
    }
  };
  const data = new ArrayBuffer(52 + input.size), view = new DataView(data); let at = 0;
  const u32 = (value: number) => { view.setUint32(at, value, true); at += 4; };
  const f64 = (value: number) => { view.setFloat64(at, value, true); at += 8; };
  u32(0x314c5057); u32(output.width); u32(output.height); u32(mode); u32(recipe.targetAreaCount!);
  const minimumPixels = options.strictSourceRegions ? recipe.strictMinRegionPixels!
    : Math.min(dimensions.width * dimensions.height, Math.ceil(recipe.minComponentCells! * dimensions.width * dimensions.height / (output.width * output.height / 64)));
  f64(recipe.landAreaCountRatio!); u32(minimumPixels);
  f64(recipe.colorTolerance!); u32(recipe.terrainColorMode === 'dark-land' ? 2 : recipe.terrainColorMode === 'auto' ? 0 : 1);
  u32(Number(current.wrapX)); u32(input.size);
  options.onProgress?.(message('operation.readingImage'));
  new Uint8Array(data, at).set(new Uint8Array(await input.arrayBuffer())); signal?.throwIfAborted();
  const id = crypto.randomUUID();
  const abort = () => { void window.wc2Desktop?.cancelImagePreview?.(id); };
  signal?.addEventListener('abort', abort, { once: true });
  let response: ArrayBuffer;
  try { response = await window.wc2Desktop!.calculateImagePreview!(id, data); signal?.throwIfAborted(); }
  catch (cause) { throw nativeImageError(cause); }
  finally { signal?.removeEventListener('abort', abort); }
  const map = createMapDocument(current.mapId, current.name, 8, 8);
  map.imageImport = { mode: 'smart', terrainColorMode: recipe.terrainColorMode!, clusterCount: options.clusterCount ?? 24,
    minComponentCells: recipe.minComponentCells!, colorTolerance: recipe.colorTolerance!, transparentThreshold: 24,
    strictMinRegionPixels: recipe.strictMinRegionPixels!, areaLimitMergePriority: options.areaLimitMergePriority ?? 'sea',
    subdivideAreas: recipe.subdivideAreas! };
  const result: ImageImportResult = { map, warnings: [], detectedAreas: 0 };
  const active = () => !signal?.aborted;
  const offset = await consumeInSlices(installNativeGenerationSteps(result, recipe, response, true), active);
  const { terrainCoast, ...geometry } = await consumeInSlices(installNativeSourceContoursSteps(map, response, offset), active);
  mapContentLayer(map)!.sourceCoastVersion = SOURCE_COAST_COMPATIBILITY_VERSION;
  markFullSourceImagePreview(map);
  imagePreviewGeometry.set(map, { geometry, terrainCoast, fields: null });
  if (options.topologyOnly) return result;
  const mimeType = input === file ? 'image/png' : 'image/jpeg';
  const asset = { name: file.name, mimeType, blob: file.slice(0, file.size, mimeType), dataUrl: URL.createObjectURL(file) };
  ownedUrls.push(asset.dataUrl);
  map.uid = current.uid; map.wrapX = current.wrapX; map.style = { ...DEFAULT_GENERATED_MAP_STYLE };
  for (const area of Object.values(map.areas)) area.color = area.terrain === 'land' ? map.style.landColor : map.style.oceanColor;
  map.layers = { ...current.layers, background: true };
  map.annotationAssets = structuredClone(current.annotationAssets);
  if (current.areaTexture) map.areaTexture = structuredClone(current.areaTexture);
  if (current.oceanTexture) map.oceanTexture = structuredClone(current.oceanTexture);
  const generated = map.visualLayers.find(layer => layer.kind === 'map');
  if (generated?.kind === 'map') generated.sourceCoastVersion = SOURCE_COAST_COMPATIBILITY_VERSION;
  map.visualLayers = createDefaultVisualLayers(map.uid, asset, false).map(layer => layer.kind === 'map' && generated?.kind === 'map'
    ? { ...layer, vectorBoundaries: generated.vectorBoundaries, vectorAreaShapes: generated.vectorAreaShapes,
      sourceCoastVersion: SOURCE_COAST_COMPATIBILITY_VERSION } : layer);
  map.background = { ...asset }; map.sourceColorGrid = { ...asset, name: file.name.replace(/\.(png|jpe?g)$/i, '') + '-source-grid.' + (mimeType === 'image/png' ? 'png' : 'jpg') };
  return result;
}
