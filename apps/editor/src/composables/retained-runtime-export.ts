import type { RetainedRuntimeExport } from '@wc2/project';
import type { RuntimeAssetBundle, RuntimeAssetOptions } from '@wc2/runtime-assets';
import { t } from '@wc2/i18n';

export async function writeRetainedRuntimeExport(retained: RetainedRuntimeExport, options: RuntimeAssetOptions): Promise<RuntimeAssetBundle> {
  if (retained.overview) await options.onOverview?.(retained.overview);
  for (let index=0;index<retained.files.length;index++) {
    if(options.signal?.aborted)throw new DOMException(t('error.operationCanceled'),'AbortError');
    await options.onFile?.(retained.files[index]!);
    options.onProgress?.({phase:'background',completed:index+1,total:retained.files.length,message:t('operation.preparingMap')});
  }
  return {files:retained.files, ...(options.includeBakedSource && retained.bakedMap ? {bakedMap:retained.bakedMap} : {})};
}
