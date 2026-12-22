import { setLocale } from '@wc2/i18n';
import { createNativePackage } from './composables/native-package';
import type { NativeExportResponse } from './composables/background-native-export';
import { restoreTransferableProjectSnapshot, type TransferableMapProject } from './services/project-worker-snapshot';

type Request = { type: 'written' } | { type: 'start'; project: TransferableMapProject;
  locale: 'zh-CN' | 'en-US'; streaming: boolean; backgroundTextureSize?: 512 | 1024 };

window.addEventListener('message', event => {
  if (event.source !== window || event.data?.type !== 'wc2-native-export-port' || !event.ports[0]) return;
  const port = event.ports[0];
  const send = (message: NativeExportResponse, transfer: Transferable[] = []) => port.postMessage(message, transfer);
  let acknowledge: (() => void) | undefined;
  let started = false;
  port.onmessage = async (event: MessageEvent<Request>) => {
    const message = event.data;
    if (message.type === 'written') { acknowledge?.(); acknowledge = undefined; return; }
    if (started) return;
    started = true;
    try {
      setLocale(message.locale);
      const project = restoreTransferableProjectSnapshot(message.project);
      const archive = await createNativePackage(project, {
        ...(message.backgroundTextureSize ? { backgroundTextureSize: message.backgroundTextureSize } : {}),
        ...(message.streaming ? { writeChunk: (data: ArrayBuffer) => new Promise<void>(resolve => {
          acknowledge = resolve;
          send({ type: 'chunk', data }, [data]);
        }) } : {}),
        onProgress: progress => send({ type: 'progress', progress }),
        onMemoryPressure: () => send({ type: 'memory-pressure' })
      });
      send({ type: 'done', archive });
    } catch (error) {
      send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
    }
  };
  port.start();
  send({ type: 'ready' });
});
