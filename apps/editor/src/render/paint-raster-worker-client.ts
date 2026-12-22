import type { PaintTileAddress } from "./paint-tile-layout";
import { getLocale, t } from "@wc2/i18n";
import type { PaintRasterRequest, PaintRasterResponse, PaintRasterScene, PaintTileContent } from "@/workers/paint-raster-protocol";
import { createPaintScenePatch } from "./paint-scene-patch";

interface PendingRequest {
  resolve: (content: PaintTileContent | null) => void;
  reject: (error: Error) => void;
}

export class PaintRasterWorkerClient {
  private worker: Worker | null = null;
  private requestId = 0;
  private epoch = 0;
  private readonly pending = new Map<number, PendingRequest>();
  private scene: PaintRasterScene | null = null;
  private sources = new Map<string, CanvasImageSource>();
  private interactive = false;

  setInteractive(active: boolean): void {
    if (active === this.interactive) return;
    this.interactive = active;
    this.worker?.postMessage({ type: "interaction", requestId: 0, active, locale: getLocale() } satisfies PaintRasterRequest);
  }

  async setScene(scene: PaintRasterScene, sources: ReadonlyMap<string, CanvasImageSource>): Promise<void> {
    const epoch = this.epoch;
    const images: Array<[string, ImageBitmap]> = [];
    try {
      for (const [id, source] of sources) {
        if (this.sources.get(id) === source) continue;
        images.push([id, await createImageBitmap(source as ImageBitmapSource, { premultiplyAlpha: "none" })]);
        if (epoch !== this.epoch) throw new Error(t("error.paintWorkerReleased"));
      }
      await this.request({ type: "scene", requestId: ++this.requestId, locale: getLocale(), patch: createPaintScenePatch(this.scene, scene), images,
        removedImages: [...this.sources.keys()].filter((id) => !sources.has(id)) }, images.map(([, image]) => image));
      if (epoch !== this.epoch) throw new Error(t("error.paintWorkerReleased"));
      this.scene = scene;
      this.sources = new Map(sources);
    } catch (error) {
      for (const [, image] of images) image.close();
      throw error;
    }
  }

  async renderTile(version: number, tile: PaintTileAddress, backdrop: ImageBitmap | null, visibleKeys: string[] = []): Promise<PaintTileContent> {
    const content = await this.request({ type: "tile", requestId: ++this.requestId, locale: getLocale(), version, tile, backdrop, visibleKeys },
      backdrop ? [backdrop] : []);
    if (!content) throw new Error(t("error.paintWorkerNoTile"));
    return content;
  }

  dispose(): void {
    this.epoch += 1;
    this.worker?.terminate();
    this.worker = null;
    for (const pending of this.pending.values()) pending.reject(new Error(t("error.paintWorkerReleased")));
    this.pending.clear();
    this.scene = null;
    this.sources.clear();
  }

  private request(request: PaintRasterRequest, transfer: Transferable[]): Promise<PaintTileContent | null> {
    return new Promise((resolve, reject) => {
      this.pending.set(request.requestId, { resolve, reject });
      try {
        this.ensureWorker().postMessage(request, transfer);
      } catch (error) {
        this.pending.delete(request.requestId);
        if (request.type === "tile") request.backdrop?.close();
        reject(error);
      }
    });
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL("../workers/paint-raster.worker.ts", import.meta.url), { type: "module" });
    if (this.interactive) worker.postMessage({ type: "interaction", requestId: 0, active: true, locale: getLocale() } satisfies PaintRasterRequest);
    worker.onmessage = (event: MessageEvent<PaintRasterResponse>) => {
      const response = event.data;
      const pending = this.pending.get(response.requestId);
      this.pending.delete(response.requestId);
      if (!pending) {
        if (response.ok && response.content?.kind === "raster") response.content.bitmap.close();
        return;
      }
      if (response.ok) pending.resolve(response.content);
      else pending.reject(new Error(response.message));
    };
    worker.onerror = worker.onmessageerror = () => this.dispose();
    this.worker = worker;
    return worker;
  }
}
