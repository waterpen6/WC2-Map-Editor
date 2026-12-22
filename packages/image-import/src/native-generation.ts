import { createArea, createMapDocument, normalizeMapDimensions } from '@wc2/domain';
import { strictImageDataToMap, type StrictSourceCache } from './strict-source-regions';
import { encodeNativeSourceContours } from './native-source-contours';
import type { ImageImportOptions, ImageImportProgress, ImageImportResult } from './types';
import { t } from '@wc2/i18n';
import { cachedSourcePalette } from './source-fill-regions';
import { strictSubdivisionWarnings } from './strict-subdivision';

export function prepareNativeDrawing(image:ImageData,options:ImageImportOptions,cache:StrictSourceCache) {
  if(options.mode!=='smart'||options.strictSourceRegions
    ||options.gridSize!==undefined&&options.gridSize!==8
    ||image.width*image.height>16_777_216||options.mapWidth===undefined||options.mapHeight===undefined)return null;
  const {width,height}=normalizeMapDimensions(options.mapWidth,options.mapHeight);
  if(width*height/64>67_108_864)return null;
  
  
  const subdivide=options.subdivideAreas!==false;
  const minimum=Math.min(image.width*image.height,Math.ceil((options.minComponentCells??2)*image.width*image.height/(width*height/64)));
  
  let paper=0,flat=0,valid=0;
  for(let cell=0;cell<image.width*image.height;cell+=31){const p=cell*4;if(image.data[p+3]!<=24)continue;valid++;
    if(Math.min(image.data[p]!,image.data[p+1]!,image.data[p+2]!)>=200&&Math.max(image.data[p]!,image.data[p+1]!,image.data[p+2]!)-Math.min(image.data[p]!,image.data[p+1]!,image.data[p+2]!)<=16)paper++;
    const x=cell%image.width,y=Math.floor(cell/image.width);
    if(x>0&&x+1<image.width&&y>0&&y+1<image.height&&[cell-1,cell+1,cell-image.width,cell+image.width].every(n=>{
      const q=n*4;return image.data[q+3]!>24&&(image.data[p]!-image.data[q]!)**2+(image.data[p+1]!-image.data[q+1]!)**2+(image.data[p+2]!-image.data[q+2]!)**2<=36;
    }))flat++;
  }
  if(valid===0||paper/valid<0.7&&flat/valid<0.7)return null;
  const baseFills=cachedSourcePalette(image,options.transparentThreshold??24,cache.fills,options.terrainColorMode);
  
  
  if(paper/valid<0.7&&baseFills.length>16)return null;
  const fills=(options.colorTolerance??18)>=18?baseFills
    :cachedSourcePalette(image,options.transparentThreshold??24,cache.fills,options.terrainColorMode,options.colorTolerance);
  const input=new ArrayBuffer(76+fills.length*24+image.data.length),view=new DataView(input);let at=0;
  const u32=(n:number)=>{view.setUint32(at,n,true);at+=4;},f64=(n:number)=>{view.setFloat64(at,n,true);at+=8;};
  u32(0x34435057);u32(image.width);u32(image.height);u32(0);u32(fills.length);f64(width/image.width);
  
  
  u32(subdivide?options.targetAreaCount??256:1);f64(options.landAreaCountRatio??50);u32(Number(options.wrapX??true));f64(height/image.height);
  u32(minimum);u32(options.transparentThreshold??24);f64(options.colorTolerance??18);u32(options.terrainColorMode==='dark-land'?2:options.terrainColorMode==='auto'?0:1);
  u32(Number(subdivide&&options.reuseExistingAreas!==false));
  for(const color of fills){f64(color.r);f64(color.g);f64(color.b);}new Uint8Array(input,at).set(image.data);
  const result:ImageImportResult={map:createMapDocument(options.mapId,options.name,8,8),detectedAreas:0,warnings:[]};result.map.wrapX=options.wrapX??true;
  result.map.imageImport={mode:'smart',terrainColorMode:options.terrainColorMode??'light-land',clusterCount:options.clusterCount??24,minComponentCells:options.minComponentCells??2,colorTolerance:options.colorTolerance??18,transparentThreshold:options.transparentThreshold??24,reuseExistingAreas:subdivide&&options.reuseExistingAreas!==false,subdivideAreas:subdivide};
  return {input,result,finish:(output:ArrayBuffer)=>{const offset=installNativeGeneration(result,options,output);return output.slice(offset);}};
}

export function prepareNativeGeneration(image:ImageData, options:ImageImportOptions,cache:StrictSourceCache,
  progress?:(value:ImageImportProgress)=>void) {
  
  
  if (image.width * image.height > 16_777_216) return null;
  const {width,height}=normalizeMapDimensions(options.mapWidth ?? image.width*8,options.mapHeight ?? image.height*8);
  let original:ArrayBuffer|null=null;
  const {mapWidth:_,mapHeight:__,...sourceOptions}=options;
  const result=strictImageDataToMap(image,{...sourceOptions,strictSourceRegions:true,
    strictSubdivision:false,
    strictMinRegionPixels:options.strictSourceRegions ? options.strictMinRegionPixels ?? 16
      : Math.min(image.width*image.height,Math.max(0,Math.ceil((options.minComponentCells??2)*image.width*image.height/(width*height/64))))},progress,cache,true,
    (map,image,source,labels,ids)=>{original=encodeNativeSourceContours(map,image,source,labels,ids);});
  if(!original)return null;
  const source=original as ArrayBuffer;const input=new ArrayBuffer(source.byteLength+24),bytes=new Uint8Array(input);
  bytes.set(new Uint8Array(source,0,28));bytes.set(new Uint8Array(source,28),52);
  const view=new DataView(input);view.setUint32(0,0x32435057,true);view.setFloat64(20,width/image.width,true);
  view.setUint32(28,options.targetAreaCount??Object.keys(result.map.areas).length,true);
  view.setFloat64(32,options.landAreaCountRatio??50,true);view.setUint32(40,Number(options.wrapX??true),true);view.setFloat64(44,height/image.height,true);
  return {result,input,finish:(output:ArrayBuffer)=>{const offset=installNativeGeneration(result,options,output);return output.slice(offset);}};
}

export function installNativeGeneration(result:ImageImportResult,options:ImageImportOptions,output:ArrayBuffer):number {
  const steps = installNativeGenerationSteps(result, options, output);
  for (;;) { const step = steps.next(); if (step.done) return step.value; }
}

export function* installNativeGenerationSteps(result:ImageImportResult,options:ImageImportOptions,output:ArrayBuffer,fullSourceRecognition=false):Generator<void,number> {
  const response=new DataView(output);let offset=0;
  const u32=()=>{const value=response.getUint32(offset,true);offset+=4;return value;};
  const version=u32();if(version!==0x314e4757&&version!==0x324e4757&&version!==0x334e4757)throw new Error('Invalid native generation response');
  const columns=u32(),rows=u32(),count=u32();
  const recognition=version!==0x314e4757?{sourceCount:u32(),changed:u32(),exterior:u32(),minimum:u32()}:null;
  const compact=version===0x334e4757?{width:u32(),height:u32(),factor:u32()}:null;
  const gridSize=8*(compact?.factor??1);
  if(compact&&(!compact.factor||compact.width!==columns*gridSize||compact.height!==rows*gridSize))throw new Error('Invalid compact generation dimensions');
  const expected=normalizeMapDimensions(options.mapWidth ?? result.map.width,options.mapHeight ?? result.map.height);
  if(columns*gridSize!==expected.width||rows*gridSize!==expected.height||count<1||count>32768)throw new Error('Invalid native generation dimensions');
  const map=result.map,previous=map.areas,areas:typeof map.areas={},adjacency:typeof map.adjacency={};
  for(let id=0;id<count;id++) {
    const source=u32(),x=u32()*gridSize,y=u32()*gridSize,width=u32()*gridSize,height=u32()*gridSize,neighbors=u32();
    const inherited=previous[source];
    if((recognition?source>1:!inherited)||neighbors>=count||width<=0||height<=0||x>=columns*gridSize||y+height>rows*gridSize||width>columns*gridSize)throw new Error('Invalid native generation area');
    const area=createArea(id,{x:(x+width/2)%(columns*gridSize),y:y+height/2});
    area.bounds={x,y,width,height};area.terrain=recognition?(source===1?'land':'sea'):inherited!.terrain;
    area.color=area.terrain==='land'?map.style.landColor:map.style.oceanColor;area.usesGlobalColor=true;areas[id]=area;
    adjacency[id]=Array.from({length:neighbors},()=>{const other=u32();if(other>=count||other===id)throw new Error('Invalid native generation adjacency');return other;});
    if(id%256===255)yield;
  }
  const pixels=columns*rows;if(pixels>(output.byteLength-offset)/2)throw new Error('Invalid native generation raster');
  const ids=new Int16Array(output,offset,pixels);offset+=pixels*2;offset=Math.ceil(offset/4)*4;
  const seen=new Uint8Array(count);
  for(let i=0;i<ids.length;i++){const id=ids[i]!;if(id< -1||id>=count)throw new Error('Invalid native generation identity');if(id>=0)seen[id]=1;if(i%131072===131071)yield;}
  if(seen.some(value=>value===0))throw new Error('Invalid native generation area coverage');
  map.width=columns*gridSize;map.height=rows*gridSize;map.gridSize=gridSize;map.areaIds=ids;map.areas=areas;map.adjacency=adjacency;
  map.imageImport={...map.imageImport!,strictSourceRegions:options.strictSourceRegions===true,strictSubdivision:options.strictSubdivision===true,reuseExistingAreas:options.strictSourceRegions===true||options.subdivideAreas!==false&&options.reuseExistingAreas!==false,minComponentCells:options.minComponentCells??2,
    colorTolerance:options.colorTolerance??18,
    ...(options.targetAreaCount===undefined?{}:{targetAreaCount:options.targetAreaCount}),
    ...(options.landAreaCountRatio===undefined?{}:{landAreaCountRatio:options.landAreaCountRatio})};
  result.detectedAreas=count;result.warnings=result.warnings.slice(1);
  if(recognition?.exterior)result.warnings.push(t('warning.imageLineArtTerrain'));
  if(fullSourceRecognition&&recognition)result.warnings.push(t('warning.imageFullSourceRegions',{source:recognition.sourceCount,actual:count}));
  else if(options.reuseExistingAreas!==false)result.warnings.push(t('warning.imageExistingAreasExpanded',{source:recognition?.sourceCount??Object.keys(previous).length,actual:count}));
  strictSubdivisionWarnings(options,result);
  return offset;
}
