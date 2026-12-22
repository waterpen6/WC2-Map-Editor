import { assertImageLayerBounds, assertMapDimensions, MAX_MAP_ID, NATIVE_GRID_SIZE, type NativeVisualSource } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { PROJECT_ARCHIVE_LIMITS, mapEntryByteLimit } from "./limits";

export interface ArchivedNativeVisualSource extends Omit<NativeVisualSource, "areaIds" | "files" | "recovery"> {
  areaIdsFile: string;
  files: Array<{ name: string; file: string }>;
  recovery?: Omit<NonNullable<NativeVisualSource['recovery']>, 'source'> & { source: ArchivedNativeVisualSource };
}

function invalid(): never { throw new Error(t("error.nativeVisualSourceInvalid")); }

export function isNativeVisualFileName(name: string, mapId: number): boolean {
  return new RegExp(`^(?:map${mapId}_[1-9][0-9]*(?:@2x)?\\.(?:webp|png|pkm|pvr(?:\\.ccz)?)|m${mapId}_zone[1-9][0-9]*(?:_[1-9][0-9]*)?\\.(?:xml|webp|png|pkm|pvr(?:\\.ccz)?)|mapannotations${mapId}\\.xml)$`).test(name);
}

export function parseArchivedNativeVisualSource(value: unknown, prefix = 'native-source', allowRecovery = true): ArchivedNativeVisualSource {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const item = value as ArchivedNativeVisualSource;
  if (item.canvasBounds !== undefined) assertImageLayerBounds(item.canvasBounds);
  if (item.editable !== undefined && typeof item.editable !== "boolean") invalid();
  if (item.version !== 1 || !Number.isInteger(item.mapId) || item.mapId < 1 || item.mapId > MAX_MAP_ID
    || item.gridSize !== NATIVE_GRID_SIZE || typeof item.wrapX !== "boolean"
    || typeof item.appearance !== "string" || item.appearance.length > PROJECT_ARCHIVE_LIMITS.maxProjectJsonBytes
    || item.areaIdsFile !== `${prefix}/area-ids.bin`) invalid();
  for (const version of [item.rendererVersion, item.artworkRepairVersion]) {
    if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) invalid();
  }
  if (item.appearanceAssetHashes !== undefined && (!item.appearanceAssetHashes || typeof item.appearanceAssetHashes !== 'object'
    || Array.isArray(item.appearanceAssetHashes) || Object.values(item.appearanceAssetHashes).some(hash => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)))) invalid();
  if (item.recovery !== undefined) {
    const recovery = item.recovery;
    if (!allowRecovery || !recovery || recovery.version !== 1 || typeof recovery.appearance !== 'string'
      || recovery.appearance.length > PROJECT_ARCHIVE_LIMITS.maxProjectJsonBytes
      || !/^[a-f0-9]{64}$/.test(recovery.gridSha256) || !/^[a-f0-9]{64}$/.test(recovery.sourceSha256)
      || !recovery.files || typeof recovery.files !== 'object'
      || Array.isArray(recovery.files) || Object.values(recovery.files).some(hash => typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))) invalid();
    parseArchivedNativeVisualSource(recovery.source, `${prefix}/recovery`, false);
  }
  assertMapDimensions(item.width, item.height);
  if (!Array.isArray(item.files) || item.files.length === 0 || item.files.length > 50000) invalid();
  const names = new Set<string>();
  for (const [index, file] of item.files.entries()) {
    if (!file || typeof file.name !== "string" || !isNativeVisualFileName(file.name, item.mapId)
      || file.file !== `${prefix}/${index}.bin` || names.has(file.name)) invalid();
    if (Object.prototype.hasOwnProperty.call(file, "data")) invalid();
    names.add(file.name);
  }
  if (item.recovery && (Object.keys(item.recovery.files).length !== names.size
    || [...names].some(name => !Object.prototype.hasOwnProperty.call(item.recovery!.files, name)))) invalid();
  const tiles = Math.ceil(item.width / 500) * Math.ceil(item.height / 500);
  for (let index = 1; index <= tiles; index += 1) {
    if (!["webp", "png", "pkm", "pvr", "pvr.ccz"].some(ext => names.has(`map${item.mapId}_${index}.${ext}`) || names.has(`map${item.mapId}_${index}@2x.${ext}`))) invalid();
  }
  const backgroundIds = new Set([...names].flatMap(name => {
    const match = new RegExp(`^map${item.mapId}_([1-9][0-9]*)(?:@2x)?\\.(?:webp|png|pkm|pvr(?:\\.ccz)?)$`).exec(name);
    return match ? [Number(match[1])] : [];
  }));
  if (backgroundIds.size !== tiles) invalid();
  for (const list of [item.bakedLabels, item.bakedAnnotations]) {
    if (!Array.isArray(list) || list.length > 100000) invalid();
    const ids = new Set<string>();
    for (const object of list) {
      if (!object || typeof object !== "object" || typeof object.id !== "string" || ids.has(object.id)) invalid();
      ids.add(object.id);
    }
  }
  return item;
}

export function archiveNativeVisualSource(source: NativeVisualSource, prefix = 'native-source', allowRecovery = true): {
  descriptor: ArchivedNativeVisualSource;
  files: Array<{ name: string; data: Uint8Array }>;
} {
  const { areaIds, files, recovery, ...metadata } = source;
  if (recovery && !allowRecovery) invalid();
  const original = recovery && archiveNativeVisualSource(recovery.source, `${prefix}/recovery`, false);
  const descriptor = parseArchivedNativeVisualSource({ ...metadata,
    ...(recovery && original ? { recovery: { ...recovery, source: original.descriptor } } : {}),
    areaIdsFile: `${prefix}/area-ids.bin`,
    files: files.map(({ data: _data, ...metadata }, index) => ({ ...metadata, file: `${prefix}/${index}.bin` })) }, prefix, allowRecovery);
  return { descriptor, files: [
    { name: descriptor.areaIdsFile, data: new Uint8Array(areaIds.buffer, areaIds.byteOffset, areaIds.byteLength) },
    ...files.map((file, index) => ({ name: descriptor.files[index]!.file, data: file.data })),
    ...original?.files ?? []
  ] };
}

export function nativeVisualSourceEntryNames(source: ArchivedNativeVisualSource): string[] {
  return [source.areaIdsFile, ...source.files.map(file => file.file),
    ...(source.recovery ? nativeVisualSourceEntryNames(source.recovery.source) : [])];
}

export function restoreNativeVisualSource(value: unknown, read: (path: string) => Uint8Array,
  prefix = 'native-source', allowRecovery = true): NativeVisualSource {
  const descriptor = parseArchivedNativeVisualSource(value, prefix, allowRecovery);
  const readBounded = (path: string): Uint8Array => {
    const bytes = read(path);
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > mapEntryByteLimit(path)) invalid();
    return bytes;
  };
  const marks = readBounded(descriptor.areaIdsFile);
  if (marks.byteLength !== descriptor.width / descriptor.gridSize * (descriptor.height / descriptor.gridSize) * 2) invalid();
  const { areaIdsFile: _marks, files, recovery, ...metadata } = descriptor;
  return { ...metadata, areaIds: new Int16Array(marks.slice().buffer),
    ...(recovery ? { recovery: { ...recovery, source: restoreNativeVisualSource(recovery.source, read, `${prefix}/recovery`, false) } } : {}),
    files: files.map(({ file, ...metadata }) => ({ ...metadata, data: readBounded(file) })) };
}
