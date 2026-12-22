import type { MapDocument, MapRoundtrip, MapResourceEconomy } from "./types";

export function parseResourceYields(value: unknown): Record<string, number> | undefined {
  if(value===undefined)return undefined;
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).length>32)throw new Error("资源收益格式无效");
  const result:Record<string,number>=Object.create(null);
  for(const [id,amount] of Object.entries(value)) {
    if(!/^[a-z0-9_-]{1,48}$/.test(id)||!Number.isInteger(amount)||amount<0||amount>999999)throw new Error("资源收益编号或数值无效");
    result[id]=amount;
  }
  return result;
}
export function parseResourceEdits(value: unknown): string[] | undefined {
  if(value===undefined)return undefined;
  if(!Array.isArray(value)||value.length>32||new Set(value).size!==value.length||value.some(id=>typeof id!=="string"||!/^[a-z0-9_-]{1,48}$/.test(id)))throw new Error("资源编辑记录无效");
  return [...value];
}
function parseResourceEconomy(value: unknown): MapResourceEconomy {
  const data=structuredClone(value) as MapResourceEconomy;
  if(!data||typeof data!=="object"||Array.isArray(data)||!data.definitions||typeof data.definitions!=="object"||Array.isArray(data.definitions)||data.definitions.version!==1)throw new Error("地图资源目录无效");
  data.definitions.resources??=[];data.edits??={};data.icons??={};
  if(!Array.isArray(data.definitions.resources)||data.definitions.resources.length>32||!data.edits||typeof data.edits!=="object"||Array.isArray(data.edits)||!data.icons||typeof data.icons!=="object"||Array.isArray(data.icons))throw new Error("地图资源目录无效");
  const encoder = new TextEncoder();
  for (const resource of data.definitions.resources) {
    if (!resource || typeof resource !== 'object' || Array.isArray(resource)
      || typeof resource.id !== 'string' || !/^[a-z0-9_-]{1,48}$/.test(resource.id) || ['money','industry','tech'].includes(resource.id)
      || typeof resource.name !== 'string' || !resource.name.trim() || encoder.encode(resource.name).length > 128 || /[\u0000-\u001f\u007f-\u009f]/.test(resource.name)
      || resource.icon !== undefined && (typeof resource.icon !== 'string' || resource.icon !== '' && !/^resource-icon-[a-f0-9]{64}\.png$/.test(resource.icon))) {
      throw new Error('资源编号、名称或图标路径无效，原地图未修改');
    }
  }
  const ids=new Set(data.definitions.resources.map(r=>r.id));
  if(ids.size!==data.definitions.resources.length)throw new Error("资源编号重复");
  for(const list of [data.baseline,data.areas]) {
    if(!Array.isArray(list)||list.length>32767||list.some(r=>!r||typeof r!=='object'||Array.isArray(r))||new Set(list.map(r=>r.areaId)).size!==list.length)throw new Error("资源收益地块无效");
    for(const row of list){
      if(row&&row.values===undefined)row.values=[];
      if(!Number.isInteger(row.areaId)||row.areaId<0||row.areaId>32766||!Array.isArray(row.values)||row.values.some(v=>!v||typeof v!=='object'||Array.isArray(v)||typeof v.resource!=='string')||new Set(row.values.map(v=>v.resource)).size!==row.values.length)throw new Error("资源收益地块或资源重复");
      parseResourceYields(Object.fromEntries(row.values.map(v=>[v.resource,v.amount])));
      if(row.values.some(v=>!ids.has(v.resource)))throw new Error("收益引用未定义资源");
    }
  }
  for(const values of Object.values(data.edits)){const parsed=parseResourceEdits(values);if(!parsed||parsed.some(id=>!ids.has(id)))throw new Error("资源编辑记录引用未知资源");}
  let bytes=0;
  for(const [name,icon] of Object.entries(data.icons)){
    if(!/^resource-icon-[a-f0-9]{64}\.png$/.test(name)||!Array.isArray(icon)||icon.length>2*1024*1024||icon.some(b=>!Number.isInteger(b)||b<0||b>255))throw new Error("资源图标数据无效");
    bytes+=icon.length;
  }
  if(bytes>8*1024*1024)throw new Error("地图资源图标超过大小上限");
  const checkIcon = (icon: unknown): void => {
    if (icon === undefined || icon === null || icon === '') return;
    if (typeof icon !== 'string' || !/^resource-icon-[a-f0-9]{64}\.png$/.test(icon) || !Object.hasOwn(data.icons, icon)) {
      throw new Error('资源或建筑等级图标缺失、路径无效，原地图未修改');
    }
  };
  for (const resource of data.definitions.resources) checkIcon(resource.icon);
  if (data.definitions.buildings !== undefined) {
    if (!Array.isArray(data.definitions.buildings)) throw new Error('地图建筑定义无效');
    for (const value of data.definitions.buildings) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('地图建筑定义无效');
      const building = value as Record<string, unknown>;
      checkIcon(building.icon); checkIcon(building.cardImage);
      if (building.levels !== undefined) {
        if (!Array.isArray(building.levels)) throw new Error('地图建筑等级定义无效');
        for (const value of building.levels) {
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('地图建筑等级定义无效');
          checkIcon((value as Record<string, unknown>).icon);
        }
      }
    }
  }
  return structuredClone(data);
}

export function parseSourceAreaIds(value: unknown): number[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 32767
    || value.some(id => !Number.isInteger(id) || id < 0 || id > 32766)
    || new Set(value).size !== value.length) throw new Error("地图来源地块编号无效或重复");
  return [...value];
}

export function parseEconomyEdited(value: unknown): Array<"tax" | "industry" | "type"> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > 3 || new Set(value).size !== value.length
    || value.some(field => !["tax", "industry", "type"].includes(field))) throw new Error("地图收入修改记录无效");
  return [...value];
}

export function parseMapRoundtrip(value: unknown): MapRoundtrip | undefined {
  if (value === undefined) return undefined;
  const fail = (): never => { throw new Error("地图往返来源记录损坏，已保留原工程"); };
  if (!value || typeof value !== "object" || Array.isArray(value)) fail();
  const data = structuredClone(value) as MapRoundtrip;
  if (Object.keys(data).some(key => !["version", "mapId", "geometrySha256", "areas", "origins", "edits", "transform", "resourceEconomy", "objectTuning"].includes(key))
    || data.version !== 1 || !Number.isInteger(data.mapId) || data.mapId < 1
    || typeof data.geometrySha256 !== "string" || !/^[a-f0-9]{64}$/.test(data.geometrySha256)
    || !data.areas || !data.origins || !data.transform
    || Array.isArray(data.areas) || Array.isArray(data.origins)) fail();
  const t = data.transform;
  if (Object.keys(t).length !== 4 || ![t.scaleX, t.scaleY, t.offsetX, t.offsetY].every(Number.isFinite)
    || t.scaleX <= 0 || t.scaleY <= 0) fail();
  const entries = Object.entries(data.areas);
  if (entries.length < 1 || entries.length > 32767) fail();
  for (const [id, area] of entries) {
    if (!/^(0|[1-9][0-9]*)$/.test(id) || Number(id) > 32766 || !area
      || Object.keys(area).some(key => !["tax", "industry", "areaType"].includes(key))
      || !Number.isInteger(area.tax) || Math.abs(area.tax) > 9999
      || !Number.isInteger(area.industry) || Math.abs(area.industry) > 9999
      || !["normal", "capital", "port", "large city", "normal city"].includes(area.areaType)) fail();
  }
  for (const [id, sources] of Object.entries(data.origins)) {
    if (!/^(0|[1-9][0-9]*)$/.test(id) || Number(id) > 32766) fail();
    const parsed = parseSourceAreaIds(sources);
    if (!parsed || parsed.some(source => !Object.hasOwn(data.areas, source))) fail();
  }
  if (data.edits !== undefined) {
    if (!data.edits || typeof data.edits !== "object" || Array.isArray(data.edits)) fail();
    for (const [id, fields] of Object.entries(data.edits)) {
      if (!Object.hasOwn(data.origins, id)) fail();
      parseEconomyEdited(fields);
    }
  }
  if(data.resourceEconomy) data.resourceEconomy=parseResourceEconomy(data.resourceEconomy);
  if (data.objectTuning !== undefined) {
    const tuning = data.objectTuning;
    if (!tuning || tuning.version !== 1 || !tuning.placements || Array.isArray(tuning.placements)
      || typeof tuning.placements !== 'object' || Object.keys(tuning.placements).length > 200000) fail();
    for (const [key, value] of Object.entries(tuning.placements)) {
      if (!/^(?:area:[1-9]\d*:\d+|type:[^:\/\\\x00]{1,240}\.png):(?:base|model|health|construction|installation|flag|resource-[\w-]{1,128})(?:@[^:@\/\\\x00]{1,240}\.png)?$/.test(key)
        || !value || typeof value !== 'object' || Array.isArray(value)
        || ![value.x, value.y, value.scaleX, value.scaleY].every(Number.isFinite)
        || Math.abs(value.x) > 10000000 || Math.abs(value.y) > 10000000
        || value.scaleX < 0.01 || value.scaleX > 100 || value.scaleY < 0.01 || value.scaleY > 100
        || (value.originX === undefined) !== (value.originY === undefined)
        || [value.originX, value.originY].some(v => v !== undefined && (!Number.isFinite(v) || Math.abs(v) > 10000000))
        || (value.typeKey !== undefined && (typeof value.typeKey !== 'string'
          || !/^type:[^:\/\\\x00]{1,240}\.png:(?:base|model|health|construction|installation|flag|resource-[\w-]{1,128})$/.test(value.typeKey)
          || value.typeKey.split(':').at(-1) !== key.split(':').at(-1)?.split('@')[0]))) fail();
    }
  }
  return structuredClone(data);
}

export async function initializeMapRoundtrip(map: MapDocument): Promise<void> {
  if (map.roundtrip) return;
  const prefix = new TextEncoder().encode("wc2-map-roundtrip-geometry-v1\0");
  const bytes = new Uint8Array(prefix.length + 16 + map.areaIds.byteLength);
  bytes.set(prefix);
  const view = new DataView(bytes.buffer);
  [map.width, map.height, map.gridSize, Object.keys(map.areas).length]
    .forEach((value, index) => view.setUint32(prefix.length + index * 4, value, true));
  for (let index = 0; index < map.areaIds.length; index += 1) {
    view.setInt16(prefix.length + 16 + index * 2, map.areaIds[index]!, true);
  }
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  map.roundtrip = {
    version: 1, mapId: map.mapId,
    geometrySha256: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join(""),
    areas: Object.fromEntries(Object.values(map.areas).map(area => [area.id, {
      tax: area.tax, industry: area.industry, areaType: area.type
    }])),
    origins: Object.fromEntries(Object.values(map.areas).map(area => [area.id, [area.id]])),
    edits: {},
    transform: { scaleX: 1, scaleY: 1, offsetX: 0, offsetY: 0 }
  };
  for (const area of Object.values(map.areas)) area.sourceAreaIds = [area.id];
}

export function exportMapRoundtrip(map: MapDocument): MapRoundtrip | undefined {
  if (!map.roundtrip) return undefined;
  const result = {
    ...map.roundtrip,
    mapId: map.mapId,
    origins: Object.fromEntries(Object.values(map.areas).map(area => [area.id, area.sourceAreaIds ?? []])),
    edits: Object.fromEntries(Object.values(map.areas).filter(area => area.economyEdited?.length).map(area => [area.id, area.economyEdited!]))
  };
  if(result.resourceEconomy) result.resourceEconomy = { ...result.resourceEconomy,
    areas: Object.values(map.areas).filter(a=>Object.keys(a.resourceYields??{}).length).map(a=>({areaId:a.id,values:Object.entries(a.resourceYields??{}).map(([resource,amount])=>({resource,amount}))})),
    edits: Object.fromEntries(Object.values(map.areas).filter(a=>a.resourceEdits?.length).map(a=>[a.id,a.resourceEdits!]))
  };
  return parseMapRoundtrip(result);
}
