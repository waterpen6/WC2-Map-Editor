import { areaVisualTerrain, type MapContentVisualLayer, type MapDocument } from '@wc2/domain';
import { smoothSampledSharedBoundaries } from './brush-boundary-upgrade';

 
export function smoothSourceCoastTopology(layer:MapContentVisualLayer,map:Pick<MapDocument,'areas'|'gridSize'>,
  pixelSize?:number):MapContentVisualLayer {
  const selected=(boundary:MapContentVisualLayer['vectorBoundaries'][number])=>/^source-coast:\d+$/.test(boundary.id)
    &&areaVisualTerrain(map.areas[boundary.areaA])!==areaVisualTerrain(map.areas[boundary.areaB]);
  const coasts=layer.vectorBoundaries.filter(selected);
  if(!coasts.length)return layer;
  
  
  const lengths=pixelSize===undefined?coasts.flatMap(b=>b.points.slice(0,b.closed?undefined:-1).map((p,i)=>{
    const q=b.points[(i+1)%b.points.length]!;return Math.hypot(q.x-p.x,q.y-p.y);
  })).filter(n=>n>1e-5).sort((a,b)=>a-b):[];
  const step=pixelSize??lengths[Math.floor(lengths.length*.5)]??map.gridSize;
  return smoothSampledSharedBoundaries(layer,step,selected,id=>id,false,true);
}
