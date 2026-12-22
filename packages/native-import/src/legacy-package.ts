import { MAX_MAP_ID, MAX_NATIVE_AREA_COUNT } from "@wc2/domain";
import type { NativePackageMapMetadata, NativePackageMetadata } from "./package-metadata";
import type { NamedNativeFile } from "./types";

const invalid = (detail: string): never => { throw new Error(`旧版地图包无效：${detail}，已保留原文件。`); };

function integer(value: unknown): number {
  const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(number) || (number as number) < 0) invalid("整数格式");
  return number as number;
}

export function readLegacyPackageMetadata(
  root: Record<string, unknown>, filesByPath: Map<string, NamedNativeFile>
): NativePackageMetadata {
  const version = integer(root.version);
  for (const key of ["mapCoreComplete", "nativeCoreComplete"]) {
    if (root[key] !== undefined && typeof root[key] !== "boolean") invalid(`字段 ${key}`);
  }
  if (version < 1 || version > 3 || root.runtimeTextures !== "remake-webp-fallback"
    || root.mapCoreComplete !== true && root.nativeCoreComplete !== true
    || version >= 2 && (root.contentScope !== "map-only" || root.tiledExport !== true)
    || !Array.isArray(root.mapIds) || !Array.isArray(root.maps)) invalid("能力声明");
  const mapIds = (root.mapIds as unknown[]).map(integer);
  if (!mapIds.length || new Set(mapIds).size !== mapIds.length
    || mapIds.some(id => id < 1 || id > MAX_MAP_ID)
    || (root.maps as unknown[]).length !== mapIds.length) invalid("地图编号");
  for (const required of ["manifest.json", "maplist.xml"]) {
    if (!filesByPath.has(required)) invalid(`缺少 ${required}`);
  }
  const byId = new Map<number, NativePackageMapMetadata>();
  for (const candidate of root.maps as unknown[]) {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) invalid("地图描述");
    const item = candidate as Record<string, unknown>;
    const mapId = integer(item.mapId), width = integer(item.width), height = integer(item.height);
    const areaCount = integer(item.areaCount);
    if (!mapIds.includes(mapId) || byId.has(mapId) || typeof item.name !== "string"
      || width < 8 || width > 12800 || height < 8 || height > 5608 || width % 8 || height % 8
      || areaCount < 1 || areaCount > MAX_NATIVE_AREA_COUNT
      || item.gridSize !== undefined && integer(item.gridSize) !== 8) invalid(`地图 ${mapId} 尺寸或地块描述`);
    byId.set(mapId, { mapId, name: item.name as string, width, height, gridSize: 8, areaCount,
      files: { native: [], runtime: [], metadata: [], editorAssets: [] },
      legacySource: { version: version as 1 | 2 | 3,
        files: [filesByPath.get("manifest.json")!, filesByPath.get("maplist.xml")!] } });
  }
  for (const [key, file] of filesByPath) {
    if (key === "manifest.json" || key === "maplist.xml") continue;
    const core = /^(?:area|adjion|areamark|areatax)(\d+)\.(?:bin|raw|xml)$/.exec(key);
    const background = /^map(\d+)_([1-9]\d*)\.webp$/.exec(key);
    const zone = /^m(\d+)_zone[1-9]\d*_[12]\.(?:xml|webp)$/.exec(key);
    const annotations = /^mapannotations(\d+)\.xml$/.exec(key);
    const auxiliary = /^maps\/(\d+)\/(?:areas|adjacency|labels|symbols|annotations|annotation-assets|native-visuals)\.json$/.exec(key);
    const asset = /^maps\/(\d+)\/(?:assets\/[^/]+|native-source\/(?:recovery\/)?[^/]+)$/.exec(key);
    const source = /^sources\/map(\d+)\.png$/.exec(key);
    const preserved = /^(?:mapmeta(\d+)\.xml|map(\d+)_blank\.(?:bin|xml))$/.exec(key);
    const match = core ?? background ?? zone ?? annotations ?? auxiliary ?? asset ?? source ?? preserved;
    if (!match) invalid(`未授权文件 ${file.name}`);
    const id = integer(match![1] ?? match![2]);
    const map = byId.get(id);
    if (!map) invalid(`文件 ${file.name} 不属于清单中的地图`);
    const target = map!;
    if (core) {
      if (![`area${id}.bin`, `adjion${id}.bin`, `areamark${id}.raw`, `areatax${id}.xml`].includes(key)) invalid(file.name);
      target.files.native.push(file.name);
    } else if (background || zone || annotations) target.files.runtime.push(file.name);
    else {
      target.legacySource!.files.push(file);
      if (auxiliary && !key.endsWith("/symbols.json")) target.files.metadata.push(file.name);
      if (asset) target.files.editorAssets.push(file.name);
      if (source) {
        if (target.files.source) invalid(`地图 ${id} 重复底图`);
        target.files.source = file.name;
      }
    }
  }
  for (const map of byId.values()) {
    const id = map.mapId;
    for (const required of [`area${id}.bin`, `adjion${id}.bin`, `areamark${id}.raw`, `areatax${id}.xml`, `map${id}_1.webp`]) {
      if (!filesByPath.has(required)) invalid(`缺少 ${required}`);
    }
    const xml = map.files.runtime.filter(name => /^m\d+_zone/i.test(name) && name.toLowerCase().endsWith(".xml"));
    const images = map.files.runtime.filter(name => /^m\d+_zone/i.test(name) && name.toLowerCase().endsWith(".webp"));
    if (!xml.length || xml.length !== images.length
      || xml.some(name => !filesByPath.has(name.toLowerCase().replace(/\.xml$/, ".webp")))) invalid(`地图 ${id} 图集不完整`);
  }
  return { version: version as 1 | 2 | 3, mapIds, maps: mapIds.map(id => byId.get(id)!), filesByPath };
}
