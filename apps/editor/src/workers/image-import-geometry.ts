import type { MapVectorAreaShape, MapVectorBoundary, Point } from '@wc2/domain';

export interface PackedImageGeometry {
  coordinates: Float64Array;
  boundaries: Array<Omit<MapVectorBoundary, 'points'> & { start: number; end: number }>;
  shapes: Array<{ areaId: number; rings: number[] }>;
}

export function packImageGeometry(boundaries: readonly MapVectorBoundary[], shapes: readonly MapVectorAreaShape[]): PackedImageGeometry {
  let count=0;
  for(const boundary of boundaries) count+=boundary.points.length;
  for(const shape of shapes) for(const loop of shape.loops) count+=loop.length;
  const coordinates=new Float64Array(count*2);
  let offset=0;
  const append=(points:readonly Point[])=>{
    for(const point of points){ coordinates[offset++]=point.x; coordinates[offset++]=point.y; }
    return offset;
  };
  return { coordinates,
    boundaries:boundaries.map(({points,...metadata})=>{const start=offset;return {...metadata,start,end:append(points)};}),
    shapes:shapes.map(shape=>({areaId:shape.areaId,rings:[offset,...shape.loops.map(append)]})) };
}

export function unpackImageGeometry(packed:PackedImageGeometry): {boundaries:MapVectorBoundary[];shapes:MapVectorAreaShape[]} {
  const points=(start:number,end:number):Point[]=>{
    const result:Point[]=[];
    for(let i=start;i<end;i+=2)result.push({x:packed.coordinates[i]!,y:packed.coordinates[i+1]!});
    return result;
  };
  return {
    boundaries:packed.boundaries.map(({start,end,...metadata})=>({...metadata,points:points(start,end)})),
    shapes:packed.shapes.map(({areaId,rings})=>({areaId,loops:rings.slice(1).map((end,i)=>points(rings[i]!,end))}))
  };
}
