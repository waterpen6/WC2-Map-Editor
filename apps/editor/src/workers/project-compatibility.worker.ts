import type { MapProject } from '@wc2/domain';
import { prepareProjectCompatibilityUpgrade } from '../services/project-geometry-upgrade';
import { packMapContentLayer, unpackMapContentLayer, type TransferableMapContentVisualLayer } from '../services/project-worker-snapshot';

export type CompatibilityResult = Awaited<ReturnType<typeof prepareProjectCompatibilityUpgrade>>;
export type CompatibilityResponse = { stage: string } | { ok: true; result: Omit<CompatibilityResult, 'replacements'> & {
  replacements: { uid: string; layer: TransferableMapContentVisualLayer; state?: CompatibilityResult['replacements'][number]['state'] }[]
} } | { ok: false; message: string };

const context = self as unknown as {
  onmessage: ((event: MessageEvent<{ project: MapProject; nativeMapUids: string[]; packedLayer?: TransferableMapContentVisualLayer }>) => void) | null;
  postMessage(message: CompatibilityResponse, transfer?: Transferable[]): void;
};

context.onmessage = async ({ data }) => {
  try {
    if (data.packedLayer) {
      data.project.maps[0]!.visualLayers=[unpackMapContentLayer(data.packedLayer)];
      delete data.packedLayer;
    }
    const result = await prepareProjectCompatibilityUpgrade(data.project, undefined, true,
      stage => context.postMessage({ stage }), new Set(data.nativeMapUids));
    const transfer: Transferable[] = [];
    const replacements = result.replacements.map(({map,layer,state})=>{
      const packed=packMapContentLayer(layer);
      transfer.push(...packed.transfer);
      if (state) transfer.push(state.areaIds.buffer);
      return {uid:map.uid,layer:packed.layer,...(state?{state}:{})};
    });
    context.postMessage({ ok: true, result: { ...result,replacements } },transfer);
  } catch (error) {
    context.postMessage({ ok: false, message: error instanceof Error ? error.message : '地图无损升级未完成，原地图已保留。' });
  }
};
