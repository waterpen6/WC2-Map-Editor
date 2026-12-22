import type { AreaEffectsRequest, AreaEffectsResponse } from "../workers/area-effects.worker";

 
export class CpuAreaEffectsRenderer {
  private worker: Worker | null = null;
  private pending: AreaEffectsRequest | null = null;
  private running = false;
  private serial = 0;
  private completed: ((canvas: HTMLCanvasElement) => void) | null = null;
  private failed: ((message: string) => void) | null = null;

  render(request: Omit<AreaEffectsRequest, "id">,
    completed: (canvas: HTMLCanvasElement) => void, failed: (message: string) => void): void {
    this.pending = { ...request, areas: structuredClone(request.areas),
      override: request.override ? { ...request.override, targetAreaIds: new Set(request.override.targetAreaIds) } : null,
      id: ++this.serial };
    this.completed = completed;
    this.failed = failed;
    this.dispatch();
  }

  invalidate(): void {
    this.serial++;
    this.pending = null;
    this.completed = null;
    this.failed = null;
    this.worker?.terminate();
    this.worker = null;
    this.running = false;
  }

  private dispatch(): void {
    if (this.running || !this.pending) return;
    if (!this.worker) {
      try {
        this.worker = new Worker(new URL("../workers/area-effects.worker.ts", import.meta.url), { type: "module" });
      } catch (error) {
        this.fail(error instanceof Error ? error.message : String(error));
        return;
      }
      this.worker.onmessage = ({ data }: MessageEvent<AreaEffectsResponse>) => {
        this.running = false;
        if (data.id === this.serial) {
          if ("error" in data) this.failed?.(data.error);
          else {
            const canvas = document.createElement("canvas");
            canvas.width = data.image.width;
            canvas.height = data.image.height;
            const context = canvas.getContext("2d");
            if (!context) this.failed?.("Cannot allocate area effect result");
            else {
              const image = context.createImageData(canvas.width, canvas.height);
              image.data.set(data.image.data);
              context.putImageData(image, 0, 0);
              this.completed?.(canvas);
            }
          }
        }
        this.dispatch();
      };
      this.worker.onerror = event => this.fail(event.message);
      this.worker.onmessageerror = () => this.fail("Cannot read area effect worker response");
    }
    const request = this.pending;
    this.pending = null;
    this.running = true;
    try {
      this.worker.postMessage(request, [request.image.data.buffer, request.areaIds.buffer]);
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error));
    }
  }

  private fail(message: string): void {
    const failed = this.failed;
    this.invalidate();
    failed?.(message);
  }
}
