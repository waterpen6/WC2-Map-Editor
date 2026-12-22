import { createNativeArtworkCompatibility } from '@wc2/compatibility';
import { readCompatibilityBackup, saveCompatibilityBackup } from './project-autosave-storage';
import { writeDesktopLog } from './desktop-logging';
import { NativeArtworkWorkerClient } from '../composables/native-artwork-client';
import { readExportMemory } from '../composables/export-memory';

export { NativeArtworkRecoveryRequiredError } from '@wc2/compatibility';

export const { prepareNativeArtworkUpgrade, prepareNativeBoundaryUpgrade } = createNativeArtworkCompatibility({
  saveBackup: saveCompatibilityBackup,
  readBackup: readCompatibilityBackup,
  log: writeDesktopLog,
  runtime: {
    readMemory: readExportMemory,
    reclaimMemory: async pressure => {
      const reclaim = window.wc2Desktop?.reclaimExportMemory;
      if (!reclaim) throw new Error('无法回收转换工作内存，原地图与升级备份已保留。');
      await reclaim(pressure);
    }
  },
  createRenderer() {
    const client = new NativeArtworkWorkerClient();
    return {
      render: (map, index, edge, signal, geometry) => client.render(map, index, edge, null,
        signal ?? new AbortController().signal, geometry),
      setMemoryBudget: (cache, working) => client.setMemoryBudget(cache, working),
      dispose: () => client.dispose()
    };
  }
});
