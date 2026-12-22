
import type { AreaEffectOverride, MapDocument, NativeVisualSource } from '@wc2/domain';
import { markNativeArtworkSnapshot, nativeArtworkStyle, sampledArtworkMapStyle, renderNativeArtworkTile, setNativeArtworkImageCacheBudget,
  setNativeArtworkImageLoader, seedNativeArtworkStyle, seedNativeAtlasFrames, type NativeAtlasFrame, type NativeArtworkStyle } from '@wc2/runtime-assets';
import type { NativeAreaFillGeometry } from '@wc2/render-primitives';

type Request = { type: 'source'; source: NativeVisualSource; profile?: NativeArtworkStyle; frames: Map<number, NativeAtlasFrame> }
  | { type: 'source-file'; fileRequestId: number; blob?: Blob; error?: string }
  | { type: 'style'; id: number }
  | { type: 'scene'; map: Omit<MapDocument, 'nativeVisuals'>; version: number; appearance: string }
  | { type: 'render'; id: number; version: number; index: number; edge: number; override: AreaEffectOverride | null; workingBytes: number }
  | { type: 'budget'; cacheBytes: number }
  | { type: 'cancel'; id: number };
let source: NativeVisualSource;
let map: MapDocument;
let version = -1;
const requests = new Map<number, AbortController>();
let nextFileRequest = 0;
const pendingFiles = new Map<number, { resolve: (blob: Blob) => void; reject: (error: Error) => void }>();

self.onmessage = ({ data }: MessageEvent<Request>) => {
  if (data.type === 'source') {
    source = data.source;
    seedNativeAtlasFrames(source, data.frames);
    if (data.profile) seedNativeArtworkStyle(source, data.profile);
    setNativeArtworkImageLoader(source, name => new Promise((resolve, reject) => {
      const fileRequestId = ++nextFileRequest;
      pendingFiles.set(fileRequestId, { resolve, reject });
      self.postMessage({ type: 'source-file', fileRequestId, name });
    }));
    return;
  }
  if (data.type === 'source-file') {
    const pending = pendingFiles.get(data.fileRequestId); pendingFiles.delete(data.fileRequestId);
    if (data.blob) pending?.resolve(data.blob);
    else pending?.reject(new Error(data.error ?? '原图资源读取失败'));
    return;
  }
  if (data.type === 'budget') { setNativeArtworkImageCacheBudget(data.cacheBytes); return; }
  if (data.type === 'style') {
    void nativeArtworkStyle(source).then(profile => self.postMessage({ id: data.id, style: sampledArtworkMapStyle(profile), profile }))
      .catch(error => self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) }));
    return;
  }
  if (data.type === 'scene') {
    for (const task of requests.values()) task.abort();
    source.appearance = data.appearance;
    version = data.version; map = markNativeArtworkSnapshot({ ...data.map, nativeVisuals: source }); return;
  }
  if (data.type === 'cancel') { requests.get(data.id)?.abort(); return; }
  const controller = new AbortController(); requests.set(data.id, controller);
  const render = async () => {
    if (!map || data.version !== version) throw new Error('Native artwork scene has changed');
    let corrections: NativeAreaFillGeometry = { points: [], edges: [], areaIds: [] };
    const bitmap = await renderNativeArtworkTile(map, data.index, data.edge, data.override, controller.signal, value => { corrections = value; }, data.workingBytes);
    if (controller.signal.aborted) { bitmap.close(); controller.signal.throwIfAborted(); }
    self.postMessage({ id: data.id, bitmap, corrections }, { transfer: [bitmap] });
  };
  void render().catch(error => self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) }))
    .finally(() => requests.delete(data.id));
};
