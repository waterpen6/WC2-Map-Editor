const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");

const HANDOFF_PREFIX = "conquering-editor://map-import/?payload=";
const HANDOFF_FORMAT = "native-package-v4";
const MAX_ARTIFACT_BYTES = require("../../packages/archive-limits.json").maxArchiveBytes;
const MAX_ENCODED_PAYLOAD_BYTES = 64 * 1024;
const HASH_CHUNK_BYTES = 1024 * 1024;

class MapEditorHandoffError extends Error {
  constructor(code, cause) {
    super(code, { cause });
    this.name = "MapEditorHandoffError";
    this.code = code;
  }
}

function handoffError(code, cause) {
  return new MapEditorHandoffError(code, cause);
}

function comparablePath(value) {
  const normalized = path.normalize(path.resolve(value));
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function validateRegularFile(metadata) {
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw handoffError("error.handoffFileUnsafe");
  }
}

function sameFileSnapshot(left, right) {
  
  
  
  return (process.platform === "win32" || left.dev === right.dev)
    && left.ino === right.ino
    && left.mode === right.mode
    && left.size === right.size
    && left.mtimeMs === right.mtimeMs
    && left.ctimeMs === right.ctimeMs;
}

async function inspectMapPackage(filePath) {
  let handle;
  try {
    const requestedPath = path.resolve(String(filePath || ""));
    if (path.extname(requestedPath).toLowerCase() !== ".zip") {
      throw handoffError("error.handoffFileUnsafe");
    }
    const canonicalPath = await fs.realpath(requestedPath);
    if (comparablePath(requestedPath) !== comparablePath(canonicalPath)) {
      throw handoffError("error.handoffFileUnsafe");
    }
    const initialPathMetadata = await fs.lstat(canonicalPath, { bigint: true });
    validateRegularFile(initialPathMetadata);
    if (initialPathMetadata.size < 1n || initialPathMetadata.size > BigInt(MAX_ARTIFACT_BYTES)) {
      throw handoffError("error.handoffFileUnsafe");
    }

    handle = await fs.open(canonicalPath, "r");
    const openedMetadata = await handle.stat({ bigint: true });
    validateRegularFile(openedMetadata);
    if (!sameFileSnapshot(initialPathMetadata, openedMetadata)) {
      throw handoffError("error.handoffFileChanged");
    }

    const artifactBytes = Number(openedMetadata.size);
    const hash = createHash("sha256");
    const chunk = Buffer.allocUnsafe(Math.min(HASH_CHUNK_BYTES, artifactBytes));
    let position = 0;
    while (position < artifactBytes) {
      const length = Math.min(chunk.byteLength, artifactBytes - position);
      const { bytesRead } = await handle.read(chunk, 0, length, position);
      if (bytesRead < 1) throw handoffError("error.handoffFileChanged");
      hash.update(chunk.subarray(0, bytesRead));
      position += bytesRead;
    }

    const finalOpenedMetadata = await handle.stat({ bigint: true });
    const finalPathMetadata = await fs.lstat(canonicalPath, { bigint: true });
    const finalCanonicalPath = await fs.realpath(canonicalPath);
    validateRegularFile(finalOpenedMetadata);
    validateRegularFile(finalPathMetadata);
    if (
      comparablePath(canonicalPath) !== comparablePath(finalCanonicalPath)
      || !sameFileSnapshot(openedMetadata, finalOpenedMetadata)
      || !sameFileSnapshot(finalOpenedMetadata, finalPathMetadata)
    ) throw handoffError("error.handoffFileChanged");

    return {
      artifactPath: canonicalPath,
      artifactBytes,
      sha256: hash.digest("hex")
    };
  } catch (error) {
    if (error instanceof MapEditorHandoffError) throw error;
    throw handoffError("error.handoffFileUnavailable", error);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function sendMapEditorHandoff(filePath, openExternal, previousHandoff = null) {
  const artifact = await inspectMapPackage(filePath);
  if (previousHandoff && (
    previousHandoff.artifactPath !== artifact.artifactPath
    || previousHandoff.artifactBytes !== artifact.artifactBytes
    || previousHandoff.sha256 !== artifact.sha256
  )) throw handoffError("error.handoffFileChanged");
  const handoff = previousHandoff ?? {
    version: 1,
    requestId: randomUUID(),
    createdAt: new Date().toISOString(),
    artifactPath: artifact.artifactPath,
    artifactBytes: artifact.artifactBytes,
    sha256: artifact.sha256,
    format: HANDOFF_FORMAT
  };
  const encoded = Buffer.from(JSON.stringify(handoff), "utf8").toString("base64url");
  if (Buffer.byteLength(encoded, "ascii") > MAX_ENCODED_PAYLOAD_BYTES) {
    throw handoffError("error.handoffPayloadLarge");
  }
  try {
    await openExternal(`${HANDOFF_PREFIX}${encoded}`);
  } catch (error) {
    throw handoffError("error.handoffLaunch", error);
  }
  return handoff;
}

module.exports = {
  MapEditorHandoffError,
  inspectMapPackage,
  sendMapEditorHandoff
};
