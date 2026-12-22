import { captureNativeVisualSource, nativeVisualTransform, needsNativeBoundaryUpgrade, type MapProject, type NativeVisualSource, type MapDocument } from '@wc2/domain';
import { archiveNativeVisualSource, restoreNativeVisualSource, needsNativeArtworkRecovery,
  verifyNativeArtworkRecovery, nativeArtworkFileDigest, nativeArtworkGridDigest, nativeArtworkSourceDigest, NATIVE_ARTWORK_RENDERER_VERSION, bindNativeAppearanceAssets } from '@wc2/project';
import { createRuntimeAssets, readNativeAtlasFrames, withNativeArtworkImage, type RuntimeAssetOptions } from '@wc2/runtime-assets';
import { existingZeroAreaFrames } from './native-empty-frames';

const MIGRATION = 'native-artwork-source-recovery-v2';
export { NativeArtworkWorkerClient } from './native-artwork-client';

export class NativeArtworkRecoveryRequiredError extends Error {
  override name = 'NativeArtworkRecoveryRequiredError';
  constructor(mapName: string) {
    super(`地图“${mapName}”的错误已写入贴图，工程内缺少修改前原件。请点击“选择原件修复”选择同一工程的修改前文件；当前地图与草稿已保留。`);
  }
}

export interface NativeCompatibilityHost {
  saveBackup(projectId: string, kind: string, data: Blob): Promise<string>;
  readBackup(key: string): Promise<Blob | null>;
  log?(level: 'info' | 'error', code: string, message: string, details: Record<string, unknown>): void;
  runtime?: RuntimeAssetOptions;
  createRenderer?(): NonNullable<RuntimeAssetOptions['nativeArtworkRenderer']> & { dispose(): void };
}

export function needsNativeCompatibilityUpgrade(map: MapDocument): boolean {
  const source = map.nativeVisuals;
  return !!source && (needsNativeArtworkRecovery(source) || needsNativeBoundaryUpgrade(source));
}

export function createNativeArtworkCompatibility(host: NativeCompatibilityHost) {
const { saveBackup: saveCompatibilityBackup, readBackup: readCompatibilityBackup } = host;
const writeDesktopLog = host.log ?? (() => {});
async function withSelectedOriginal(project: MapProject, mapUid: string, source: NativeVisualSource, original: MapProject) {
  const map = original.maps.find(map => map.uid === mapUid);
  if (original.id !== project.id || !map?.nativeVisuals) throw new Error('所选原件不属于同一工程和地图，未替换任何内容。');
  const { recovery: _recovery, ...clean } = map.nativeVisuals;
  if (needsNativeArtworkRecovery(clean)) throw new Error('所选原件仍含旧版烘焙错误，请选择修改前的更早原件。');
  if (clean.canvasBounds) {
    const sx = source.width / map.width, sy = source.height / map.height;
    clean.canvasBounds = { x: clean.canvasBounds.x * sx, y: clean.canvasBounds.y * sy,
      width: clean.canvasBounds.width * sx, height: clean.canvasBounds.height * sy };
  }
  const files: Record<string, string> = {};
  for (const file of source.files) files[file.name] = await nativeArtworkFileDigest(file.data);
  return { ...source, recovery: { version: 1 as const, appearance: source.appearance,
    gridSha256: await nativeArtworkGridDigest(source), sourceSha256: await nativeArtworkSourceDigest(clean), files, source: clean } };
}



async function persistSource(projectId: string, mapUid: string, source: NativeVisualSource, role: string) {
  const encoded = archiveNativeVisualSource(source);
  const entries: Record<string, string> = {};
  for (const file of encoded.files) {
    entries[file.name] = await saveCompatibilityBackup(projectId, 'native-artwork-resource-v1', new Blob([file.data.slice().buffer]));
  }
  return saveCompatibilityBackup(projectId, `${MIGRATION}-${role}`, new Blob([JSON.stringify({
    version: 1, projectId, mapUid, descriptor: encoded.descriptor, entries
  })], { type: 'application/json' }));
}

async function readSource(key: string, projectId: string, mapUid: string): Promise<NativeVisualSource> {
  const blob = await readCompatibilityBackup(key);
  if (!blob) throw new Error('原生贴图升级备份无法回读，原地图已保留。');
  const saved = JSON.parse(await blob.text());
  if (saved.version !== 1 || saved.projectId !== projectId || saved.mapUid !== mapUid) {
    throw new Error('原生贴图升级备份目标不一致，原地图已保留。');
  }
  const files = new Map<string, Uint8Array>();
  for (const [name, reference] of Object.entries(saved.entries)) {
    const data = await readCompatibilityBackup(reference as string);
    if (!data) throw new Error(`原生贴图升级资源无法回读：${name}`);
    files.set(name, new Uint8Array(await data.arrayBuffer()));
  }
  return restoreNativeVisualSource(saved.descriptor, path => {
    const data = files.get(path);
    if (!data) throw new Error(`原生贴图升级缺少资源：${path}`);
    return data;
  });
}

async function verifySource(expected: NativeVisualSource, restored: NativeVisualSource) {
  const before = archiveNativeVisualSource(expected), after = archiveNativeVisualSource(restored);
  if (JSON.stringify(before.descriptor) !== JSON.stringify(after.descriptor) || before.files.length !== after.files.length) {
    throw new Error('原生贴图升级回读的尺寸、位置或扩展字段不一致，原地图已保留。');
  }
  for (const [index, file] of before.files.entries()) {
    const actual = after.files[index]!;
    if (file.name !== actual.name || await nativeArtworkFileDigest(file.data) !== await nativeArtworkFileDigest(actual.data)) {
      throw new Error(`原生贴图升级回读的像素或归属不一致：${file.name}`);
    }
  }
}

async function verifyPixels(source: NativeVisualSource, assertCurrent: () => void, requireCoverage = false,
  preservedEmpty: ReadonlySet<number> = new Set()) {
  const frames = readNativeAtlasFrames(source);
  const required = new Set(source.areaIds);
  for (const id of required) if (id >= 0 && !frames.has(id)) {
    throw new Error(`恢复原件缺少地块 ${id} 的原生图像，当前地图已保留。`);
  }
  for (const file of source.files) {
    if (file.name.endsWith('.xml')) continue;
    assertCurrent();
    await withNativeArtworkImage(file, image => {
      const density = file.name.includes('@2x') ? 2 : 1;
      if (file.name.startsWith(`map${source.mapId}_`) && (image.width !== 512 * density || image.height !== 512 * density)) {
        throw new Error(`恢复原件的底图尺寸无效：${file.name}`);
      }
      for (const frame of frames.values()) if (frame.file === file.name
        && ((frame.x + frame.width) * density > image.width || (frame.y + frame.height) * density > image.height)) {
        throw new Error(`恢复原件的地块图像越出图集：${frame.id}`);
      }
      if (requireCoverage && file.name.startsWith(`m${source.mapId}_zone`)) {
        const canvas = new OffscreenCanvas(image.width, image.height);
        try {
          const context = canvas.getContext('2d', { willReadFrequently: true })!;
          context.drawImage(image, 0, 0);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
          for (const frame of frames.values()) if (frame.file === file.name && required.has(frame.id)) {
            let covered = false;
            for (let y = Math.floor(frame.y * density); !covered && y < Math.ceil((frame.y + frame.height) * density); y++) {
              for (let x = Math.floor(frame.x * density); x < Math.ceil((frame.x + frame.width) * density); x++) {
                if (pixels[(y * canvas.width + x) * 4 + 3]) { covered = true; break; }
              }
            }
            if (!covered && !preservedEmpty.has(frame.id)) throw new Error(`地块 ${frame.id} 的闭合填充结果为空，原地图与备份已保留。`);
          }
        } finally { canvas.width = canvas.height = 0; }
      }
    });
  }
}

async function prepareNativeArtworkUpgrade(project: MapProject, assertCurrent: () => void, selectedOriginal?: MapProject) {
  const replacements: Array<{ mapUid: string; nativeVisuals: NativeVisualSource; receipt: string }> = [];
  for (const map of project.maps) {
    let source = map.nativeVisuals;
    if (!needsNativeArtworkRecovery(source)) continue;
    assertCurrent();
    if (!source!.recovery) {
      if (!selectedOriginal) throw new NativeArtworkRecoveryRequiredError(map.name);
      source = await withSelectedOriginal(project, map.uid, source!, selectedOriginal);
    }
    await verifyNativeArtworkRecovery(source!);
    const backup = await persistSource(project.id, map.uid, source!, 'original');
    await verifySource(source!, await readSource(backup, project.id, map.uid));
    assertCurrent();
    const { recovery, ...metadata } = source!;
    const original = recovery!.source;
    
    
    const transform = nativeVisualTransform(map);
    const rect = original.canvasBounds ?? { x: 0, y: 0, width: source!.width, height: source!.height };
    const known = new Set(['version', 'mapId', 'width', 'height', 'gridSize', 'wrapX', 'areaIds', 'appearance',
      'bakedLabels', 'bakedAnnotations', 'files', 'canvasBounds', 'editable', 'rendererVersion', 'artworkRepairVersion']);
    const extensions = Object.fromEntries(Object.entries(metadata).filter(([key]) => !known.has(key)));
    const candidate: NativeVisualSource = { ...metadata, ...original, ...extensions, artworkRepairVersion: 2 };
    delete candidate.rendererVersion;
    if (original.rendererVersion !== undefined) candidate.rendererVersion = original.rendererVersion;
    if (source!.canvasBounds || original.canvasBounds) candidate.canvasBounds = {
      x: rect.x * transform.scaleX + transform.offsetX, y: rect.y * transform.scaleY + transform.offsetY,
      width: rect.width * transform.scaleX, height: rect.height * transform.scaleY
    };
    else delete candidate.canvasBounds;
    if (source!.editable) candidate.editable = true;
    const converted = await persistSource(project.id, map.uid, candidate, 'converted');
    const restored = await readSource(converted, project.id, map.uid);
    await verifySource(candidate, restored);
    await verifyPixels(restored, assertCurrent);
    const receipt = await saveCompatibilityBackup(project.id, `${MIGRATION}-receipt`, new Blob([JSON.stringify({
      version: 2, projectId: project.id, mapUid: map.uid, backup, converted, result: 'verified',
      sourceRendererVersion: source!.rendererVersion ?? null, sourceRepairVersion: source!.artworkRepairVersion ?? null
    })], { type: 'application/json' }));
    assertCurrent();
    replacements.push({ mapUid: map.uid, nativeVisuals: restored, receipt });
    writeDesktopLog('info', 'project.native_artwork_verified', '原生贴图原件与恢复结果已独立回读，等待接纳', {
      projectId: project.id, mapUid: map.uid, backup, converted, receipt
    });
  }
  return replacements;
}

 
async function prepareNativeBoundaryUpgrade(project: MapProject, assertCurrent: () => void,
  progress: (phase: string, completed: number, total: number) => void = () => {}, includeOriginal = false) {
  const replacements: Array<{ mapUid: string; nativeVisuals: NativeVisualSource; receipt: string }> = [];
  for (const map of project.maps) {
    const source = map.nativeVisuals;
    if (!source || !includeOriginal && !needsNativeBoundaryUpgrade(source)) continue;
    assertCurrent();
    progress('backup', 0, 1);
    const backup = await persistSource(project.id, map.uid, source, `boundary-v${NATIVE_ARTWORK_RENDERER_VERSION}-original`);
    await verifySource(source, await readSource(backup, project.id, map.uid));
    const preservedEmpty = await existingZeroAreaFrames(map);
    const renderer = host.createRenderer?.();
    try {
      const runtime = await createRuntimeAssets(map, undefined, {
        ...host.runtime,
        onProgress: item => { assertCurrent(); progress(item.phase, item.completed, item.total); },
        ...(renderer ? { nativeArtworkRenderer: renderer } : {})
      });
      assertCurrent();
      progress('readback', 0, 1);
      const files = [];
      for (const file of runtime.files) files.push({ name: file.name, data: typeof file.data === 'string'
        ? new TextEncoder().encode(file.data) : file.data instanceof Blob ? new Uint8Array(await file.data.arrayBuffer()) : file.data });
      const { recovery: _olderRecovery, ...original } = source;
      const candidate = await bindNativeAppearanceAssets(map, { ...original, ...captureNativeVisualSource(map, files),
        rendererVersion: NATIVE_ARTWORK_RENDERER_VERSION });
      
      
      
      if (source.recovery) {
        const hashes: Record<string, string> = {};
        for (const file of files) hashes[file.name] = await nativeArtworkFileDigest(file.data);
        candidate.recovery = { version: 1, appearance: candidate.appearance,
          gridSha256: await nativeArtworkGridDigest(candidate), sourceSha256: await nativeArtworkSourceDigest(original), files: hashes, source: original };
      }
      delete candidate.canvasBounds;
      const converted = await persistSource(project.id, map.uid, candidate, `boundary-v${NATIVE_ARTWORK_RENDERER_VERSION}-converted`);
      const restored = await readSource(converted, project.id, map.uid);
      await verifySource(candidate, restored);
      await verifyPixels(restored, assertCurrent, true, preservedEmpty);
      const receipt = await saveCompatibilityBackup(project.id, `native-boundary-fill-v${NATIVE_ARTWORK_RENDERER_VERSION}-receipt`, new Blob([JSON.stringify({
        version: NATIVE_ARTWORK_RENDERER_VERSION, projectId: project.id, mapUid: map.uid, backup, converted, result: 'verified',
        sourceRendererVersion: source.rendererVersion ?? null, targetRendererVersion: NATIVE_ARTWORK_RENDERER_VERSION,
        preservedHistoricalZeroAreaIds: [...preservedEmpty], coverageVerificationVersion: 2
      })], { type: 'application/json' }));
      assertCurrent();
      replacements.push({ mapUid: map.uid, nativeVisuals: restored, receipt });
    } finally { renderer?.dispose(); }
  }
  return replacements;
}


return { prepareNativeArtworkUpgrade, prepareNativeBoundaryUpgrade };
}

