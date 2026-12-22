import { XMLBuilder, XMLParser, XMLValidator } from "fast-xml-parser";

type Node = Record<string, unknown> & { ":@"?: Record<string, string> };
const options = { preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: "",
  parseTagValue: false, parseAttributeValue: false, trimValues: false, commentPropName: "#comment" };
const parser = new XMLParser(options);
const builder = new XMLBuilder({ ...options, suppressEmptyNode: true });

export function rewriteNativeXml(source: string | undefined, rootName: string, itemName: string,
  items: Array<{ id: number; sources: number[]; attributes: Record<string, string>; source?: string }>): string {
  if (source && (/<!DOCTYPE|<!ENTITY/i.test(source) || XMLValidator.validate(source) !== true)) {
    throw new Error(`原始 ${rootName} XML 损坏，已停止写入并保留来源。`);
  }
  const document = source ? parser.parse(source) as Node[] : [{ [rootName]: [] }];
  const roots = document.filter(node => Object.hasOwn(node, rootName));
  if (roots.length !== 1 || !Array.isArray(roots[0]![rootName])) throw new Error(`缺少唯一 ${rootName} XML 根节点`);
  const root = roots[0]!;
  const children = root[rootName] as Node[];
  const originals = new Map<number, Node>();
  for (const node of children) {
    if (!Object.hasOwn(node, itemName)) continue;
    const id = Number(node[":@"]?.id);
    if (!Number.isSafeInteger(id) || originals.has(id)) throw new Error(`${rootName} XML 含重复或无效编号`);
    originals.set(id, node);
  }
  const generated: Node[] = [];
  for (const item of items) {
    let candidates = originals;
    if (item.source && item.source !== source) {
      if (/<!DOCTYPE|<!ENTITY/i.test(item.source) || XMLValidator.validate(item.source) !== true) throw new Error(`原始 ${rootName} XML 损坏`);
      const otherDocument = parser.parse(item.source) as Node[];
      const otherRoots = otherDocument.filter(node => Object.hasOwn(node, rootName));
      if (otherRoots.length !== 1 || !Array.isArray(otherRoots[0]![rootName])) throw new Error(`缺少唯一 ${rootName} XML 根节点`);
      const otherRoot = otherRoots[0]!;
      for (const [key, value] of Object.entries(otherRoot[":@"] ?? {})) {
        const attributes = root[":@"] ??= {};
        if (attributes[key] !== undefined && attributes[key] !== value) throw new Error(`合并地图清单的扩展属性 ${key} 存在冲突，原件已保留。`);
        attributes[key] = value;
      }
      const otherChildren = otherRoot[rootName] as Node[];
      candidates = new Map(otherChildren.filter(node => Object.hasOwn(node, itemName)).map(node => [Number(node[":@"]?.id), node]));
      for (const node of otherChildren.filter(node => !Object.hasOwn(node, itemName))) {
        if (!children.some(existing => JSON.stringify(existing) === JSON.stringify(node))) children.push(node);
      }
    }
    const templates = item.sources.map(id => candidates.get(id)).filter((node): node is Node => Boolean(node));
    const extension = (node: Node) => JSON.stringify({ children: node[itemName],
      attributes: Object.fromEntries(Object.entries(node[":@"] ?? {}).filter(([key]) => !Object.hasOwn(item.attributes, key)).sort(([a], [b]) => a.localeCompare(b))) });
    if (templates.length > 1 && templates.some(node => extension(node) !== extension(templates[0]!))) {
      throw new Error(`合并后的 ${itemName} ${item.id} 含不同的扩展属性，无法无损合并；原件已保留。`);
    }
    const node = templates[0] ? structuredClone(templates[0]) : { [itemName]: [] } as Node;
    node[":@"] = { ...node[":@"], ...item.attributes };
    if (node[":@"].entryCosts === "") delete node[":@"].entryCosts;
    for (const key of ["attackBonus", "defenseBonus"]) if (node[":@"]![key] === "") delete node[":@"]![key];
    generated.push(node);
  }
  let inserted = false;
  root[rootName] = children.flatMap(node => {
    if (!Object.hasOwn(node, itemName)) return [node];
    if (inserted) return [];
    inserted = true;
    return generated;
  });
  if (!inserted) (root[rootName] as Node[]).push(...generated);
  return builder.build(document);
}
