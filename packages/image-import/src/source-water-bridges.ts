import type { Rgb } from './types';

 
export function bridgeSourceWater(image:ImageData,fills:Rgb[],nearest:Int16Array,confident:Uint8Array,strength:Float32Array):void {
  const {width:w,height:h,data}=image,n=w*h;
  const owner=new Int32Array(n).fill(-1),parent=new Int32Array(n).fill(-1),distance=new Uint8Array(n),bridged=new Uint8Array(n);
  const costs=new Uint16Array(n).fill(65535),done=new Uint8Array(n),buckets:number[][]=Array.from({length:12},()=>[]);
  let queued=0;
  const dark=(cell:number)=>nearest[cell]!>=0&&Math.max(data[cell*4]!,data[cell*4+1]!,data[cell*4+2]!)<160;
  const water=fills.map(c=>c.b-c.r-Math.max(0,c.g-c.b)*2>12);
  const depth=Uint8Array.from({length:n},(_,cell)=>nearest[cell]!>=0&&Math.max(data[cell*4]!,data[cell*4+1]!,data[cell*4+2]!)<180?8:0);
  for(let c=0;c<n;c++)depth[c]=Math.min(depth[c]!,c%w?depth[c-1]!+1:8,c>=w?depth[c-w]!+1:8);
  for(let c=n-1;c>=0;c--)depth[c]=Math.min(depth[c]!,c%w+1<w?depth[c+1]!+1:8,c+w<n?depth[c+w]!+1:8);
  for(let cell=0;cell<n;cell++)if(confident[cell]&&water[nearest[cell]!]&&dark(cell)
    &&data[cell*4+2]!-data[cell*4]!>8){owner[cell]=cell;costs[cell]=0;}
  for(let cell=0;cell<n;cell++){
    if(owner[cell]!==cell)continue;const x=cell%w;
    if([x?cell-1:-1,x+1<w?cell+1:-1,cell-w,cell+w].some(v=>v>=0&&v<n&&owner[v]===-1&&dark(v))){buckets[0]!.push(cell);queued++;}
  }
  const path=(cell:number)=>{const result:number[]=[];while(parent[cell]!>=0){result.push(cell);cell=parent[cell]!;}return result;};
  let current=0;
  while(queued){
    const bucket=buckets[current%12]!;
    if(!bucket.length){current++;continue;}
    const cell=bucket.pop()!;queued--;
    if(done[cell]||costs[cell]!==current)continue;done[cell]=1;const x=cell%w;
    for(const next of [x?cell-1:-1,x+1<w?cell+1:-1,cell-w,cell+w]){
      if(next<0||next>=n||!dark(next))continue;
      if(!done[next]&&costs[next]!==0){
        if(distance[cell]!>=32)continue;
        const brightness=Math.max(data[next*4]!,data[next*4+1]!,data[next*4+2]!);
        const cost=current+1+Math.floor(brightness/16);
        if(cost>=costs[next]!)continue;
        owner[next]=owner[cell]!;parent[next]=cell;distance[next]=distance[cell]!+1;costs[next]=cost;
        buckets[cost%12]!.push(next);queued++;
      }else if(owner[next]!==owner[cell]){
        const a=owner[cell]!,b=owner[next]!,length=distance[cell]!+distance[next]!+1;
        const straight=Math.hypot(a%w-b%w,Math.floor(a/w)-Math.floor(b/w));
        
        
        if(length<=64&&straight>=8&&straight>=length*.5){
          const cells=[...path(cell),...path(next)];
          if(cells.length&&Math.max(...cells.map(c=>depth[c]!))>=7&&cells.reduce((sum,c)=>sum+depth[c]!,0)>=cells.length*4)
            for(const c of cells)bridged[c]=1;
        }
      }
    }
  }
  for(let cell=0;cell<n;cell++)if(bridged[cell]){nearest[cell]=nearest[owner[cell]!]!;confident[cell]=1;strength[cell]=0;}
}
