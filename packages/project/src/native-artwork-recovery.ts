import type { NativeVisualSource } from '@wc2/domain';
import { sourceDigest } from './editor-source';
import { archiveNativeVisualSource } from './native-visuals';

export { NATIVE_ARTWORK_RENDERER_VERSION } from '@wc2/domain';

export function needsNativeArtworkRecovery(source: NativeVisualSource | undefined): boolean {
  return Boolean(source && (source.artworkRepairVersion === 1
    || source.rendererVersion !== undefined && source.rendererVersion < 2));
}

export async function nativeArtworkGridDigest(source: NativeVisualSource): Promise<string> {
  return sourceDigest(new Uint8Array(source.areaIds.buffer, source.areaIds.byteOffset, source.areaIds.byteLength));
}

export async function nativeArtworkSourceDigest(source: NativeVisualSource): Promise<string> {
  const { recovery: _recovery, ...original } = source;
  const encoded = archiveNativeVisualSource(original);
  const hashes = [];
  for (const file of encoded.files) hashes.push([file.name, await sourceDigest(file.data)]);
  return sourceDigest(JSON.stringify([encoded.descriptor, hashes], (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  }));
}

 
export async function verifyNativeArtworkRecovery(source: NativeVisualSource): Promise<void> {
  const recovery = source.recovery;
  if (!recovery) throw new Error('这张旧地图的错误已写入贴图，工程内缺少修改前原件，无法无损恢复。原地图和草稿已保留，请提供修改前的地图工程。');
  if (recovery.appearance !== source.appearance || recovery.gridSha256 !== await nativeArtworkGridDigest(source)
    || Object.keys(recovery.files).length !== source.files.length) {
    throw new Error('旧地图原件与当前贴图基线不一致，已保留原地图，不能用旧快照覆盖后续修改。');
  }
  for (const file of source.files) {
    if (recovery.files[file.name] !== await sourceDigest(file.data)) {
      throw new Error(`旧地图贴图在烘焙后已有独立修改，已保留原文件：${file.name}`);
    }
  }
  if (recovery.sourceSha256 !== await nativeArtworkSourceDigest(recovery.source)) {
    throw new Error('旧地图恢复原件的内容校验失败，原地图与草稿已保留。');
  }
  if (needsNativeArtworkRecovery(recovery.source)) throw new Error('保留的原件仍含旧版烘焙错误，已保留当前地图，需要更早的原件。');
}

export { sourceDigest as nativeArtworkFileDigest } from './editor-source';
