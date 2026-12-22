import { coalesceMapVectorBoundaries, PackedRTree, type MapContentVisualLayer, type MapVectorBoundary } from '@wc2/domain';
import { pointsBounds, projectPointToSegment } from './path-geometry';
import { upgradeSharedContours } from './shared-contour-upgrade';

const EPSILON = 1e-7;



export function repairMissingSharedBoundaries(layer: MapContentVisualLayer): MapContentVisualLayer {
  if (!layer.vectorAreaShapes.length) return layer;
  const complete = upgradeSharedContours(layer);
  const segments = layer.vectorBoundaries.flatMap(boundary => boundary.points.slice(0, boundary.closed ? undefined : -1)
    .map((a, i) => ({ a, b: boundary.points[(i + 1) % boundary.points.length]!, boundary })));
  const index = new PackedRTree(segments.map(segment => {
    const b = pointsBounds([segment.a, segment.b]);
    return { bounds: { x: b.x-EPSILON, y:b.y-EPSILON, width:b.width+EPSILON*2, height:b.height+EPSILON*2 }, value: segment };
  }));
  const missing: MapVectorBoundary[] = [];
  for (const boundary of complete.vectorBoundaries) {
    if (boundary.areaA < 0 || boundary.areaB < 0) continue;
    const count = boundary.points.length - (boundary.closed ? 0 : 1);
    for (let i=0;i<count;i++) {
      const a=boundary.points[i]!,b=boundary.points[(i+1)%boundary.points.length]!;
      const dx=b.x-a.x,dy=b.y-a.y,length2=dx*dx+dy*dy,length=Math.sqrt(length2);
      if (length<=EPSILON) continue;
      const bounds=pointsBounds([a,b]);
      const intervals:Array<[number,number]>=[];
      for(const old of index.search({x:bounds.x-EPSILON,y:bounds.y-EPSILON,width:bounds.width+EPSILON*2,height:bounds.height+EPSILON*2})) {
        if (!(old.boundary.areaA===boundary.areaA&&old.boundary.areaB===boundary.areaB
          ||old.boundary.areaA===boundary.areaB&&old.boundary.areaB===boundary.areaA)) continue;
        const from=((old.a.x-a.x)*dx+(old.a.y-a.y)*dy)/length2,to=((old.b.x-a.x)*dx+(old.b.y-a.y)*dy)/length2;
        const left=Math.max(0,Math.min(from,to)),right=Math.min(1,Math.max(from,to));
        if(right<=left)continue;
        const at=(t:number)=>({x:a.x+dx*t,y:a.y+dy*t});
        if(projectPointToSegment(at(left),old.a,old.b).distance<=EPSILON
          &&projectPointToSegment(at(right),old.a,old.b).distance<=EPSILON)intervals.push([left,right]);
      }
      intervals.sort((a,b)=>a[0]-b[0]);let covered=0;
      const add=(to:number)=>{
        if((to-covered)*length<=EPSILON)return;
        const points=[{x:a.x+dx*covered,y:a.y+dy*covered},{x:a.x+dx*to,y:a.y+dy*to}];
        missing.push({...boundary,id:`source-coast:recovered-v1:${missing.length}`,points,bounds:pointsBounds(points),closed:false});
      };
      for(const [from,to] of intervals){if(from>covered)add(from);covered=Math.max(covered,to);}
      add(1);
    }
  }
  const used=new Set<string>();
  const vectorBoundaries=[...layer.vectorBoundaries,...coalesceMapVectorBoundaries(missing,EPSILON)].map(boundary=>{
    let id=boundary.id,suffix=1;while(used.has(id))id=`${boundary.id}::recovered:${suffix++}`;
    used.add(id);return id===boundary.id?boundary:{...boundary,id};
  });
  return {...layer,vectorBoundaries};
}
