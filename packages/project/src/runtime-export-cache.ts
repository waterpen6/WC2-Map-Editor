import { areaVisualTerrain, needsSourceCoastUpgrade, type MapDocument, type NativeVisualFile } from '@wc2/domain';
import { editorSourceGeometry, sourceDigest } from './editor-source';

export interface RetainedRuntimeExport {
  files: { name: string; data: Blob }[];
  overview?: Blob;
  bakedMap?: Blob;
}
const budget = 512 * 1024 * 1024;
const retained = new Map<string, { key: string; bytes: number; value: RetainedRuntimeExport }>();
let retainedBytes = 0;
let generation = 0;

export async function runtimeVisualIdentity(map: MapDocument): Promise<string> {
  const asset = (value: MapDocument['background']) => value ? [value.dataUrl,value.textureSampling,value.bounds] : null;
  const areas = Object.values(map.areas).map(area => [area.id,area.bounds,area.anchors,
    areaVisualTerrain(area),area.type,area.color,area.usesGlobalColor,area.effects]);
  return `${await editorSourceGeometry(map)}:${await sourceDigest(JSON.stringify([
    map.wrapX,map.style,map.layers,areas,map.visualLayers,map.labels,map.labelGroups,map.annotations,
    map.annotationGroups,map.annotationAssets,asset(map.background),asset(map.sourceColorGrid),
    asset(map.sourceMask),asset(map.areaTexture),asset(map.oceanTexture),map.textureLibrary
  ]))}`;
}

export async function retainVerifiedRuntimeExport(map: MapDocument, visuals: NativeVisualFile[]): Promise<void> {
  const id = `${map.uid}:${map.mapId}`;
  const previous = retained.get(id);
  if (previous) { retainedBytes -= previous.bytes; retained.delete(id); }
  
  if (needsSourceCoastUpgrade(map)) return;
  const bytes = visuals.reduce((total,file) => total + file.data.byteLength,0);
  if (!bytes || bytes > budget) return;
  const pendingGeneration = generation;
  const key = await runtimeVisualIdentity(map);
  if (pendingGeneration !== generation) return;
  const replaced = retained.get(id);
  if (replaced) { retainedBytes -= replaced.bytes; retained.delete(id); }
  while (retainedBytes + bytes > budget && retained.size) {
    const first = retained.keys().next().value!;
    retainedBytes -= retained.get(first)!.bytes; retained.delete(first);
  }
  retained.set(id,{key,bytes,value:{files:visuals.map(file=>({name:file.name,data:new Blob([file.data.slice().buffer])}))}});
  retainedBytes += bytes;
}

export function retainRuntimeExportAsset(map: MapDocument, kind: 'overview' | 'bakedMap', bytes: Uint8Array): void {
  const id = `${map.uid}:${map.mapId}`;
  const entry = retained.get(id);
  if (!entry) return;
  const difference = bytes.byteLength - (entry.value[kind]?.size ?? 0);
  if (retainedBytes + difference > budget) {
    retainedBytes -= entry.bytes;
    retained.delete(id);
    return;
  }
  retainedBytes += difference; entry.bytes += difference;
  entry.value[kind] = new Blob([bytes.slice().buffer]);
}

export async function readRetainedRuntimeExport(map: MapDocument): Promise<RetainedRuntimeExport | null> {
  const id = `${map.uid}:${map.mapId}`, entry = retained.get(id);
  if (!entry || entry.key !== await runtimeVisualIdentity(map) || retained.get(id) !== entry) return null;
  retained.delete(id); retained.set(id,entry);
  return entry.value;
}

export function releaseRetainedRuntimeExports(): void { generation++; retained.clear(); retainedBytes = 0; }
