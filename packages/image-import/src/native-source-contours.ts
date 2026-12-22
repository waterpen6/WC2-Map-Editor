import { mapContentLayer, SOURCE_COAST_COMPATIBILITY_VERSION, type MapDocument, type Point } from '@wc2/domain';
import {
  BOUNDARY_INSTANCE_STRIDE,
  BOUNDARY_ENDPOINT_START,
  BOUNDARY_ENDPOINT_END,
  BOUNDARY_PATH_START,
  BOUNDARY_PATH_END
} from '@wc2/render-primitives';
import type { SourceFillRegions } from './source-fill-regions';

const NATIVE_V4_INSTANCE_STRIDE = 6;

 
export function encodeNativeSourceContours(map: MapDocument, image: ImageData, source: SourceFillRegions,
  labels: Int32Array, ids: ReadonlyMap<number, number>): ArrayBuffer | null {
  const cells=image.width*image.height;
  if(cells>16_777_216 || ids.size>32768 || source.fills.length>64 || source.sourceRegionByRegion) return null;
  const scaleX=map.width/image.width,scaleY=map.height/image.height;
  const stretched=scaleX!==scaleY;
  const buffer=new ArrayBuffer((stretched?36:28)+source.fills.length*24+ids.size*8+cells*8);
  const view=new DataView(buffer);let offset=0;
  const u32=(n:number)=>{view.setUint32(offset,n,true);offset+=4;};
  const f64=(n:number)=>{view.setFloat64(offset,n,true);offset+=8;};
  u32(stretched?0x35435057:0x31435057);u32(image.width);u32(image.height);u32(ids.size);u32(source.fills.length);f64(scaleX);
  if(stretched)f64(scaleY);
  for(const c of source.fills){f64(c.r);f64(c.g);f64(c.b);}
  for(const [label,id] of ids){u32(source.fillByRegion[label]!);u32(Number(map.areas[id]!.terrain==='land'));}
  new Uint8Array(buffer,offset,cells*4).set(image.data);offset+=cells*4;
  const mapping=Int32Array.from(source.sizes,()=>-1);for(const [label,id] of ids)mapping[label]=id;
  for(let cell=0;cell<cells;cell++){const label=labels[cell]!;view.setInt16(offset,label<0?-1:mapping[label]!,true);offset+=2;}
  for(let cell=0;cell<cells;cell++){view.setInt16(offset,source.pixelFills[cell]!,true);offset+=2;}
  return buffer;
}

export function installNativeSourceContours(map:MapDocument,buffer:ArrayBuffer, startOffset=0): {
  coast:Float32Array;land:Float32Array;sea:Float32Array;terrainCoast:Float32Array
} {
  const steps = installNativeSourceContoursSteps(map, buffer, startOffset);
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}

export function* installNativeSourceContoursSteps(map:MapDocument,buffer:ArrayBuffer, startOffset=0): Generator<void, {
  coast:Float32Array;land:Float32Array;sea:Float32Array;terrainCoast:Float32Array
}> {
  const view=new DataView(buffer);let offset=startOffset;
  const u32=()=>{const n=view.getUint32(offset,true);offset+=4;return n;};
  const i32=()=>{const n=view.getInt32(offset,true);offset+=4;return n;};
  let vertexStart=0,vertexCount=0;
  const block=(count:number)=>{if(count>(buffer.byteLength-offset)/4)throw new Error('Invalid native contour length');
    const start=offset;offset+=count*4;let cached:Point[]|undefined;
    return ()=>{if(cached)return cached;const result:Point[]=new Array(count);
      for(let i=0;i<count;i++){const id=view.getUint32(start+i*4,true);if(id>=vertexCount)throw new Error('Invalid native contour vertex');
        const at=vertexStart+id*16,x=view.getFloat64(at,true),y=view.getFloat64(at+8,true);
        if(!Number.isFinite(x)||!Number.isFinite(y))throw new Error('Invalid native contour coordinate');result[i]={x,y};}return cached=result;};};
  if(u32()!==0x34525057)throw new Error('Invalid native contour response version');
  const boundaryCount=u32(),faceCount=u32();const layer=mapContentLayer(map)!;
  vertexCount=u32();vertexStart=offset;if(vertexCount>(buffer.byteLength-offset)/16)throw new Error('Invalid native vertex count');offset+=vertexCount*16;
  if(faceCount!==Object.keys(map.areas).length || boundaryCount>buffer.byteLength/16)throw new Error('Invalid native contour response count');
  const boundaries=[];
  for(let i=0;i<boundaryCount;i++){const areaA=i32(),areaB=i32(),closed=u32()===1;
    if(areaA< -1 || areaB< -1 || areaA>=0&&!map.areas[areaA] || areaB>=0&&!map.areas[areaB])throw new Error('Invalid native contour owner');
    const count=u32(),x=view.getFloat64(offset,true),y=view.getFloat64(offset+8,true),width=view.getFloat64(offset+16,true),height=view.getFloat64(offset+24,true);offset+=32;
    if(!Number.isFinite(x)||!Number.isFinite(y)||!Number.isFinite(width)||!Number.isFinite(height))throw new Error('Invalid native contour bounds');
    const getPoints=block(count),coast=map.areas[areaA]?.terrain!==map.areas[areaB]?.terrain;
    boundaries.push({id:`${coast?'source-coast:':'raster-outline:source:'}${i}`,areaA,areaB,closed,get points(){return getPoints();},bounds:{x,y,width,height}});if(i%256===255)yield;}
  const shapes=[];const seen=new Set<number>();
  for(let i=0;i<faceCount;i++){const areaId=u32(),count=u32();
    if(!map.areas[areaId]||seen.has(areaId)||count>buffer.byteLength/4)throw new Error('Invalid native contour face');seen.add(areaId);
    const rings:Array<()=>Point[]>=[];for(let j=0;j<count;j++)rings.push(block(u32()));let loops:Point[][]|undefined;
    shapes.push({areaId,get loops(){return loops??=rings.map(read=>read());}});if(i%256===255)yield;}
  const array=function*():Generator<void,Float32Array>{const count=u32();if(count%NATIVE_V4_INSTANCE_STRIDE!==0||count>(buffer.byteLength-offset)/4)throw new Error('Invalid native render geometry');
    const source=new Float32Array(buffer,offset,count);offset+=count*4;return yield* adaptNativeV4Instances(source);};
  const render={coast:yield* array(),land:yield* array(),sea:yield* array(),terrainCoast:yield* array()};
  if(offset!==buffer.byteLength)throw new Error('Unexpected native contour response data');
  layer.vectorBoundaries=boundaries;layer.vectorAreaShapes=shapes;
  layer.sourceCoastVersion=SOURCE_COAST_COMPATIBILITY_VERSION;
  return render;
}

function* adaptNativeV4Instances(source: Float32Array): Generator<void, Float32Array> {
  
  
  const stride = NATIVE_V4_INSTANCE_STRIDE;
  const result = new Float32Array(source.length / stride * BOUNDARY_INSTANCE_STRIDE);
  let target = 0;
  for (let start = 0; start < source.length;) {
    let end = start + stride;
    while (end < source.length && source[end + 4] !== 0) end += stride;
    const last = end - stride;
    const pathFlags = (source[start + 5]! & BOUNDARY_ENDPOINT_START ? BOUNDARY_PATH_START : 0)
      | (source[last + 5]! & BOUNDARY_ENDPOINT_END ? BOUNDARY_PATH_END : 0);
    const pathLength = pathFlags === 0 ? -1 : source[last + 4]!
      + Math.hypot(source[last + 2]! - source[last]!, source[last + 3]! - source[last + 1]!);
    for (let offset = start; offset < end; offset += stride) {
      for (let field = 0; field < stride; field++) {
        const value = source[offset + field]!;
        if (!Number.isFinite(value)) throw new Error('Invalid native render coordinate');
        result[target + field] = value;
      }
      const flags = source[offset + 5]!;
      if (source[offset + 4]! < 0 || !Number.isInteger(flags) || flags < 0 || flags > 3) {
        throw new Error('Invalid native render path');
      }
      result[target + 5] = flags | pathFlags;
      result[target + 6] = pathLength;
      target += BOUNDARY_INSTANCE_STRIDE;
      if (target % (4096 * BOUNDARY_INSTANCE_STRIDE) === 0) yield;
    }
    start = end;
  }
  return result;
}
