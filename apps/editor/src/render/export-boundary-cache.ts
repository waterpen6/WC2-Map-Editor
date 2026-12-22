import type { MapDocument } from "@wc2/domain";
import type { RuntimeMapTileBounds } from "@wc2/runtime-assets";
import type { GpuBoundaryVectorPass } from "./gpu-boundary-vector-pass";

const TILE_EDGE = 500;
const BATCH_EDGE = 4;

 
export class ExportBoundaryCache {
  private readonly raster = document.createElement("canvas");
  private key = "";
  private budget = 0;
  private readonly maximumEdge: number;
  private tileFramebuffer: WebGLFramebuffer | null = null;
  private tileBuffer: WebGLRenderbuffer | null = null;
  private tileEdge = 0;

  constructor(
    private readonly map: MapDocument,
    private readonly canvas: HTMLCanvasElement,
    private readonly gl: WebGL2RenderingContext,
    private readonly pass: GpuBoundaryVectorPass
  ) {
    this.raster.width = this.raster.height = 0;
    this.maximumEdge = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  }

  get bytes(): number { return (this.canvas.width * this.canvas.height + this.raster.width * this.raster.height + this.tileEdge ** 2) * 4 + this.pass.strokeSurfaceBytes; }

  setBudget(bytes: number): void {
    this.budget = Math.max(0, bytes);
    if (this.bytes > this.budget) this.release();
  }

  release(): void {
    this.key = "";
    this.canvas.width = this.canvas.height = 0;
    this.raster.width = this.raster.height = 0;
    if (this.tileFramebuffer) this.gl.deleteFramebuffer(this.tileFramebuffer);
    if (this.tileBuffer) this.gl.deleteRenderbuffer(this.tileBuffer);
    this.tileFramebuffer = this.tileBuffer = null;
    this.tileEdge = 0;
    this.pass.releaseStrokeSurface();
  }

  draw(context: CanvasRenderingContext2D, bounds: RuntimeMapTileBounds): void {
    const { gl, map, canvas } = this;
    if (gl.isContextLost()) throw new Error("Export boundary graphics context was lost");
    const density = bounds.pixelRatio ?? 1;
    const width = bounds.width + bounds.inset * 2, height = bounds.height + bounds.inset * 2;
    const left = Math.floor(bounds.x / (TILE_EDGE * BATCH_EDGE)) * TILE_EDGE * BATCH_EDGE;
    const top = Math.floor(bounds.y / (TILE_EDGE * BATCH_EDGE)) * TILE_EDGE * BATCH_EDGE;
    const columns = Math.min(BATCH_EDGE, Math.ceil((map.width - left) / TILE_EDGE));
    const rows = Math.min(BATCH_EDGE, Math.ceil((map.height - top) / TILE_EDGE));
    const slotEdge = (TILE_EDGE + bounds.inset * 2) * density;
    const rasterWidth = columns * slotEdge, rasterHeight = rows * slotEdge;
    const canBatch = bounds.x >= 0 && bounds.y >= 0 && bounds.x % TILE_EDGE === 0 && bounds.y % TILE_EDGE === 0
      && bounds.width === Math.min(TILE_EDGE, map.width - bounds.x)
      && bounds.height === Math.min(TILE_EDGE, map.height - bounds.y)
      && Number.isInteger(bounds.inset) && bounds.inset >= 0
      && rasterWidth <= this.maximumEdge && rasterHeight <= this.maximumEdge
      && rasterWidth * rasterHeight * 8 + slotEdge ** 2 * 8 <= this.budget;
    if (canBatch) {
      const key = `${left}:${top}:${bounds.inset}:${density}`;
      if (this.key !== key) {
        this.resizeAndClear(rasterWidth, rasterHeight);
        this.prepareTileBuffer(slotEdge);
        try {
          for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
            const x = left + column * TILE_EDGE, y = top + row * TILE_EDGE;
            const tile = { x, y, width: Math.min(TILE_EDGE, map.width - x), height: Math.min(TILE_EDGE, map.height - y),
              inset: bounds.inset, pixelRatio: bounds.pixelRatio ?? 1 };
            const tileWidth = (tile.width + tile.inset * 2) * density;
            const tileHeight = (tile.height + tile.inset * 2) * density;
            const origin = { x: column * slotEdge, y: rasterHeight - row * slotEdge - tileHeight };
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.tileFramebuffer);
            gl.viewport(0, 0, tileWidth, tileHeight);
            gl.clear(gl.COLOR_BUFFER_BIT);
            
            
            this.pass.draw(map, 1, { x: tile.inset - x, y: tile.inset - y },
              { width: tile.width + tile.inset * 2, height: tile.height + tile.inset * 2 }, density);
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.tileFramebuffer);
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
            gl.blitFramebuffer(0, 0, tileWidth, tileHeight, origin.x, origin.y,
              origin.x + tileWidth, origin.y + tileHeight, gl.COLOR_BUFFER_BIT, gl.NEAREST);
          }
        } finally { gl.bindFramebuffer(gl.FRAMEBUFFER, null); }
        if (this.raster.width !== rasterWidth || this.raster.height !== rasterHeight) {
          this.raster.width = rasterWidth;
          this.raster.height = rasterHeight;
        }
        const target = this.raster.getContext("2d", { willReadFrequently: true });
        if (!target) throw new Error("Cannot allocate export boundary readback surface");
        target.reset();
        target.drawImage(canvas, 0, 0);
        this.key = key;
      }
      context.drawImage(this.raster, (bounds.x - left) / TILE_EDGE * slotEdge, (bounds.y - top) / TILE_EDGE * slotEdge,
        width * density, height * density, 0, 0, width, height);
    } else {
      this.resizeAndClear(width * density, height * density);
      gl.viewport(0, 0, canvas.width, canvas.height);
      this.pass.draw(map, 1, { x: bounds.inset - bounds.x, y: bounds.inset - bounds.y }, { width, height }, density);
      context.drawImage(canvas, 0, 0, width, height);
    }
    if (gl.isContextLost()) throw new Error("Export boundary graphics context was lost");
  }

  private resizeAndClear(width: number, height: number): void {
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.gl.disable(this.gl.SCISSOR_TEST);
    this.gl.clearColor(0, 0, 0, 0);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
  }

  private prepareTileBuffer(edge: number): void {
    const { gl } = this;
    this.tileFramebuffer ??= gl.createFramebuffer();
    this.tileBuffer ??= gl.createRenderbuffer();
    if (!this.tileFramebuffer || !this.tileBuffer) throw new Error("Cannot allocate export tile framebuffer");
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.tileBuffer);
    if (this.tileEdge !== edge) {
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, edge, edge);
      this.tileEdge = edge;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.tileFramebuffer);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.tileBuffer);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      throw new Error("Export tile framebuffer is incomplete");
    }
  }
}
