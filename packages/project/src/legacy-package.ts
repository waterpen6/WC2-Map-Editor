import type { LegacyPackageSource } from "@wc2/domain";
import { safeArchivePath } from "./limits";

export interface ArchivedLegacyPackage {
  version: LegacyPackageSource["version"];
  files: Array<{ name: string; file: string }>;
}

export function parseArchivedLegacyPackage(value: unknown): ArchivedLegacyPackage | undefined {
  if (value === undefined) return undefined;
  const invalid = (): never => { throw new Error("旧地图兼容源数据损坏，已保留原文件。"); };
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const item = value as Record<string, unknown>;
  if (![1, 2, 3].includes(item.version as number) || !Array.isArray(item.files)
    || Object.keys(item).some(key => key !== "version" && key !== "files")) invalid();
  const names = new Set<string>();
  const paths = new Set<string>();
  const files = (item.files as unknown[]).map(candidate => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) invalid();
    const entry = candidate as Record<string, unknown>;
    if (typeof entry.name !== "string" || typeof entry.file !== "string"
      || Object.keys(entry).some(key => key !== "name" && key !== "file")) invalid();
    const name = safeArchivePath(entry.name as string), file = safeArchivePath(entry.file as string);
    if (names.has(name.toLowerCase()) || paths.has(file.toLowerCase())) invalid();
    names.add(name.toLowerCase()); paths.add(file.toLowerCase());
    return { name, file };
  });
  return { version: item.version as LegacyPackageSource["version"], files };
}
