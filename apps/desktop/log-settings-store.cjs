const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const MEBIBYTE = 1024 * 1024;
const LOG_SETTINGS_STORE_VERSION = 1;
const LOG_SETTINGS_LIMITS = Object.freeze({
  maxFileBytes: Object.freeze({ min: MEBIBYTE, max: 128 * MEBIBYTE }),
  maxFiles: Object.freeze({ min: 1, max: 200 }),
  maxTotalBytes: Object.freeze({ min: MEBIBYTE, max: 2048 * MEBIBYTE }),
  maxAgeDays: Object.freeze({ min: 1, max: 365 })
});
const DEFAULT_LOG_SETTINGS = Object.freeze({
  directory: null,
  maxFileBytes: 8 * MEBIBYTE,
  maxFiles: 30,
  maxTotalBytes: 64 * MEBIBYTE,
  maxAgeDays: 14
});

function normalizeDirectory(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string") throw new TypeError("Log directory must be a string or null");
  const trimmed = value.trim();
  if (!trimmed || !path.isAbsolute(trimmed)) throw new TypeError("Log directory must be absolute");
  return path.normalize(trimmed);
}

function integerSetting(value, key) {
  const limits = LOG_SETTINGS_LIMITS[key];
  if (!Number.isSafeInteger(value) || value < limits.min || value > limits.max) {
    throw new RangeError(`Invalid log setting: ${key}`);
  }
  return value;
}

function validateLogSettings(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Log settings must be an object");
  }
  const settings = {
    directory: normalizeDirectory(value.directory),
    maxFileBytes: integerSetting(value.maxFileBytes, "maxFileBytes"),
    maxFiles: integerSetting(value.maxFiles, "maxFiles"),
    maxTotalBytes: integerSetting(value.maxTotalBytes, "maxTotalBytes"),
    maxAgeDays: integerSetting(value.maxAgeDays, "maxAgeDays")
  };
  if (settings.maxFileBytes % MEBIBYTE !== 0 || settings.maxTotalBytes % MEBIBYTE !== 0) {
    throw new RangeError("Log size limits must use whole MiB values");
  }
  if (settings.maxTotalBytes < settings.maxFileBytes) {
    throw new RangeError("Total log size must not be smaller than the per-file limit");
  }
  return Object.freeze(settings);
}

function storedLogSettings(value) {
  try {
    return validateLogSettings({
      ...DEFAULT_LOG_SETTINGS,
      ...(value && typeof value === "object" ? value : {})
    });
  } catch {
    return DEFAULT_LOG_SETTINGS;
  }
}

function createLogSettingsStore(settingsFile, io = fs) {
  let loaded = false;
  let current = DEFAULT_LOG_SETTINGS;

  async function get() {
    if (loaded) return current;
    loaded = true;
    try {
      const payload = JSON.parse(await io.readFile(settingsFile, "utf8"));
      current = storedLogSettings(payload?.settings);
    } catch {
      current = DEFAULT_LOG_SETTINGS;
    }
    return current;
  }

  async function set(value) {
    const settings = validateLogSettings(value);
    const directory = path.dirname(settingsFile);
    const temporaryFile = path.join(directory, `.${path.basename(settingsFile)}.${randomUUID()}.tmp`);
    const payload = JSON.stringify({
      version: LOG_SETTINGS_STORE_VERSION,
      settings
    }, null, 2);
    await io.mkdir(directory, { recursive: true });
    try {
      await io.writeFile(temporaryFile, payload, { encoding: "utf8", flag: "wx" });
      await io.rename(temporaryFile, settingsFile);
    } catch (error) {
      await io.unlink(temporaryFile).catch(() => undefined);
      throw error;
    }
    current = settings;
    loaded = true;
    return current;
  }

  return Object.freeze({ get, set });
}

module.exports = {
  DEFAULT_LOG_SETTINGS,
  LOG_SETTINGS_LIMITS,
  LOG_SETTINGS_STORE_VERSION,
  createLogSettingsStore,
  normalizeDirectory,
  validateLogSettings
};
