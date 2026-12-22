import { mapContentLayer, restoreAreaGeometryCache, snapshotAreaGeometryCache, type MapDocument, type MapProject } from '@wc2/domain';
import { createProjectArchive, readProjectArchive } from '@wc2/project';
import { hasValidationErrors, validateProject } from '@wc2/validation';
import { legacyBrushAreaComponents, separateBrushAreas } from '../workers/brush-area-separation';
import { rasterEditMap } from '../workers/raster-edit-protocol';
import { readCompatibilityBackup, saveCompatibilityBackup } from './project-autosave-storage';
import { verifyUpgradedMapGeometry } from './project-geometry-verification';
import { writeDesktopLog } from './desktop-logging';

const MIGRATION = 'brush-enclosed-water-ownership-v1';

 
export async function upgradeLegacyBrushAreas(project: MapProject): Promise<void> {
  const replacements: Array<{ target: MapDocument; restored: MapDocument }> = [];
  for (const map of project.maps) {
    if (!legacyBrushAreaComponents(map).size) continue;
    
    const { legacyPackage: _legacy, imageImport: _recognition, ...geometry } = rasterEditMap(map);
    const isolatedProject: MapProject = { ...project, activeMapId: map.mapId,
      maps: [{ ...geometry, visualLayers: [mapContentLayer(map)!] }] };
    const backup = await saveCompatibilityBackup(project.id, `${MIGRATION}:${map.uid}:original`,
      await createProjectArchive(isolatedProject, { preserveTimestamps: true }));
    try {
      const original = await readCompatibilityBackup(backup);
      if (!original) throw new Error('内海升级原件备份无法回读，原地图已保留。');
      const candidate = await readProjectArchive(await original.arrayBuffer());
      const working = candidate.maps[0];
      if (!working || working.uid !== map.uid || candidate.maps.length !== 1) throw new Error('内海升级备份目标不一致，原地图已保留。');
      const split = separateBrushAreas(working, legacyBrushAreaComponents(working), id => working.areas[id] ? id : null);
      if (!split) continue;
      if (hasValidationErrors(validateProject(candidate))) throw new Error('内海升级后的地块校验未通过，原地图已保留。');
      const converted = await saveCompatibilityBackup(project.id, `${MIGRATION}:${map.uid}:converted`,
        await createProjectArchive(candidate, { preserveTimestamps: true }));
      const saved = await readCompatibilityBackup(converted);
      if (!saved) throw new Error('内海升级结果无法回读，原地图已保留。');
      const reread = await readProjectArchive(await saved.arrayBuffer());
      const restored = reread.maps[0];
      verifyUpgradedMapGeometry(working, mapContentLayer(working)!, restored);
      if (!restored || reread.maps.length !== 1 || hasValidationErrors(validateProject(reread))
        || ['areas', 'adjacency', 'blockedEdges', 'oneWayEdges'].some(key =>
          canonical(working[key as keyof MapDocument]) !== canonical(restored[key as keyof MapDocument]))) {
        throw new Error('内海升级回读的地块属性或通行关系不一致，原地图已保留。');
      }
      const receipt = await saveCompatibilityBackup(project.id, `${MIGRATION}:${map.uid}:receipt`, new Blob([JSON.stringify({
        migration: MIGRATION, version: 1, projectId: project.id, mapUid: map.uid, backup, converted,
        sourceAreaCount: Object.keys(map.areas).length, targetAreaCount: Object.keys(restored.areas).length,
        reassignedCells: split.changes.length, result: 'verified'
      })], { type: 'application/json' }));
      replacements.push({ target: map, restored });
      writeDesktopLog('info', 'project.brush_enclosure_verified', '笔触内海归属已独立回读，等待接纳', { mapUid: map.uid, backup, receipt });
    } catch (error) {
      writeDesktopLog('error', 'project.brush_enclosure_preserved', error instanceof Error ? error.message : String(error), { mapUid: map.uid, backup });
      throw error;
    }
  }
  for (const { target, restored } of replacements) {
    target.areaIds = restored.areaIds;
    target.areas = restored.areas;
    target.adjacency = restored.adjacency;
    target.blockedEdges = restored.blockedEdges;
    if (restored.oneWayEdges !== undefined) target.oneWayEdges = restored.oneWayEdges;
    target.visualLayers = target.visualLayers.map(layer => layer.kind === 'map' ? { ...layer, ...mapContentLayer(restored)! } : layer);
    restoreAreaGeometryCache(target, snapshotAreaGeometryCache(restored));
  }
}

function canonical(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === 'object') return Object.fromEntries(Object.entries(input).filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, normalize(item)]));
    return input;
  };
  return JSON.stringify(normalize(value)) ?? '';
}
