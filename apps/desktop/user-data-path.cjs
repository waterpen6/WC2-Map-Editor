const fs = require("node:fs");
const path = require("node:path");

const LEGACY_USER_DATA_DIRECTORIES = Object.freeze([
  path.join("@wc2", "desktop"),
  "WC2 Map Editor",
  "wc2-map-editor",
  "\u4e16\u754c\u5f81\u670d\u80052\u5730\u56fe\u7f16\u8f91\u5668"
]);



const EPHEMERAL_USER_DATA_ENTRIES = new Set([
  "logs",
  "Cache",
  "Code Cache",
  "GPUCache",
  "DawnGraphiteCache",
  "DawnWebGPUCache",
  "Network",
  "blob_storage",
  "Crashpad",
  "Shared Dictionary",
  "WebStorage",
  "Session Storage",
  "DIPS",
  "DIPS-wal",
  "SingletonCookie",
  "SingletonLock",
  "SingletonSocket"
]);

function hasPersistedUserData(directory, fsApi = fs) {
  let metadata;
  try {
    metadata = fsApi.statSync(directory);
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
  if (!metadata.isDirectory()) throw new Error(`用户数据路径不是目录：${directory}`);
  const entries = fsApi.readdirSync(directory);
  return entries.some((entry) => !EPHEMERAL_USER_DATA_ENTRIES.has(entry));
}

function comparableUserDataPath(value) {
  const normalized = path.resolve(value);
  return process.platform === "win32" ? path.toNamespacedPath(normalized).toLowerCase() : normalized;
}

function matchesInstallationPath(recordedPath, candidate) {
  
  const recorded = comparableUserDataPath(recordedPath.replace(/ \/D=.*$/i, ""));
  const complete = comparableUserDataPath(candidate);
  const delimiter = complete.indexOf("-");
  return recorded === complete || (delimiter >= 0 && recorded === comparableUserDataPath(complete.slice(0, delimiter)));
}

function resolveUserDataDirectory(
  appDataPath,
  currentPath,
  legacyDirectories = LEGACY_USER_DATA_DIRECTORIES,
  fsApi = fs,
  explicitPath = "",
  installationDirectory = "",
  onRecovery = () => {}
) {
  if (explicitPath) return path.resolve(explicitPath);
  let missingPreservedPath = "";
  if (installationDirectory) {
    const marker = path.join(installationDirectory, '.wc2-user-data-path');
    let metadata;
    try { metadata = fsApi.lstatSync(marker); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (metadata) {
      if (!metadata.isFile() || metadata.size > 32 * 1024) throw new Error('用户数据目录记录无效，原数据未改动。');
      const preservedPath = fsApi.readFileSync(marker, 'utf16le').replace(/^\uFEFF/, '').trim();
      if (!path.isAbsolute(preservedPath) || /[\0\r\n]/.test(preservedPath)) {
        throw new Error('用户数据目录记录无效，原数据未改动。');
      }
      let preservedMetadata;
      try { preservedMetadata = fsApi.statSync(preservedPath); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        missingPreservedPath = preservedPath;
      }
      if (preservedMetadata) {
        if (!preservedMetadata.isDirectory()) throw new Error(`用户数据路径不是目录：${preservedPath}`);
        fsApi.readdirSync(preservedPath);
        return path.normalize(preservedPath);
      }
    }
  }
  const normalizedCurrentPath = path.normalize(currentPath);
  const candidates = new Set([
    normalizedCurrentPath,
    ...legacyDirectories.map((directoryName) => path.normalize(path.join(appDataPath, directoryName)))
  ]);
  let recoveredPath = "";
  for (const candidate of candidates) {
    if (missingPreservedPath && !matchesInstallationPath(missingPreservedPath, candidate)) continue;
    if (!hasPersistedUserData(candidate, fsApi)) continue;
    if (!missingPreservedPath) return candidate;
    if (recoveredPath && comparableUserDataPath(recoveredPath) !== comparableUserDataPath(candidate)) {
      throw new Error(`找到多处可能的原用户数据，无法确定更新前使用的目录：\n${recoveredPath}\n${candidate}\n原数据和记录未改动。`);
    }
    recoveredPath = candidate;
  }
  if (recoveredPath) {
    onRecovery({
      version: 1,
      reason: "truncated-installation-user-data-path",
      preservedPath: missingPreservedPath,
      resolvedPath: recoveredPath
    });
    return recoveredPath;
  }
  if (missingPreservedPath) {
    throw new Error(`未找到更新前的用户数据目录：${missingPreservedPath}。默认目录和历史目录中也没有与原记录对应的数据，原记录未改动。`);
  }
  return normalizedCurrentPath;
}

module.exports = {
  EPHEMERAL_USER_DATA_ENTRIES,
  LEGACY_USER_DATA_DIRECTORIES,
  hasPersistedUserData,
  resolveUserDataDirectory
};
