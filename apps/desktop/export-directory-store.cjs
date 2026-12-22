const fs = require("node:fs/promises");
const path = require("node:path");

const EXPORT_DIRECTORY_STORE_VERSION = 1;

function normalizeExportDirectory(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) return null;
  return path.normalize(trimmed);
}

function createExportDirectoryStore(settingsFile, io = fs) {
  let loaded = false;
  let currentDirectory = null;

  async function get() {
    if (loaded) return currentDirectory;
    loaded = true;
    try {
      const payload = JSON.parse(await io.readFile(settingsFile, "utf8"));
      currentDirectory = normalizeExportDirectory(payload?.exportDirectory);
    } catch {
      currentDirectory = null;
    }
    return currentDirectory;
  }

  async function set(directory) {
    const normalized = normalizeExportDirectory(directory);
    if (!normalized) return null;
    await io.mkdir(path.dirname(settingsFile), { recursive: true });
    await io.writeFile(settingsFile, JSON.stringify({
      version: EXPORT_DIRECTORY_STORE_VERSION,
      exportDirectory: normalized
    }, null, 2), "utf8");
    currentDirectory = normalized;
    loaded = true;
    return currentDirectory;
  }

  return Object.freeze({ get, set });
}

module.exports = {
  EXPORT_DIRECTORY_STORE_VERSION,
  createExportDirectoryStore,
  normalizeExportDirectory
};
