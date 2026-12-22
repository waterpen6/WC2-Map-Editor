import type { NamedNativeFile } from "./types";

export interface NativeMapFileGroup {
  mapId: number;
  areaData?: NamedNativeFile;
  areaMark?: NamedNativeFile;
  adjacency?: NamedNativeFile;
  economy?: NamedNativeFile;
  metadata?: NamedNativeFile;
  background?: NamedNativeFile;
  runtimeVisuals?: NamedNativeFile[];
  editorSidecar?: NamedNativeFile;
}

function baseName(name: string): string {
  return name.replaceAll("\\", "/").split("/").at(-1)?.toLowerCase() ?? "";
}

function mapId(name: string, pattern: RegExp): number | null {
  const match = baseName(name).match(pattern);
  const id = match?.[1] ? Number.parseInt(match[1], 10) : Number.NaN;
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function indexNativeFiles(files: NamedNativeFile[]): {
  groups: NativeMapFileGroup[];
  mapList?: NamedNativeFile;
} {
  const groups = new Map<number, NativeMapFileGroup>();
  let mapList: NamedNativeFile | undefined;
  const groupFor = (id: number): NativeMapFileGroup => {
    const group = groups.get(id) ?? { mapId: id };
    groups.set(id, group);
    return group;
  };

  for (const file of files) {
    const base = baseName(file.name);
    const sidecarId = mapId(file.name, /^mapeditor([0-9]+)\.zip$/i);
    if (sidecarId) { groupFor(sidecarId).editorSidecar = file; continue; }
    const runtimeId = mapId(file.name, /^(?:map|m)([0-9]+)(?:_[0-9]+(?:@2x)?\.(?:webp|png|pkm|pvr(?:\.ccz)?)|_zone[0-9]+(?:_[0-9]+)?\.(?:webp|png|pkm|pvr(?:\.ccz)?|xml))$/i)
      ?? mapId(file.name, /^mapannotations([0-9]+)\.xml$/i)
      ?? mapId(file.name, /^mapicon-m([0-9]+)-[^/]+\.(?:png|jpe?g|webp)$/i);
    const maskId = /^map([0-9]+)\/[0-9]+\.png$/i.exec(file.name)?.[1];
    if (maskId) {
      (groupFor(Number(maskId)).runtimeVisuals ??= []).push(file);
      continue;
    }
    if (runtimeId) {
      (groupFor(runtimeId).runtimeVisuals ??= []).push({ name: base, data: file.data });
      continue;
    }
    if (base === "maplist.xml") {
      mapList = file;
      continue;
    }
    const areaId = mapId(file.name, /^area([0-9]+)\.bin$/i);
    if (areaId) {
      groupFor(areaId).areaData = file;
      continue;
    }
    const markId = mapId(file.name, /^areamark([0-9]+)\.raw$/i);
    if (markId) {
      groupFor(markId).areaMark = file;
      continue;
    }
    const adjacencyId = mapId(file.name, /^(?:adjion|adjoin)([0-9]+)\.bin$/i);
    if (adjacencyId) {
      const group = groupFor(adjacencyId);
      if (!group.adjacency || base.startsWith("adjion")) group.adjacency = file;
      continue;
    }
    const economyId = mapId(file.name, /^areatax([0-9]+)\.xml$/i);
    if (economyId) {
      groupFor(economyId).economy = file;
      continue;
    }
    const metadataId = mapId(file.name, /^mapmeta([0-9]+)\.xml$/i);
    if (metadataId) { groupFor(metadataId).metadata = file; continue; }
    const sourceId = mapId(file.name, /^map([0-9]+)\.(?:png|webp|jpe?g)$/i);
    if (sourceId) groupFor(sourceId).background = file;
  }

  return {
    groups: [...groups.values()].sort((left, right) => left.mapId - right.mapId),
    ...(mapList ? { mapList } : {})
  };
}
