import { PackedRTree, MAX_NATIVE_AREA_ID, areaVisualTerrain, mapContentLayer, normalizeVectorAreaLoops,
  vectorAreaBodies, vectorBodyProbes, visitVectorBodyCells, nonContactAdjacency, restoreNonContactPassages,
  recomputeAreaGeometryAfterRasterChanges, nativePartitionRasterChanges, repairNativePartitionRaster,
  type MapDocument, type Point, type RasterChange, type VectorAreaBody } from '@wc2/domain';
import { pointsBounds, projectPointToSegment } from './path-geometry';
import { upgradeSharedContours } from './shared-contour-upgrade';
import { repairMapContours } from './contour-integrity';

export interface DisconnectedVectorRepair {
  fragments: Array<{ source: number; target: number; size: number; bounds: VectorAreaBody['bounds'] }>;
  affectedAreaIds: number[];
  newAreaIds: number[];
  changedCells: number;
}
interface Body extends VectorAreaBody { source: number; target?: number }



export function repairDisconnectedVectorAreas(map: MapDocument, requestedIds?: ReadonlySet<number>,
  options: { preserveIslands?: boolean; planOnly?: boolean; sourceIds?: ReadonlySet<number>; progress?: (stage: string) => void } = {}): DisconnectedVectorRepair {
  const result: DisconnectedVectorRepair = { fragments: [], affectedAreaIds: [], newAreaIds: [], changedCells: 0 };
  const layer = mapContentLayer(map);
  if (!layer?.vectorAreaShapes.length || map.nativeVisuals) return result;
  const bodies: Body[] = [];
  const scope = requestedIds && new Set(requestedIds);
  const eligible = (id: number) => !scope || scope.has(id);
  const local = options.preserveIslands ? options.sourceIds : undefined;
  const candidates = local && new Set(local);
  if (local && candidates) for (const boundary of layer.vectorBoundaries) {
    if (local.has(boundary.areaA) && eligible(boundary.areaB)) candidates.add(boundary.areaB);
    if (local.has(boundary.areaB) && eligible(boundary.areaA)) candidates.add(boundary.areaA);
  }
  for (const area of Object.values(map.areas)) {
    if (candidates && !candidates.has(area.id)) continue;
    if (local && !eligible(area.id)) continue;
    const parts = vectorAreaBodies(map, area.id).sort((a, b) => b.size - a.size || a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x);
    for (const [i, part] of parts.entries()) bodies.push({ ...part, source: area.id,
      ...(!i || area.multipartTerritory === true || !eligible(area.id) || options.sourceIds && !options.sourceIds.has(area.id) ? { target: area.id } : {}) });
  }
  const pending = new Set(bodies.map((b, i) => b.target === undefined ? i : -1).filter(i => i >= 0));
  if (!pending.size) return result;
  options.progress?.('land-components');
  const fragmentSources=new Set([...pending].map(id=>bodies[id]!.source));
  const segments = bodies.flatMap((body, id) => body.loops.flatMap(loop => loop.map((a, i) => ({a, b:loop[(i+1)%loop.length]!, id}))));
  const index = new PackedRTree(segments.map(s => ({ bounds: pointsBounds([s.a,s.b]), value:s })));
  const contacts = bodies.map(() => new Map<number, number>());
  const bodyAtEdge = (owner: number, a: Point, b: Point): number | undefined => {
    const p = {x:(a.x+b.x)/2,y:(a.y+b.y)/2};
    let best: number | undefined, distance = Infinity;
    for (const segment of index.search({x:p.x-1e-6,y:p.y-1e-6,width:2e-6,height:2e-6})) {
      if (bodies[segment.id]!.source !== owner) continue;
      const d = projectPointToSegment(p,segment.a,segment.b).distance;
      if (d <= 1e-6 && d < distance) { best=segment.id; distance=d; }
    }
    return best;
  };
  for (const boundary of layer.vectorBoundaries) {
    if (boundary.areaA < 0 || boundary.areaB < 0) continue;
    if(options.preserveIslands && (!eligible(boundary.areaA)||!eligible(boundary.areaB)
      || !fragmentSources.has(boundary.areaA)&&!fragmentSources.has(boundary.areaB)))continue;
    for (let i=0,count=boundary.points.length-(boundary.closed?0:1);i<count;i++) {
      const a=boundary.points[i]!,b=boundary.points[(i+1)%boundary.points.length]!;
      const left=bodyAtEdge(boundary.areaA,a,b),right=bodyAtEdge(boundary.areaB,a,b);
      if (left===undefined||right===undefined) throw new Error('孤立部分的共享边归属不完整，原地图已保留。',
        {cause:{areaA:boundary.areaA,areaB:boundary.areaB,a,b,left,right}});
      const length=Math.hypot(b.x-a.x,b.y-a.y);
      if(length<=1e-7)continue;
      contacts[left]!.set(right,(contacts[left]!.get(right)??0)+length);
      contacts[right]!.set(left,(contacts[right]!.get(left)??0)+length);
    }
  }
  
  if(map.wrapX){
    const sides=[0,map.width].map(x=>segments.filter(s=>Math.abs(s.a.x-x)<1e-7&&Math.abs(s.b.x-x)<1e-7)
      .map(s=>({id:s.id,low:Math.min(s.a.y,s.b.y),high:Math.max(s.a.y,s.b.y)})).sort((a,b)=>a.low-b.low));
    let first=0;
    for(const left of sides[0]!){
      while(first<sides[1]!.length&&sides[1]![first]!.high<=left.low)first++;
      for(let j=first;j<sides[1]!.length&&sides[1]![j]!.low<left.high;j++){
        const right=sides[1]![j]!,length=Math.min(left.high,right.high)-Math.max(left.low,right.low);
        if(length<=1e-7||left.id===right.id)continue;
        contacts[left.id]!.set(right.id,(contacts[left.id]!.get(right.id)??0)+length);
        contacts[right.id]!.set(left.id,(contacts[right.id]!.get(left.id)??0)+length);
      }
    }
  }
  options.progress?.('land-contacts');
  let nextId=0;
  while(pending.size){
    let progress=false;
    for(const id of [...pending].sort((a,b)=>bodies[a]!.size-bodies[b]!.size||a-b)){
      const body=bodies[id]!,weights=new Map<number,number>();
      for(const [other,length] of contacts[id]!){
        const neighbor=bodies[other]!;
        if(neighbor.target===undefined||!eligible(neighbor.source))continue;
        if(options.preserveIslands && areaVisualTerrain(map.areas[neighbor.target])!==areaVisualTerrain(map.areas[body.source]))continue;
        weights.set(neighbor.target,(weights.get(neighbor.target)??0)+length);
      }
      const same=(target:number)=>areaVisualTerrain(map.areas[target])===areaVisualTerrain(map.areas[body.source]);
      const target=[...weights].sort(([a,wa],[b,wb])=>Number(same(b))-Number(same(a))||wb-wa||a-b)[0]?.[0];
      if(target===undefined)continue;
      body.target=target;pending.delete(id);progress=true;
    }
    if(progress)continue;
    
    
    const id=[...pending].sort((a,b)=>bodies[b]!.size-bodies[a]!.size||a-b)[0]!,body=bodies[id]!;
    if(options.preserveIslands){body.target=body.source;pending.delete(id);continue;}
    while(map.areas[nextId]&&nextId<=MAX_NATIVE_AREA_ID)nextId++;
    if(nextId>MAX_NATIVE_AREA_ID)throw new Error('地块编号容量不足，无法保留独立岛屿，原地图已保留。');
    body.target=nextId++;
    map.areas[body.target]={...structuredClone(map.areas[body.source]!),id:body.target};
    result.newAreaIds.push(body.target);pending.delete(id);
    scope?.add(body.target);
  }
  const affected=new Set<number>(),loops=new Map<number,Point[][]>(),changes:RasterChange[]=[];
  for(const body of bodies){
    const target=body.target!,group=loops.get(target)??[];
    group.push(...body.loops);loops.set(target,group);
    if(target===body.source)continue;
    affected.add(body.source);affected.add(target);
    result.fragments.push({source:body.source,target,size:body.size,bounds:body.bounds});
  }
  if(options.planOnly || !result.fragments.length) { result.affectedAreaIds=[...affected]; return result; }
  const oldShapes=new Map(layer.vectorAreaShapes.map(s=>[s.areaId,s]));
  const replacements=new Map([...loops].filter(([id])=>!options.preserveIslands||affected.has(id))
    .map(([areaId,rings])=>[areaId,{...oldShapes.get(areaId),areaId,
      loops:normalizeVectorAreaLoops(rings,options.preserveIslands?1e-8:1e-7)}]));
  const replaced=new Set<number>();
  const merged={...layer,vectorAreaShapes:layer.vectorAreaShapes.flatMap(shape=>{
    if(replaced.has(shape.areaId))return [];
    if(!replacements.has(shape.areaId))return loops.has(shape.areaId)||local?[shape]:[];
    const replacement=replacements.get(shape.areaId)!;replacements.delete(shape.areaId);replaced.add(shape.areaId);return [replacement];
  })};
  merged.vectorAreaShapes.push(...replacements.values());
  if(options.preserveIslands){
    
    
    
    const usedIds=new Set(layer.vectorBoundaries.map(boundary=>boundary.id));
    merged.vectorBoundaries=layer.vectorBoundaries.flatMap(boundary=>{
      if(!affected.has(boundary.areaA)&&!affected.has(boundary.areaB))return [boundary];
      const segments=[];
      for(let i=0,count=boundary.points.length-(boundary.closed?0:1);i<count;i++){
        const a=boundary.points[i]!,b=boundary.points[(i+1)%boundary.points.length]!;
        const target=(owner:number)=>{
          if(owner<0)return owner;
          if(!fragmentSources.has(owner))return owner;
          const body=bodyAtEdge(owner,a,b);
          if(body===undefined)throw new Error('孤立部分的边界迁移缺少原归属，原地图已保留。');
          return bodies[body]!.target!;
        };
        const areaA=target(boundary.areaA),areaB=target(boundary.areaB);
        if(areaA===areaB)continue;
        let id=`${boundary.id.slice(0,64)}:fragment:${i}`,suffix=0;
        while(usedIds.has(id))id=`${boundary.id.slice(0,64)}:fragment:${i}:${++suffix}`;
        usedIds.add(id);
        segments.push({...boundary,id,areaA,areaB,points:[a,b],closed:false,bounds:pointsBounds([a,b])});
      }
      return segments;
    });
  }
  const next=options.preserveIslands?merged:upgradeSharedContours(merged);
  const candidate={...map,visualLayers:map.visualLayers.map(l=>l===layer?next:l)};
  options.progress?.('land-faces');
  for(const id of [...affected])if(!options.preserveIslands && vectorAreaBodies(candidate,id).length!==1)
    throw new Error(`地块 ${id} 的孤立部分仍未接合，原地图已保留。`);
  
  
  const sampled=map.areaIds.slice();
  if(options.preserveIslands){
    for(const body of bodies)if(body.target!==body.source)visitVectorBodyCells(map,body,index=>{
      if(map.areaIds[index]===body.source)sampled[index]=body.target!;
    });
  }else for(const area of Object.values(candidate.areas))for(const body of vectorAreaBodies(candidate,area.id))
    visitVectorBodyCells(candidate,body,index=>{if(eligible(area.id)&&eligible(map.areaIds[index]!))sampled[index]=area.id;});
  const counts=new Map<number,number>();
  for(const id of sampled)if(id>=0)counts.set(id,(counts.get(id)??0)+1);
  for(const id of loops.keys())if(!counts.has(id)&&!map.unmappedAreaIds?.includes(id)){
    let reserved:number|undefined;
    const width=map.width/map.gridSize;
    for(const body of vectorAreaBodies(candidate,id))for(const point of vectorBodyProbes(body)){
      const x=Math.floor(point.x/map.gridSize),y=Math.floor(point.y/map.gridSize);
      if(x<0||x>=width||y<0||y>=map.height/map.gridSize)continue;
      const cell=y*width+x,donor=sampled[cell]!;
      if(map.areaIds[cell]===id&&(counts.get(donor)??0)>1){reserved=cell;break;}
    }
    
    
    if(reserved===undefined)throw new Error(`地块 ${id} 没有可保留的网格位置，原地图已保留。`);
    const donor=sampled[reserved]!;sampled[reserved]=id;
    counts.set(donor,counts.get(donor)!-1);counts.set(id,1);
  }
  for(let index=0;index<sampled.length;index++)if(sampled[index]!==map.areaIds[index]){
    changes.push({index,before:map.areaIds[index]!,after:sampled[index]!});
    affected.add(map.areaIds[index]!);affected.add(sampled[index]!);
  }
  const retained=nonContactAdjacency(map);
  const rules={blockedEdges:[...map.blockedEdges],oneWayEdges:structuredClone(map.oneWayEdges??[])};
  if(options.preserveIslands){
    const preserve=(a:number,b:number)=>{if(!map.adjacency[a]?.includes(b))return;retained[a]=[...new Set([...(retained[a]??[]),b])];retained[b]=[...new Set([...(retained[b]??[]),a])];};
    for(const key of rules.blockedEdges){const [a,b]=key.split(':').map(Number);preserve(a!,b!);}
    for(const edge of rules.oneWayEdges)preserve(edge.from,edge.to);
    for(const area of Object.values(map.areas))for(const from of Object.keys(area.entryCosts??{}))preserve(Number(from),area.id);
  }
  const previousAreas=map.areas;
  for(const change of changes)map.areaIds[change.index]=change.after;
  if(changes.length)recomputeAreaGeometryAfterRasterChanges(map,changes);
  
  for(const [id,area] of Object.entries(previousAreas))if(!map.areas[Number(id)]&&loops.has(Number(id)))map.areas[Number(id)]=area;
  restoreNonContactPassages(map,retained,rules);
  map.visualLayers=candidate.visualLayers;
  options.progress?.('land-raster');
  if(options.preserveIslands){
    options.progress?.('land-components-verify');
    const repaired=repairMapContours(map,local ? affected : undefined,options.progress);
    if(repaired)map.visualLayers=map.visualLayers.map(l=>l.kind==='map'?repaired:l);
    
    
    options.progress?.('land-components-ownership');
    const residual=repairNativePartitionRaster(map,nativePartitionRasterChanges(map,Boolean(map.nativeVisuals),local ? affected : undefined));
    for(const change of residual){affected.add(change.before);affected.add(change.after);}
    result.changedCells+=residual.length;
  }
  result.affectedAreaIds=[...affected];result.changedCells+=changes.length;
  return result;
}

 
export function repairDetachedLandFragments(map: MapDocument, planOnly = false, sourceIds?: ReadonlySet<number>,
  progress?: (stage: string) => void): DisconnectedVectorRepair {
  const layer=mapContentLayer(map);
  const land=new Set(Object.values(map.areas).filter(area=>areaVisualTerrain(area)==='land').map(area=>area.id));
  const counts=new Map<number,number>();
  for(const shape of layer?.vectorAreaShapes??[])if(land.has(shape.areaId) && !map.areas[shape.areaId]?.multipartTerritory)counts.set(shape.areaId,(counts.get(shape.areaId)??0)+shape.loops.length);
  if(![...counts].some(([id,count])=>count>1&&(!sourceIds||sourceIds.has(id))))return {fragments:[],affectedAreaIds:[],newAreaIds:[],changedCells:0};
  
  
  if(sourceIds && ![...sourceIds].some(id=>land.has(id)&&(counts.get(id)??0)>1&&vectorAreaBodies(map,id).length>1))
    return {fragments:[],affectedAreaIds:[],newAreaIds:[],changedCells:0};
  return repairDisconnectedVectorAreas(map,land,{preserveIslands:true,planOnly,...(progress?{progress}:{}),...(sourceIds?{sourceIds}:{})});
}
