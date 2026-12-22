import { invalidateAreaGeometryCache, type MapProject } from '@wc2/domain';
import { prepareCompatibilityInWorker } from '../composables/project-compatibility-client';
import { writeDesktopLog } from './desktop-logging';

 
export async function upgradeProjectGeometry(project: MapProject): Promise<string | null> {
  try {
    const { replacements, formatVersion, receipts } = await prepareCompatibilityInWorker(project, () => true);
    for (const { map, layer, state, nativeVisuals } of replacements) {
      map.visualLayers = map.visualLayers.map(previous => previous.kind === 'map' ? layer : previous);
      if (state) { Object.assign(map, state); invalidateAreaGeometryCache(map); }
      if (nativeVisuals) map.nativeVisuals = nativeVisuals;
    }
    project.formatVersion = formatVersion;
    if (replacements.length) writeDesktopLog('info', 'project.compatibility_upgraded', '旧地图已静默兼容转换', {
      projectId: project.id, mapIds: replacements.map(({ map }) => map.mapId), receipts
    });
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : '地图兼容转换未完成，原工程已保留。';
    writeDesktopLog('error', 'project.compatibility_preserved', message, { projectId: project.id });
    return message;
  }
}
