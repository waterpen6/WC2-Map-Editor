import type { MapDocument } from "@wc2/domain";
import { canonicalizeNativeAdjacency } from "../../native-adjacency.mjs";
import { readZipFiles } from "./archive";
import type { NativeMapFileGroup } from "./file-index";
import { readNativePackageMetadata } from "./package-metadata";
import type { NamedNativeFile, NativeImportLimits } from "./types";

const decoder = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

export async function readEditorSidecar(group: NativeMapFileGroup, map: MapDocument, limits: NativeImportLimits) {
  if (!group.editorSidecar) return undefined;
  const fail = (): never => { throw new Error(`地图 ${map.mapId} 的编辑元数据与运行文件不一致，原工程已保留。`); };
  const files = await readZipFiles(group.editorSidecar.data, { ...limits,
    maxUncompressedBytes: Math.min(limits.maxUncompressedBytes, limits.maxArchiveBytes), maxEntries: 10000
  }, "editor.json");
  const header = JSON.parse(decoder.decode(files.find(file => file.name === "editor.json")!.data));
  const descriptor = header?.map;
  if (header?.format !== "wc2-editor-map-sidecar" || header.version !== 1
    || Object.keys(header).some(key => !["format", "version", "map", "coreSha256"].includes(key))
    || descriptor?.mapId !== map.mapId || descriptor.width !== map.width || descriptor.height !== map.height
    || descriptor.gridSize !== map.gridSize || descriptor.areaCount !== Object.keys(map.areas).length
    || !header.coreSha256 || typeof header.coreSha256 !== "object") fail();
  const core = [group.areaData, group.adjacency, group.areaMark].map(file => file ?? fail());
  if (Object.keys(header.coreSha256).length !== core.length) fail();
  for (const file of core) {
    const expected = header.coreSha256[file.name]
      ?? (file === group.adjacency ? header.coreSha256[`adjion${map.mapId}.bin`] : undefined);
    if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected)) fail();
    const bytes = file === group.adjacency ? canonicalizeNativeAdjacency(file.data, descriptor.areaCount) : file.data;
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice().buffer));
    if (Array.from(digest, value => value.toString(16).padStart(2, "0")).join("") !== expected) {
      if (file !== group.adjacency) fail();
      const originalDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", file.data.slice().buffer));
      if (Array.from(originalDigest, value => value.toString(16).padStart(2, "0")).join("") !== expected) fail();
    }
  }
  const native = [...core, group.economy].map(file => file ?? fail());
  const runtime = [...(group.runtimeVisuals ?? []), ...(group.metadata ? [group.metadata] : [])];
  descriptor.files = { ...descriptor.files, native: native.map(file => file.name), runtime: runtime.map(file => file.name) };
  const json = (name: string, data: unknown): NamedNativeFile => ({ name, data: encoder.encode(JSON.stringify(data)) });
  const metadata = readNativePackageMetadata([
    json("manifest.json", { format: "wc2-map-package", version: 4, contentScope: "map-only", mapCoreComplete: true,
      mapIds: [map.mapId], maps: [descriptor] }),
    { name: "maplist.xml", data: new Uint8Array() }, ...native, ...runtime,
    ...files.filter(file => file.name !== "editor.json")
  ]);
  return metadata;
}
