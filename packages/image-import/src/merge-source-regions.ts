import type { SourceFillRegions } from './source-fill-regions';

 
export function mergeSourceRegions(source:SourceFillRegions,width:number,height:number,minimum:number,sea:ReadonlySet<number>):Int32Array {
  if(minimum<=1)return source.labels;
  const {labels,sizes}=source,order:number[]=[],rank=new Int32Array(sizes.length).fill(-1);
  const neighbors=Array.from({length:sizes.length},()=>new Map<number,number>());
  const connect=(a:number,b:number)=>{
    if(a<0||b<0||a===b||sea.has(a)!==sea.has(b))return;
    if(sizes[a]!<minimum)neighbors[a]!.set(b,(neighbors[a]!.get(b)??0)+1);
    if(sizes[b]!<minimum)neighbors[b]!.set(a,(neighbors[b]!.get(a)??0)+1);
  };
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const cell=y*width+x,id=labels[cell]!;
    if(id>=0&&rank[id]===-1){rank[id]=order.length;order.push(id);}
    if(x+1<width)connect(id,labels[cell+1]!);
    if(y+1<height)connect(id,labels[cell+width]!);
  }
  const parent=Int32Array.from(sizes,(_,i)=>i),counts=Int32Array.from(sizes);
  const root=(id:number)=>{let r=id;while(parent[r]!==r)r=parent[r]!;while(id!==r){const next=parent[id]!;parent[id]=r;id=next;}return r;};
  for(let pass=0;pass<2;pass++){
    let merged=false;
    for(const id of order){const r=root(id);if(counts[r]!>=minimum)continue;
      const contacts=new Map<number,number>();
      for(const [n,count]of neighbors[id]!){const target=root(n);if(target!==r)contacts.set(target,(contacts.get(target)??0)+count);}
      const target=[...contacts].sort((a,b)=>Number(counts[b[0]]!>=minimum)-Number(counts[a[0]]!>=minimum)
        ||counts[b[0]]!-counts[a[0]]!||b[1]-a[1]||rank[a[0]]!-rank[b[0]]!)[0]?.[0];
      if(target===undefined)continue;parent[r]=target;counts[target]=counts[target]!+counts[r]!;counts[r]=0;merged=true;
    }
    if(!merged)break;
  }
  const owners=Int32Array.from(parent,(_,id)=>root(id));
  const result=new Int32Array(labels.length);
  for(let i=0;i<labels.length;i++){const id=labels[i]!;result[i]=id<0?-1:owners[id]!;}
  return result;
}
