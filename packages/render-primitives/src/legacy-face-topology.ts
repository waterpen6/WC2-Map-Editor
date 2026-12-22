import { PackedRTree, mapContentLayer, coalesceMapVectorBoundaries, vectorAreaAtPoint, createUid,
  type MapDocument, type MapContentVisualLayer, type Point } from '@wc2/domain';
import { createExactRasterAreaBoundaryLoops, createSmoothedAreaBoundaryTopology, type AreaBoundaryLoops } from './area-boundaries';
import { pointsBounds, projectPointToSegment, intersectSegments } from './path-geometry';
import { upgradeSharedContours } from './shared-contour-upgrade';



const EPS = 1e-8;
const key = (p: Point) => `${Math.round(p.x / EPS)}:${Math.round(p.y / EPS)}`;
const nearBounds = (a: Point, b: Point) => ({x:Math.min(a.x,b.x)-EPS,y:Math.min(a.y,b.y)-EPS,
  width:Math.abs(a.x-b.x)+2*EPS,height:Math.abs(a.y-b.y)+2*EPS});
interface Segment { a: Point; b: Point; cuts: Array<{t:number;p:Point}> }
interface HalfEdge { a: Point; b: Point; from: string; to: string; owner: number }





export function upgradeLegacyFaceTopology(map: MapDocument, alignMissingToRetained = true, preserveHitOwnership = false,
  progress: (stage: string) => void = () => {}, affected?: ReadonlySet<number>): MapContentVisualLayer {
  const layer = mapContentLayer(map)!;
  const present = new Set(layer.vectorAreaShapes.map(s=>s.areaId));
  const missing = Object.values(map.areas).map(a=>a.id).filter(id=>(!affected||affected.has(id))&&!present.has(id)&&!map.unmappedAreaIds?.includes(id));
  const rasterSource = alignMissingToRetained ? map : { ...map,
    visualLayers: [{ ...layer, vectorAreaShapes: [], vectorBoundaries: [] }] };
  const generated: AreaBoundaryLoops = missing.length && !preserveHitOwnership ? createSmoothedAreaBoundaryTopology(rasterSource,2,missing).loops : new Map();
  const shapes = [...layer.vectorAreaShapes,
    ...[...generated].map(([areaId,loops])=>({areaId,loops:loops.map(l=>l.points)}))];
  const segments: Segment[] = [];
  const unique = new Set<string>();
  const append = (a:Point,b:Point) => {
    const ka=key(a),kb=key(b),id=ka<kb?`${ka}/${kb}`:`${kb}/${ka}`;
    if(ka===kb||unique.has(id))return;
    if(![a.x,a.y,b.x,b.y].every(Number.isFinite))throw new Error('旧地图轮廓坐标无效，原件已保留。');
    unique.add(id);segments.push({a,b,cuts:[{t:0,p:a},{t:1,p:b}]});
  };
  const rasterLoops = createExactRasterAreaBoundaryLoops(map,affected);
  
  
  const repairRegions = affected && new PackedRTree([
    ...shapes.filter(shape => affected.has(shape.areaId)).flatMap(shape => shape.loops.map(pointsBounds)),
    ...Array.from(rasterLoops.values()).flatMap(loops => loops.map(loop => pointsBounds(loop.points)))
  ].map(bounds => ({ bounds, value: true })));
  let crossesMapBounds = false;
  for (const shape of shapes) for (const loop of shape.loops) for (let i = 0; i < loop.length; i++) {
    const a = loop[i]!, b = loop[(i+1)%loop.length]!;
    if (!repairRegions || affected!.has(shape.areaId) || repairRegions.search(nearBounds(a,b)).length) append(a,b);
    if (a.x < 0 || a.y < 0 || a.x > map.width || a.y > map.height) crossesMapBounds = true;
  }
  
  
  if (crossesMapBounds) {
    const frame = [{x:0,y:0},{x:map.width,y:0},{x:map.width,y:map.height},{x:0,y:map.height}];
    frame.forEach((point,i) => append(point, frame[(i+1)%4]!));
  }
  
  
  for(const loops of rasterLoops.values())for(const {points} of loops)
    for(let i=0;i<points.length;i++)append(points[i]!,points[(i+1)%points.length]!);
  const index = new PackedRTree(segments.map((s,id)=>({bounds:nearBounds(s.a,s.b),value:id})));
  progress('contour-intersections');
  for(let i=0;i<segments.length;i++){
    const s=segments[i]!;
    for(const j of index.search(nearBounds(s.a,s.b))){
      if(j<=i)continue;
      const o=segments[j]!;
      
      
      const hit=intersectSegments(s.a,s.b,o.a,o.b,0);
      if(hit){
        const p=hit.point;
        s.cuts.push({t:hit.ratioA,p});o.cuts.push({t:hit.ratioB,p});
      }
      for(const [target,source] of [[s,o],[o,s]] as const)for(const p of [source.a,source.b]){
        const hit=projectPointToSegment(p,target.a,target.b);
        if(hit.distance<=EPS&&hit.ratio>0&&hit.ratio<1)target.cuts.push({t:hit.ratio,p});
      }
    }
  }
  const vertices=new Map<string,Point>();
  progress('contour-junctions');
  const canonical=(p:Point)=>{
    const x=Math.round(p.x/EPS),y=Math.round(p.y/EPS);
    for(let dx=-1;dx<=1;dx++)for(let dy=-1;dy<=1;dy++){
      const old=vertices.get(`${x+dx}:${y+dy}`);
      if(old&&Math.hypot(old.x-p.x,old.y-p.y)<=EPS)return old;
    }
    vertices.set(`${x}:${y}`,p);return p;
  };
  
  
  for(const segment of segments)for(const cut of segment.cuts)cut.p=canonical(cut.p);
  const junctions=new PackedRTree([...vertices.values()].map(point=>({bounds:{...point,width:0,height:0},value:point})));
  for(const segment of segments){
    for(const point of junctions.search(nearBounds(segment.a,segment.b))){
      const projection=projectPointToSegment(point,segment.a,segment.b);
      if(projection.distance<=EPS&&projection.ratio>0&&projection.ratio<1)segment.cuts.push({t:projection.ratio,p:point});
    }
  }
  const edges=new Map<string,{a:Point;b:Point}>();
  const nodedSegments=new Map<string,Point[]>();
  for(const s of segments){
    s.cuts.sort((a,b)=>a.t-b.t);
    const points=s.cuts.map(c=>canonical(c.p)).filter((p,i,all)=>!i||key(p)!==key(all[i-1]!));
    nodedSegments.set(`${key(s.a)}>${key(s.b)}`,points);
    nodedSegments.set(`${key(s.b)}>${key(s.a)}`,[...points].reverse());
    for(let i=1;i<points.length;i++){
      const a=points[i-1]!,b=points[i]!,ka=key(a),kb=key(b);
      if(ka!==kb)edges.set(ka<kb?`${ka}/${kb}`:`${kb}/${ka}`,{a,b});
    }
  }
  
  
  
  const alignedShapes=shapes.map(shape=>({...shape,loops:shape.loops.map(loop=>loop.flatMap((a,i)=>{
    const b=loop[(i+1)%loop.length]!;
    return nodedSegments.get(`${key(a)}>${key(b)}`)?.slice(0,-1)??[canonical(a)];
  }))}));
  const classifiedMap = { visualLayers: [{ ...layer, vectorAreaShapes: alignedShapes }] };
  const ownerAt=(p:Point)=>{
    if(p.x<0||p.y<0||p.x>=map.width||p.y>=map.height)return -1;
    
    
    
    return vectorAreaAtPoint(classifiedMap,p)??map.areaIds[Math.floor(p.y/map.gridSize)*(map.width/map.gridSize)+Math.floor(p.x/map.gridSize)]!;
  };
  const halfEdges: HalfEdge[]=[];
  progress('contour-ownership');
  const edgeIndex=new PackedRTree([...edges.values()].map(edge=>({bounds:nearBounds(edge.a,edge.b),value:edge})));
  const boundaries: MapContentVisualLayer['vectorBoundaries']=[];
  const oldSegments=layer.vectorBoundaries.filter(boundary=>!affected||affected.has(boundary.areaA)||affected.has(boundary.areaB))
    .flatMap(boundary=>boundary.points.slice(0,boundary.closed?undefined:-1)
    .map((a,i)=>({a,b:boundary.points[(i+1)%boundary.points.length]!,boundary})));
  const oldIndex=new PackedRTree(oldSegments.map(s=>({bounds:nearBounds(s.a,s.b),value:s})));
  const add=(a:Point,b:Point,owner:number)=>{if(owner>=0&&(!affected||affected.has(owner)))halfEdges.push({a,b,owner,from:key(a),to:key(b)});};
  const usedBoundaryIds=new Set(affected?layer.vectorBoundaries.map(boundary=>boundary.id):[]);
  for(const {a,b} of edges.values()){
    const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy),middle={x:(a.x+b.x)/2,y:(a.y+b.y)/2};
    let offset=Math.min(1e-4,length/8);
    for(const edge of edgeIndex.search({x:middle.x-offset,y:middle.y-offset,width:offset*2,height:offset*2})){
      if(edge.a===a&&edge.b===b)continue;
      const d=projectPointToSegment(middle,edge.a,edge.b).distance;
      if(d>Number.EPSILON*Math.max(1,Math.abs(middle.x),Math.abs(middle.y))*8)offset=Math.min(offset,d/4);
    }
    const left=ownerAt({x:middle.x-dy/length*offset,y:middle.y+dx/length*offset});
    const right=ownerAt({x:middle.x+dy/length*offset,y:middle.y-dx/length*offset});
    if(left===right)continue;
    if(affected&&!affected.has(left)&&!affected.has(right))continue;
    add(a,b,left);add(b,a,right);
    const previous=oldIndex.search(nearBounds(a,b)).find(s=>
      (s.boundary.areaA===left&&s.boundary.areaB===right||s.boundary.areaA===right&&s.boundary.areaB===left)
      &&projectPointToSegment(a,s.a,s.b).distance<=EPS&&projectPointToSegment(b,s.a,s.b).distance<=EPS)?.boundary;
    const prefix=previous?.id.startsWith('source-coast:brush:')?previous.id.slice(0,64):'source-coast:partition-v1';
    let id=affected?createUid(`${prefix}:partition`):`${prefix}:partition:${boundaries.length}`,serial=0;
    while(usedBoundaryIds.has(id))id=`${prefix}:partition:${boundaries.length}:repair:${++serial}`;
    usedBoundaryIds.add(id);
    boundaries.push({...previous,id,areaA:left,areaB:right,points:[a,b],closed:false,bounds:pointsBounds([a,b])});
  }
  const outgoing=new Map<string,number[]>();
  progress('contour-loops');
  for(const [i,e] of halfEdges.entries()){
    const k=`${e.owner}/${e.from}`,list=outgoing.get(k)??[];list.push(i);outgoing.set(k,list);
  }
  const used=new Set<number>(),loops=new Map<number,Point[][]>();
  for(const [seed,first] of halfEdges.entries()){
    if(used.has(seed))continue;
    const loop:Point[]=[];let current=seed;
    for(let step=0;step<=halfEdges.length;step++){
      const e=halfEdges[current]!;
      if(used.has(current))throw new Error(`地块 ${e.owner} 的历史轮廓无法闭合，原件已保留。`);
      used.add(current);loop.push(e.a);
      if(e.to===first.from)break;
      const candidates=(outgoing.get(`${e.owner}/${e.to}`)??[]).filter(i=>!used.has(i));
      if(!candidates.length)throw new Error(`地块 ${e.owner} 的历史轮廓端点缺失，原件已保留。${JSON.stringify(e.b)}`);
      const reverse=Math.atan2(e.a.y-e.b.y,e.a.x-e.b.x);
      const turn=(i:number)=>{const n=halfEdges[i]!;return (reverse-Math.atan2(n.b.y-n.a.y,n.b.x-n.a.x)+Math.PI*2)%(Math.PI*2);};
      current=candidates.reduce((best,i)=>turn(i)<turn(best)?i:best);
    }
    if(loop.length<3)throw new Error(`地块 ${first.owner} 的历史轮廓退化，原件已保留。`);
    const list=loops.get(first.owner)??[];list.push(loop);loops.set(first.owner,list);
  }
  for(const area of Object.values(map.areas))if((!affected||affected.has(area.id))&&!loops.has(area.id)&&!map.unmappedAreaIds?.includes(area.id))
    throw new Error(`地块 ${area.id} 的历史覆盖无法保留，原件已保留。`);
  if(!affected&&map.areaIds.every(id=>id>=0)){
    let covered=0;
    for(const rings of loops.values())for(const ring of rings)for(let i=0;i<ring.length;i++){
      const a=ring[i]!,b=ring[(i+1)%ring.length]!;covered+=(a.x*b.y-b.x*a.y)/2;
    }
    if(Math.abs(covered-map.width*map.height)>Math.max(1e-4,map.width*map.height*1e-10))
      throw new Error('旧地图升级覆盖校验失败，原件已保留。');
  }
  const originals=new Map(layer.vectorAreaShapes.map(s=>[s.areaId,s]));
  const result={...layer,vectorAreaShapes:affected
    ? [...layer.vectorAreaShapes.map(shape=>loops.has(shape.areaId)?{...shape,loops:loops.get(shape.areaId)!}:shape),
      ...[...loops].filter(([areaId])=>!present.has(areaId)).map(([areaId,loops])=>({areaId,loops}))]
    : [...loops].map(([areaId,loops])=>({...originals.get(areaId),areaId,loops})),
    vectorBoundaries:[...(affected?layer.vectorBoundaries.filter(boundary=>!affected.has(boundary.areaA)&&!affected.has(boundary.areaB)):[]),
      ...coalesceMapVectorBoundaries(boundaries,EPS)]};
  
  
  
  return preserveHitOwnership ? result : upgradeSharedContours(result);
}
