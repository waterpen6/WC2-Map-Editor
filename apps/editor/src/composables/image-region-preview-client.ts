import type { ImageImportOptions } from '@wc2/image-import';
import { getLocale, t } from '@wc2/i18n';
import type { ImageImportRequest, ImageImportResponse, ImageRegionPreview } from '../workers/image-import-protocol';

interface RegionJob { id: number; image: ImageData; options: ImageImportOptions; signal?: AbortSignal | undefined }

 
export class ImageRegionPreviewClient {
  private worker: Worker | null = null;
  private active: RegionJob | null = null;
  private queued: RegionJob | null = null;
  private sentImage: ImageData | null = null;
  private sourceId = 0;
  private sequence = 0;

  constructor(private readonly accept: (preview: ImageRegionPreview | null) => void,
    private readonly failure: (error: Error) => void) {}

  request(image: ImageData, options: ImageImportOptions, signal?: AbortSignal): void {
    if (options.mode !== 'smart' || !options.strictSourceRegions) { this.dispose(); this.accept(null); return; }
    this.queued = { id: ++this.sequence, image, options, signal };
    this.dispatch();
  }

  dispose(): void {
    this.worker?.terminate(); this.worker = null;
    this.active = this.queued = null; this.sentImage = null;
  }

  private dispatch(): void {
    if (this.active || !this.queued) return;
    const job = this.queued; this.queued = null;
    if (job.signal?.aborted) return;
    this.active = job;
    try {
      if (!this.worker) {
        this.worker = new Worker(new URL('../workers/image-import.worker.ts', import.meta.url), { type: 'module' });
        this.worker.onmessage = (event: MessageEvent<ImageImportResponse>) => {
          const current = this.active, response = event.data;
          if (!current || response.requestId !== current.id || 'progress' in response) return;
          this.active = null;
          if (current.id === this.sequence && !current.signal?.aborted) {
            if ('type' in response && response.type === 'regions') this.accept(response.preview);
            else if ('ok' in response && !response.ok) { this.fail(new Error(response.message)); return; }
          }
          this.dispatch();
        };
        this.worker.onerror = event => this.fail(new Error(event.message || t('error.workerImageThread')));
        this.worker.onmessageerror = () => this.fail(new Error(t('error.workerImageThread')));
      }
      const fresh = this.sentImage !== job.image;
      const request: ImageImportRequest = { width: job.image.width, height: job.image.height,
        options: job.options, locale: getLocale(), requestId: job.id,
        sourceId: fresh ? ++this.sourceId : this.sourceId, compactPreview: true, previewRegionsOnly: true };
      if (fresh) request.pixels = job.image.data.slice().buffer;
      this.worker.postMessage(request, request.pixels ? [request.pixels] : []);
      this.sentImage = job.image;
    } catch (error) { this.fail(error instanceof Error ? error : new Error(t('error.workerImageThread'))); }
  }

  private fail(error: Error): void { this.dispose(); this.failure(error); }
}
