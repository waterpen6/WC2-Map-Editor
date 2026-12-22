import type { AreaEffectOverride, MapDocument, MapStyle, NativeVisualFile, NativeVisualSource } from '@wc2/domain';
import type { NativeAreaFillGeometry } from '@wc2/render-primitives';
import type { NativeArtworkStyle } from '@wc2/runtime-assets';
import { readNativeAtlasFrames } from '@wc2/runtime-assets';

const sourceProfiles = new WeakMap<NativeVisualSource, NativeArtworkStyle>();
const sourceBlobs = new Map<NativeVisualFile, { bytes: Uint8Array; blob: Blob }>();
let sourceBlobBytes = 0;
const sourceBlobLimit = 16 * 1024 * 1024;

function sourceBlob(file: NativeVisualFile): Blob {
  const cached = sourceBlobs.get(file);
  if (cached) {
    sourceBlobs.delete(file); sourceBlobBytes -= cached.blob.size;
    if (cached.bytes === file.data) {
      sourceBlobs.set(file, cached); sourceBlobBytes += cached.blob.size; return cached.blob;
    }
  }
  const blob = new Blob([file.data.slice()], { type: file.name.endsWith('.png') ? 'image/png' : 'image/webp' });
  if (blob.size > sourceBlobLimit) return blob;
  while (sourceBlobBytes + blob.size > sourceBlobLimit && sourceBlobs.size) {
    const oldest = sourceBlobs.keys().next().value!;
    sourceBlobBytes -= sourceBlobs.get(oldest)!.blob.size; sourceBlobs.delete(oldest);
  }
  sourceBlobs.set(file, { bytes: file.data, blob }); sourceBlobBytes += blob.size;
  return blob;
}

export class NativeArtworkWorkerClient {
  private worker: Worker | null = null;
  private source: NativeVisualSource | null = null;
  private style: Promise<Partial<MapStyle>> | null = null;
  private readonly pendingStyles = new Map<number, { resolve: (style: Partial<MapStyle>) => void; reject: (error: Error) => void }>();
  private scene: MapDocument | null = null;
  private version = 0;
  private nextId = 0;
  private cacheBytes = 8 * 1024 * 1024;
  private workingBytes = 64 * 1024 * 1024;
  setMemoryBudget(cacheBytes: number, workingBytes: number): void {
    if (cacheBytes === this.cacheBytes && workingBytes === this.workingBytes) return;
    this.cacheBytes = cacheBytes; this.workingBytes = workingBytes;
    this.worker?.postMessage({ type: 'budget', cacheBytes });
  }
  private readonly pending = new Map<number, { resolve: (bitmap: ImageBitmap) => void; reject: (error: Error) => void; cleanup: () => void; geometry: ((value: NativeAreaFillGeometry) => void) | undefined }>();

  private ensureSource(source: NativeVisualSource): Worker {
    if (this.source !== source) {
      this.dispose();
      this.source = source;
      const worker = new Worker(new URL('./native-artwork-render.worker.ts', import.meta.url), { type: 'module' });
      this.worker = worker;
      const sourceFiles = new Map(source.files.map(file => [file.name, file]));
      worker.onmessage = ({ data }: MessageEvent<{ id: number; type?: string; name?: string; fileRequestId?: number; bitmap?: ImageBitmap; style?: Partial<MapStyle>; profile?: NativeArtworkStyle; corrections?: NativeAreaFillGeometry; error?: string }>) => {
        if (worker !== this.worker) { data.bitmap?.close(); return; }
        if (data.type === 'source-file') {
          const file = data.name ? sourceFiles.get(data.name) : undefined;
          worker.postMessage({ type: 'source-file', fileRequestId: data.fileRequestId,
            ...(file ? { blob: sourceBlob(file) }
              : { error: `Missing native artwork tile ${data.name}` }) });
          return;
        }
        if (data.profile) sourceProfiles.set(source, data.profile);
        const styleTask = this.pendingStyles.get(data.id);
        if (styleTask) {
          this.pendingStyles.delete(data.id);
          if (data.style) styleTask.resolve(data.style);
          else styleTask.reject(new Error(data.error ?? '原图取样未返回样式'));
          return;
        }
        const task = this.pending.get(data.id);
        if (!task) { data.bitmap?.close(); return; }
        this.pending.delete(data.id); task.cleanup();
        if (data.bitmap) { if (data.corrections) task.geometry?.(data.corrections); task.resolve(data.bitmap); }
        else task.reject(new Error(data.error ?? '原图渲染未返回图像'));
      };
      worker.onerror = event => this.dispose(new Error(event.message || '原图渲染线程失败'));
      worker.onmessageerror = () => this.dispose(new Error('无法读取原图渲染结果'));
      const files = source.files.filter(file => /\.(?:webp|png)$/.test(file.name))
        .map(file => ({ ...file, data: new Uint8Array() }));
      const { recovery: _recovery, ...renderSource } = source;
      worker.postMessage({ type: 'source', source: { ...renderSource, files }, profile: sourceProfiles.get(source), frames: readNativeAtlasFrames(source) });
      worker.postMessage({ type: 'budget', cacheBytes: this.cacheBytes });
    }
    return this.worker!;
  }

  sampleStyle(source: NativeVisualSource): Promise<Partial<MapStyle>> {
    const worker = this.ensureSource(source);
    if (!this.style) {
      const id = ++this.nextId;
      this.style = new Promise((resolve, reject) => {
        this.pendingStyles.set(id, { resolve, reject }); worker.postMessage({ type: 'style', id });
      });
    }
    return this.style;
  }

  async render(map: MapDocument, index: number, edge: number, override: AreaEffectOverride | null, signal: AbortSignal, geometry?: (value: NativeAreaFillGeometry) => void): Promise<ImageBitmap> {
    signal.throwIfAborted();
    const worker = this.ensureSource(map.nativeVisuals!);
    if (this.scene !== map) {
      const { nativeVisuals: _source, ...scene } = map;
      this.scene = map; this.version++;
      worker.postMessage({ type: 'scene', map: scene, version: this.version, appearance: map.nativeVisuals!.appearance });
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        this.pending.get(id)?.cleanup();
        this.pending.delete(id); worker.postMessage({ type: 'cancel', id });
        reject(new DOMException('Rendering was canceled', 'AbortError'));
      };
      signal.addEventListener('abort', cancel, { once: true });
      const timeout = setTimeout(() => {
        if (this.pending.has(id)) this.dispose(new Error(`原图第 ${index} 块绘制超时，原工程已保留，请重试打开。`));
      }, 90_000);
      const cleanup = () => { clearTimeout(timeout); signal.removeEventListener('abort', cancel); };
      this.pending.set(id, { resolve, reject, geometry, cleanup });
      try { worker.postMessage({ type: 'render', id, version: this.version, index, edge, override, workingBytes: this.workingBytes }); }
      catch (error) { this.pending.delete(id); cleanup(); reject(error); }
    });
  }

  dispose(error: Error = new DOMException('Rendering was canceled', 'AbortError')): void {
    this.worker?.terminate(); this.worker = null; this.scene = null; this.source = null;
    this.style = null;
    for (const task of this.pendingStyles.values()) task.reject(error);
    this.pendingStyles.clear();
    for (const task of this.pending.values()) { task.cleanup(); task.reject(error); }
    this.pending.clear();
  }
}
