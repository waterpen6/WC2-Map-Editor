import { areaVisualTerrain, type MapDocument, type Rect } from '@wc2/domain';
import { markNativeArtworkSnapshot, prepareNativeBoundaryFillRegion } from '@wc2/runtime-assets';
import { createAreaFillPathFactory, installNativeAreaFillGeometry, nativeAreaFillBounds, nativeTerrainClipPathsForRegion } from '@wc2/render-primitives';
import { writeDesktopLog } from '../services/desktop-logging';

interface Mask { canvas: OffscreenCanvas; bounds: Rect; areaId: number }

 
export class NativeAreaSelectionCache {
  private map: MapDocument | null = null;
  private source: MapDocument['nativeVisuals'];
  private revision = -1;
  private generation = 0;
  private snapshot: MapDocument | null = null;
  private abort = new AbortController();
  private masks = new Map<string,Mask>();
  private pending = new Set<string>();
  private failed = new Set<string>();
  private queue: Array<() => Promise<void>> = [];
  private running = 0;
  private pixels = 0;
  private reservedPixels = 0;
  private selection = '';
  private selectedIds: readonly number[] | undefined;
  private selected = new Set<number>();
  private overflow = new Set<string>();
  private createPath: ReturnType<typeof createAreaFillPathFactory> | null = null;

  constructor(private readonly changed: () => void) {}

  select(key: string, ids: readonly number[]): void {
    if (this.selection !== key) { this.clear(); this.selection = key; }
    if (this.selectedIds === ids) return;
    this.selectedIds = ids;
    this.selected = new Set(ids);
    let released = false;
    for (const [maskKey, mask] of this.masks) {
      if (this.selected.has(mask.areaId)) continue;
      this.pixels -= mask.canvas.width * mask.canvas.height;
      mask.canvas.width = mask.canvas.height = 0;
      this.masks.delete(maskKey);
      released = true;
    }
    if (released) this.overflow.clear();
  }

  clear(): void {
    this.generation++;
    this.abort.abort(); this.abort = new AbortController(); this.snapshot = null; this.createPath = null;
    for (const { canvas } of this.masks.values()) canvas.width=canvas.height=0;
    this.masks.clear(); this.pending.clear(); this.failed.clear(); this.overflow.clear(); this.queue=[]; this.pixels=0; this.reservedPixels=0;
    this.map=null; this.source=undefined;
  }

  draw(context: CanvasRenderingContext2D, map: MapDocument, revision: number, id: number, color: string, viewport: Rect,
    coastline?: Parameters<typeof createAreaFillPathFactory>[1], preparedLoops?: Parameters<typeof createAreaFillPathFactory>[2]): boolean {
    if (!map.nativeVisuals) return false;
    if (this.map!==map || this.source!==map.nativeVisuals || this.revision!==revision) {
      this.clear(); this.map=map; this.source=map.nativeVisuals; this.revision=revision;
      this.snapshot=markNativeArtworkSnapshot({...map,areaIds:map.areaIds.slice(),areas:structuredClone(map.areas),
        visualLayers:map.visualLayers.map(layer=>layer.kind==='map'?structuredClone(layer):layer)});
    }
    const area=map.areas[id];
    if (!area) return false;
    const padding=map.gridSize*6;
    const sourceBounds=nativeAreaFillBounds(map,id);
    const key=`${id}:${color}`, cached=this.masks.get(key);
    if (cached) {
      this.masks.delete(key); this.masks.set(key,cached);
      const b=cached.bounds;
      for (const shift of map.wrapX ? [-map.width,0,map.width] : [0]) {
        if (b.x+shift>=viewport.x+viewport.width || b.x+b.width+shift<=viewport.x || b.y>=viewport.y+viewport.height || b.y+b.height<=viewport.y) continue;
        context.drawImage(cached.canvas,b.x+shift,b.y,b.width,b.height);
      }
      return true;
    }
    if (this.pending.has(key) || this.failed.has(key) || this.overflow.has(key)) return false;
    
    
    const minimumPixels=Math.min(2*1024*1024,4*(sourceBounds.width+padding*2)*(sourceBounds.height+padding*2));
    if (this.pixels+this.reservedPixels+minimumPixels>4*1024*1024) { this.overflow.add(key); return false; }
    this.createPath ??= createAreaFillPathFactory(this.snapshot!,coastline,preparedLoops);
    const outlineBounds=this.createPath.bounds(id)!;
    const bounds={x:outlineBounds.x-padding,y:outlineBounds.y-padding,
      width:outlineBounds.width+padding*2,height:outlineBounds.height+padding*2};
    if (!(map.wrapX ? [-map.width,0,map.width] : [0]).some(shift => bounds.x+shift<viewport.x+viewport.width
      && bounds.x+bounds.width+shift>viewport.x && bounds.y<viewport.y+viewport.height && bounds.y+bounds.height>viewport.y)) return true;
    const generation=this.generation;
    const ratio=Math.min(2,Math.sqrt(2*1024*1024/(bounds.width*bounds.height)));
    const width=Math.max(1,Math.floor(bounds.width*ratio)),height=Math.max(1,Math.floor(bounds.height*ratio));
    const size=width*height;
    
    
    if (this.pixels+this.reservedPixels+size>4*1024*1024) { this.overflow.add(key); return false; }
    this.reservedPixels+=size;
    this.pending.add(key);
    const snapshot=this.snapshot!,signal=this.abort.signal,createPath=this.createPath;
    this.queue.push(async()=>{
      let canvas: OffscreenCanvas | undefined;
      try {
        await prepareNativeBoundaryFillRegion(snapshot,bounds,signal,geometry=>{
          if (generation===this.generation) installNativeAreaFillGeometry(map,geometry);
        });
        signal.throwIfAborted();
        canvas=new OffscreenCanvas(width,height);
        const target=canvas.getContext('2d')!;
        const path=createPath(id);
        const terrain=nativeTerrainClipPathsForRegion(snapshot,bounds);
        if (!path || !terrain) throw new Error(`地块 ${id} 缺少闭合填充轮廓`);
        target.setTransform(width/bounds.width,0,0,height/bounds.height,-bounds.x*width/bounds.width,-bounds.y*height/bounds.height);
        target.fillStyle=color;
        for (const shift of snapshot.wrapX ? [-snapshot.width,0,snapshot.width] : [0]) {
          target.save(); target.translate(shift,0);
          target.clip(terrain[areaVisualTerrain(area)],'evenodd');
          target.fill(path,'evenodd'); target.restore();
        }
        if (generation!==this.generation || !this.selected.has(id)) return;
        this.masks.set(key,{canvas,bounds,areaId:id}); this.pixels+=size; canvas=undefined; this.changed();
      } catch (error) {
        if (generation===this.generation) {
          this.failed.add(key);
          writeDesktopLog('error','map.selection_mask_failed',error instanceof Error ? error.message : String(error),{mapUid:map.uid,areaId:id});
        }
      } finally {
        if (canvas) canvas.width=canvas.height=0;
        if (generation===this.generation) {
          this.pending.delete(key); this.reservedPixels-=size;
          if (!this.selected.has(id)) { this.overflow.clear(); this.changed(); }
        }
      }
    });
    this.pump();
    return false;
  }

  private pump(): void {
    while (this.running<2 && this.queue.length) {
      const task=this.queue.shift()!; this.running++;
      void task().finally(()=>{this.running--;this.pump();});
    }
  }
}
