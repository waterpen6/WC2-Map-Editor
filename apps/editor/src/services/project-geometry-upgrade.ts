import { mapContentLayer, needsSourceCoastUpgrade, nativePartitionRasterChanges, repairNativePartitionRaster, PROJECT_FORMAT_VERSION, SOURCE_COAST_COMPATIBILITY_VERSION,
  type MapContentVisualLayer, type MapDocument, type MapProject } from '@wc2/domain';
import { parseMapContentLayer } from '@wc2/project';
import { upgradedSourceAreaLayer, needsMapContourRepair, repairMapContours, repairDetachedLandFragments, type DisconnectedVectorRepair } from '@wc2/render-primitives';
import { hasValidationErrors, validateProject } from '@wc2/validation';
import { t } from '@wc2/i18n';
import { readCompatibilityBackup, saveCompatibilityBackup } from './project-autosave-storage';
import { writeDesktopLog } from './desktop-logging';
import { verifyUpgradedMapGeometry, verifyNativePartitionRepair } from './project-geometry-verification';
import { upgradeLegacyBrushAreas } from './project-brush-area-upgrade';
import { legacyBrushAreaComponents } from '../workers/brush-area-separation';

export type CompatibilityAreaState = Pick<MapDocument, 'areaIds' | 'areas' | 'adjacency' | 'blockedEdges' | 'oneWayEdges'>;
export function needsMapCompatibilityUpgrade(map: MapDocument, nativeArtwork = Boolean(map.nativeVisuals)): boolean {
  return nativePartitionRasterChanges(map, nativeArtwork).length > 0 || !nativeArtwork && (needsMapContourRepair(map) || needsSourceCoastUpgrade(map)
    || (mapContentLayer(map)?.sourceCoastVersion ?? 0) < 8 && legacyBrushAreaComponents(map).size > 0
    || repairDetachedLandFragments(map,true).fragments.length > 0);
}

interface GeometryReplacement {
  map: MapDocument;
  before: MapContentVisualLayer;
  layer: MapContentVisualLayer;
  state?: CompatibilityAreaState;
  contoursRepaired?: boolean;
  detachedFragments?: DisconnectedVectorRepair['fragments'];
}

export async function prepareProjectCompatibilityUpgrade(project: MapProject,
  isCurrent: () => boolean = () => true, upgradeFormat = false,
  progress: (stage: string) => void = () => {}, nativeMapUids: ReadonlySet<string> = new Set()) {
  const nativeArtwork = (map: MapDocument) => Boolean(map.nativeVisuals) || nativeMapUids.has(map.uid);
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error('地图在升级期间已有新修改，已保留最新草稿，请再次点击无损升级。');
  };
  assertCurrent();
  progress('inspect');
  const maps = project.maps.filter(map => needsMapCompatibilityUpgrade(map, nativeArtwork(map)));
  const formatVersion = upgradeFormat && project.formatVersion < PROJECT_FORMAT_VERSION
    ? PROJECT_FORMAT_VERSION : project.formatVersion;
  if (!maps.length && formatVersion === project.formatVersion) return { replacements: [], formatVersion };
  if (project.maps.length) {
    const issues = validateProject(project);
    if (hasValidationErrors(issues)) throw new Error(issues.filter(issue => issue.level === 'error')
      .map(issue => t(issue.messageKey, issue.params)).join('\n'));
  }
  const migration = `map-compatibility-format-${PROJECT_FORMAT_VERSION}-coast-${SOURCE_COAST_COMPATIBILITY_VERSION}-partition-1-native-partition-1-visible-partition-3-contour-integrity-4-land-components-1`;
  const sources = maps.map(map => ({ map, before: mapContentLayer(map)! }));
  progress('backup');
  const originalGrids = new Map<string, string>();
  for (const { map } of sources) {
    
    
    originalGrids.set(map.uid, await saveCompatibilityBackup(project.id, `${migration}-grid`,
      new Blob([new Uint8Array(map.areaIds.buffer as ArrayBuffer, map.areaIds.byteOffset, map.areaIds.byteLength)])));
    assertCurrent();
  }
  
  
  const backup = await saveCompatibilityBackup(project.id, migration, new Blob([JSON.stringify({
    kind: 'map-compatibility-originals', version: 2, projectId: project.id,
    formatVersion: project.formatVersion, targetFormatVersion: formatVersion,
    maps: sources.map(({ map, before }) => ({ uid: map.uid, mapId: map.mapId,
      width: map.width, height: map.height, gridSize: map.gridSize, layer: before,
      state: { areaIdsBackup: originalGrids.get(map.uid), areaIdsLength: map.areaIds.length, areas: map.areas, adjacency: map.adjacency,
        blockedEdges: map.blockedEdges, oneWayEdges: map.oneWayEdges } }))
  })], { type: 'application/json' }));
  try {
    assertCurrent();
    progress('geometry');
    const replacements: GeometryReplacement[] = sources.map(({ map, before }) => {
      const isolated = { ...map, visualLayers: map.visualLayers.map(layer => layer.kind === 'map' ? before : layer) };
      const upgraded = nativeArtwork(map) ? before : upgradedSourceAreaLayer(isolated, progress) ?? before;
      
      return { map, before, layer: { ...before, vectorAreaShapes: upgraded.vectorAreaShapes,
        vectorBoundaries: upgraded.vectorBoundaries,
        ...(nativeArtwork(map) ? {} : { sourceCoastVersion: SOURCE_COAST_COMPATIBILITY_VERSION }) } };
    });
    
    
    progress('ownership');
    for (const replacement of replacements) {
      assertCurrent();
      const isolated = { ...replacement.map, visualLayers: [replacement.layer] };
      const nativeChanges = nativePartitionRasterChanges(isolated, nativeArtwork(replacement.map));
      const brushChanges = !nativeArtwork(replacement.map) && legacyBrushAreaComponents(isolated).size > 0;
      if (!nativeChanges.length && !brushChanges) continue;
      const working = { ...isolated, areaIds: isolated.areaIds.slice(), areas: structuredClone(isolated.areas),
        adjacency: structuredClone(isolated.adjacency), blockedEdges: [...isolated.blockedEdges],
        oneWayEdges: structuredClone(isolated.oneWayEdges) };
      const originalIds = working.areaIds;
      if (nativeChanges.length) {
        repairNativePartitionRaster(working, nativeChanges);
        verifyNativePartitionRepair(isolated, working, nativeChanges);
        if (nativePartitionRasterChanges(working, nativeArtwork(replacement.map)).length) throw new Error('分区修复未能一次完成，原地图已保留。');
      }
      if (brushChanges) await upgradeLegacyBrushAreas({ ...project, activeMapId: working.mapId, maps: [working] });
      if (nativeChanges.length || working.areaIds !== originalIds) {
        replacement.state = { areaIds: working.areaIds, areas: working.areas, adjacency: working.adjacency,
          blockedEdges: working.blockedEdges, oneWayEdges: working.oneWayEdges };
        replacement.layer = mapContentLayer(working)!;
      }
    }
    progress('verify');
    for (const replacement of replacements) {
      if (nativeArtwork(replacement.map)) continue;
      const isolated = { ...replacement.map, ...replacement.state, visualLayers: [replacement.layer] };
      const repaired = repairMapContours(isolated, undefined, progress);
      if (repaired) { replacement.layer = repaired; replacement.contoursRepaired = true; }
      const source={...isolated,visualLayers:[replacement.layer]};
      if(repairDetachedLandFragments(source,true).fragments.length){
        progress('land-components');
        const working={...source,areaIds:source.areaIds.slice(),areas:structuredClone(source.areas),
          adjacency:structuredClone(source.adjacency),blockedEdges:[...source.blockedEdges],oneWayEdges:structuredClone(source.oneWayEdges)};
        const result=repairDetachedLandFragments(working, false, undefined, progress);
        const changes=[];
        for(let index=0;index<source.areaIds.length;index++)if(source.areaIds[index]!==working.areaIds[index])
          changes.push({index,before:source.areaIds[index]!,after:working.areaIds[index]!});
        verifyNativePartitionRepair(source,working,changes);
        replacement.state={areaIds:working.areaIds,areas:working.areas,adjacency:working.adjacency,
          blockedEdges:working.blockedEdges,oneWayEdges:working.oneWayEdges};
        replacement.layer=mapContentLayer(working)!;replacement.detachedFragments=result.fragments;
        if(repairDetachedLandFragments(working,true).fragments.length)throw new Error('陆地断开部分修补未完成，原地图已保留。');
        progress('verify');
      }
    }
    const convertedGrids = new Map<string, string>();
    for (const { map, state } of replacements) if (state) {
      convertedGrids.set(map.uid, await saveCompatibilityBackup(project.id, `${migration}-grid`,
        new Blob([new Uint8Array(state.areaIds.buffer as ArrayBuffer, state.areaIds.byteOffset, state.areaIds.byteLength)])));
    }
    const candidate = new Blob([JSON.stringify(replacements.map(({ map, layer, state }) => ({ uid: map.uid, layer,
      ...(state ? { state: { areas: state.areas, adjacency: state.adjacency,
        blockedEdges: state.blockedEdges, oneWayEdges: state.oneWayEdges,
        areaIdsBackup: convertedGrids.get(map.uid), areaIdsLength: state.areaIds.length } } : {}) })))],
      { type: 'application/json' });
    const converted = await saveCompatibilityBackup(project.id, `${migration}-converted`, candidate);
    const saved = await readCompatibilityBackup(converted);
    if (!saved) throw new Error('地图升级结果未能回读，原地图已保留。');
    const restored = JSON.parse(await saved.text()) as { uid: string; layer: unknown;
      state?: Omit<CompatibilityAreaState, 'areaIds'> & { areaIdsBackup: string; areaIdsLength: number } }[];
    if (!Array.isArray(restored) || restored.length !== replacements.length) {
      throw new Error('地图升级结果数量不一致，原地图已保留。');
    }
    assertCurrent();
    for (const [index, replacement] of replacements.entries()) {
      const { map, layer } = replacement;
      const savedLayer = restored[index]!;
      if (savedLayer.uid !== map.uid) throw new Error('地图升级目标不一致，原地图已保留。');
      
      
      const expectedMap = { ...map, ...replacement.state };
      let restoredState: CompatibilityAreaState | undefined;
      if (savedLayer.state) {
        const { areaIdsBackup, areaIdsLength, ...properties } = savedLayer.state;
        if (areaIdsBackup !== convertedGrids.get(map.uid) || areaIdsLength !== replacement.state?.areaIds.length) {
          throw new Error('地图升级栅格回读目标不一致，原地图已保留。');
        }
        const grid = await readCompatibilityBackup(areaIdsBackup);
        if (!grid || grid.size !== areaIdsLength * 2) throw new Error('地图升级栅格回读长度不一致，原地图已保留。');
        restoredState = { ...properties, areaIds: new Int16Array(await grid.arrayBuffer()) };
      }
      if (Boolean(restoredState) !== Boolean(replacement.state)
        || restoredState && ['areas', 'adjacency', 'blockedEdges', 'oneWayEdges'].some(key =>
          JSON.stringify(restoredState[key as keyof CompatibilityAreaState]) !== JSON.stringify(replacement.state![key as keyof CompatibilityAreaState]))) {
        throw new Error('地图升级回读的地块属性或通行关系不一致，原地图已保留。');
      }
      const verified = verifyUpgradedMapGeometry(expectedMap, layer, { ...expectedMap,
        ...restoredState,
        visualLayers: [parseMapContentLayer(savedLayer.layer)] });
      if (restoredState) replacement.state = restoredState;
      replacement.layer = { ...layer,
        vectorAreaShapes: verified.vectorAreaShapes.map((shape, i) => ({ ...layer.vectorAreaShapes[i], ...shape })),
        vectorBoundaries: verified.vectorBoundaries.map((boundary, i) => ({ ...layer.vectorBoundaries[i], ...boundary })) };
    }
    const receipt = await saveCompatibilityBackup(project.id, `${migration}-receipt`, new Blob([JSON.stringify({
      kind: 'map-compatibility-receipt', version: 1, projectId: project.id, backup, converted,
      sourceFormatVersion: project.formatVersion, targetFormatVersion: formatVersion,
      targetCoastVersion: SOURCE_COAST_COMPATIBILITY_VERSION,
      mapUids: maps.map(map => map.uid), result: 'verified',
      maps: replacements.map(({ map, before, layer, state, contoursRepaired, detachedFragments }) => ({ uid: map.uid,
        sourceCoastVersion: before.sourceCoastVersion ?? null, targetCoastVersion: layer.sourceCoastVersion,
        sourceAreaCount: Object.keys(map.areas).length, targetAreaCount: Object.keys(state?.areas ?? map.areas).length,
        sourceBoundaryCount: before.vectorBoundaries.length, targetBoundaryCount: layer.vectorBoundaries.length,
        ownershipChanged: Boolean(state), contoursRepaired: Boolean(contoursRepaired), detachedFragments: detachedFragments ?? [] }))
    })], { type: 'application/json' }));
    assertCurrent();
    writeDesktopLog('info', 'project.compatibility_verified', '地图兼容转换已独立回读，等待接纳', {
      projectId: project.id, migration, backup, receipt, mapIds: maps.map(map => map.mapId)
    });
    return { replacements, formatVersion, backup, receipt };
  } catch (error) {
    writeDesktopLog('error', 'project.compatibility_preserved',
      error instanceof Error ? error.message : '地图兼容转换未完成，原工程和备份已保留。',
      { projectId: project.id, migration, backup });
    throw error;
  }
}
