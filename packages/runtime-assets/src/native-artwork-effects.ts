import type { AreaEffectRaster } from "@wc2/render-primitives";
import type { MapArea } from "@wc2/domain";

let worker: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;
let queue: Promise<unknown> = Promise.resolve();


export function nativeArtworkEffects(image: AreaEffectRaster, ids: Int16Array, areas: Record<number, MapArea>): Promise<AreaEffectRaster> {
  const next = queue.then(() => new Promise<AreaEffectRaster>((resolve, reject) => {
    if (idle) clearTimeout(idle);
    worker ??= new Worker(new URL("./native-artwork-effects.worker.ts", import.meta.url), { type: "module" });
    const current = worker;
    const finish = (): void => { clearTimeout(timeout); current.onmessage = current.onerror = current.onmessageerror = null;
      idle = setTimeout(() => { worker?.terminate(); worker = undefined; }, 5000); };
    const fail = (message: string): void => { finish(); current.terminate(); worker = undefined; reject(new Error(message)); };
    const timeout = setTimeout(() => fail("原图效果处理超时，请减小效果强度后重试。"), 90_000);
    current.onmessage = ({ data }: MessageEvent<{ image?: AreaEffectRaster; error?: string }>) => {
      finish(); if (data.image) resolve(data.image); else reject(new Error(data.error ?? "原图效果处理失败"));
    };
    current.onerror = event => fail(event.message);
    current.onmessageerror = () => fail("无法读取原图效果处理结果");
    try { current.postMessage({ image: { ...image, preserveBoundaryGeometry: true }, ids, areas }, [image.data.buffer, ids.buffer]); }
    catch (error) { fail(error instanceof Error ? error.message : String(error)); }
  }));
  queue = next.catch(() => undefined);
  return next;
}
