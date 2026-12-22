import { mapContentLayer, needsSourceCoastUpgrade, PROJECT_FORMAT_VERSION, type MapDocument, type MapProject } from '@wc2/domain';
import type { CompatibilityAreaState } from '../services/project-geometry-upgrade';
import type { CompatibilityResponse } from '../workers/project-compatibility.worker';
import { writeDesktopLog } from '../services/desktop-logging';
import { packMapContentLayerAsync, unpackMapContentLayerAsync } from '../services/project-worker-snapshot';
import { prepareNativeArtworkUpgrade, prepareNativeBoundaryUpgrade } from '../services/project-native-artwork-upgrade';

export async function prepareCompatibilityInWorker(project: MapProject, isCurrent: () => boolean, selectedOriginal?: MapProject, bakeBoundaryFills = false) {
  const assertCurrent = () => {
    if (!isCurrent()) throw new Error('地图在升级期间已有新修改，已保留最新草稿，请再次点击无损升级。');
  };
  assertCurrent();
  const artwork = await prepareNativeArtworkUpgrade(project, assertCurrent, selectedOriginal);
  const originals = new Map(project.maps.map(map => [map.uid, map]));
  const workingMaps = project.maps.map(map => {
    const recovered = artwork.find(item => item.mapUid === map.uid);
    return recovered ? { ...map, nativeVisuals: recovered.nativeVisuals } : map;
  });
  
  
  const maps = workingMaps.filter(map => {
    const layer = mapContentLayer(map);
    return layer && (layer.vectorAreaShapes.length > 0 || !map.nativeVisuals
      && (needsSourceCoastUpgrade(map) || (layer.sourceCoastVersion ?? 0) < 8));
  });
  const formatVersion = Math.max(project.formatVersion, PROJECT_FORMAT_VERSION);
  const replacements: { map: MapDocument; layer: NonNullable<ReturnType<typeof mapContentLayer>>;
    state?: CompatibilityAreaState; nativeVisuals?: MapDocument['nativeVisuals'] }[] = artwork.map(item => ({
      map: originals.get(item.mapUid)!, layer: mapContentLayer(originals.get(item.mapUid)!)!, nativeVisuals: item.nativeVisuals
    }));
  const receipts: string[] = artwork.map(item => item.receipt);
  const complete = async () => {
    if (bakeBoundaryFills) {
      const isolated = { ...project, maps: project.maps.map(map => {
        const replacement = replacements.find(item => item.map.uid === map.uid);
        return replacement ? { ...map, ...replacement.state,
          ...(replacement.nativeVisuals ? { nativeVisuals: replacement.nativeVisuals } : {}),
          visualLayers: map.visualLayers.map(layer => layer.kind === 'map' ? replacement.layer : layer) } : map;
      }) };
      let previousPhase = '', nextLogAt = 0;
      for (const item of await prepareNativeBoundaryUpgrade(isolated, assertCurrent, (phase, completed, total) => {
        const now = performance.now();
        if (phase !== previousPhase || completed === total || now >= nextLogAt) {
          writeDesktopLog('info', 'project.compatibility_artwork_stage', '原生地图兼容转换阶段', {
            projectId: project.id, phase, completed, total
          });
          previousPhase = phase; nextLogAt = now + 5_000;
        }
      })) {
        const previous = replacements.find(replacement => replacement.map.uid === item.mapUid);
        if (previous) previous.nativeVisuals = item.nativeVisuals;
        else replacements.push({ map: originals.get(item.mapUid)!, layer: mapContentLayer(originals.get(item.mapUid)!)!, nativeVisuals: item.nativeVisuals });
        receipts.push(item.receipt);
      }
    }
    assertCurrent();
    return { replacements, formatVersion, receipts };
  };
  if (!maps.length && formatVersion === project.formatVersion) return complete();
  const worker = new Worker(new URL('../workers/project-compatibility.worker.ts', import.meta.url), { type: 'module' });
  try {
    
    
    for (const map of maps.length ? maps : [undefined]) {
      assertCurrent();
      const geometry: MapDocument | undefined = map && {
        uid: map.uid, mapId: map.mapId, name: map.name, width: map.width, height: map.height,
        gridSize: map.gridSize, wrapX: map.wrapX, areaIds: map.areaIds.slice(), areas: map.areas,
        adjacency: map.adjacency, blockedEdges: map.blockedEdges, oneWayEdges: map.oneWayEdges,
        labels: [], labelGroups: [], annotations: [], annotationGroups: [], annotationAssets: [],
        visualLayers: [mapContentLayer(map)!], layers: map.layers, style: map.style,
        ...(map.imageImport ? { imageImport: map.imageImport } : {}),
        ...(map.unmappedAreaIds ? { unmappedAreaIds: map.unmappedAreaIds } : {})
      };
      const packed = map && await packMapContentLayerAsync(mapContentLayer(map)!, isCurrent);
      assertCurrent();
      if (geometry && packed) geometry.visualLayers = [];
      const response = await new Promise<Exclude<CompatibilityResponse, { stage: string }>>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const fail = (error: Error) => { clearTimeout(timer); reject(error); };
        const stage = (name: string) => {
          clearTimeout(timer);
          writeDesktopLog('info', 'project.compatibility_stage', '旧地图兼容转换阶段', {
            projectId: project.id, mapId: map?.mapId, mapUid: map?.uid, stage: name
          });
          timer = setTimeout(() => fail(new Error('地图兼容转换长时间没有完成，原工程和转换前备份已保留。可继续编辑原地图或重试无损升级。')), 120_000);
        };
        stage('dispatch');
        worker.onmessage = ({ data }: MessageEvent<CompatibilityResponse>) => {
          if ('stage' in data) { stage(data.stage); return; }
          clearTimeout(timer); resolve(data);
        };
        worker.onerror = event => { event.preventDefault(); fail(new Error(event.message || '地图升级线程异常，原地图已保留。')); };
        worker.onmessageerror = () => fail(new Error('无法读取地图升级结果，原地图已保留。'));
        try {
        worker.postMessage({ packedLayer:packed?.layer, nativeMapUids: map?.nativeVisuals ? [map.uid] : [], project: { formatVersion: project.formatVersion, id: project.id, name: project.name,
          activeMapId: geometry?.mapId ?? project.activeMapId, maps: geometry ? [geometry] : [],
          createdAt: project.createdAt, updatedAt: project.updatedAt } satisfies MapProject },
        geometry ? [geometry.areaIds.buffer,...(packed?.transfer??[])] : []);
        } catch (error) { clearTimeout(timer); reject(error); }
      });
      assertCurrent();
      if (!response.ok) throw new Error(response.message);
      const result = response.result;
      if (result.formatVersion !== formatVersion || result.replacements.length > (map ? 1 : 0)
        || result.replacements.some(replacement => replacement.uid !== map?.uid)) throw new Error('地图升级目标不一致，原地图已保留。');
      if (map && result.replacements.length) {
        const replacement = replacements.find(item => item.map.uid === map.uid);
        const geometry = { layer: await unpackMapContentLayerAsync(result.replacements[0]!.layer),
          ...(result.replacements[0]!.state ? { state: result.replacements[0]!.state } : {}) };
        if (replacement) Object.assign(replacement, geometry);
        else replacements.push({ map: originals.get(map.uid)!, ...geometry });
      }
      if (result.receipt) receipts.push(result.receipt);
    }
    return await complete();
  } finally {
    worker.terminate();
  }
}
