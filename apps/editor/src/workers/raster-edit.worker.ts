import { MAX_NATIVE_AREA_ID, RasterPatchCommand, areaVisualTerrain, areaAtPoint, createMapContentLayer,
  createVectorTerrainCellHitTest, mapContentLayer, patchMapVectorTopology, physicalAreaAdjacency, remapMapVectorTopology,
  restoreAreaGeometryCache, snapshotAreaGeometryCache, countAreaCells, createAreaGroupMergeChanges, type MapDocument, type RasterAreaStyle, type RasterChange } from '@wc2/domain';
import { completeMixedAreaTopology, repairMapContours, repairDetachedLandFragments, upgradeBrushBoundaries } from '@wc2/render-primitives';
import { restoreTransferableProjectSnapshot, packMapContentLayer, type TransferableMapProject } from '../services/project-worker-snapshot';
import { mapLayerDelta } from './map-layer-delta';
import { packTopology, unpackTopology, topologyBuffers } from './topology-transfer';
import type { RasterEditRequest, RasterEditResponse, RasterEditResult } from './raster-edit-protocol';
import { rasterChangesBounds } from '../stores/boundary-dirty-region';
import { prepareRasterFill } from './raster-fill-preparation';
import { rebuildRasterVectorTopology } from './raster-topology-repair';
import { MapEditHydration, type MapEditChunk } from './map-edit-transfer';
import { prepareAreaSplit } from './area-split-preparation';
import { createAreaSplitRequest } from './area-split-request';
import { captureBrushAreaComponents, separateBrushAreas } from './brush-area-separation';
import { restoreCoastline } from './coastline-transfer';

const context = self as unknown as { onmessage: ((event: MessageEvent<RasterEditRequest | MapEditChunk>) => void) | null;
  postMessage(message: RasterEditResponse, transfer?: Transferable[]): void };

const hydration = new MapEditHydration();
context.onmessage = ({ data: request }) => {
  if ('type' in request) { hydration.receive(request); return; }
  try {
    let stageStart = performance.now();
    const timings: Record<string, number> = {};
    const stage = (name: string) => { const now = performance.now(); timings[name] = now - stageStart; stageStart = now; };
    const map = restoreTransferableProjectSnapshot({ maps: [hydration.restore(request.map, request.geometryPoints)] } as TransferableMapProject).maps[0]!;
    if (request.packedTopology) restoreAreaGeometryCache(map, unpackTopology(request.packedTopology));
    const coastline = request.coastline ? restoreCoastline(request.coastline) : undefined;
    stage('unpack');
    const beforeLayer = mapContentLayer(map) ?? createMapContentLayer(map.uid);
    const beforeAreas = new Set(Object.keys(map.areas).map(Number));
    const originalAreas = new Map(Object.entries(map.areas).map(([id, area]) => [Number(id), JSON.stringify(area)]));
    const originalAdjacency = new Map(Object.entries(map.adjacency).map(([id, neighbors]) => [Number(id), JSON.stringify(neighbors)]));
    const intent = request.intent;
    const editedSourceIds = 'cells' in intent
      ? new Set(Array.from(intent.cells, cell => map.areaIds[cell]!).filter(id => id >= 0)) : null;
    let command: RasterPatchCommand | undefined;
    let separation: RasterPatchCommand | undefined;
    let selectedAreaId = -1;
    let unchanged = false;
    let dirtyBounds: RasterEditResult['dirtyBounds'];
    let rasterBounds: RasterEditResult['rasterBounds'];
    let lineworkConsumption: RasterEditResult['lineworkConsumption'];
    let preparedSplit: RasterEditResult | undefined;
    if (intent.kind === 'fill') {
      ({ command, selectedAreaId, unchanged, dirtyBounds, rasterBounds, lineworkConsumption } = prepareRasterFill(map, intent, coastline));
    } else if (intent.kind === 'split') {
      const result = prepareAreaSplit({ ...createAreaSplitRequest(map, request.revision, request.geometryRevision,
        intent.points, 0, intent.tolerance), nativeArtwork: Boolean(request.nativeArtwork),
        ...(coastline ? { coastline } : {}) }, map, { onStage: stage });
      if (!result.ok) throw new Error(result.reason === 'area-too-small'
        ? '这段分割线没有形成可用的新地块，请调整分割位置。' : '分割线未能分开地块，请调整端点或路径。');
      preparedSplit = result;
      selectedAreaId = result.selectedAreaId; dirtyBounds = result.dirtyBounds; rasterBounds = result.rasterBounds;
    } else if (intent.kind === 'erase') {
      selectedAreaId = areaAtPoint(map, intent.point);
      if (!map.areas[selectedAreaId]) throw new Error('擦除起点的地块已改变，请重试。');
      const touched = new Set([...intent.cells].map(cell => map.areaIds[cell]!).filter(id => map.areas[id]));
      const connected = new Set([selectedAreaId]), pending = [selectedAreaId];
      const contacts = physicalAreaAdjacency(map);
      while (pending.length) for (const id of contacts[pending.pop()!] ?? []) {
        if (touched.has(id) && !connected.has(id)) { connected.add(id); pending.push(id); }
      }
      const changes = createAreaGroupMergeChanges(map, selectedAreaId, [...connected]);
      unchanged = !changes.length;
      if (!unchanged) {
        dirtyBounds = rasterChangesBounds(map, changes) ?? undefined;
        
        
        const completed = request.nativeArtwork ? null : completeMixedAreaTopology(map, [...connected]);
        const sourceLayers = completed
          ? map.visualLayers.map(layer => layer.kind === 'map' ? completed : layer) : map.visualLayers;
        const survivor = selectedAreaId;
        const layers = remapMapVectorTopology(sourceLayers, id => connected.has(id) ? survivor : id);
        command = new RasterPatchCommand(map, changes, undefined, undefined,
          new Map([...connected].map(id => [id, selectedAreaId])));
        command.execute();
        map.visualLayers = remapMapVectorTopology(layers, id => command!.resolveAreaId(id));
        selectedAreaId = command.resolveAreaId(selectedAreaId)!;
        if (!command.remapsRasterIds) rasterBounds = dirtyBounds;
      }
    } else {
      const counts = new Map<number, number>();
      for (const cell of intent.cells) {
        if (cell >= map.areaIds.length) throw new Error('笔触尺寸与当前地图不一致，已保留笔触。');
        const id = map.areaIds[cell]!;
        if (map.areas[id]?.terrain === intent.terrain && areaVisualTerrain(map.areas[id]) === intent.terrain) {
          counts.set(id, (counts.get(id) ?? 0) + 1);
        }
      }
      const preferred = intent.preferredAreaId;
      selectedAreaId = preferred !== null && map.areas[preferred]?.terrain === intent.terrain
        && areaVisualTerrain(map.areas[preferred]) === intent.terrain ? preferred
        : [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? -1;
      let targetStyle: RasterAreaStyle | undefined;
      if (selectedAreaId < 0) {
        selectedAreaId = 0;
        while (map.areas[selectedAreaId] && selectedAreaId <= MAX_NATIVE_AREA_ID) selectedAreaId++;
        if (selectedAreaId > MAX_NATIVE_AREA_ID) {
          const overwritten = new Map<number, number>();
          for (const cell of intent.cells) {
            const id = map.areaIds[cell]!;
            if (id >= 0) overwritten.set(id, (overwritten.get(id) ?? 0) + 1);
          }
          const reusable = [...overwritten.keys()].sort((a, b) => a - b)
            .find(id => overwritten.get(id) === countAreaCells(map, id));
          if (reusable === undefined) throw new Error('地块编号容量不足，已保留笔触。');
          selectedAreaId = reusable;
        }
        const sourceId = map.areaIds[intent.cells[0] ?? -1];
        targetStyle = { areaId: selectedAreaId, terrain: intent.terrain,
          color: intent.terrain === 'land' ? map.style.landColor : map.style.oceanColor, usesGlobalColor: intent.terrain === 'land',
          ...(sourceId !== undefined && map.areas[sourceId] ? { inheritFromAreaId: sourceId } : {}) };
      }
      let hits: ReturnType<typeof createVectorTerrainCellHitTest> | undefined;
      const columns = map.width / map.gridSize;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const cell of intent.cells) {
        const x = cell % columns, y = Math.floor(cell / columns);
        minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      }
      const hitBounds = { x: (minX - 1) * map.gridSize, y: (minY - 1) * map.gridSize,
        width: (maxX - minX + 3) * map.gridSize, height: (maxY - minY + 3) * map.gridSize };
      const changes: RasterChange[] = [];
      for (const index of intent.cells) {
        const before = map.areaIds[index]!;
        const area = map.areas[before];
        if (area?.terrain === intent.terrain && areaVisualTerrain(area) === intent.terrain) {
          hits ??= createVectorTerrainCellHitTest(map, intent.terrain, hitBounds);
          if (!hits(index)) continue;
        }
        changes.push({ index, before, after: selectedAreaId });
      }
      unchanged = !changes.length;
      stage('resolve');
      if (!unchanged) {
        const beforeComponents = captureBrushAreaComponents(map, changes, coastline);
        dirtyBounds = rasterChangesBounds(map, changes) ?? undefined;
        const sourceLayer = mapContentLayer(map) ?? beforeLayer;
        const faces = new Set(sourceLayer.vectorAreaShapes.map(shape => shape.areaId));
        const patchFaces = changes.every(change => change.before < 0 || faces.has(change.before));
        const repairFaces = !patchFaces && changes.some(change => faces.has(change.before));
        stage('complete');
        const oldIds = new Set(sourceLayer.vectorBoundaries.map(boundary => boundary.id));
        let nextLayers = patchFaces ? patchMapVectorTopology(map, changes) : map.visualLayers;
        stage('patch');
        const nextLayer = mapContentLayer({ visualLayers: nextLayers });
        if (nextLayer && patchFaces) {
          const added = new Set(nextLayer.vectorBoundaries.filter(boundary => !oldIds.has(boundary.id)).map(boundary => boundary.id));
          const smooth = upgradeBrushBoundaries(nextLayer, map.gridSize, added);
          nextLayers = nextLayers.map(layer => layer.kind === 'map' ? smooth : layer);
        }
        stage('smooth');
        command = new RasterPatchCommand(map, changes, undefined, targetStyle);
        command.execute();
        if (!command.remapsRasterIds) rasterBounds = dirtyBounds;
        map.visualLayers = remapMapVectorTopology(nextLayers, id => command!.resolveAreaId(id));
        if (repairFaces) {
          const repair = rebuildRasterVectorTopology(map, [...new Set(changes.flatMap(change => [change.before, change.after]))]
            .flatMap(id => { const next = command!.resolveAreaId(id); return next === null ? [] : [next]; }));
          map.visualLayers = map.visualLayers.map(layer => layer.kind === 'map' ? repair.layer : layer);
          dirtyBounds = repair.dirtyBounds ?? undefined;
        }
        selectedAreaId = command.resolveAreaId(selectedAreaId) ?? -1;
        const split = separateBrushAreas(map, beforeComponents, id => command!.resolveAreaId(id));
        if (split) {
          separation = split.command;
          selectedAreaId = separation.resolveAreaId(selectedAreaId) ?? -1;
          const bounds = rasterChangesBounds(map, [...changes, ...split.changes]) ?? undefined;
          
          if (dirtyBounds && bounds) {
            const x = Math.min(dirtyBounds.x, bounds.x), y = Math.min(dirtyBounds.y, bounds.y);
            dirtyBounds = { x, y, width: Math.max(dirtyBounds.x + dirtyBounds.width, bounds.x + bounds.width) - x,
              height: Math.max(dirtyBounds.y + dirtyBounds.height, bounds.y + bounds.height) - y };
          } else dirtyBounds = bounds;
          rasterBounds = command.remapsRasterIds || separation.remapsRasterIds ? undefined : bounds;
        }
        stage('raster');
      }
    }
    if (!unchanged && !request.nativeArtwork && intent.kind !== 'split') {
      
      
      const previousLoops = new Set(beforeLayer.vectorAreaShapes.map(shape => shape.loops));
      const changed = new Set((mapContentLayer(map)?.vectorAreaShapes ?? [])
        .filter(shape => shape.loops.length && !previousLoops.has(shape.loops)).map(shape => shape.areaId));
      const local = editedSourceIds ? new Set([...editedSourceIds].flatMap(id => {
        const resolved = command ? command.resolveAreaId(id) : id;
        const next = resolved === null ? null : separation ? separation.resolveAreaId(resolved) : resolved;
        return next === null ? [] : [next];
      })) : changed;
      for (const id of changed) local.add(id);
      if(selectedAreaId>=0)local.add(selectedAreaId);
      const repaired = repairMapContours(map, local);
      stage('contours');
      if (repaired) {
        map.visualLayers = map.visualLayers.map(layer => layer.kind === 'map' ? repaired : layer);
        
        dirtyBounds = undefined;
        rasterBounds = undefined;
      }
      if(repairDetachedLandFragments(map,false,local,stage).fragments.length){dirtyBounds=undefined;rasterBounds=undefined;}
      stage('fragments');
    }
    const forward = new Int16Array(MAX_NATIVE_AREA_ID + 1).fill(-1);
    const reverse = new Int16Array(MAX_NATIVE_AREA_ID + 1).fill(-1);
    for (let id = 0; id < forward.length; id++) {
      forward[id] = preparedSplit ? preparedSplit.forwardAreaIds[id]!
        : command ? command.resolveAreaId(id) ?? -1 : map.areas[id] ? id : -1;
      if (separation && forward[id]! >= 0) forward[id] = separation.resolveAreaId(forward[id]!) ?? -1;
      if (beforeAreas.has(id) && forward[id]! >= 0) reverse[forward[id]!] = id;
    }
    const afterLayer = mapContentLayer(map) ?? beforeLayer;
    const delta = mapLayerDelta(beforeLayer, afterLayer, forward, intent.kind === 'split' || request.partialGeometry);
    const packed = packMapContentLayer(delta.layer);
    const topology = packTopology(snapshotAreaGeometryCache(map));
    stage('result');
    const result: RasterEditResult = { ok: true, mapUid: map.uid, mapRevision: request.revision,
      geometryRevision: request.geometryRevision, unchanged, selectedAreaId, forwardAreaIds: forward, undoAreaIds: reverse, timings,
      ...(dirtyBounds ? { dirtyBounds } : {}), ...(rasterBounds ? { rasterBounds } : {}),
      ...(lineworkConsumption ? { lineworkConsumption } : {}),
      stateDelta: { removedAreaIds: [...originalAreas.keys()].filter(id => !map.areas[id]),
        removedAdjacencyIds: [...originalAdjacency.keys()].filter(id => !map.adjacency[id]) },
      state: { areaIds: map.areaIds,
        areas: Object.fromEntries(Object.entries(map.areas).filter(([id, area]) => originalAreas.get(Number(id)) !== JSON.stringify(area))),
        adjacency: Object.fromEntries(Object.entries(map.adjacency).filter(([id, row]) => originalAdjacency.get(Number(id)) !== JSON.stringify(row))), blockedEdges: map.blockedEdges,
        oneWayEdges: map.oneWayEdges }, mapLayer: { ...afterLayer, vectorBoundaries: [], vectorAreaShapes: [] },
      packedMapLayer: packed.layer, mapLayerDelta: delta.delta, ...(topology ? { packedTopology: topology } : {}) };
    context.postMessage({ ok: true, result }, [map.areaIds.buffer, forward.buffer, reverse.buffer,
      ...packed.transfer, ...topologyBuffers(topology)]);
  } catch (error) {
    context.postMessage({ ok: false, message: error instanceof Error ? error.message : '地块处理失败，已保留原地图和笔触。',
      details: error instanceof Error ? error.cause : undefined });
  }
};
