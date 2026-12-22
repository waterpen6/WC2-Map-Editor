import type { MapDocument, Rect } from "@wc2/domain";
import type { TerrainClipPaths } from "@wc2/render-primitives";
import { memoryBudget } from "../services/memory-budget";
import { drawLandTextures, drawOceanTexture, type TerrainTextureLayer } from "./terrain-compositor";

const MAX_PIXELS = 2 * 1024 * 1024;

 
export class ViewportTerrainCompositor {
  private readonly mask = document.createElement("canvas");
  private readonly land = document.createElement("canvas");
  private readonly sea = document.createElement("canvas");
  private readonly landPattern = document.createElement("canvas");
  private landPatternKey = '';
  private landPatternTexture: TerrainTextureLayer | null = null;
  private clips: TerrainClipPaths | null = null;
  private maskKey = "";
  private texture: TerrainTextureLayer | null = null;
  private seaOpacity = -1;
  private seaColor = '';
  private seaFollowsColor = false;

  draw(
    target: CanvasRenderingContext2D, map: MapDocument, visible: Rect,
    clips: TerrainClipPaths, texture: TerrainTextureLayer | null,
    drawLand: (context: CanvasRenderingContext2D) => void
  ): void {
    const x = Math.max(0, visible.x), y = Math.max(0, visible.y);
    const bounds = { x, y, width: Math.min(map.width, visible.x + visible.width) - x,
      height: Math.min(map.height, visible.y + visible.height) - y };
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const transform = target.getTransform();
    const density = Math.min(Math.hypot(transform.a, transform.b),
      Math.sqrt(MAX_PIXELS * memoryBudget().previewScale / (bounds.width * bounds.height)));
    const width = Math.max(1, Math.floor(bounds.width * density));
    const height = Math.max(1, Math.floor(bounds.height * density));
    const key = `${bounds.x}:${bounds.y}:${bounds.width}:${bounds.height}:${width}:${height}`;
    const maskChanged = this.clips !== clips || this.maskKey !== key;
    const worldContext = (canvas: HTMLCanvasElement): CanvasRenderingContext2D => {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const context = canvas.getContext("2d")!;
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, width, height);
      context.setTransform(width / bounds.width, 0, 0, height / bounds.height,
        -bounds.x * width / bounds.width, -bounds.y * height / bounds.height);
      return context;
    };
    const applyMask = (context: CanvasRenderingContext2D, operation: GlobalCompositeOperation): void => {
      context.save();
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.globalCompositeOperation = operation;
      context.drawImage(this.mask, 0, 0);
      context.restore();
    };
    if (maskChanged) {
      const context = worldContext(this.mask);
      context.fillStyle = "white";
      context.fill(clips.land, "evenodd");
      this.clips = clips;
      this.maskKey = key;
    }
    const seaFollowsColor = Boolean(map.oceanTexture && map.style.oceanTextureFollowsColor);
    if (maskChanged || this.texture !== texture || this.seaOpacity !== map.style.oceanTextureOpacity
      || this.seaFollowsColor !== seaFollowsColor || seaFollowsColor && this.seaColor !== map.style.oceanColor) {
      const context = worldContext(this.sea);
      if (seaFollowsColor) {
        context.fillStyle = map.style.oceanColor;
        context.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
      }
      if (texture) drawOceanTexture(context, texture, map, bounds);
      applyMask(context, "destination-out");
      this.texture = texture;
      this.seaOpacity = map.style.oceanTextureOpacity;
      this.seaColor = map.style.oceanColor;
      this.seaFollowsColor = seaFollowsColor;
    }
    const context = worldContext(this.land);
    
    context.fillStyle = map.style.oceanColor;
    context.fillRect(bounds.x, bounds.y, bounds.width, bounds.height);
    drawLand(context);
    if (texture?.landPattern) {
      const patternKey = `${key}:${map.style.landTextureOpacity}`;
      if (this.landPatternTexture !== texture || this.landPatternKey !== patternKey) {
        const patternContext = worldContext(this.landPattern);
        drawLandTextures(patternContext, texture, { ...map, style: { ...map.style, landTextureFollowsColor: false } }, bounds);
        this.landPatternTexture = texture;
        this.landPatternKey = patternKey;
      }
      context.save();
      if (map.areaTexture && map.style.landTextureFollowsColor) context.globalCompositeOperation = 'soft-light';
      context.drawImage(this.landPattern, bounds.x, bounds.y, bounds.width, bounds.height);
      context.restore();
    } else if (texture) drawLandTextures(context, texture, map, bounds);
    applyMask(context, "destination-in");
    target.drawImage(this.sea, bounds.x, bounds.y, bounds.width, bounds.height);
    target.drawImage(this.land, bounds.x, bounds.y, bounds.width, bounds.height);
  }

  invalidate(): void {
    for (const canvas of [this.mask, this.land, this.sea, this.landPattern]) canvas.width = canvas.height = 0;
    this.landPatternTexture = null;
    this.landPatternKey = '';
    this.clips = null;
    this.texture = null;
    this.maskKey = "";
    this.seaOpacity = -1;
    this.seaColor = '';
    this.seaFollowsColor = false;
  }
}
