import type { MapProject } from '@wc2/domain';
import { getLocale } from '@wc2/i18n';
import { createTransferableProjectSnapshot } from '../services/project-worker-snapshot';
import type { NativePackageOptions, NativePackageProgress } from './native-package';

export type NativeExportResponse =
  | { type: 'ready' }
  | { type: 'progress'; progress: NativePackageProgress }
  | { type: 'chunk'; data: ArrayBuffer }
  | { type: 'memory-pressure' }
  | { type: 'done'; archive: Blob }
  | { type: 'error'; message: string };

export async function createBackgroundNativePackage(project: MapProject, options: NativePackageOptions): Promise<Blob> {
  const desktop = window.wc2Desktop!;
  const id = crypto.randomUUID();
  let port: MessagePort | undefined;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingWrite: Promise<void> | undefined;
  let rejectResult: (error: unknown) => void = () => {};
  let settled = false;
  let resolvePort: (port: MessagePort) => void;
  const portReady = new Promise<MessagePort>(resolve => { resolvePort = resolve; });
  const fail = (error: unknown) => { if (!settled) { settled = true; rejectResult(error); } };
  const receive = (event: MessageEvent) => {
    if (event.source !== window || event.data?.id !== id) return;
    if (event.data.type === 'wc2-native-export-error') fail(new Error(event.data.message));
    if (event.data.type === 'wc2-native-export-port' && event.ports[0]) {
      if (settled) event.ports[0].close();
      else resolvePort(event.ports[0]);
    }
  };
  const abort = () => fail(new DOMException('Aborted', 'AbortError'));
  window.addEventListener('message', receive);
  options.signal?.addEventListener('abort', abort, { once: true });
  const result = new Promise<Blob>((resolve, reject) => {
    rejectResult = reject;
    void (async () => {
      options.signal?.throwIfAborted();
      const snapshot = await createTransferableProjectSnapshot(project, () => !settled && !options.signal?.aborted);
      if (!snapshot) throw new DOMException('Aborted', 'AbortError');
      startupTimer = setTimeout(() => fail(new Error('后台地图导出未能启动，原文件未被替换。')), 30_000);
      await desktop.openNativeExport!(id);
      if (settled) return;
      port = await portReady;
      port.onmessage = async (event: MessageEvent<NativeExportResponse>) => {
        if (settled) return;
        try {
          const message = event.data;
          if (message.type === 'ready') clearTimeout(startupTimer);
          else if (message.type === 'progress') options.onProgress?.(message.progress);
          else if (message.type === 'memory-pressure') options.onMemoryPressure?.();
          else if (message.type === 'chunk') {
            pendingWrite = options.writeChunk!(message.data);
            await pendingWrite;
            if (!settled) port!.postMessage({ type: 'written' });
          } else if (message.type === 'done') { settled = true; resolve(message.archive); }
          else if (message.type === 'error') fail(new Error(message.message));
        } catch (error) { fail(error); }
      };
      port.onmessageerror = () => fail(new Error('无法读取后台地图导出结果，原文件未被替换。'));
      port.start();
      port.postMessage({ type: 'start', project: snapshot.project, locale: getLocale(),
        backgroundTextureSize: options.backgroundTextureSize, streaming: !!options.writeChunk }, snapshot.transfer);
    })().catch(fail);
  });
  try { return await result; }
  finally {
    settled = true;
    clearTimeout(startupTimer);
    window.removeEventListener('message', receive);
    options.signal?.removeEventListener('abort', abort);
    port?.close();
    await desktop.closeNativeExport!(id);
    await pendingWrite;
  }
}
