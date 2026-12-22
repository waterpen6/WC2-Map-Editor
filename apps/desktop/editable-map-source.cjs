const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const { createWriteStream } = require("node:fs");
const { pipeline } = require("node:stream/promises");
const path = require("node:path");
const JSZip = require("jszip");
const { verifyArchiveEntries } = require("./archive-integrity.cjs");
const { exchangeGameMaps } = require("./game-map-bridge.cjs");

const archiveLimits = require("../../packages/archive-limits.json");
const MAX_ARCHIVE_BYTES = archiveLimits.maxArchiveBytes;
const MAX_ENTRY_BYTES = 96 * 1024 * 1024;
function mapEntryByteLimit(name) {
  if (/^maps[\\/]\d+[\\/]assets[\\/][^\\/]+$/.test(name)) return archiveLimits.maxImageBytes;
  if (name === "project.json") return 128 * 1024 * 1024;
  if (/(?:^|[\\/])(?:editor-project\.wc2map|mapeditor\d+\.zip)$/.test(name)) return MAX_ARCHIVE_BYTES;
  return /(?:^|[\\/])(?:areamark\d+\.raw|area-ids\.bin)$/.test(name) ? 0x7fffffff : MAX_ENTRY_BYTES;
}
const MAX_PROJECT_READ_BYTES = archiveLimits.maxUncompressedBytes;
const MAX_MANAGED_SOURCE_BYTES = 4 * 1024 * 1024 * 1024;
const MAX_MANAGED_FILE_COUNT = archiveLimits.maxEntries;
const MANIFEST_MAX_BYTES = 4 * 1024 * 1024;
const MAX_MAP_ID = 39_999;

function createEditableMapSourceService(options) {
  const text = options.text;
  const sources = new Map();
  const writes = new Map();

  function error(locale, key, detail) {
    const message = text(locale, key);
    return new Error(detail ? `${message}: ${detail}` : message);
  }

  function sourceFor(ownerId, token, locale) {
    const source = sources.get(token);
    if (!source || source.ownerId !== ownerId) {
      throw error(locale, "error.editableSourceExpired");
    }
    return source;
  }

  async function openStablePackage(ownerId, stable, locale) {
    await inspectEditableSourceArchive(stable.bytes, locale, error);
    const token = allocateToken(sources, writes, text(locale, "error.editableSourceToken"));
    const source = {
      ownerId,
      token,
      kind: "package",
      targetPath: stable.path,
      displayPath: stable.path,
      displayName: path.basename(stable.path),
      snapshot: stable.snapshot,
      mapIds: []
    };
    sources.set(token, source);
    return {
      source: publicSource(source),
      archive: stable.bytes
    };
  }

  async function openProject(ownerId, selectedPath, locale) {
    const resolved = path.resolve(String(selectedPath || ""));
    const metadata = await fs.lstat(resolved).catch((reason) => {
      throw error(locale, "error.editableSourceRead", reason.message);
    });
    if (metadata.isSymbolicLink() || (!metadata.isFile() && !metadata.isDirectory())) {
      throw error(locale, "error.editableSourceUnsafe");
    }
    if (metadata.isDirectory()) {
      return { mode: "editable-source", ...(await openGameProject(ownerId, resolved, locale)) };
    }

    const extension = path.extname(resolved).toLowerCase();
    if (extension === ".wc2map" || extension === ".zip") {
      const stable = await readStableRegularFile(resolved, MAX_ARCHIVE_BYTES, locale, error);
      const archiveKind = await classifyOpenArchive(stable.bytes, extension, locale, error);
      if (archiveKind === "project") {
        return {
          mode: "project",
          filePath: stable.path,
          displayName: path.basename(stable.path),
          archive: stable.bytes
        };
      }
      return { mode: "editable-source", ...(await openStablePackage(ownerId, stable, locale)) };
    }

    if (![".gradle", ".kts", ".xml"].includes(extension)) {
      throw error(locale, "error.openProjectFileType");
    }
    return { mode: "editable-source", ...(await openGameProject(ownerId, resolved, locale)) };
  }

  async function openGameProject(ownerId, selectedPath, locale) {
    const resolved = await resolveGameProject(selectedPath, locale, error);
    const snapshot = await snapshotManagedMapFiles(resolved.assetsPath, locale, error);
    const extracted = await exchangeGameMaps("read", resolved.projectRoot);
    const mapIds = extracted.mapIds;
    if (!sameManagedSnapshot(snapshot, await snapshotManagedMapFiles(resolved.assetsPath, locale, error))) {
      throw error(locale, "error.editableSourceChanged");
    }
    const token = allocateToken(sources, writes, text(locale, "error.editableSourceToken"));
    const source = {
      ownerId,
      token,
      kind: "game-project",
      targetPath: resolved.projectRoot,
      assetsPath: resolved.assetsPath,
      resourceFingerprint: extracted.resourceFingerprint,
      displayPath: resolved.projectRoot,
      displayName: path.basename(resolved.projectRoot),
      snapshot,
      mapIds
    };
    sources.set(token, source);
    return {
      source: publicSource(source),
      archive: extracted.archive
    };
  }

  async function beginWrite(ownerId, token, locale) {
    const source = sourceFor(ownerId, token, locale);
    await assertSourceUnchanged(source, locale, error);
    const writeId = allocateToken(sources, writes, text(locale, "error.editableSourceToken"));
    const directory = source.kind === "package"
      ? path.dirname(source.targetPath)
      : path.dirname(source.assetsPath);
    
    const partialPath = path.join(directory, `.wc2-map-write-${writeId}.partial.zip`);
    const handle = await fs.open(partialPath, "wx").catch((reason) => {
      throw error(locale, "error.editableSourceWrite", reason.message);
    });
    writes.set(writeId, {
      ownerId,
      sourceToken: token,
      partialPath,
      handle,
      bytesWritten: 0,
      locale
    });
    return writeId;
  }

  async function inspectSource(ownerId, token, locale) {
    const source = sourceFor(ownerId, token, locale);
    if ([...writes.values()].some(write => write.sourceToken === token)) return { writing: true, changed: false, fingerprint: "" };
    const paths = source.kind === "package" ? [source.targetPath]
      : (await listManagedMapFiles(source.assetsPath, locale, error)).map(name => path.join(source.assetsPath, name));
    const records = [];
    for (const file of paths) {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw error(locale, "error.editableSourceUnsafe");
      records.push({ relativePath: source.kind === "package" ? "" : path.relative(source.assetsPath, file).replaceAll("\\", "/"), ...fileSnapshot(stat) });
    }
    const previous = source.kind === "package" ? [{ relativePath: "", ...source.snapshot }] : source.snapshot.files;
    const changed = records.length !== previous.length || records.some((record, index) =>
      record.relativePath !== previous[index]?.relativePath || !sameStat(record, previous[index]));
    return { writing: false, changed, fingerprint: createHash("sha256").update(JSON.stringify(records)).digest("hex") };
  }

  async function reloadSource(ownerId, token, locale) {
    const source = sourceFor(ownerId, token, locale);
    if ([...writes.values()].some(write => write.sourceToken === token)) throw error(locale, "error.editableSourceChanged");
    return source.kind === "game-project" ? openGameProject(ownerId, source.targetPath, locale)
      : openStablePackage(ownerId, await readStableRegularFile(source.targetPath, MAX_ARCHIVE_BYTES, locale, error), locale);
  }

  async function writeChunk(ownerId, writeId, bytes) {
    const pending = writes.get(writeId);
    if (!pending || pending.ownerId !== ownerId) {
      throw error("zh-CN", "error.editableSourceWriteExpired");
    }
    const nextBytes = pending.bytesWritten + bytes.byteLength;
    if (!Number.isSafeInteger(nextBytes) || nextBytes > MAX_ARCHIVE_BYTES) {
      throw error(pending.locale, "error.editableSourceLarge");
    }
    let offset = 0;
    while (offset < bytes.byteLength) {
      const { bytesWritten } = await pending.handle.write(bytes, offset, bytes.byteLength - offset, pending.bytesWritten);
      if (bytesWritten === 0) throw error(pending.locale, "error.editableSourceWrite");
      offset += bytesWritten;
      pending.bytesWritten += bytesWritten;
    }
    return pending.bytesWritten;
  }

  async function finishWrite(ownerId, writeId) {
    const pending = writes.get(writeId);
    if (!pending || pending.ownerId !== ownerId) {
      throw error("zh-CN", "error.editableSourceWriteExpired");
    }
    writes.delete(writeId);
    let handleOpen = true;
    try {
      await pending.handle.sync();
      await pending.handle.close();
      handleOpen = false;
      if (pending.bytesWritten === 0) {
        throw error(pending.locale, "error.editableSourceArchive");
      }
      const source = sourceFor(ownerId, pending.sourceToken, pending.locale);
      await assertSourceUnchanged(source, pending.locale, error);
      const archive = await inspectGeneratedArchive(
        pending.partialPath,
        source.kind === "game-project",
        pending.locale,
        error
      );
      const committed = source.kind === "package"
        ? await commitPackage(source, pending.partialPath, archive, pending.locale, error)
        : await exchangeGameMaps("write", source.targetPath, pending.partialPath, source.resourceFingerprint);
      if (source.kind === "game-project") {
        source.snapshot = await snapshotManagedMapFiles(source.assetsPath, pending.locale, error);
        source.resourceFingerprint = committed.resourceFingerprint;
      }
      source.mapIds = [...archive.manifest.mapIds];
      return committed;
    } finally {
      if (handleOpen) await pending.handle.close().catch(() => undefined);
      await fs.rm(pending.partialPath, { force: true }).catch(() => undefined);
    }
  }

  async function abortWrite(ownerId, writeId) {
    const pending = writes.get(writeId);
    if (!pending || pending.ownerId !== ownerId) return false;
    writes.delete(writeId);
    await pending.handle.close().catch(() => undefined);
    await fs.rm(pending.partialPath, { force: true }).catch(() => undefined);
    return true;
  }

  function release(ownerId, token) {
    const source = sources.get(token);
    if (!source || source.ownerId !== ownerId) return false;
    sources.delete(token);
    return true;
  }

  async function clearOwner(ownerId) {
    for (const [token, source] of sources) {
      if (source.ownerId === ownerId) sources.delete(token);
    }
    const ownedWrites = [...writes.entries()].filter(([, pending]) => pending.ownerId === ownerId);
    for (const [writeId, pending] of ownedWrites) {
      writes.delete(writeId);
      await pending.handle.close().catch(() => undefined);
      await fs.rm(pending.partialPath, { force: true }).catch(() => undefined);
    }
  }

  return Object.freeze({
    openProject,
    inspectSource,
    reloadSource,
    beginWrite,
    writeChunk,
    finishWrite,
    abortWrite,
    release,
    clearOwner
  });
}

function allocateToken(sources, writes, failureMessage) {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const token = randomUUID();
    if (!sources.has(token) && !writes.has(token)) return token;
  }
  throw new Error(failureMessage);
}

function publicSource(source) {
  return {
    token: source.token,
    kind: source.kind,
    filePath: source.displayPath,
    displayName: source.displayName,
    mapIds: [...source.mapIds]
  };
}

async function readStableRegularFile(filePath, maximumBytes, locale, fail) {
  const resolved = path.resolve(String(filePath || ""));
  const before = await fs.lstat(resolved).catch((reason) => {
    throw fail(locale, "error.editableSourceRead", reason.message);
  });
  if (before.isSymbolicLink() || !before.isFile()) {
    throw fail(locale, "error.editableSourceUnsafe");
  }
  if (before.size <= 0 || before.size > maximumBytes) {
    throw fail(locale, "error.editableSourceLarge");
  }
  const canonical = await fs.realpath(resolved);
  const bytes = await fs.readFile(canonical);
  const after = await fs.lstat(canonical);
  if (!sameStat(before, after) || bytes.byteLength !== after.size) {
    throw fail(locale, "error.editableSourceChanged");
  }
  return {
    path: canonical,
    bytes,
    snapshot: fileSnapshot(after, createHash("sha256").update(bytes).digest("hex"))
  };
}

function fileSnapshot(stats, sha256) {
  return {
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs,
    sha256
  };
}

function sameStat(left, right) {
  return left.size === right.size
    && left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs;
}

async function snapshotRegularFile(filePath, maximumBytes, locale, fail) {
  const resolved = path.resolve(filePath);
  const before = await fs.lstat(resolved).catch((reason) => {
    throw fail(locale, "error.editableSourceRead", reason.message);
  });
  if (before.isSymbolicLink() || !before.isFile()) throw fail(locale, "error.editableSourceUnsafe");
  if (before.size <= 0 || before.size > maximumBytes) throw fail(locale, "error.editableSourceLarge");
  const handle = await fs.open(resolved, "r");
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, before.size));
  let offset = 0;
  try {
    while (offset < before.size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    const opened = await handle.stat();
    const after = await fs.lstat(resolved);
    if (offset !== before.size || !sameStat(before, opened) || !sameStat(opened, after)) {
      throw fail(locale, "error.editableSourceChanged");
    }
    return fileSnapshot(after, hash.digest("hex"));
  } finally {
    await handle.close();
  }
}

async function classifyOpenArchive(bytes, extension, locale, fail) {
  let zip;
  try {
    zip = await JSZip.loadAsync(bytes, { createFolders: false });
  } catch (reason) {
    throw fail(locale, "error.openProjectArchiveDamaged", reason.message);
  }
  const entryCount = Object.keys(zip.files).length;
  if (entryCount === 0 || entryCount > archiveLimits.maxEntries) {
    throw fail(locale, "error.openProjectArchiveDamaged", `entries=${entryCount}`);
  }
  const hasProject = Boolean(zip.file("project.json"));
  const hasManifest = Boolean(zip.file("manifest.json"));
  if (hasProject && hasManifest) throw fail(locale, "error.openProjectAmbiguous");
  if (hasProject) return "project";
  if (hasManifest) return "package";
  if (extension === ".wc2map") return "project";
  throw fail(locale, "error.editableSourceManifestMissing");
}

async function resolveGameProject(selectedPath, locale, fail) {
  const resolved = path.resolve(String(selectedPath || ""));
  const stats = await fs.lstat(resolved).catch((reason) => {
    throw fail(locale, "error.editableSourceRead", reason.message);
  });
  if (stats.isSymbolicLink() || (!stats.isDirectory() && !stats.isFile())) {
    throw fail(locale, "error.editableSourceUnsafe");
  }
  const canonical = await fs.realpath(resolved);
  let candidate = stats.isDirectory() ? canonical : path.dirname(canonical);
  const suffix = path.normalize(path.join("app", "src", "main", "assets"));
  for (let depth = 0; depth <= 8; depth += 1) {
    const nestedAssets = path.join(candidate, "app", "src", "main", "assets");
    if (await isPlainDirectory(nestedAssets)) {
      return {
        projectRoot: await fs.realpath(candidate),
        assetsPath: await fs.realpath(nestedAssets)
      };
    }
    if (path.normalize(candidate).toLowerCase().endsWith(suffix.toLowerCase())) {
      const projectRoot = path.resolve(candidate, "..", "..", "..", "..");
      if (await isPlainDirectory(projectRoot)) {
        return { projectRoot: await fs.realpath(projectRoot), assetsPath: candidate };
      }
    }
    const parent = path.dirname(candidate);
    if (parent === candidate) break;
    candidate = parent;
  }
  throw fail(locale, "error.editableSourceProjectLayout");
}

async function canonicalDirectory(directoryPath, locale, fail) {
  const resolved = path.resolve(String(directoryPath || ""));
  const stats = await fs.lstat(resolved).catch((reason) => {
    throw fail(locale, "error.editableSourceRead", reason.message);
  });
  if (stats.isSymbolicLink() || !stats.isDirectory()) {
    throw fail(locale, "error.editableSourceUnsafe");
  }
  return fs.realpath(resolved);
}

async function isPlainDirectory(directoryPath) {
  try {
    const stats = await fs.lstat(directoryPath);
    return !stats.isSymbolicLink() && stats.isDirectory();
  } catch {
    return false;
  }
}

async function snapshotManagedMapFiles(assetsPath, locale, fail) {
  const root = await canonicalDirectory(assetsPath, locale, fail);
  const relativePaths = await listManagedMapFiles(root, locale, fail);
  if (relativePaths.length > MAX_MANAGED_FILE_COUNT) {
    throw fail(locale, "error.editableSourceFileCount");
  }
  const files = [];
  let totalBytes = 0;
  for (const relativePath of relativePaths) {
    const fullPath = path.join(root, relativePath);
    const snapshot = await snapshotRegularFile(fullPath, mapEntryByteLimit(relativePath), locale, fail);
    totalBytes += snapshot.size;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_MANAGED_SOURCE_BYTES) {
      throw fail(locale, "error.editableSourceLarge");
    }
    files.push({ relativePath, ...snapshot });
  }
  return { files, totalBytes };
}

async function listManagedMapFiles(root, locale, fail) {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch((reason) => {
    throw fail(locale, "error.editableSourceRead", reason.message);
  });
  entries.sort((left, right) => left.name.localeCompare(right.name, "en"));
  const files = [];
  for (const entry of entries) {
    const relativePath = entry.name;
    if (entry.isSymbolicLink() && (isManagedMapFile(relativePath) || isAreaMaskDirectory(entry.name))) {
      throw fail(locale, "error.editableSourceUnsafe", relativePath);
    }
    if (entry.isFile() && isManagedMapFile(relativePath)) {
      files.push(relativePath);
      continue;
    }
    if (!entry.isDirectory() || !isAreaMaskDirectory(entry.name)) continue;
    const children = await fs.readdir(path.join(root, entry.name), { withFileTypes: true });
    children.sort((left, right) => left.name.localeCompare(right.name, "en"));
    for (const child of children) {
      const childPath = `${entry.name}/${child.name}`;
      if (!isAreaMaskFile(childPath)) continue;
      if (child.isSymbolicLink() || !child.isFile()) {
        throw fail(locale, "error.editableSourceUnsafe", childPath);
      }
      files.push(childPath);
    }
  }
  files.sort();
  return files;
}

function isManagedMapFile(value) {
  const name = value.replaceAll("\\", "/").toLowerCase();
  return name === "maplist.xml"
    || name === "map.ini"
    || /^(?:area|adjion|adjoin)[0-9]+\.bin$/.test(name)
    || /^areamark[0-9]+\.raw$/.test(name)
    || /^mapeditor[0-9]+\.zip$/.test(name)
    || /^map[0-9]+\.(?:png|webp|jpe?g)$/.test(name)
    || /^(?:areatax|mapmeta|mapannotations)[0-9]+\.xml$/.test(name)
    || /^map[0-9]+_blank\.(?:bin|xml)$/.test(name)
    || /^map[0-9]+_[0-9]+(?:@2x)?\.(?:webp|png|pkm|pvr(?:\.ccz)?)$/.test(name)
    || /^m[0-9]+_zone[0-9]+(?:_[12])?\.(?:xml|webp|png|pkm|pvr(?:\.ccz)?)$/.test(name)
    || /^mapicon-m[0-9]+-[^/]+\.(?:png|jpe?g|webp)$/.test(name)
    || isAreaMaskFile(name);
}

function isAreaMaskDirectory(name) {
  return /^map[0-9]+$/i.test(name);
}

function isAreaMaskFile(value) {
  const match = /^map[0-9]+\/([0-9]+)\.png$/i.exec(value.replaceAll("\\", "/"));
  if (!match) return false;
  const areaId = Number.parseInt(match[1], 10);
  return Number.isInteger(areaId) && String(areaId).padStart(4, "0") === match[1];
}

function validateGameMapCore(relativePaths, locale, text) {
  const filesByMap = new Map();
  const problems = [];
  for (const relativePath of relativePaths) {
    const name = relativePath.toLowerCase();
    const match = /^(area)([0-9]+)\.bin$/.exec(name)
      || /^(areamark)([0-9]+)\.raw$/.exec(name)
      || /^(adjion|adjoin)([0-9]+)\.bin$/.exec(name)
      || /^(areatax)([0-9]+)\.xml$/.exec(name);
    if (!match) continue;
    const mapId = Number.parseInt(match[2], 10);
    if (!Number.isInteger(mapId) || mapId < 1 || mapId > MAX_MAP_ID) {
      problems.push(text(locale, "error.editableSourceMapId", { path: relativePath, maximum: MAX_MAP_ID }));
      continue;
    }
    const names = filesByMap.get(mapId) ?? new Set();
    names.add(match[1]);
    filesByMap.set(mapId, names);
  }
  const mapIds = [...filesByMap.keys()].sort((left, right) => left - right);
  for (const mapId of mapIds) {
    const names = filesByMap.get(mapId);
    for (const [kind, expected] of [
      ["area", `area${mapId}.bin`],
      ["areamark", `areamark${mapId}.raw`],
      ["adjion", `adjion${mapId}.bin`],
      ["areatax", `areatax${mapId}.xml`]
    ]) {
      if (!names.has(kind)) problems.push(expected);
    }
    if (names.has("adjoin") && !names.has("adjion")) {
      problems.push(text(locale, "error.editableSourceAlias", { mapId }));
    }
  }
  return { mapIds, problems };
}

function isEditableImportFile(name, mapIds) {
  if (name === "maplist.xml") return true;
  const match = /^(?:area|adjion)([0-9]+)\.bin$/.exec(name)
    || /^areamark([0-9]+)\.raw$/.exec(name)
    || /^(?:areatax|mapmeta)([0-9]+)\.xml$/.exec(name)
    || /^mapeditor([0-9]+)\.zip$/.exec(name)
    || /^map([0-9]+)\/[0-9]+\.png$/.exec(name)
    || /^map([0-9]+)\.(?:png|webp|jpe?g)$/.exec(name);
  const visual = /^(?:map|m)([0-9]+)(?:_[0-9]+(?:@2x)?\.(?:webp|png|pkm|pvr(?:\.ccz)?)|_zone[0-9]+(?:_[0-9]+)?\.(?:xml|webp|png|pkm|pvr(?:\.ccz)?))$/.exec(name)
    || /^mapannotations([0-9]+)\.xml$/.exec(name);
  return Boolean((match || visual) && mapIds.includes(Number.parseInt((match || visual)[1], 10)));
}

async function assertSourceUnchanged(source, locale, fail) {
  if (source.kind === "package") {
    const current = await snapshotRegularFile(source.targetPath, MAX_ARCHIVE_BYTES, locale, fail);
    if (!sameFileSnapshot(source.snapshot, current)) throw fail(locale, "error.editableSourceChanged");
    return;
  }
  const current = await snapshotManagedMapFiles(source.assetsPath, locale, fail);
  if (!sameManagedSnapshot(source.snapshot, current)) throw fail(locale, "error.editableSourceChanged");
}

function sameFileSnapshot(left, right) {
  return left.size === right.size
    && left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs
    && left.sha256 === right.sha256;
}

function sameManagedSnapshot(left, right) {
  if (left.totalBytes !== right.totalBytes || left.files.length !== right.files.length) return false;
  return left.files.every((file, index) => {
    const candidate = right.files[index];
    return candidate
      && file.relativePath === candidate.relativePath
      && sameFileSnapshot(file, candidate);
  });
}

async function inspectGeneratedArchive(archivePath, requireRuntimeGrid, locale, fail) {
  const stats = await fs.lstat(archivePath);
  if (!stats.isFile() || stats.isSymbolicLink() || stats.size <= 0 || stats.size > MAX_ARCHIVE_BYTES) {
    throw fail(locale, "error.editableSourceArchive");
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(await fs.readFile(archivePath), {
      createFolders: false
    });
  } catch (reason) {
    throw fail(locale, "error.editableSourceArchive", reason.message);
  }
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  if (entries.length === 0 || entries.length > archiveLimits.maxEntries) {
    throw fail(locale, "error.editableSourceArchive");
  }
  for (const entry of entries) assertArchivePath(entry.unsafeOriginalName || entry.name, locale, fail);
  await verifyArchiveEntries(entries, mapEntryByteLimit, archiveLimits.maxUncompressedBytes)
    .catch(reason => { throw fail(locale, "error.editableSourceArchive", reason.message); });
  const manifestEntry = zip.file("manifest.json");
  const mapListEntry = zip.file("maplist.xml");
  if (!manifestEntry || !mapListEntry) throw fail(locale, "error.editableSourceArchive");
  const manifestBytes = await manifestEntry.async("nodebuffer");
  if (manifestBytes.byteLength > MANIFEST_MAX_BYTES) throw fail(locale, "error.editableSourceArchive");
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch (reason) {
    throw fail(locale, "error.editableSourceArchive", reason.message);
  }
  const declared = validateManifest(manifest, requireRuntimeGrid, locale, fail);
  const actual = new Map();
  let totalBytes = 0;
  for (const entry of entries) {
    const key = normalizedArchivePath(entry.name, locale, fail).toLowerCase();
    if (actual.has(key)) throw fail(locale, "error.editableSourceArchive");
    actual.set(key, entry);
    const size = Number(entry._data?.uncompressedSize);
    if (Number.isFinite(size)) {
      if (size > mapEntryByteLimit(entry.name)) throw fail(locale, "error.editableSourceLarge");
      totalBytes += size;
      if (!Number.isSafeInteger(totalBytes) || totalBytes > archiveLimits.maxUncompressedBytes) {
        throw fail(locale, "error.editableSourceLarge");
      }
    }
  }
  if (actual.size !== declared.size || [...actual.keys()].some((key) => !declared.has(key))) {
    throw fail(locale, "error.editableSourceArchive");
  }
  return { zip, manifest, entryCount: entries.length };
}

async function inspectEditableSourceArchive(bytes, locale, fail) {
  let zip;
  try {
    zip = await JSZip.loadAsync(bytes, { createFolders: false });
  } catch (reason) {
    throw fail(locale, "error.editableSourceArchiveDamaged", reason.message);
  }
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  if (entries.length === 0 || entries.length > archiveLimits.maxEntries) {
    throw fail(locale, "error.editableSourceArchiveDamaged", `entries=${entries.length}`);
  }
  for (const entry of entries) {
    assertArchivePath(entry.unsafeOriginalName || entry.name, locale, fail);
  }
  await verifyArchiveEntries(entries, mapEntryByteLimit, archiveLimits.maxUncompressedBytes)
    .catch(reason => { throw fail(locale, "error.editableSourceArchiveDamaged", reason.message); });
  const manifestEntry = zip.file("manifest.json");
  if (!manifestEntry) throw fail(locale, "error.editableSourceManifestMissing");
  const manifestBytes = await manifestEntry.async("nodebuffer");
  if (manifestBytes.byteLength > MANIFEST_MAX_BYTES) {
    throw fail(locale, "error.editableSourceArchiveDamaged", "manifest.json");
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch (reason) {
    throw fail(locale, "error.editableSourceArchiveDamaged", `manifest.json: ${reason.message}`);
  }
  if (manifest?.format !== "wc2-map-package" || ![1, 2, 3, 4].includes(Number(manifest.version))) {
    throw fail(
      locale,
      "error.editableSourceVersion",
      `format=${String(manifest?.format)}, version=${String(manifest?.version)}`
    );
  }
}

function validateManifest(value, requireRuntimeGrid, locale, fail) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || value.format !== "wc2-map-package" || value.version !== 4
    || value.contentScope !== "map-only" || value.mapCoreComplete !== true
    || !Array.isArray(value.mapIds) || !Array.isArray(value.maps)
    || value.mapIds.length === 0 || value.mapIds.length !== value.maps.length) {
    throw fail(locale, "error.editableSourceArchive");
  }
  const declared = new Set(["manifest.json", "maplist.xml"]);
  let previousMapId = 0;
  for (let index = 0; index < value.maps.length; index += 1) {
    const map = value.maps[index];
    const mapId = value.mapIds[index];
    if (!Number.isSafeInteger(mapId) || mapId <= previousMapId || mapId > MAX_MAP_ID
      || map?.mapId !== mapId
      || !Number.isSafeInteger(map.width) || !Number.isSafeInteger(map.height)
      || (map.gridSize !== 4 && map.gridSize !== 8)
      || !Number.isSafeInteger(map.areaCount) || map.areaCount < 1
      || !map.files || typeof map.files !== "object") {
      throw fail(locale, "error.editableSourceArchive");
    }
    if (requireRuntimeGrid && map.gridSize !== 8) throw fail(locale, "error.editableSourceGrid");
    previousMapId = mapId;
    const expectedNative = new Set([
      `area${mapId}.bin`,
      `areamark${mapId}.raw`,
      `adjion${mapId}.bin`,
      `areatax${mapId}.xml`
    ]);
    if (!Array.isArray(map.files.native) || map.files.native.length !== expectedNative.size
      || map.files.native.some((name) => !expectedNative.has(name))) {
      throw fail(locale, "error.editableSourceArchive");
    }
    for (const field of ["native", "runtime", "metadata", "editorAssets"]) {
      if (!Array.isArray(map.files[field])) throw fail(locale, "error.editableSourceArchive");
      for (const candidate of map.files[field]) addDeclaredPath(declared, candidate, locale, fail);
    }
    if (map.files.source !== undefined) addDeclaredPath(declared, map.files.source, locale, fail);
  }
  return declared;
}

function addDeclaredPath(declared, value, locale, fail) {
  if (typeof value !== "string") throw fail(locale, "error.editableSourceArchive");
  const key = normalizedArchivePath(value, locale, fail).toLowerCase();
  if (declared.has(key)) throw fail(locale, "error.editableSourceArchive");
  declared.add(key);
}

function assertArchivePath(value, locale, fail) {
  normalizedArchivePath(value, locale, fail);
}

function normalizedArchivePath(value, locale, fail) {
  if (typeof value !== "string" || !value || value.includes("\\") || value.includes("\0")
    || value.startsWith("/") || /^[a-z]:/i.test(value)) {
    throw fail(locale, "error.editableSourceArchive");
  }
  const parts = value.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw fail(locale, "error.editableSourceArchive");
  }
  return parts.join("/");
}

async function commitPackage(source, partialPath, archive, locale, fail) {
  const backupPath = uniqueBackupPath(source.targetPath, "file");
  await assertSourceUnchanged(source, locale, fail);
  await fs.rename(source.targetPath, backupPath).catch((reason) => {
    throw fail(locale, "error.editableSourceWrite", reason.message);
  });
  try {
    await fs.rename(partialPath, source.targetPath);
  } catch (reason) {
    try {
      await fs.rename(backupPath, source.targetPath);
    } catch (rollbackReason) {
      throw fail(
        locale,
        "error.editableSourceRollback",
        `${backupPath}: ${rollbackReason.message}`
      );
    }
    throw fail(locale, "error.editableSourceWrite", reason.message);
  }
  source.snapshot = await snapshotRegularFile(source.targetPath, MAX_ARCHIVE_BYTES, locale, fail);
  return {
    kind: source.kind,
    filePath: source.targetPath,
    backupPath,
    mapIds: [...archive.manifest.mapIds],
    replacedFileCount: archive.entryCount
  };
}

async function commitGameProject(source, partialPath, archive, locale, fail) {
  const assetsPath = source.assetsPath;
  const parent = path.dirname(assetsPath);
  const stagingPath = path.join(parent, `.assets.wc2-map-stage-${randomUUID()}`);
  const backupPath = uniqueBackupPath(assetsPath, "directory");
  let stagingExists = false;
  try {
    await assertSourceUnchanged(source, locale, fail);
    const beforeCopy = await directoryFingerprint(assetsPath, locale, fail);
    await fs.cp(assetsPath, stagingPath, {
      recursive: true,
      force: false,
      errorOnExist: true,
      preserveTimestamps: true
    });
    stagingExists = true;
    const afterCopy = await directoryFingerprint(assetsPath, locale, fail);
    if (beforeCopy !== afterCopy) throw fail(locale, "error.editableSourceChanged");
    const outputFiles = await projectOutputFiles(archive, locale, fail);
    const runtimeMapId = await chooseRuntimeMapId(assetsPath, archive.manifest.mapIds);
    outputFiles.push({ relativePath: "map.ini", bytes: Buffer.from(`${runtimeMapId}\n`, "utf8") });
    const replacementPaths = new Set(outputFiles.map(file => file.relativePath.toLowerCase()));
    const existingManaged = await listManagedMapFiles(stagingPath, locale, fail);
    for (const relativePath of existingManaged) {
      if (replacementPaths.has(relativePath.toLowerCase())) {
        await fs.unlink(containedPath(stagingPath, relativePath, locale, fail));
      }
    }
    await removeEmptyMaskDirectories(stagingPath);
    for (const output of outputFiles) {
      const target = containedPath(stagingPath, output.relativePath, locale, fail);
      await fs.mkdir(path.dirname(target), { recursive: true });
      if (output.entry) await pipeline(output.entry.nodeStream(), createWriteStream(target, { flags: "wx" }));
      else await fs.writeFile(target, output.bytes, { flag: "wx" });
    }
    const preservedManaged = existingManaged.filter(path => !replacementPaths.has(path.toLowerCase()));
    const expected = [...new Set([...outputFiles.map(file => file.relativePath), ...preservedManaged])].sort();
    const stagedManaged = await listManagedMapFiles(stagingPath, locale, fail);
    if (JSON.stringify(expected) !== JSON.stringify(stagedManaged)) {
      throw fail(locale, "error.editableSourceVerification");
    }
    if (afterCopy !== await directoryFingerprint(assetsPath, locale, fail)) {
      throw fail(locale, "error.editableSourceChanged");
    }
    await fs.rename(assetsPath, backupPath).catch((reason) => {
      throw fail(locale, "error.editableSourceWrite", reason.message);
    });
    try {
      await fs.rename(stagingPath, assetsPath);
      stagingExists = false;
    } catch (reason) {
      try {
        await fs.rename(backupPath, assetsPath);
      } catch (rollbackReason) {
        throw fail(
          locale,
          "error.editableSourceRollback",
          `${backupPath}: ${rollbackReason.message}`
        );
      }
      throw fail(locale, "error.editableSourceWrite", reason.message);
    }
    source.snapshot = await snapshotManagedMapFiles(assetsPath, locale, fail);
    return {
      kind: source.kind,
      filePath: source.displayPath,
      backupPath,
      mapIds: [...archive.manifest.mapIds],
      replacedFileCount: outputFiles.length
    };
  } finally {
    if (stagingExists) await fs.rm(stagingPath, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function directoryFingerprint(root, locale, fail) {
  const hash = createHash("sha256");
  const pending = [""];
  let count = 0;
  while (pending.length > 0) {
    const relativeDirectory = pending.shift();
    const directory = relativeDirectory ? path.join(root, relativeDirectory) : root;
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch((reason) => {
      throw fail(locale, "error.editableSourceRead", reason.message);
    });
    entries.sort((left, right) => left.name.localeCompare(right.name, "en"));
    for (const entry of entries) {
      const relativePath = relativeDirectory
        ? `${relativeDirectory}/${entry.name}`
        : entry.name;
      const stats = await fs.lstat(path.join(root, relativePath));
      const kind = entry.isDirectory() ? "d" : entry.isFile() ? "f" : entry.isSymbolicLink() ? "l" : "o";
      hash.update(`${kind}\0${relativePath}\0${stats.size}\0${stats.mtimeMs}\0`);
      count += 1;
      if (count > 250_000) throw fail(locale, "error.editableSourceFileCount");
      if (entry.isDirectory()) pending.push(relativePath);
    }
  }
  return hash.digest("hex");
}

async function projectOutputFiles(archive, locale, fail) {
  const files = [];
  const paths = new Set();
  await appendArchiveOutput(files, paths, archive.zip, "maplist.xml", "maplist.xml", locale, fail);
  for (const map of archive.manifest.maps) {
    for (const sourcePath of [...map.files.native, ...map.files.runtime]) {
      const targetPath = deployTargetPath(sourcePath, map.mapId);
      if (!targetPath) throw fail(locale, "error.editableSourceArchive", sourcePath);
      await appendArchiveOutput(files, paths, archive.zip, sourcePath, targetPath, locale, fail);
    }
    const annotationPrefix = `maps/${map.mapId}/assets/annotation-`;
    for (const sourcePath of map.files.editorAssets) {
      if (!sourcePath.startsWith(annotationPrefix)) continue;
      const suffix = sourcePath.slice(annotationPrefix.length);
      if (!/^[^/\\]+\.(?:png|jpe?g|webp)$/i.test(suffix)) {
        throw fail(locale, "error.editableSourceArchive", sourcePath);
      }
      await appendArchiveOutput(
        files,
        paths,
        archive.zip,
        sourcePath,
        `mapicon-m${map.mapId}-${suffix}`,
        locale,
        fail
      );
    }
    files.push({ relativePath: `mapeditor${map.mapId}.zip`, bytes: await createEditorSidecar(archive.zip, map, locale, fail) });
  }
  files.sort((left, right) => left.relativePath.localeCompare(right.relativePath, "en"));
  return files;
}

async function createEditorSidecar(zip, map, locale, fail) {
  const { canonicalizeNativeAdjacency } = await import("../../packages/native-adjacency.mjs");
  const sidecar = new JSZip();
  const coreSha256 = {};
  for (const name of [`area${map.mapId}.bin`, `adjion${map.mapId}.bin`, `areamark${map.mapId}.raw`]) {
    let bytes = await zip.file(name).async("uint8array");
    if (name.startsWith("adjion")) bytes = canonicalizeNativeAdjacency(bytes, map.areaCount);
    coreSha256[name] = createHash("sha256").update(bytes).digest("hex");
  }
  const header = Buffer.from(JSON.stringify({ format: "wc2-editor-map-sidecar", version: 1, map, coreSha256 }));
  sidecar.file("editor.json", header, { createFolders: false });
  let total = header.length;
  for (const name of [...map.files.metadata, ...map.files.editorAssets, ...(map.files.source ? [map.files.source] : [])]) {
    const bytes = await zip.file(name).async("nodebuffer");
    total += bytes.length;
    if (total > MAX_ARCHIVE_BYTES) throw fail(locale, "error.editableSourceLarge", "完整编辑源超过归档容量，原工程已保留。");
    sidecar.file(name, bytes, { createFolders: false });
  }
  if (Object.keys(sidecar.files).length > 10000) throw fail(locale, "error.editableSourceLarge");
  const bytes = await sidecar.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  if (bytes.length > MAX_ARCHIVE_BYTES) throw fail(locale, "error.editableSourceLarge");
  return bytes;
}

async function appendArchiveOutput(files, paths, zip, sourcePath, targetPath, locale, fail) {
  const normalizedTarget = normalizedArchivePath(targetPath, locale, fail);
  const key = normalizedTarget.toLowerCase();
  if (paths.has(key)) throw fail(locale, "error.editableSourceArchive", targetPath);
  const entry = zip.file(sourcePath);
  if (!entry) throw fail(locale, "error.editableSourceArchive", sourcePath);
  if (entry._data.uncompressedSize > mapEntryByteLimit(sourcePath)) throw fail(locale, "error.editableSourceLarge");
  paths.add(key);
  files.push({ relativePath: normalizedTarget, entry });
}

function deployTargetPath(sourcePath, mapId) {
  const normalized = sourcePath.replaceAll("\\", "/");
  const native = new Set([
    `area${mapId}.bin`,
    `areamark${mapId}.raw`,
    `adjion${mapId}.bin`,
    `areatax${mapId}.xml`
  ]);
  if (native.has(normalized)) return normalized;
  if (normalized === `mapmeta${mapId}.xml` || normalized === `mapannotations${mapId}.xml`) return normalized;
  if (new RegExp(`^map${mapId}_[0-9]+(?:@2x)?\\.(?:webp|png|pkm|pvr(?:\\.ccz)?)$`, "i").test(normalized)) {
    return normalized;
  }
  if (new RegExp(`^m${mapId}_zone[0-9]+(?:_[12])?\\.(?:xml|webp|png|pkm|pvr(?:\\.ccz)?)$`, "i").test(normalized)) {
    return normalized;
  }
  if (new RegExp(`^map${mapId}/[0-9]+\\.png$`, "i").test(normalized) && isAreaMaskFile(normalized)) {
    return normalized;
  }
  return null;
}

function containedPath(root, relativePath, locale, fail) {
  const target = path.resolve(root, relativePath);
  const prefix = `${path.resolve(root)}${path.sep}`.toLowerCase();
  if (!target.toLowerCase().startsWith(prefix)) throw fail(locale, "error.editableSourceUnsafe");
  return target;
}

async function chooseRuntimeMapId(assetsPath, mapIds) {
  const fallback = mapIds[0];
  try {
    const content = (await fs.readFile(path.join(assetsPath, "map.ini"), "utf8")).trim();
    const current = Number.parseInt(content, 10);
    return mapIds.includes(current) ? current : fallback;
  } catch {
    return fallback;
  }
}

async function removeEmptyMaskDirectories(root) {
  const entries = await fs.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !isAreaMaskDirectory(entry.name)) continue;
    const directory = path.join(root, entry.name);
    const children = await fs.readdir(directory);
    if (children.length === 0) await fs.rmdir(directory);
  }
}

function uniqueBackupPath(targetPath, kind) {
  const parsed = path.parse(targetPath);
  const timestamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const suffix = randomUUID().slice(0, 8);
  if (kind === "file") {
    return path.join(parsed.dir, `${parsed.name}.wc2-backup-${timestamp}-${suffix}${parsed.ext}`);
  }
  return path.join(parsed.dir, `${parsed.base}.wc2-backup-${timestamp}-${suffix}`);
}

module.exports = {
  createEditableMapSourceService,
  isManagedMapFile
};
