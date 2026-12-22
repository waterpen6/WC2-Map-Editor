import type { MapDocument, MapVectorAreaShape, Point, RasterChange } from './types';
import { areaVisualTerrain } from './map-colors';
import { mapContentLayer, vectorAreaAtPoint } from './vector-topology';
import { PackedRTree } from './spatial-index';
import { nonContactAdjacency, recomputeAreaGeometry, restoreNonContactPassages } from './topology';
import { pointsBounds } from './vector-topology-geometry';



export function nativePartitionRasterChanges(map: MapDocument, nativeArtwork = Boolean(map.nativeVisuals),
  sourceIds?: ReadonlySet<number>): RasterChange[] {
  const layer = mapContentLayer(map);
  if (!layer?.vectorAreaShapes.length) return [];
  const visibleOwners = new Set(layer.vectorAreaShapes.filter(shape => map.areas[shape.areaId]
    && shape.loops.some(loop => loop.length >= 3)).map(shape => shape.areaId));
  const groups = new Map<string, MapVectorAreaShape[]>();
  for (const shape of layer.vectorAreaShapes) {
    const area = map.areas[shape.areaId];
    if (!area || (nativeArtwork ? !area.sourceAreaIds?.length
      : !shape.loops.some(loop => loop.length >= 3))) continue;
    const key = nativeArtwork
      ? `${areaVisualTerrain(area)}:${[...area.sourceAreaIds!].sort((a,b) => a-b).join(',')}`
      : 'generated';
    const group = groups.get(key) ?? []; group.push(shape); groups.set(key, group);
  }
  const changes: RasterChange[] = [], width = map.width / map.gridSize;
  const tolerance = map.gridSize * (nativeArtwork ? 2.5 : .75);
  for (const shapes of groups.values()) {
    if (nativeArtwork && shapes.length < 2) continue;
    const byOwner = new Map<number, MapVectorAreaShape[]>();
    for (const shape of shapes) {
      const owned = byOwner.get(shape.areaId) ?? [];
      owned.push(shape); byOwner.set(shape.areaId, owned);
    }
    if (nativeArtwork && byOwner.size < 2) continue;
    if (sourceIds && ![...byOwner.keys()].some(id => sourceIds.has(id))) continue;
    const targetOwners = nativeArtwork ? byOwner : visibleOwners;
    const faces = nativeArtwork ? { visualLayers: [{ ...layer, vectorAreaShapes: shapes }] } : map;
    const regions = sourceIds && new PackedRTree([...byOwner.keys()].filter(id => sourceIds.has(id)).flatMap(id => {
      const bounds=map.areas[id]!.bounds;
      return (map.wrapX ? [-map.width,0,map.width] : [0]).map(offset=>({bounds:{...bounds,x:bounds.x+offset},value:true}));
    }));
    const segments = new PackedRTree(shapes.flatMap(shape => shape.loops.filter(loop=>{
      if(!regions)return true;
      const b=pointsBounds(loop);
      return regions.search({x:b.x-tolerance,y:b.y-tolerance,width:b.width+tolerance*2,height:b.height+tolerance*2}).length>0;
    }).flatMap(loop => loop.map((a, i) => {
      const b = loop[(i+1)%loop.length]!;
      return { bounds: { x: Math.min(a.x,b.x)-tolerance, y: Math.min(a.y,b.y)-tolerance,
        width: Math.abs(a.x-b.x)+tolerance*2, height: Math.abs(a.y-b.y)+tolerance*2 }, value: { a, b, id: shape.areaId } };
    }).filter(edge => !regions || regions.search(edge.bounds).length > 0))));
    for (const [areaId, ownedShapes] of byOwner) {
      if (sourceIds && !sourceIds.has(areaId)) continue;
      const ownFaces = { visualLayers: [{ ...layer, vectorAreaShapes: ownedShapes }] };
      const bounds = map.areas[areaId]!.bounds;
      const columns = Math.min(width, Math.ceil(bounds.width/map.gridSize));
      for (let y = Math.max(0,Math.floor(bounds.y/map.gridSize)); y < Math.min(map.height/map.gridSize,Math.ceil((bounds.y+bounds.height)/map.gridSize)); y++) {
        for (let col = 0; col < columns; col++) {
          const raw = Math.floor(bounds.x/map.gridSize)+col;
          const x = map.wrapX ? (raw%width+width)%width : raw;
          if (x < 0 || x >= width) continue;
          const index = y*width+x, before = map.areaIds[index]!;
          if (before !== areaId) continue;
          const point = { x: ((nativeArtwork ? raw : x)+.5)*map.gridSize, y: (y+.5)*map.gridSize };
          let after = vectorAreaAtPoint(faces, point);
          if (after === before) continue;
          
          
          if (!nativeArtwork && (after === null || !targetOwners.has(after)
            || vectorAreaAtPoint(ownFaces, point) !== null)) continue;
          let ownDistance = Infinity, nearest = Infinity, nearestId = -1, tied = false;
          const probes = !nativeArtwork && map.wrapX
            ? [point, { ...point, x: point.x-map.width }, { ...point, x: point.x+map.width }] : [point];
          for (const probe of probes) for (const { a,b,id } of segments.search({ ...probe, width:0,height:0 })) {
            const distance = segmentDistance(probe,a,b);
            if (id === before) { ownDistance = Math.min(ownDistance,distance); continue; }
            if (distance < nearest-1e-6) { nearest=distance; nearestId=id; tied=false; }
            else if (Math.abs(distance-nearest)<=1e-6 && nearestId!==id) tied=true;
          }
          
          if (ownDistance <= map.gridSize*.75) continue;
          if (after === null && !tied && nearest <= tolerance && nearest+map.gridSize*.5 < ownDistance) after=nearestId;
          if (after !== null && after !== before && targetOwners.has(after)) changes.push({ index,before,after });
        }
      }
    }
  }
  return changes;
}

function segmentDistance(p: Point,a: Point,b: Point): number {
  const dx=b.x-a.x,dy=b.y-a.y;
  const t=Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.y-a.y)*dy)/(dx*dx+dy*dy || 1)));
  return Math.hypot(p.x-a.x-t*dx,p.y-a.y-t*dy);
}

function isVisibleOwnershipRepair(map: MapDocument, change: RasterChange): boolean {
  if (map.nativeVisuals || !map.areas[change.before] || !map.areas[change.after]) return false;
  const layer = mapContentLayer(map);
  const shapes = layer?.vectorAreaShapes.filter(shape => shape.areaId === change.before);
  if (!layer || !shapes?.some(shape => shape.loops.some(loop => loop.length >= 3))) return false;
  const width = map.width / map.gridSize;
  const point = { x: (change.index % width + .5) * map.gridSize,
    y: (Math.floor(change.index / width) + .5) * map.gridSize };
  if (vectorAreaAtPoint(map, point) !== change.after
    || vectorAreaAtPoint({ visualLayers: [{ ...layer, vectorAreaShapes: shapes }] }, point) !== null) return false;
  const probes = map.wrapX ? [point, { ...point, x: point.x-map.width }, { ...point, x: point.x+map.width }] : [point];
  return shapes.every(shape => shape.loops.every(loop => loop.every((a, i) =>
    probes.every(probe => segmentDistance(probe, a, loop[(i+1)%loop.length]!) > map.gridSize*.75))));
}

export function repairNativePartitionRaster(map: MapDocument, changes = nativePartitionRasterChanges(map)): RasterChange[] {
  if (!changes.length) return changes;
  const remaining = new Map<number,number>();
  for (const id of map.areaIds) remaining.set(id,(remaining.get(id)??0)+1);
  const unrepresented = Object.values(map.areas).filter(area => !remaining.has(area.id));
  for (const change of changes) {
    
    
    if (map.areaIds[change.index] !== change.before || (areaVisualTerrain(map.areas[change.before]) !== areaVisualTerrain(map.areas[change.after])
      && !isVisibleOwnershipRepair(map, change))) {
      throw new Error('分区修复来源已变化，原地图已保留。');
    }
    remaining.set(change.before,remaining.get(change.before)!-1);
    remaining.set(change.after,(remaining.get(change.after)??0)+1);
  }
  if ([...remaining].some(([id,count]) => id>=0 && count===0)) throw new Error('分区修复不能删除已有地块，原地图已保留。');
  const remote = nonContactAdjacency(map);
  const rules = { blockedEdges: map.blockedEdges, oneWayEdges: map.oneWayEdges };
  const preserve = (a: number, b: number): void => {
    if (!map.adjacency[a]?.includes(b)) return;
    remote[a] = [...new Set([...(remote[a] ?? []), b])];
    remote[b] = [...new Set([...(remote[b] ?? []), a])];
  };
  
  
  for (const key of rules.blockedEdges) { const [a,b] = key.split(':').map(Number); preserve(a!,b!); }
  for (const edge of rules.oneWayEdges ?? []) preserve(edge.from,edge.to);
  for (const area of Object.values(map.areas)) for (const from of Object.keys(area.entryCosts ?? {})) preserve(Number(from),area.id);
  map.areaIds = map.areaIds.slice();
  for (const { index,after } of changes) map.areaIds[index]=after;
  recomputeAreaGeometry(map);
  
  
  for (const area of unrepresented) {
    map.areas[area.id] ??= area;
    map.adjacency[area.id] ??= [];
  }
  restoreNonContactPassages(map,remote,rules);
  return changes;
}
