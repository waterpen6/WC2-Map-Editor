import { captureNativeVisualSource, cloneMapState, nativeVisualAppearance, nativeVisualObjectChanges, resizeMap, type MapDocument, type NativeVisualFile } from "@wc2/domain";
import { createProjectArchive, readProjectArchive } from "./index";
import type { MapProject } from "@wc2/domain";
import { retainVerifiedRuntimeExport, runtimeVisualIdentity } from './runtime-export-cache';
import { NATIVE_ARTWORK_RENDERER_VERSION } from './native-artwork-recovery';
import { bindNativeAppearanceAssets } from './native-appearance-assets';

export interface EditorSourceBaseline {
  version: 1;
  geometry: string;
  visuals: Record<string, string>;
  rendererVersion?: number;
}

export async function sourceDigest(data: Uint8Array | Blob | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data).buffer
    : data instanceof Blob ? await data.arrayBuffer() : data.slice().buffer;
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), value => value.toString(16).padStart(2, "0")).join("");
}

export async function editorSourceGeometry(map: MapDocument): Promise<string> {
  return `${map.width}:${map.height}:${map.gridSize}:${await sourceDigest(new Uint8Array(map.areaIds.buffer, map.areaIds.byteOffset, map.areaIds.byteLength))}`;
}

export function editorSourceVisualKey(name: string, mapId: number): string {
  return name.replace(new RegExp(`^map${mapId}(?=[_/])`), "map")
    .replace(new RegExp(`^m${mapId}_zone`), "zone");
}

export function isEditorSourceVisual(name: string): boolean {
  return /^(?:map\d+[_/]|m\d+_zone)/i.test(name) && /\.(?:webp|png|jpe?g|xml|pvr(?:\.ccz)?|pkm|ktx)$/i.test(name);
}

export async function editorSourceVisualDigest(name: string, data: Uint8Array | Blob | string, mapId: number): Promise<string> {
  if (!name.endsWith(".xml")) return sourceDigest(data);
  const xml = typeof data === "string" ? data : new TextDecoder().decode(data instanceof Blob ? await data.arrayBuffer() : data);
  const normalized = normalizeVisualMapId(xml, mapId);
  if (/<!DOCTYPE|<!ENTITY/i.test(normalized)) throw new Error("图集 XML 包含不支持的声明");
  const document = new DOMParser().parseFromString(`<atlas>${normalized.replace(/<\?xml[^>]*\?>/g, "")}</atlas>`, "application/xml");
  if (document.querySelector("parsererror")) throw new Error("图集 XML 无法解析");
  const node = (element: Element): unknown => [element.tagName,
    Array.from(element.attributes, attribute => {
      let value = attribute.value;
      if (element.tagName === "Image" && ["x", "y", "w", "h", "refx", "refy", "scale"].includes(attribute.name)
        && value.trim() && Number.isFinite(Number(value))) value = String(Number(value));
      if (element.tagName === "Image" && attribute.name === "name" && /^\d+\.png$/.test(value)) value = `${Number(value.split(".")[0])}.png`;
      return [attribute.name, value];
    }).sort(([a], [b]) => a!.localeCompare(b!)), Array.from(element.childNodes).flatMap(child =>
      child.nodeType === Node.ELEMENT_NODE ? [node(child as Element)]
        : (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) && child.textContent?.trim() ? [child.textContent] : [])];
  return sourceDigest(JSON.stringify(node(document.documentElement)));
}

function normalizeVisualMapId(xml: string, mapId: number): string {
  return xml.replace(new RegExp(`m${mapId}_zone`, "g"), "m_zone").replace(new RegExp(`map${mapId}_`, "g"), "map_");
}

async function legacyVisualDigest(file: NativeVisualFile, mapId: number): Promise<string> {
  return sourceDigest(normalizeVisualMapId(new TextDecoder().decode(file.data), mapId));
}

export async function createEditorSource(project: MapProject, map: MapDocument, signal?: AbortSignal): Promise<Blob> {
  return createProjectArchive({ ...project, activeMapId: map.mapId, maps: [map] }, signal ? { signal } : {});
}

function hasAuthoredGeometry(map: MapDocument): boolean {
  return map.visualLayers.some(layer => layer.kind !== "map"
    || layer.vectorBoundaries.length > 0 || layer.vectorAreaShapes.length > 0);
}

async function restoreUpgradedNativeSource(restored: MapDocument, current: MapDocument,
  actual: Record<string, string>, baseline: EditorSourceBaseline): Promise<boolean> {
  const rendererVersion = baseline.rendererVersion;
  let source = current.nativeVisuals;
  if (!source || (source.rendererVersion ?? 0) < (rendererVersion ?? 0)
    
    
    || (source.rendererVersion ?? 0) < 3
    
    
    
    
    || restored.nativeVisuals && (source.rendererVersion ?? 0) <= (restored.nativeVisuals.rendererVersion ?? 0)
    || source.width !== restored.width || source.height !== restored.height
    || source.gridSize !== restored.gridSize || source.wrapX !== restored.wrapX
    || source.areaIds.length !== restored.areaIds.length
    || !source.areaIds.every((id, index) => id === restored.areaIds[index])) return false;
  if (source.appearance !== nativeVisualAppearance(restored)) {
    
    
    
    
    const backgrounds = Object.keys(baseline.visuals).filter(key => key.startsWith('map_'));
    const unchanged = backgrounds.length > 0 && backgrounds.every(key => baseline.visuals[key] === actual[key])
      && Object.keys(actual).filter(key => key.startsWith('map_')).length === backgrounds.length;
    source = await bindNativeAppearanceAssets(restored, source,
      source.rendererVersion === 3 && !restored.nativeVisuals && unchanged);
    if (source.appearance !== nativeVisualAppearance(restored)) return false;
  }
  const candidate = { ...restored, nativeVisuals: source };
  const objects = nativeVisualObjectChanges(candidate);
  if (objects.labels.size || objects.annotations.size) return false;
  const files = source.files.filter(file => isEditorSourceVisual(file.name));
  if (files.length !== Object.keys(actual).length) return false;
  const keys = new Set<string>();
  for (const file of files) {
    const key = editorSourceVisualKey(file.name, source.mapId);
    if (keys.has(key) || actual[key] !== await editorSourceVisualDigest(file.name, file.data, source.mapId)) return false;
    keys.add(key);
  }
  
  
  restored.nativeVisuals = source;
  return true;
}

export async function restoreEditorSource(current: MapDocument, archive: Uint8Array, metadata: unknown,
  visuals: NativeVisualFile[]): Promise<MapDocument> {
  const baseline = metadata as EditorSourceBaseline;
  if (!baseline || baseline.version !== 1 || typeof baseline.geometry !== "string"
    || Object.keys(baseline).some(key => !["version", "geometry", "visuals", "rendererVersion"].includes(key))
    || baseline.rendererVersion !== undefined && (!Number.isSafeInteger(baseline.rendererVersion) || baseline.rendererVersion < 1)
    || !baseline.visuals || typeof baseline.visuals !== "object" || Array.isArray(baseline.visuals)
    || Object.values(baseline.visuals).some(value => !/^[a-f0-9]{64}$/.test(value))) {
    throw new Error("地图编辑源数据版本或完整性记录无效，原文件已保留。");
  }
  const source = await readProjectArchive(archive);
  if (source.maps.length !== 1) throw new Error("地图编辑源数据必须只包含对应的一张地图。");
  let original = source.maps[0]!;
  if (await editorSourceGeometry(original) !== baseline.geometry) throw new Error("地图编辑源数据与导出基线不一致，不能无损恢复。");
  if (original.width !== current.width || original.height !== current.height) {
    original = resizeMap(original, current.width, current.height);
  }
  const geometryMatches = await editorSourceGeometry(original) === await editorSourceGeometry(current);
  const actual: Record<string, string> = {};
  const compatible = new Set<string>();
  for (const file of visuals.filter(file => isEditorSourceVisual(file.name))) {
    const key = editorSourceVisualKey(file.name, current.mapId);
    actual[key] = await editorSourceVisualDigest(file.name, file.data, current.mapId);
    if (file.name.endsWith(".xml") && actual[key] !== baseline.visuals[key]) {
      const evidence = current.nativeVisuals?.files.find(item => editorSourceVisualKey(item.name, current.mapId) === key);
      if (evidence && await legacyVisualDigest(evidence, current.mapId) === baseline.visuals[key]
        && await editorSourceVisualDigest(evidence.name, evidence.data, current.mapId) === actual[key]) compatible.add(key);
      else if (await legacyVisualDigest(file, current.mapId) === baseline.visuals[key]) compatible.add(key);
    }
  }
  const sameVisuals = Object.keys(actual).length === Object.keys(baseline.visuals).length
    && Object.entries(actual).every(([name, hash]) => baseline.visuals[name] === hash || compatible.has(name));
  const restored = cloneMapState(original);
  const originalMapId = restored.mapId;
  for (const key of ["mapId", "name", "width", "height", "gridSize", "wrapX", "areaIds", "areas", "adjacency",
    "blockedEdges", "oneWayEdges", "labels", "labelGroups", "annotations", "annotationGroups", "annotationAssets",
    "unmappedAreaIds", "roundtrip"] as const) {
    if (current[key] === undefined) delete restored[key];
    else Object.assign(restored, { [key]: current[key] });
  }
  if (originalMapId !== current.mapId) restored.uid = `${restored.uid}-${current.mapId}`;
  if (geometryMatches && Object.values(original.areas).some(area => area.multipartTerritory)) {
    restored.areas = { ...restored.areas };
    for (const area of Object.values(original.areas)) {
      const runtime = restored.areas[area.id];
      if (runtime && area.multipartTerritory) restored.areas[area.id] = { ...runtime, multipartTerritory: true };
    }
  }
  const upgradedVisuals = geometryMatches && await restoreUpgradedNativeSource(restored, current, actual, baseline);
  if ((!geometryMatches || !sameVisuals) && hasAuthoredGeometry(original) && !upgradedVisuals) {
    throw new Error("地图运行资源与独立绘制图层在两端存在无法自动合并的变化，已保留完整源数据；不能用烘焙图覆盖原图层。");
  }
  if ((!sameVisuals || !geometryMatches) && !upgradedVisuals) restored.nativeVisuals = captureNativeVisualSource(restored, visuals.filter(file => file.name !== `mapmeta${current.mapId}.xml`));
  if (sameVisuals && geometryMatches && !restored.nativeVisuals && baseline.rendererVersion === NATIVE_ARTWORK_RENDERER_VERSION
    && await runtimeVisualIdentity(original) === await runtimeVisualIdentity(restored)) {
    await retainVerifiedRuntimeExport(restored, visuals.filter(file => isEditorSourceVisual(file.name)));
  }
  return restored;
}
